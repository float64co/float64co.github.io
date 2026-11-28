// Things that make the place look like London, shared by those that draw them.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { crumple } from './carbody.js';

export const isBus = (car) => car.half > 3;

// What an ordinary car of this shade is painted. Some are black cabs.
export function carColours(shade) {
  if (shade < 0.12) return { body: 0x0e0f12, cabin: 0x16181d };
  return {
    body: new THREE.Color().setHSL(shade, 0.55, 0.5).getHex(),
    cabin: new THREE.Color().setHSL(shade, 0.45, 0.35).getHex(),
  };
}

function painted(geometry, colour) {
  const part = geometry.toNonIndexed();
  const { r, g, b } = new THREE.Color(colour);
  const colours = new Float32Array(part.attributes.position.count * 3);
  for (let n = 0; n < colours.length; n += 3) colours.set([r, g, b], n);
  part.setAttribute('color', new THREE.BufferAttribute(colours, 3));
  return part;
}
const box = (w, h, d, colour, x, y, z, ...cuts) => painted(new THREE.BoxGeometry(w, h, d, ...cuts).translate(x, y, z), colour);

// A red double-decker, modelled from the ground, facing +z: its paintwork, and
// its windows separately so that they can be lit at night.
// `divided` cuts the big panels up finely, for one that is to be crumpled.
export function busGeometries({ divided = false, wheels = true } = {}) {
  const cuts = divided ? [6, 3, 24] : [];
  const red = 0xc8102e;
  const dark = 0x141414;
  const wheel = (x, z) => painted(
    new THREE.CylinderGeometry(0.5, 0.5, 0.3, 12).rotateZ(Math.PI / 2).translate(x, 0.5, z), dark);
  const body = mergeGeometries([
    box(2.3, 1.1, 10, red, 0, 1.0, 0, ...cuts),          // below the lower windows
    box(2.3, 0.9, 10, red, 0, 2.55, 0, ...cuts),         // between the decks
    box(2.3, 0.25, 10, red, 0, 3.92, 0, ...cuts),        // above the upper windows
    box(2.2, 0.18, 9.8, 0x9c0c24, 0, 4.12, 0, ...cuts),  // roof
    box(2.32, 0.1, 10.02, 0xf2f2f2, 0, 2.2, 0, ...cuts), // the stripe
    ...[-4.9, -1.7, 1.7, 4.9].flatMap((z) => [-1.1, 1.1].map((x) => box(0.12, 2.4, 0.2, red, x, 2.6, z))), // pillars
    box(1.5, 0.34, 0.05, dark, 0, 2.65, 5.02),  // destination board
    box(0.35, 0.2, 0.05, 0xfff4d0, -0.8, 0.75, 5.02), box(0.35, 0.2, 0.05, 0xfff4d0, 0.8, 0.75, 5.02),
    box(0.3, 0.3, 0.05, 0xff2a20, -0.9, 0.9, -5.02), box(0.3, 0.3, 0.05, 0xff2a20, 0.9, 0.9, -5.02),
    // Left off one that is driven: its own turn, and fold away in flight.
    ...(wheels ? [wheel(-1.05, 3.4), wheel(1.05, 3.4), wheel(-1.05, -3.2), wheel(1.05, -3.2)] : []),
  ]);
  const glass = (y, h) => new THREE.BoxGeometry(2.22, h, 9.92, ...cuts).translate(0, y, 0);
  const windows = mergeGeometries([glass(1.82, 0.56), glass(3.4, 0.8)]);
  return { body, windows };
}

// How a bus takes damage: bigger than a car and much tougher.
export const BUS_DAMAGE = {
  half: { x: 1.15, y: 1.9, z: 5 }, height: 1.3, tough: 3,
  centre: 2.2, engine: { x: 0, y: 0, z: -4 }, // above the ground; from a driven one's middle
};

// A bus of its own, which can be crumpled and burnt.
export function createBusBody({ wheels = true } = {}) {
  const group = new THREE.Group(); // origin on the ground, like the instanced one
  const shapes = busGeometries({ divided: true, wheels });
  const paint = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  const glazing = new THREE.MeshBasicMaterial({ color: 0x26313d });
  const parts = [[shapes.body, paint], [shapes.windows, glazing]].map(([geometry, material]) => {
    group.add(new THREE.Mesh(geometry, material));
    return { geometry, rest: geometry.attributes.position.array.slice() };
  });
  let version = 0;
  return {
    group,
    update(condition, night = false) {
      // Lit inside at night while there is anything left of it.
      glazing.color.set(condition.hp <= 0 ? 0x0c0c0c : night ? 0xffe6a8 : 0x26313d);
      if (condition.version === version) return;
      version = condition.version;
      crumple(parts, condition.dents);
      if (condition.burnt) paint.color.set(0x1c1a18);
    },
    dispose() {
      group.removeFromParent();
      for (const { geometry } of parts) geometry.dispose();
    },
  };
}
