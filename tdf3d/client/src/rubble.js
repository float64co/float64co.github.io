// Buildings you can break, within a radius of the player (var_destructible). Those
// near enough are swapped for boxes that can be shot and blown apart (see
// destruction.js); an untouched one is swapped back when you move away. Whatever
// has been damaged stays as it is.
import * as THREE from 'three';
import { Destruction } from './destruction.js';
import { voxelize } from './voxels.js';

const CAPACITY = 24000;   // boxes that can be drawn at once, with the fragments
const MOST_PER = 700;     // boxes in one building
const SPARE = 3000;       // kept free for fragments
const EVERY = 3;          // steps between looking at what to swap
const PER_LOOK = 2;       // buildings swapped each time
const LEAVE = 40;         // metres past the radius before it is swapped back
// Debris hurts and knocks people over once it is going faster than this (m/s).
export const DANGEROUS = 3.5;
const REACH = 0.3;        // metres from a person that counts as a hit
const MOST_HURT = 120;

const dim = (colour, rest) => new THREE.Color(colour).multiplyScalar(0.55 + 0.45 * rest);

// buildings: the world's { near(x, z, r), describe(b), hide(b), show(b) }.
export function createRubble(scene, physics, buildings, material) {
  const destruction = new Destruction(physics);
  const geometry = new THREE.BoxGeometry(1, 1, 1);
  // Which way the wall each box was cut from runs, for the windows (see windows.js).
  const yaws = new THREE.InstancedBufferAttribute(new Float32Array(CAPACITY), 1);
  geometry.setAttribute('wallYaw', yaws);
  // Where each was made, which its windows are drawn from, so that they go with it.
  const rests = new THREE.InstancedBufferAttribute(new Float32Array(CAPACITY * 3), 3);
  geometry.setAttribute('restCentre', rests);
  const mesh = new THREE.InstancedMesh(geometry, material, CAPACITY);
  mesh.frustumCulled = false;
  mesh.count = 0;
  mesh.visible = false;
  scene.add(mesh);

  const slots = new Map(); // chunk -> its place in the mesh
  const free = [];
  let used = 0;
  const matrix = new THREE.Matrix4();
  const flat = new THREE.Matrix4().makeScale(0, 0, 0);
  const position = new THREE.Vector3();
  const rotation = new THREE.Quaternion();
  const scale = new THREE.Vector3();

  function place(chunk, n) {
    destruction.pose(chunk, position, rotation);
    mesh.setMatrixAt(n, matrix.compose(position, rotation, scale.set(chunk.half.x * 2, chunk.half.y * 2, chunk.half.z * 2)));
  }
  // Darker as it is worn down.
  const paint = (chunk) => {
    mesh.setColorAt(slots.get(chunk), dim(chunk.tint ?? 0x888888, chunk.hp / chunk.maxHp));
    mesh.instanceColor.needsUpdate = true;
  };
  destruction.onAdd = (chunk) => {
    const n = free.pop() ?? used++;
    slots.set(chunk, n);
    place(chunk, n);
    paint(chunk);
    yaws.setX(n, chunk.yaw);
    yaws.needsUpdate = true;
    rests.setXYZ(n, chunk.pos.x, chunk.pos.y, chunk.pos.z);
    rests.needsUpdate = true;
    mesh.count = used;
    mesh.instanceMatrix.needsUpdate = true;
  };
  destruction.onRemove = (chunk) => {
    const n = slots.get(chunk);
    if (n === undefined) return;
    mesh.setMatrixAt(n, flat);
    mesh.instanceMatrix.needsUpdate = true;
    slots.delete(chunk);
    free.push(n);
  };
  destruction.onDamage = (chunk) => {
    if (slots.has(chunk)) paint(chunk);
  };
  const state = { on: false, radius: 200 };
  const made = new Map(); // source building -> the destruction's building
  let looks = 0;
  let fast = []; // debris going fast enough to hurt: { cluster, v, speed, mass, at }

  // Returns false if there is no room for it.
  function convert(source) {
    const look = buildings.describe(source);
    const specs = voxelize(look, MOST_PER);
    if (destruction.chunks.size + specs.length > CAPACITY - SPARE) return false;
    const colour = look.colour ?? 0x9a9a96;
    const building = destruction.addBuilding(source, specs, colour, look.roofColour ?? colour);
    made.set(source, building);
    buildings.hide(source);
    return true;
  }

  function revert(source) {
    const building = made.get(source);
    destruction.removeBuilding(building);
    made.delete(source);
    buildings.show(source);
  }

  function reset() {
    destruction.clear();
    for (const source of made.keys()) buildings.show(source);
    made.clear();
    fast = [];
    slots.clear();
    free.length = 0;
    used = 0;
    mesh.count = 0;
  }

  return {
    destruction,
    mesh,
    get on() { return state.on; },
    set on(value) {
      if (value === state.on) return;
      state.on = value;
      mesh.visible = value;
      if (!value) reset();
    },
    // Where a chunk is drawn, for tests.
    slotOf: (chunk) => slots.get(chunk),
    restOf: (chunk) => new THREE.Vector3().fromBufferAttribute(rests, slots.get(chunk)),
    get radius() { return state.radius; },
    set radius(metres) { state.radius = metres; },
    // How many of the world's buildings are in pieces, and how many pieces.
    get stats() { return { buildings: made.size, chunks: destruction.chunks.size, bodies: destruction.clusters.size }; },
    // The chunk a collider belongs to, if any.
    chunkOf: (collider) => (state.on ? destruction.chunkOf(collider) : undefined),
    // Swap buildings in and out around `focus` ({ x, z }). Call once per step,
    // before physics.step().
    update(focus) {
      if (!state.on || looks++ % EVERY) return;
      // The nearest first, while there is room.
      const full = destruction.chunks.size > CAPACITY - SPARE - MOST_PER;
      if (!full) {
        const near = buildings.near(focus.x, focus.z, state.radius)
          .filter((b) => !made.has(b))
          .sort((a, b) => Math.hypot(a.x - focus.x, a.z - focus.z) - Math.hypot(b.x - focus.x, b.z - focus.z));
        for (const source of near.slice(0, PER_LOOK)) if (!convert(source)) break;
      }
      // Whole ones that are well out of range go back, so that there is room.
      for (const [source, building] of made) {
        if (building.damaged || Math.hypot(source.x - focus.x, source.z - focus.z) <= state.radius + LEAVE) continue;
        revert(source);
        break;
      }
    },
    // After physics.step().
    step(dt) {
      if (!state.on) return;
      destruction.update(dt);
      fast = [];
      for (const cluster of destruction.clusters) {
        const { body } = cluster;
        if (body.isSleeping()) continue;
        const v = body.linvel();
        const speed = Math.hypot(v.x, v.y, v.z);
        if (speed > DANGEROUS) fast.push({ cluster, v, speed, mass: body.mass(), at: body.translation(), blame: cluster.blame });
      }
    },
    // Debris that is going fast enough to hurt, as far as it is known.
    get dangerous() { return fast.length; },
    // Who is being hit by it. targets: [{ x, z, feet, height }]. Returns
    // [{ target, amount, vx, vz }]: how much it hurts them and which way they are
    // thrown. Only the most that hits any one of them counts.
    hits(targets) {
      const found = [];
      const point = new THREE.Vector3();
      for (const target of targets) {
        let best = null;
        for (const piece of fast) {
          const { at, cluster } = piece;
          if (Math.hypot(target.x - at.x, target.z - at.z) > cluster.radius + REACH
            || target.feet > at.y + cluster.radius || target.feet + target.height < at.y - cluster.radius) continue;
          const struck = [...cluster.chunks].some((chunk) => [0.2, 0.9, 1.6].some((up) => {
            point.set(target.x, target.feet + up, target.z);
            return destruction.distance(chunk, point) < REACH;
          }));
          if (!struck) continue;
          const amount = Math.min(MOST_HURT, (piece.speed - DANGEROUS + 0.5) * (6 + piece.mass / 120));
          if (best && best.amount >= amount) continue;
          // Along its way, and a little out from its middle, so that something
          // falling straight down still throws them.
          const away = Math.hypot(target.x - at.x, target.z - at.z) || 1;
          best = {
            target, amount, blame: piece.blame,
            vx: piece.v.x * 0.5 + ((target.x - at.x) / away) * 3,
            vz: piece.v.z * 0.5 + ((target.z - at.z) / away) * 3,
          };
        }
        if (best) found.push(best);
      }
      return found;
    },
    // Once a frame: where everything that moves now is.
    draw() {
      if (!state.on) return;
      let moved = false;
      for (const cluster of destruction.clusters) {
        if (cluster.body.isSleeping() && !cluster.drawn) continue;
        cluster.drawn = !cluster.body.isSleeping();
        for (const chunk of cluster.chunks) {
          const n = slots.get(chunk);
          if (n === undefined) continue;
          place(chunk, n);
          moved = true;
        }
      }
      if (moved) mesh.instanceMatrix.needsUpdate = true;
    },
  };
}
