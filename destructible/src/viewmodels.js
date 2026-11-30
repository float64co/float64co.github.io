// First-person hands and weapons, drawn in their own scene so they never clip into walls.
import {
  Scene, PerspectiveCamera, Group, Mesh, BoxGeometry, CylinderGeometry,
  MeshStandardMaterial, HemisphereLight, DirectionalLight,
} from 'three';
import { createC4Mesh } from './weapons.js';

const mat = (color, roughness = 0.6, metalness = 0.3) => new MeshStandardMaterial({ color, roughness, metalness });
const skin = mat(0xc58c6a, 0.9, 0), sleeve = mat(0x2f3b45, 0.9, 0);
const dark = mat(0x23262a), olive = mat(0x4b5634), wood = mat(0x7a5230), red = mat(0xc03028);

function box(group, material, sx, sy, sz, x, y, z) {
  const m = new Mesh(new BoxGeometry(sx, sy, sz), material);
  m.position.set(x, y, z);
  group.add(m);
  return m;
}

function tube(group, material, radius, length, x, y, z) {
  const m = new Mesh(new CylinderGeometry(radius, radius, length, 14), material);
  m.rotation.x = Math.PI / 2;
  m.position.set(x, y, z);
  group.add(m);
  return m;
}

function hand(group, x, y, z) {
  box(group, skin, 0.08, 0.08, 0.1, x, y, z);
  box(group, sleeve, 0.1, 0.1, 0.4, x, y - 0.05, z + 0.24).rotation.x = 0.22;
}

function rocketLauncher() {
  const g = new Group();
  tube(g, olive, 0.075, 0.9, 0, 0.03, -0.1);
  tube(g, dark, 0.095, 0.1, 0, 0.03, -0.55);
  tube(g, dark, 0.09, 0.12, 0, 0.03, 0.33);
  box(g, dark, 0.03, 0.07, 0.1, -0.07, 0.12, -0.15);
  box(g, dark, 0.045, 0.13, 0.06, 0, -0.1, 0.05);
  box(g, dark, 0.045, 0.11, 0.06, 0, -0.09, -0.25);
  hand(g, 0.01, -0.12, 0.05);
  hand(g, -0.03, -0.11, -0.25);
  return g;
}

function shotgun() {
  const g = new Group();
  tube(g, dark, 0.028, 0.65, 0, 0.04, -0.3);
  tube(g, dark, 0.022, 0.55, 0, -0.01, -0.25);
  box(g, wood, 0.07, 0.065, 0.2, 0, -0.01, -0.32);
  box(g, dark, 0.07, 0.11, 0.25, 0, 0.01, 0.08);
  box(g, wood, 0.06, 0.09, 0.25, 0, -0.04, 0.3).rotation.x = 0.2;
  box(g, red, 0.072, 0.025, 0.06, 0, 0.02, 0.07);
  hand(g, 0.01, -0.08, 0.14);
  hand(g, -0.03, -0.07, -0.32);
  return g;
}

function charges() {
  const g = new Group();
  const brick = createC4Mesh();
  brick.rotation.set(-1.1, 0.2, 0);
  brick.position.set(0.02, 0.02, -0.1);
  g.add(brick);
  hand(g, 0.03, -0.05, -0.04);
  // Detonator in the off hand.
  box(g, dark, 0.07, 0.15, 0.05, -0.36, -0.02, -0.08);
  box(g, red, 0.035, 0.025, 0.035, -0.36, 0.067, -0.08);
  box(g, dark, 0.008, 0.09, 0.008, -0.38, 0.1, -0.08);
  hand(g, -0.36, -0.07, -0.05);
  return g;
}

export class Viewmodel {
  constructor() {
    this.scene = new Scene();
    this.camera = new PerspectiveCamera(60, 1, 0.01, 10);
    this.scene.add(new HemisphereLight(0xffffff, 0x445566, 1.8));
    const sun = new DirectionalLight(0xffffff, 1.5);
    sun.position.set(1, 2, 1);
    this.scene.add(sun);
    this.root = new Group();
    this.models = [rocketLauncher(), shotgun(), charges()];
    for (const m of this.models) this.root.add(m);
    this.scene.add(this.root);
    this.recoil = 0;
    this.raise = 0;
    this.bob = 0;
  }

  select(i) {
    this.models.forEach((m, k) => { m.visible = k === i; });
    this.raise = 1;
  }

  kick() { this.recoil = 1; }

  update(dt, moving, reloading) {
    this.recoil *= Math.exp(-9 * dt);
    this.raise *= Math.exp(-10 * dt);
    this.bob += dt * (moving ? 10 : 1.5);
    const sway = moving ? 0.012 : 0.003;
    const dip = reloading ? 0.16 : 0;
    this.root.position.set(
      0.22 + Math.cos(this.bob * 0.5) * sway,
      -0.2 + Math.sin(this.bob) * sway - this.raise * 0.35 - dip,
      -0.52 + this.recoil * 0.12);
    this.root.rotation.set(this.recoil * 0.22 - dip * 2, 0.04, 0);
  }

  resize(aspect) {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }
}
