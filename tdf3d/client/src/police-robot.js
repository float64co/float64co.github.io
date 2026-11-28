// The police robot: white plating over dark struts with blue armour, a narrow
// upright head with one large eye, and a cage of bars across the chest. Parts
// are the size and joints of a person's, so it walks, shoots, falls over and
// leans out of cars just as an officer does.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { TORSO, ARM, FOREARM, THIGH, LEG } from './people.js';

export const EVERY = 5; // one police officer in this many is a robot
export const EYE = { y: 0.115, z: 0.092 }; // on the head, from its middle

const WHITE = 0xdfe3e8;
const BLUE = 0x2b4c80;
const DARK = 0x1c2027;
const STEEL = 0x7b828c;

function painted(geometry, colour) {
  const part = geometry.index ? geometry.toNonIndexed() : geometry;
  const { r, g, b } = new THREE.Color(colour);
  const colours = new Float32Array(part.attributes.position.count * 3);
  for (let n = 0; n < colours.length; n += 3) colours.set([r, g, b], n);
  part.setAttribute('color', new THREE.BufferAttribute(colours, 3));
  return part;
}
const box = (w, h, d, colour, x = 0, y = 0, z = 0) => painted(new THREE.BoxGeometry(w, h, d).translate(x, y, z), colour);
// A joint, lying across the body.
const pin = (r, width, colour, x, y, z = 0) => painted(
  new THREE.CylinderGeometry(r, r, width, 10).rotateZ(Math.PI / 2).translate(x, y, z), colour);
// A round bar through the given points.
const tube = (points, r, colour) => painted(new THREE.TubeGeometry(
  new THREE.CatmullRomCurve3(points.map(([x, y, z]) => new THREE.Vector3(x, y, z)), false, 'catmullrom', 0.15),
  16, r, 6), colour);

function head() {
  return mergeGeometries([
    box(0.112, 0.3, 0.12, WHITE, 0, 0.045, 0.012),          // the long, narrow face
    box(0.15, 0.085, 0.17, BLUE, 0, 0.18, -0.012),          // hood over the eye
    box(0.1, 0.035, 0.14, BLUE, 0, 0.235, -0.025),
    ...[-1, 1].map((s) => box(0.022, 0.24, 0.1, BLUE, s * 0.067, 0.07, -0.03)), // cheek plates
    box(0.08, 0.1, 0.012, DARK, 0, 0.115, 0.07),            // socket
    box(0.096, 0.045, 0.014, STEEL, 0, 0.025, 0.074),       // sensor strip
    box(0.07, 0.07, 0.014, STEEL, 0, -0.055, 0.074),        // lower lens housing
    box(0.05, 0.03, 0.016, DARK, 0, -0.1, 0.074),
    ...[-1, 1].map((s) => box(0.022, 0.15, 0.022, STEEL, s * 0.028, -0.17, -0.005)), // neck pistons
    box(0.045, 0.12, 0.045, DARK, 0, -0.17, -0.02),
    box(0.008, 0.2, 0.008, STEEL, 0.075, 0.26, -0.02),      // aerial
    box(0.018, 0.1, 0.03, WHITE, 0.077, 0.12, -0.02),
  ]);
}

// The lit parts of the head: the eye, and three small red sensors.
function lights() {
  const disc = (r, colour, x, y, z) => painted(
    new THREE.CylinderGeometry(r, r, 0.012, 14).rotateX(Math.PI / 2).translate(x, y, z), colour);
  return mergeGeometries([
    disc(0.034, 0xfff3c4, 0, EYE.y, EYE.z - 0.012),
    ...[-0.026, 0.026].map((x) => disc(0.011, 0xff2a2a, x, 0.025, 0.084)),
    disc(0.012, 0xff2a2a, 0, -0.055, 0.084),
  ]);
}

function torso() {
  const { w, h, d } = TORSO;
  const front = d / 2 + 0.035;
  // The cage: two uprights curving up and over the shoulders, and cross bars.
  const upright = (s) => tube([
    [s * 0.075, -h * 0.28, front - 0.035], [s * 0.095, -0.02, front], [s * 0.11, h * 0.34, front],
    [s * 0.14, h * 0.5, 0.06], [s * 0.15, h * 0.46, -0.1],
  ], 0.022, BLUE);
  return mergeGeometries([
    box(w * 0.55, h * 0.52, d * 0.6, DARK, 0, h * 0.2, -0.01),     // chest core
    box(w * 0.36, h * 0.26, d * 0.45, WHITE, 0, h * 0.17, d * 0.26), // breast plate
    box(w * 0.62, h * 0.22, d * 0.35, WHITE, 0, h * 0.26, -d * 0.27), // back plate
    ...[-1, 1].map((s) => box(w * 0.17, h * 0.2, d * 0.55, WHITE, s * w * 0.28, h * 0.27, 0)),
    box(0.07, h * 0.5, 0.07, STEEL, 0, -h * 0.16, -0.03),          // spine
    ...[-0.04, -0.1, -0.16].map((y) => box(0.13, 0.022, 0.1, DARK, 0, y, -0.03)),
    box(w * 0.6, h * 0.17, d * 0.66, WHITE, 0, -h * 0.39, 0),      // hips
    box(w * 0.22, h * 0.13, d * 0.7, BLUE, 0, -h * 0.4, 0.004),
    upright(-1), upright(1),
    ...[h * 0.3, h * 0.07].map((y) => pin(0.019, 0.27, BLUE, 0, y, front + 0.004)),
    pin(0.017, 0.17, BLUE, 0, -h * 0.28, front - 0.035),
    pin(0.036, ARM.x * 2 - 0.02, DARK, 0, ARM.y - TORSO.y),       // shoulder axle
  ]);
}

// Limbs hang from their joint at the origin.
const upperArm = () => mergeGeometries([
  pin(0.062, 0.12, STEEL, 0, -0.01),
  box(0.11, 0.09, 0.13, BLUE, 0, 0.005, 0),                      // shoulder pad
  box(0.055, ARM.h * 0.9, 0.055, DARK, 0, -ARM.h * 0.5, 0),
  box(0.085, ARM.h * 0.52, 0.08, WHITE, 0, -ARM.h * 0.55, 0),
]);
const forearm = () => mergeGeometries([
  pin(0.04, 0.095, STEEL, 0, 0),
  box(0.08, FOREARM.h * 0.62, 0.085, BLUE, 0, -FOREARM.h * 0.42, 0),
  box(0.04, FOREARM.h, 0.04, DARK, 0, -FOREARM.h * 0.5, 0),
  box(0.07, 0.05, 0.06, WHITE, 0, -FOREARM.h - 0.015, 0),        // hand
  ...[-0.022, 0, 0.022].map((x) => box(0.016, 0.05, 0.022, STEEL, x, -FOREARM.h - 0.06, 0.012)),
]);
const thigh = () => mergeGeometries([
  pin(0.058, 0.13, STEEL, 0, 0),
  box(0.06, THIGH, 0.06, DARK, 0, -THIGH / 2, 0),
  box(LEG.w * 0.68, THIGH * 0.66, 0.12, WHITE, 0, -THIGH * 0.46, 0.008),
]);
const shin = () => mergeGeometries([
  pin(0.045, 0.12, STEEL, 0, 0),
  box(0.07, 0.07, 0.03, BLUE, 0, -0.02, 0.05),                   // knee cap
  box(0.045, THIGH, 0.045, DARK, 0, -THIGH / 2, -0.01),
  box(0.095, THIGH * 0.6, 0.1, BLUE, 0, -THIGH * 0.52, 0.004),
  box(0.11, 0.055, 0.2, WHITE, 0, -THIGH + 0.005, 0.035),        // foot
]);

let shared = null;
const shapes = () => (shared ??= {
  head: head(), lights: lights(), torso: torso(), arm: upperArm(), forearm: forearm(), thigh: thigh(), shin: shin(),
  plating: new THREE.MeshLambertMaterial({ vertexColors: true }),
  lamp: new THREE.MeshBasicMaterial({ vertexColors: true }), // shines whatever the light
});

const part = (name) => new THREE.Mesh(shapes()[name], shapes().plating);

export function robotHead() {
  const mesh = part('head');
  const lit = new THREE.Mesh(shapes().lights, shapes().lamp);
  lit.name = 'eye';
  mesh.add(lit);
  return mesh;
}
export const robotTorso = () => part('torso');

// The meshes of a standing figure, named as an officer's are.
export const robotFigure = () => ({
  torso: robotTorso(),
  head: robotHead(),
  thighs: [part('thigh'), part('thigh')],
  shins: [part('shin'), part('shin')],
  arms: [part('arm'), part('arm')],
  forearms: [part('forearm'), part('forearm')],
});
