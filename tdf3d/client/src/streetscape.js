// The London details, built once for each chunk of the city so that whole areas
// can be skipped when out of view. All visual: colliders are in world.js.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { PITCH, ROAD } from './city.js';

const LOW = 22;         // metres: lower buildings have pitched roofs
const SLATE = 0x4a4f57;
const POT = 0xa8553a;
const YELLOW = 0xe8c21c;
const EDGE = (PITCH - ROAD) / 2; // from a block's middle to its kerb
export const RED = 0xcc1020;

const shared = {};
function make(name, build) {
  shared[name] ??= build();
  return shared[name];
}

// A ridge along x over a unit square, one unit high.
function ridge() {
  const g = new THREE.CylinderGeometry(1, 1, 1, 3, 1).rotateZ(Math.PI / 2).rotateX(-Math.PI / 2);
  g.computeBoundingBox();
  const { min, max } = g.boundingBox;
  return g.translate(0, -min.y, -(min.z + max.z) / 2).scale(1, 1 / (max.y - min.y), 1 / (max.z - min.z));
}

function painted(geometry, colour) {
  const part = geometry.toNonIndexed();
  const { r, g, b } = new THREE.Color(colour);
  const colours = new Float32Array(part.attributes.position.count * 3);
  for (let n = 0; n < colours.length; n += 3) colours.set([r, g, b], n);
  part.setAttribute('color', new THREE.BufferAttribute(colours, 3));
  return part;
}
const box = (w, h, d, colour, y) => painted(new THREE.BoxGeometry(w, h, d).translate(0, y, 0), colour);

// Modelled from the ground.
export const furnitureShapes = () => ({
  phone: mergeGeometries([
    box(0.9, 2.2, 0.9, RED, 1.1), box(0.96, 0.18, 0.96, RED, 2.29), box(0.7, 0.14, 0.7, RED, 2.45),
    box(0.92, 1.5, 0.62, 0x2b3440, 1.15), box(0.62, 1.5, 0.92, 0x2b3440, 1.15), // windows
    box(0.93, 0.05, 0.93, RED, 0.9), box(0.93, 0.05, 0.93, RED, 1.35), box(0.93, 0.05, 0.93, RED, 1.75),
  ]),
  post: mergeGeometries([
    painted(new THREE.CylinderGeometry(0.27, 0.27, 1.3, 14).translate(0, 0.65, 0), RED),
    painted(new THREE.CylinderGeometry(0.12, 0.31, 0.2, 14).translate(0, 1.4, 0), RED),
    painted(new THREE.CylinderGeometry(0.29, 0.29, 0.16, 14).translate(0, 0.08, 0), 0x151515),
    box(0.3, 0.05, 0.56, 0x101010, 1.1),
  ]),
});

// The faces and spire that make a tall square block into a clock tower.
export function clockTower({ x, z, w, d, h }) {
  const group = new THREE.Group();
  group.position.set(x, 0, z);
  const lit = (colour) => new THREE.MeshBasicMaterial({ color: colour });
  const face = lit(0xf3ecd2);
  const hands = lit(0x101418);
  const gold = new THREE.MeshLambertMaterial({ color: 0xc9a23f });
  const stone = new THREE.MeshLambertMaterial({ color: 0xc9ac72 });
  const add = (geometry, material, px, py, pz, turn = 0) => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(px, py, pz);
    mesh.rotation.y = turn;
    group.add(mesh);
    return mesh;
  };
  add(new THREE.BoxGeometry(w + 1.2, 11, d + 1.2), stone, 0, h - 5.5, 0);
  for (let k = 0; k < 4; k++) {
    const turn = (k * Math.PI) / 2;
    const out = (w + 1.2) / 2 + 0.05;
    const at = (r, y) => [Math.sin(turn) * (out + r), y, Math.cos(turn) * (out + r)];
    add(new THREE.CircleGeometry(4.2, 32), gold, ...at(0, h - 5.5), turn);
    add(new THREE.CircleGeometry(3.6, 32), face, ...at(0.03, h - 5.5), turn);
    // Ten past ten.
    for (const [length, angle] of [[2.2, 1.05], [3, -1.05]]) {
      const hand = add(new THREE.BoxGeometry(0.22, length, 0.05).translate(0, length / 2, 0), hands,
        ...at(0.08, h - 5.5), turn);
      hand.rotateZ(angle);
    }
  }
  add(new THREE.ConeGeometry((w + 1.2) * 0.72, 9, 4).rotateY(Math.PI / 4), new THREE.MeshLambertMaterial({ color: SLATE }), 0, h + 4.5, 0);
  add(new THREE.ConeGeometry(1.4, 12, 8), gold, 0, h + 14, 0);
  return group;
}

export function createStreetscape(scene, blocks) {
  const matrix = new THREE.Matrix4();
  const colour = new THREE.Color();
  function instances(geometry, material, places) {
    if (!places.length) return null;
    const mesh = new THREE.InstancedMesh(geometry, material, places.length);
    places.forEach(([sx, sy, sz, x, y, z, turn = 0, tint], n) => {
      matrix.makeRotationY(turn).scale(new THREE.Vector3(sx, sy, sz)).setPosition(x, y, z);
      mesh.setMatrixAt(n, matrix);
      if (tint !== undefined) mesh.setColorAt(n, colour.set(tint));
    });
    mesh.computeBoundingSphere();
    scene.add(mesh);
    return mesh;
  }

  // Pitched slate roofs and their chimneys.
  const low = blocks.flatMap((b) => b.buildings.filter((o) => !o.site && o.h <= LOW));
  const roofs = low.map((b) => {
    const lengthways = b.w >= b.d;
    return [lengthways ? b.w : b.d, Math.min(b.w, b.d) * 0.28, lengthways ? b.d : b.w,
      b.x, b.h, b.z, lengthways ? 0 : Math.PI / 2];
  });
  instances(make('ridge', ridge), make('slate', () => new THREE.MeshLambertMaterial({ color: SLATE, flatShading: true })), roofs);
  const stacks = low.flatMap((b) => {
    const rise = Math.min(b.w, b.d) * 0.28;
    return [-0.3, 0.3].map((k) => [1.4, rise + 1.2, 0.8,
      b.x + (b.w >= b.d ? k * b.w : 0), b.h + (rise + 1.2) / 2, b.z + (b.w >= b.d ? 0 : k * b.d),
      b.w >= b.d ? Math.PI / 2 : 0]);
  });
  instances(make('cube', () => new THREE.BoxGeometry(1, 1, 1)), make('pot', () => new THREE.MeshLambertMaterial({ color: POT })), stacks);

  // Double yellow lines along every kerb.
  const lines = blocks.flatMap((b) => [0.2, 0.45].flatMap((out) => {
    const at = EDGE + out;
    const length = 2 * EDGE - 3;
    return [[length, 1, 0.12, b.x, 0.01, b.z + at], [length, 1, 0.12, b.x, 0.01, b.z - at],
      [0.12, 1, length, b.x + at, 0.01, b.z], [0.12, 1, length, b.x - at, 0.01, b.z]];
  }));
  instances(make('flat', () => new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2)),
    make('paint', () => new THREE.MeshLambertMaterial({ color: YELLOW })), lines);

  const shapes = make('furniture', furnitureShapes);
  const painted3 = make('enamel', () => new THREE.MeshLambertMaterial({ vertexColors: true }));
  for (const kind of ['phone', 'post']) {
    instances(shapes[kind], painted3, blocks.flatMap((b) => (b.street ?? [])
      .filter((o) => o.kind === kind).map((o) => [1, 1, 1, o.x, 0.1, o.z])));
  }

  for (const b of blocks) if (b.site === 'clock') scene.add(clockTower(b.buildings[0]));
}
