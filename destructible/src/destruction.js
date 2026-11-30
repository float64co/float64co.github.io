// Chunk-based destruction: support graph + rigid clusters. No DOM or rendering here.
import RAPIER from '@dimforge/rapier3d-compat';
import { Vector3, Quaternion } from 'three';

export const MATERIALS = {
  brick:    { hp: 60,  color: 0xb5603f },
  plaster:  { hp: 55,  color: 0xd8cdb4 },
  concrete: { hp: 110, color: 0x9a9a96 },
  steel:    { hp: 190, color: 0x56636e },
  wood:     { hp: 45,  color: 0x9c7446 },
};

// Collision groups: (membership << 16) | filter. Small fragments never block the player.
export const GROUP_SOLID = (0x0001 << 16) | 0xffff;
export const GROUP_FRAGMENT = (0x0002 << 16) | 0x0003;
export const GROUP_PLAYER = (0x0004 << 16) | 0x0001;

const MAX_SPAN = 4.5;       // metres of sideways/hanging load path before a piece gives way
const MAX_BODIES = 350;     // oldest fragments are retired beyond this
const IMPACT_SPEED = 4.5;   // sudden velocity change (m/s) that breaks a falling cluster
const SKIN = 0.004;

export class Destruction {
  constructor(world) {
    this.world = world;
    this.chunks = new Set();
    this.byCollider = new Map();
    this.clusters = new Set(); // dynamic rigid bodies
    this.onShatter = () => {};
    this.age = 0;
  }

  addChunk(x, y, z, sx, sy, sz, material) {
    const chunk = {
      pos: new Vector3(x, y, z), quat: new Quaternion(), // world pose while static
      half: new Vector3(sx / 2, sy / 2, sz / 2),
      material, hp: MATERIALS[material].hp,
      links: new Set(), cluster: null, collider: null,
      localPos: new Vector3(), localQuat: new Quaternion(),
      anchored: y - sy / 2 <= 0.01, fragment: false, removed: false,
    };
    this.chunks.add(chunk);
    return chunk;
  }

  /** Link face-touching chunks and create static colliders. Call once after adding chunks. */
  build() {
    const list = [...this.chunks].sort((a, b) => (a.pos.x - a.half.x) - (b.pos.x - b.half.x));
    const eps = 0.02;
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      for (let j = i + 1; j < list.length; j++) {
        const b = list[j];
        if (b.pos.x - b.half.x > a.pos.x + a.half.x + eps) break;
        let overlapping = 0, separated = false;
        for (const k of ['x', 'y', 'z']) {
          const o = a.half[k] + b.half[k] - Math.abs(a.pos[k] - b.pos[k]);
          if (o < -eps) separated = true;
          else if (o > eps) overlapping++;
        }
        if (!separated && overlapping >= 2) { a.links.add(b); b.links.add(a); }
      }
    }
    for (const c of list) this.makeStatic(c);
  }

  colliderDesc(c) {
    return RAPIER.ColliderDesc
      .cuboid(c.half.x - SKIN, c.half.y - SKIN, c.half.z - SKIN)
      .setDensity(c.material === 'steel' ? 3 : 1.5)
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

  pose(c, outPos, outQuat = new Quaternion()) {
    if (!c.cluster) {
      outQuat.copy(c.quat);
      return outPos.copy(c.pos);
    }
    const body = c.cluster.body;
    const r = body.rotation(), t = body.translation();
    outQuat.set(r.x, r.y, r.z, r.w);
    outPos.copy(c.localPos).applyQuaternion(outQuat).add(t);
    outQuat.multiply(c.localQuat);
    return outPos;
  }

  /** Distance from a world point to the surface of a chunk (0 if inside). */
  distance(c, point) {
    const p = new Vector3(), q = new Quaternion();
    this.pose(c, p, q);
    const l = point.clone().sub(p).applyQuaternion(q.invert());
    return Math.hypot(
      Math.max(Math.abs(l.x) - c.half.x, 0),
      Math.max(Math.abs(l.y) - c.half.y, 0),
      Math.max(Math.abs(l.z) - c.half.z, 0));
  }

  explode(point, radius, damage, impulse) {
    const dirty = new Set(), removedAt = [], hit = [];
    for (const c of this.chunks) {
      if (!c.cluster && c.pos.distanceToSquared(point) > (radius + 2) ** 2) continue;
      const d = this.distance(c, point);
      if (d < radius) hit.push([c, d]);
    }
    for (const [c, d] of hit) {
      c.hp -= damage * (1 - d / radius);
      if (c.hp <= 0) this.shatter(c, dirty, removedAt);
      else if (c.hp < MATERIALS[c.material].hp * 0.5) this.cut(c, dirty);
    }
    this.settle(dirty, removedAt);
    this.wake([point], radius + 3);
    this.push(point, radius * 1.8, impulse);
  }

  /** Single-chunk damage, used by bullets. */
  hit(c, damage, point, direction, impulse) {
    if (c.removed) return;
    const dirty = new Set(), removedAt = [];
    c.hp -= damage;
    if (c.cluster) {
      const body = c.cluster.body;
      const j = Math.min(impulse, body.mass() * 8);
      body.applyImpulseAtPoint(direction.clone().multiplyScalar(j), point, true);
    }
    if (c.hp > 0) return;
    this.shatter(c, dirty, removedAt);
    this.settle(dirty, removedAt);
    this.wake(removedAt, 2);
  }

  push(point, radius, impulse) {
    const p = new Vector3();
    for (const cluster of this.clusters) {
      const body = cluster.body;
      p.copy(body.worldCom());
      const dir = p.clone().sub(point);
      const d = dir.length();
      if (d > radius) continue;
      dir.normalize();
      dir.y += 0.35;
      // Capped by mass so light fragments don't leave at absurd speeds.
      const j = Math.min(impulse * (1 - d / radius), body.mass() * 16);
      body.applyImpulse(dir.multiplyScalar(j), true);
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
    if (!c.links.size && !c.anchored) return;
    for (const n of c.links) n.links.delete(c);
    c.links.clear();
    c.anchored = false;
    if (c.cluster) dirty.add(c.cluster);
  }

  /** Remove a chunk, spawning smaller fragments if it was a full-size one. */
  shatter(c, dirty, removedAt) {
    const pos = new Vector3(), quat = new Quaternion();
    this.pose(c, pos, quat);
    const cluster = c.cluster;
    const velocity = cluster ? new Vector3().copy(cluster.body.velocityAtPoint(pos)) : new Vector3();
    this.cut(c, dirty);
    this.dropCollider(c);
    c.removed = true;
    this.chunks.delete(c);
    if (cluster) {
      cluster.chunks.delete(c);
      dirty.add(cluster);
    } else removedAt.push(pos.clone());
    this.onShatter(pos, c);
    if (!c.fragment) this.spawnFragments(c, pos, quat, velocity);
  }

  spawnFragments(c, pos, quat, velocity) {
    // Halve the two longest axes: four pieces.
    const axes = ['x', 'y', 'z'].sort((a, b) => c.half[b] - c.half[a]);
    const [u, v] = axes;
    for (const su of [-1, 1]) for (const sv of [-1, 1]) {
      if (Math.random() < 0.35) continue;
      const half = c.half.clone();
      half[u] *= 0.5; half[v] *= 0.5;
      const offset = new Vector3();
      offset[u] = su * half[u]; offset[v] = sv * half[v];
      const p = offset.applyQuaternion(quat).add(pos);
      const f = this.addChunk(p.x, p.y, p.z, half.x * 1.7, half.y * 1.7, half.z * 1.7, c.material);
      f.fragment = true;
      f.anchored = false;
      f.quat.copy(quat);
      this.spawnCluster([f], velocity);
    }
  }

  spawnCluster(chunks, linvel, angvel) {
    const poses = chunks.map((c) => {
      const p = new Vector3(), q = new Quaternion();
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

    const cluster = {
      body, chunks: new Set(chunks), age: this.age++,
      velocity: new Vector3().copy(linvel ?? { x: 0, y: 0, z: 0 }),
    };
    chunks.forEach((c, i) => {
      const [p, q] = poses[i];
      this.dropCollider(c);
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
    const seen = new Set(), out = [];
    for (const start of set) {
      if (seen.has(start)) continue;
      const group = [start];
      seen.add(start);
      for (let i = 0; i < group.length; i++) {
        for (const n of group[i].links) {
          if (set.has(n) && !seen.has(n)) { seen.add(n); group.push(n); }
        }
      }
      out.push(group);
    }
    return out;
  }

  /** Static chunks with a short enough load path to an anchored chunk. */
  supported() {
    // Dijkstra: resting on something is free, spanning sideways or hanging costs distance.
    const cost = new Map(), heap = [];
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
      const top = heap[0], last = heap.pop();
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
    for (const c of this.chunks) if (c.anchored && !c.cluster) put(c, 0);
    while (heap.length) {
      const [d, c] = take();
      if (d > cost.get(c)) continue;
      for (const n of c.links) {
        if (n.cluster) continue;
        const rise = n.pos.y - c.pos.y;
        const restsOn = rise > 0 && rise >= (n.half.y + c.half.y) - 0.03;
        let step = 0;
        if (!restsOn) {
          step = Math.hypot(n.pos.x - c.pos.x, n.pos.z - c.pos.z) + Math.max(-rise, 0) * 2;
        }
        const next = d + step;
        if (next <= MAX_SPAN && next < (cost.get(n) ?? Infinity)) put(n, next);
      }
    }
    return cost;
  }

  /** Re-evaluate connectivity after chunks were removed or bonds cut. */
  settle(dirty, removedAt) {
    const held = this.supported();
    const loose = new Set();
    for (const c of this.chunks) if (!c.cluster && !held.has(c)) loose.add(c);
    for (const group of this.components(loose)) {
      // Sever from whatever is still standing before it falls.
      for (const c of group) {
        for (const n of c.links) if (!loose.has(n)) { c.links.delete(n); n.links.delete(c); }
        removedAt.push(c.pos.clone());
      }
      this.spawnCluster(group);
    }
    for (const cluster of dirty) this.split(cluster);
    this.wake(removedAt, 1);
    this.enforceBudget();
  }

  split(cluster) {
    if (!this.clusters.has(cluster)) return;
    if (!cluster.chunks.size) return this.removeCluster(cluster);
    const groups = this.components(cluster.chunks);
    if (groups.length < 2) return;
    const body = cluster.body;
    const angvel = body.angvel();
    const parts = groups.map((g) => {
      const centre = new Vector3(), p = new Vector3();
      for (const c of g) centre.add(this.pose(c, p));
      centre.divideScalar(g.length);
      return [g, new Vector3().copy(body.velocityAtPoint(centre))];
    });
    // Capture world poses before the old body disappears.
    for (const c of cluster.chunks) {
      const p = new Vector3(), q = new Quaternion();
      this.pose(c, p, q);
      this.dropCollider(c);
      c.pos.copy(p); c.quat.copy(q);
    }
    for (const c of cluster.chunks) c.cluster = null;
    this.removeCluster(cluster);
    for (const [g, v] of parts) this.spawnCluster(g, v, angvel);
  }

  removeCluster(cluster) {
    for (const c of cluster.chunks) if (c.cluster === cluster) {
      this.dropCollider(c);
      c.removed = true;
      this.chunks.delete(c);
    }
    this.world.removeRigidBody(cluster.body);
    this.clusters.delete(cluster);
  }

  enforceBudget() {
    let excess = this.clusters.size - MAX_BODIES;
    if (excess <= 0) return;
    for (const cluster of this.clusters) { // insertion order: oldest first
      if (excess <= 0) break;
      if (cluster.chunks.size === 1) { this.removeCluster(cluster); excess--; }
    }
  }

  /** Call after each world.step(): impact breakage and out-of-world cleanup. */
  update(dt) {
    const dirty = new Set();
    for (const cluster of [...this.clusters]) {
      const body = cluster.body;
      if (body.translation().y < -20) { this.removeCluster(cluster); continue; }
      if (body.isSleeping()) { cluster.velocity.set(0, 0, 0); continue; }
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
      for (const cluster of dirty) this.split(cluster);
      this.enforceBudget();
    }
  }
}

