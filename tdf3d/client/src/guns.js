// Simple models. The barrel points along +z with the grip hanging down.
import * as THREE from 'three';
import { material, part } from './parts.js';
import { createC4Mesh } from './ordnance.js';

export function createGun(name) {
  const gun = new THREE.Group();
  const black = material(0x1b1b1b);
  const grey = material(0x4a4a4a);
  const box = (w, h, d, mat, y, z) => part(gun, new THREE.BoxGeometry(w, h, d), mat, 0, y, z);
  const tube = (r, length, mat, y, z) => part(gun, new THREE.CylinderGeometry(r, r, length, 12).rotateX(Math.PI / 2), mat, 0, y, z);
  if (name === 'Glock 17') {
    box(0.04, 0.05, 0.2, black, 0.03, 0.04);              // slide
    box(0.035, 0.11, 0.05, grey, -0.04, -0.02).rotation.x = 0.25; // grip
    gun.userData.muzzle = new THREE.Vector3(0, 0.03, 0.15); // end of the barrel
  } else if (name === 'BRN-180') {
    gun.userData.muzzle = new THREE.Vector3(0, 0.025, 0.575);
    box(0.05, 0.08, 0.28, black, 0.02, 0.05);             // receiver
    box(0.045, 0.055, 0.25, grey, 0.025, 0.31);           // handguard
    box(0.02, 0.02, 0.14, black, 0.025, 0.5);             // barrel
    box(0.035, 0.14, 0.06, grey, -0.08, 0.1).rotation.x = -0.2;   // magazine
    box(0.035, 0.1, 0.045, black, -0.06, -0.06).rotation.x = 0.3; // grip
    box(0.04, 0.07, 0.2, black, -0.01, -0.2);             // stock
    box(0.02, 0.03, 0.1, black, 0.08, 0.05);              // sight
  } else if (name === 'Shotgun') {
    const wood = material(0x7a5230);
    gun.userData.muzzle = new THREE.Vector3(0, 0.04, 0.625);
    tube(0.028, 0.65, black, 0.04, 0.3);                  // barrel
    tube(0.022, 0.55, black, -0.01, 0.25);                // magazine tube
    box(0.07, 0.065, 0.2, wood, -0.01, 0.32);             // pump
    box(0.07, 0.11, 0.25, black, 0.01, -0.06);            // receiver
    box(0.06, 0.09, 0.25, wood, -0.04, -0.28).rotation.x = 0.2; // stock
    box(0.072, 0.025, 0.06, material(0xc03028), 0.02, -0.05);
  } else if (name === 'Rocket launcher') {
    const olive = material(0x4b5634);
    gun.userData.muzzle = new THREE.Vector3(0, 0.05, 0.62);
    tube(0.075, 0.9, olive, 0.05, 0.1);
    tube(0.095, 0.1, black, 0.05, 0.55);
    tube(0.09, 0.12, black, 0.05, -0.33);
    box(0.03, 0.07, 0.1, black, 0.14, 0.15);              // sight
    box(0.045, 0.13, 0.06, black, -0.08, -0.02);          // grips
    box(0.045, 0.11, 0.06, black, -0.07, 0.25);
  } else if (name === 'C4') {
    gun.userData.muzzle = new THREE.Vector3(0, 0, 0.12);
    const brick = createC4Mesh();
    brick.rotation.x = -1.1;
    gun.add(brick);
  }
  return gun;
}
