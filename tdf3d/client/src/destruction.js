// Buildings that can be broken: chunk-based destruction with a support graph and
// rigid clusters, ported from ../destructible. No rendering here (see rubble.js).
// A building is a set of boxes touching face to face. Those with no way down to
// the ground fall as rigid clusters, and what is knocked loose breaks into smaller
// pieces.
import RAPIER from '@dimforge/rapier3d-compat';
import { Vector3, Quaternion } from 'three';

// hp is for a chunk about 0.75 m across, and grows with size.
export const MATERIALS = {
  brick: { hp: 60, density: 220 },
  roof: { hp: 110, density: 260 },
  glass: { hp: 45, density: 160 },
};

// Collision groups: (membership << 16) | filter. Small fragments never block the
// player (whose group is PLAYER, given in foot.js), and cabins and the like keep
// the bits they have (see parts.js, poles.js).
export const PLAYER = 0x0008;
export const GROUP_SOLID = (0x0001 << 16) | 0xffff;
export const GROUP_FRAGMENT = (0x0002 << 16) | (0xffff & ~PLAYER);

const MAX_SPAN = 2.25;      // chunk widths of sideways or hanging load path before a piece gives way
const MAX_BODIES = 350;     // oldest fragments are retired beyond this
const IMPACT_SPEED = 4.5;   // sudden velocity change (m/s) that breaks a falling cluster
const SKIN = 0.004;
const PUSH_SPEED = 16;      // m/s: the most a blast sends anything off at

export class Destruction {
  constructor(world) {
    this.world = world;
    this.chunks = new Set();
    this.buildings = new Set();
    this.byCollider = new Map();
    this.clusters = new Set(); // dynamic rigid bodies
    // Told when a chunk comes, goes, or is hurt, so that it can be drawn.
    this.onAdd = () => {};
    this.onRemove = () => {};
    this.onDamage = () => {};
    this.touched = new Set(); // buildings whose support has to be worked out again
    this.blame = false;       // whether what is being broken now is the player's doing
    this.age = 0;
  }

  // specs: [{ x, y, z, sx, sy, sz, material }] touching face to face. `source` is
  // whatever the caller calls this building. Returns it.
  addBuilding(source, specs, tint, roofTint = tint) {
    const building = { source, statics: new Set(), damaged: false, low: null, high: null };
    const list = specs.map((s) => this.addChunk({ ...s, tint: s.material === 'roof' ? roofTint : tint }, building));
    for (const c of list) building.statics.add(c);
    if (specs.every((s) => s.lattice)) this.linkLattice(list, specs);
    else this.link(list);
    for (const c of list) this.makeStatic(c);
    building.low = new Vector3(Math.min(...list.map((c) => c.pos.x - c.half.x)), 0, Math.min(...list.map((c) => c.pos.z - c.half.z)));
    building.high = new Vector3(Math.max(...list.map((c) => c.pos.x + c.half.x)), 0, Math.max(...list.map((c) => c.pos.z + c.half.z)));
    this.buildings.add(building);
    return building;
  }

  // Take an unharmed building away altogether.
  removeBuilding(building) {
    for (const c of [...this.chunks]) {
      if (c.building !== building) continue;
      if (c.cluster) c.cluster.chunks.delete(c);
      this.dropCollider(c);
      c.removed = true;
      this.chunks.delete(c);
      this.onRemove(c);
    }
    for (const cluster of [...this.clusters]) if (!cluster.chunks.size) this.removeCluster(cluster);
    this.buildings.delete(building);
  }

  addChunk({ x, y, z, sx, sy, sz, material, tint, yaw = 0 }, building = null, fragment = false) {
    const base = MATERIALS[material];
    const scale = Math.max(1, Math.min(3.5, Math.cbrt(sx * sy * sz) / 0.75));
    const chunk = {
      pos: new Vector3(x, y, z), quat: new Quaternion(), // world pose while static
      half: new Vector3(sx / 2, sy / 2, sz / 2),
      material, hp: base.hp * scale, maxHp: base.hp * scale,
      unit: Math.max(sx, sz), building, tint, yaw,
      links: new Set(), cluster: null, collider: null,
      localPos: new Vector3(), localQuat: new Quaternion(),
      anchored: y - sy / 2 <= 0.01, fragment, removed: false,
    };
    this.chunks.add(chunk);
    this.onAdd(chunk);
    return chunk;
  }

  // The same, for boxes that sit on a regular grid: each only looks at the six
  // places a neighbour can be.
  linkLattice(list, specs) {
    const at = new Map();
    specs.forEach((s, n) => at.set(s.lattice.join(','), list[n]));
    specs.forEach((s, n) => {
      const [i, r, j] = s.lattice;
      for (const [a, b, c] of [[1, 0, 0], [0, 1, 0], [0, 0, 1]]) {
        const other = at.get(`${i + a},${r + b},${j + c}`);
        if (!other) continue;
        list[n].links.add(other);
        other.links.add(list[n]);
      }
    });
  }

  // Link face-touching chunks.
  link(list) {
    list = [...list].sort((a, b) => (a.pos.x - a.half.x) - (b.pos.x - b.half.x));
    const eps = 0.02;
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      for (let j = i + 1; j < list.length; j++) {
        const b = list[j];
        if (b.pos.x - b.half.x > a.pos.x + a.half.x + eps) break;
        let overlapping = 0;
        let separated = false;
        for (const k of ['x', 'y', 'z']) {
          const o = a.half[k] + b.half[k] - Math.abs(a.pos[k] - b.pos[k]);
          if (o < -eps) separated = true;
          else if (o > eps) overlapping++;
        }
        if (!separated && overlapping >= 2) {
          a.links.add(b);
          b.links.add(a);
        }
      }
    }
  }

  colliderDesc(c) {
    return RAPIER.ColliderDesc
      .cuboid(c.half.x - SKIN, c.half.y - SKIN, c.half.z - SKIN)
      .setDensity(MATERIALS[c.material].density)
      .setFriction(0.8)
      .setCollisionGroups(c.fragment ? GROUP_FRAGMENT : GROUP_SOLID);
  }

  makeStatic(c) {
    const desc = this.colliderDesc(c).setTranslation(c.pos.x, c.pos.y, c.pos.z).setRotation(c.quat);
    this.setCollider(c, this.world.createCollider(desc));
  }

  setCollider(c, collider) {
    c.collider = collider;
    this.byCollider.set(collider.handle, c);
  }

  dropCollider(c) {
    if (!c.collider) return;
    this.byCollider.delete(c.collider.handle);
    this.world.removeCollider(c.collider, true);
    c.collider = null;
  }

  chunkOf(collider) {
    return collider ? this.byCollider.get(collider.handle) : undefined;
  }

  pose(c, outPos, outQuat = new Quaternion()) {
    if (!c.cluster) {
      outQuat.copy(c.quat);
      return outPos.copy(c.pos);
    }
    const body = c.cluster.body;
    const r = body.rotation();
    const t = body.translation();
    outQuat.set(r.x, r.y, r.z, r.w);
    outPos.copy(c.localPos).applyQuaternion(outQuat).add(t);
    outQuat.multiply(c.localQuat);
    return outPos;
  }

  // Distance from a world point to the surface of a chunk (0 if inside).
  distance(c, point) {
    const p = new Vector3();
    const q = new Quaternion();
    this.pose(c, p, q);
    const l = point.clone().sub(p).applyQuaternion(q.invert());
    return Math.hypot(
      Math.max(Math.abs(l.x) - c.half.x, 0),
      Math.max(Math.abs(l.y) - c.half.y, 0),
      Math.max(Math.abs(l.z) - c.half.z, 0));
  }

  // Everything that could be near a point: whole buildings far off are skipped.
  near(point, radius) {
    const found = [];
    for (const b of this.buildings) {
      if (point.x < b.low.x - radius || point.x > b.high.x + radius
        || point.z < b.low.z - radius || point.z > b.high.z + radius) continue;
      found.push(...b.statics);
    }
    for (const cluster of this.clusters) found.push(...cluster.chunks);
    return found;
  }

  // damage falls off with distance; speed is how fast the nearest pieces leave.
  // blame: it is the player's doing, and so is whatever it sends flying. Returns
  // { hit, broken, loosed }: blocks struck, blocks destroyed, and blocks that are
  // now falling.
  explode(point, radius, damage, speed, blame = false) {
    this.blame = blame;
    const dirty = new Set();
    const removedAt = [];
    const hit = [];
    for (const c of this.near(point, radius + 2)) {
      if (!c.cluster && c.pos.distanceToSquared(point) > (radius + 2 + c.unit * 2) ** 2) continue;
      const d = this.distance(c, point);
      if (d < radius) hit.push([c, d]);
    }
    let broken = 0;
    for (const [c, d] of hit) {
      c.hp -= damage * (1 - d / radius);
      this.hurt(c);
      if (c.hp <= 0) {
        this.shatter(c, dirty, removedAt);
        broken++;
      } else if (c.hp < c.maxHp * 0.5) this.cut(c, dirty);
    }
    const loosed = this.settle(dirty, removedAt);
    this.wake([point], radius + 3);
    this.push(point, radius * 1.8, speed);
    this.blame = false;
    return { hit: hit.length, broken, loosed };
  }

  // Single-chunk damage, used by bullets. Returns { broken, loosed }.
  hit(c, damage, point, direction, speed = 0, blame = false) {
    const result = { broken: false, loosed: 0 };
    if (c.removed) return result;
    this.blame = blame;
    const dirty = new Set();
    const removedAt = [];
    c.hp -= damage;
    this.hurt(c);
    if (c.cluster) {
      const body = c.cluster.body;
      body.applyImpulseAtPoint(direction.clone().multiplyScalar(body.mass() * speed), point, true);
    }
    if (c.hp > 0) {
      this.blame = false;
      return result;
    }
    this.shatter(c, dirty, removedAt);
    result.broken = true;
    result.loosed = this.settle(dirty, removedAt);
    this.wake(removedAt, 2);
    this.blame = false;
    return result;
  }

  hurt(c) {
    if (c.building) c.building.damaged = true;
    this.onDamage(c);
  }

  push(point, radius, speed) {
    const p = new Vector3();
    for (const cluster of this.clusters) {
      const body = cluster.body;
      p.copy(body.worldCom());
      const dir = p.clone().sub(point);
      const d = dir.length();
      if (d > radius) continue;
      dir.normalize();
      dir.y += 0.35;
      const v = Math.min(speed * (1 - d / radius), PUSH_SPEED);
      body.applyImpulse(dir.multiplyScalar(body.mass() * v), true);
    }
  }

  wake(points, radius) {
    if (!points.length) return;
    for (const { body } of this.clusters) {
      if (!body.isSleeping()) continue;
      const t = body.translation();
      if (points.some((p) => p.distanceToSquared(t) < (radius + 2) ** 2)) body.wakeUp();
    }
  }

  cut(c, dirty) {
    if (c.building) {
      c.building.damaged = true;
      this.touched.add(c.building);
    }
    if (!c.links.size && !c.anchored) return;
    for (const n of c.links) n.links.delete(c);
    c.links.clear();
    c.anchored = false;
    if (c.cluster) dirty.add(c.cluster);
  }

  // Remove a chunk, spawning smaller fragments if it was a full-size one.
  shatter(c, dirty, removedAt) {
    const pos = new Vector3();
    const quat = new Quaternion();
    this.pose(c, pos, quat);
    const cluster = c.cluster;
    const velocity = cluster ? new Vector3().copy(cluster.body.velocityAtPoint(pos)) : new Vector3();
    this.cut(c, dirty);
    this.dropCollider(c);
    c.removed = true;
    this.chunks.delete(c);
    c.building?.statics.delete(c);
    if (cluster) {
      cluster.chunks.delete(c);
      dirty.add(cluster);
    } else removedAt.push(pos.clone());
    this.onRemove(c);
    if (!c.fragment) {
      const was = this.blame;
      this.blame ||= Boolean(cluster?.blame);
      this.spawnFragments(c, pos, quat, velocity);
      this.blame = was;
    }
  }

  spawnFragments(c, pos, quat, velocity) {
    // Halve the two longest axes: four pieces.
    const axes = ['x', 'y', 'z'].sort((a, b) => c.half[b] - c.half[a]);
    const [u, v] = axes;
    for (const su of [-1, 1]) {
      for (const sv of [-1, 1]) {
        if (Math.random() < 0.45) continue;
        const half = c.half.clone();
        half[u] *= 0.5;
        half[v] *= 0.5;
        const offset = new Vector3();
        offset[u] = su * half[u];
        offset[v] = sv * half[v];
        const p = offset.applyQuaternion(quat).add(pos);
        const f = this.addChunk({
          x: p.x, y: p.y, z: p.z, sx: half.x * 1.7, sy: half.y * 1.7, sz: half.z * 1.7, material: c.material, tint: c.tint, yaw: c.yaw,
        }, null, true);
        f.anchored = false;
        f.quat.copy(quat);
        this.spawnCluster([f], velocity);
      }
    }
  }

  spawnCluster(chunks, linvel, angvel) {
    const poses = chunks.map((c) => {
      const p = new Vector3();
      const q = new Quaternion();
      this.pose(c, p, q);
      return [p, q];
    });
    const centre = new Vector3();
    for (const [p] of poses) centre.add(p);
    centre.divideScalar(chunks.length);

    const desc = RAPIER.RigidBodyDesc.dynamic().setTranslation(centre.x, centre.y, centre.z);
    if (linvel) desc.setLinvel(linvel.x, linvel.y, linvel.z);
    const body = this.world.createRigidBody(desc);
    if (angvel) body.setAngvel(angvel, true);

    // How far from its middle any of it reaches.
    const radius = Math.max(...chunks.map((c, i) => poses[i][0].distanceTo(centre) + c.half.length()));
    const cluster = {
      body, chunks: new Set(chunks), age: this.age++, radius, blame: this.blame,
      velocity: new Vector3().copy(linvel ?? { x: 0, y: 0, z: 0 }),
    };
    chunks.forEach((c, i) => {
      const [p, q] = poses[i];
      this.dropCollider(c);
      c.building?.statics.delete(c);
      c.localPos.copy(p).sub(centre);
      c.localQuat.copy(q);
      c.cluster = cluster;
      c.anchored = false;
      const cd = this.colliderDesc(c)
        .setTranslation(c.localPos.x, c.localPos.y, c.localPos.z)
        .setRotation(c.localQuat);
      this.setCollider(c, this.world.createCollider(cd, body));
    });
    this.clusters.add(cluster);
    return cluster;
  }

  components(set) {
    const seen = new Set();
    const out = [];
    for (const start of set) {
      if (seen.has(start)) continue;
      const group = [start];
      seen.add(start);
      for (let i = 0; i < group.length; i++) {
        for (const n of group[i].links) {
          if (set.has(n) && !seen.has(n)) {
            seen.add(n);
            group.push(n);
          }
        }
      }
      out.push(group);
    }
    return out;
  }

  // Static chunks of these buildings with a short enough load path to an anchored
  // chunk. Dijkstra: resting on something is free, spanning sideways or hanging
  // costs distance.
  supported(buildings) {
    const cost = new Map();
    const heap = [];
    const put = (c, d) => {
      cost.set(c, d);
      heap.push([d, c]);
      for (let i = heap.length - 1; i > 0;) {
        const p = (i - 1) >> 1;
        if (heap[p][0] <= heap[i][0]) break;
        [heap[p], heap[i]] = [heap[i], heap[p]];
        i = p;
      }
    };
    const take = () => {
      const top = heap[0];
      const last = heap.pop();
      if (heap.length) {
        heap[0] = last;
        for (let i = 0; ;) {
          let m = i;
          for (const k of [2 * i + 1, 2 * i + 2]) if (k < heap.length && heap[k][0] < heap[m][0]) m = k;
          if (m === i) break;
          [heap[m], heap[i]] = [heap[i], heap[m]];
          i = m;
        }
      }
      return top;
    };
    for (const b of buildings) for (const c of b.statics) if (c.anchored) put(c, 0);
    while (heap.length) {
      const [d, c] = take();
      if (d > cost.get(c)) continue;
      for (const n of c.links) {
        if (n.cluster) continue;
        const rise = n.pos.y - c.pos.y;
        const restsOn = rise > 0 && rise >= (n.half.y + c.half.y) - 0.03;
        let step = 0;
        if (!restsOn) step = (Math.hypot(n.pos.x - c.pos.x, n.pos.z - c.pos.z) + Math.max(-rise, 0) * 2) / c.unit;
        const next = d + step;
        if (next <= MAX_SPAN && next < (cost.get(n) ?? Infinity)) put(n, next);
      }
    }
    return cost;
  }

  // Re-evaluate connectivity after chunks were removed or bonds cut.
  settle(dirty, removedAt) {
    const touched = [...this.touched];
    this.touched.clear();
    const held = this.supported(touched);
    const loose = new Set();
    for (const b of touched) for (const c of b.statics) if (!held.has(c)) loose.add(c);
    let loosed = 0;
    for (const group of this.components(loose)) {
      loosed += group.length;
      // Sever from whatever is still standing before it falls.
      for (const c of group) {
        for (const n of c.links) {
          if (!loose.has(n)) {
            c.links.delete(n);
            n.links.delete(c);
          }
        }
        removedAt.push(c.pos.clone());
      }
      this.spawnCluster(group);
    }
    for (const cluster of dirty) this.split(cluster);
    this.wake(removedAt, 1);
    this.enforceBudget();
    return loosed;
  }

  split(cluster) {
    if (!this.clusters.has(cluster)) return;
    if (!cluster.chunks.size) return this.removeCluster(cluster);
    const groups = this.components(cluster.chunks);
    if (groups.length < 2) return;
    const body = cluster.body;
    const angvel = body.angvel();
    const parts = groups.map((g) => {
      const centre = new Vector3();
      const p = new Vector3();
      for (const c of g) centre.add(this.pose(c, p));
      centre.divideScalar(g.length);
      return [g, new Vector3().copy(body.velocityAtPoint(centre))];
    });
    // Capture world poses before the old body disappears.
    for (const c of cluster.chunks) {
      const p = new Vector3();
      const q = new Quaternion();
      this.pose(c, p, q);
      this.dropCollider(c);
      c.pos.copy(p);
      c.quat.copy(q);
    }
    for (const c of cluster.chunks) c.cluster = null;
    this.removeCluster(cluster, false);
    const was = this.blame;
    this.blame = cluster.blame;
    for (const [g, v] of parts) this.spawnCluster(g, v, angvel);
    this.blame = was;
  }

  // dispose: whether the chunks go too, or are about to join another cluster.
  removeCluster(cluster, dispose = true) {
    if (dispose) {
      for (const c of cluster.chunks) {
        if (c.cluster !== cluster) continue;
        this.dropCollider(c);
        c.removed = true;
        this.chunks.delete(c);
        this.onRemove(c);
      }
    }
    this.world.removeRigidBody(cluster.body);
    this.clusters.delete(cluster);
  }

  enforceBudget() {
    let excess = this.clusters.size - MAX_BODIES;
    if (excess <= 0) return;
    for (const cluster of this.clusters) { // insertion order: oldest first
      if (excess <= 0) break;
      if (cluster.chunks.size === 1) {
        this.removeCluster(cluster);
        excess--;
      }
    }
  }

  // Call after each world.step(): impact breakage and out-of-world cleanup.
  update(dt) {
    const dirty = new Set();
    for (const cluster of [...this.clusters]) {
      const body = cluster.body;
      if (body.translation().y < -20) {
        this.removeCluster(cluster);
        continue;
      }
      if (body.isSleeping()) {
        cluster.velocity.set(0, 0, 0);
        continue;
      }
      const v = body.linvel();
      const jolt = Math.hypot(v.x - cluster.velocity.x, v.y - cluster.velocity.y + 9.81 * dt, v.z - cluster.velocity.z);
      const falling = cluster.velocity.length();
      cluster.velocity.copy(v);
      // Only a moving body that suddenly stops counts; being blasted doesn't.
      if (jolt > IMPACT_SPEED && falling > IMPACT_SPEED && cluster.chunks.size > 3) {
        for (const c of cluster.chunks) if (Math.random() < 0.18) this.cut(c, dirty);
      }
    }
    if (dirty.size) {
      const was = this.blame;
      this.blame = [...dirty].some((c) => c.blame);
      for (const cluster of dirty) this.split(cluster);
      this.settle(new Set(), []);
      this.enforceBudget();
      this.blame = was;
    }
  }

  // Everything gone, as if it had never been.
  clear() {
    for (const cluster of [...this.clusters]) this.removeCluster(cluster);
    for (const c of [...this.chunks]) {
      this.dropCollider(c);
      c.removed = true;
      this.onRemove(c);
    }
    this.chunks.clear();
    this.buildings.clear();
    this.touched.clear();
  }
}
