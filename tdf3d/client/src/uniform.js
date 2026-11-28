// A British police officer's dress: a custodian helmet, and a fluorescent
// jacket with reflective bands.
import * as THREE from 'three';
import { material, part } from './parts.js';
import { HEAD_SIZE } from './head.js';

export const HI_VIS = 0xd4f21a;
export const TROUSERS = 0x14161c;
const REFLECTIVE = 0xc9ced4;
const HELMET = 0x10162e;
const SILVER = 0xe4e7ea;

const shared = {};
const once = (name, build) => (shared[name] ??= build());

// The tall domed helmet, sitting on a head centred at the origin.
export function custodianHelmet() {
  const group = new THREE.Group();
  group.name = 'helmet';
  const dome = once('dome', () => new THREE.LatheGeometry(
    [[0.152, 0], [0.145, 0.05], [0.135, 0.11], [0.112, 0.17], [0.075, 0.212], [0.03, 0.232], [0.001, 0.236]]
      .map(([x, y]) => new THREE.Vector2(x, y)), 16));
  const felt = once('felt', () => material(HELMET));
  const silver = once('silver', () => material(SILVER));
  const base = HEAD_SIZE.h - 0.075;
  part(group, dome, felt, 0, base, -0.004);
  part(group, once('brim', () => new THREE.CylinderGeometry(0.165, 0.172, 0.018, 18)), felt, 0, base, -0.004);
  part(group, once('band', () => new THREE.CylinderGeometry(0.153, 0.153, 0.025, 16, 1, true)), felt, 0, base + 0.025, -0.004);
  // The plate on the front, and the boss on top.
  part(group, once('badge', () => new THREE.CylinderGeometry(0.036, 0.036, 0.012, 8).rotateX(Math.PI / 2)), silver, 0, base + 0.085, 0.139);
  part(group, once('boss', () => new THREE.SphereGeometry(0.022, 8, 6)), silver, 0, base + 0.24, -0.004);
  return group;
}

// Reflective bands round a jacket `w` wide, `h` tall and `d` deep, centred.
export function jacketBands(torso, { w, h, d }) {
  const reflective = once('reflective', () => material(REFLECTIVE));
  const dark = once('dark', () => material(HELMET));
  for (const y of [-h * 0.18, -h * 0.34])
    part(torso, new THREE.BoxGeometry(w + 0.012, h * 0.085, d + 0.012), reflective, 0, y, 0);
  // Over the shoulders, down the front and back.
  for (const x of [-w * 0.28, w * 0.28])
    part(torso, new THREE.BoxGeometry(w * 0.13, h * 0.66, d + 0.01), reflective, x, h * 0.17, 0);
  part(torso, new THREE.BoxGeometry(0.025, h * 0.98, 0.006), dark, 0, 0, d / 2 + 0.008); // the zip
}

// A band round a sleeve hanging from its joint, `length` long and `w` across.
export function cuffBand(limb, w, length) {
  part(limb, new THREE.BoxGeometry(w + 0.012, length * 0.16, w + 0.012),
    once('reflective', () => material(REFLECTIVE)), 0, -length * 0.72, 0);
}
