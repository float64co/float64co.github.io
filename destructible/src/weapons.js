import RAPIER from '@dimforge/rapier3d-compat';
import { Vector3, Quaternion, Mesh, BoxGeometry, CylinderGeometry, MeshStandardMaterial, MeshBasicMaterial } from 'three';

export const WEAPONS = [
  { id: 'rocket', name: 'ROCKET LAUNCHER', mag: 4, reload: 2.2, delay: 0.7 },
  { id: 'shotgun', name: 'SHOTGUN', mag: 8, reload: 1.8, delay: 0.55 },
  { id: 'c4', name: 'C4', mag: Infinity, reload: 0, delay: 0.45 },
];
const MAX_C4 = 8;

export function createC4Mesh() {
  const mesh = new Mesh(new BoxGeometry(0.32, 0.2, 0.09), new MeshStandardMaterial({ color: 0xc9bd8a }));
  const strap = new Mesh(new BoxGeometry(0.07, 0.215, 0.1), new MeshStandardMaterial({ color: 0x222222 }));
  const led = new Mesh(new BoxGeometry(0.04, 0.04, 0.02), new MeshBasicMaterial({ color: 0xff2020 }));
  led.position.set(0.09, 0.04, 0.055);
  mesh.add(strap, led);
  return mesh;
}

export class Weapons {
  constructor({ scene, world, destruction, player, camera, effects, audio, viewmodel }) {
    Object.assign(this, { scene, world, destruction, player, camera, effects, audio, viewmodel });
    this.rockets = [];
    this.charges = [];
    this.queue = []; // detonations, staggered
    this.reset();
  }

  reset() {
    for (const r of this.rockets) this.scene.remove(r.mesh);
    for (const c of this.charges) this.scene.remove(c.mesh);
    this.rockets.length = this.charges.length = this.queue.length = 0;
    this.ammo = WEAPONS.map((w) => w.mag);
    this.index = 0;
    this.cooldown = 0;
    this.reloading = 0;
    this.viewmodel.select(0);
  }

  get current() { return WEAPONS[this.index]; }

  select(i) {
    if (i === this.index || !WEAPONS[i]) return;
    this.index = i;
    this.reloading = 0;
    this.cooldown = 0.25;
    this.viewmodel.select(i);
  }

  reload() {
    const w = this.current;
    if (this.reloading > 0 || this.ammo[this.index] >= w.mag) return;
    this.reloading = w.reload;
  }

  aim() {
    const origin = this.camera.position.clone();
    const direction = new Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
    return [origin, direction];
  }

  muzzle() {
    return new Vector3(0.22, -0.18, -0.7).applyQuaternion(this.camera.quaternion).add(this.camera.position);
  }

  cast(origin, direction, length) {
    const ray = new RAPIER.Ray(origin, direction);
    const hit = this.world.castRayAndGetNormal(
      ray, length, true, undefined, undefined, this.player.collider);
    if (!hit) return null;
    return {
      point: origin.clone().addScaledVector(direction, hit.timeOfImpact),
      normal: new Vector3().copy(hit.normal),
      chunk: this.destruction.byCollider.get(hit.collider.handle),
    };
  }

  fire() {
    const i = this.index, w = WEAPONS[i];
    if (this.cooldown > 0 || this.reloading > 0) return;
    if (this.ammo[i] <= 0) return this.reload();
    if (w.id === 'c4' && this.charges.length >= MAX_C4) return;
    this.ammo[i]--;
    this.cooldown = w.delay;
    this[w.id]();
    this.viewmodel.kick();
    if (this.ammo[i] === 0) this.reload();
  }

  alt() {
    if (this.current.id === 'c4') this.detonate();
  }

  rocket() {
    const [origin, direction] = this.aim();
    // Converge from the muzzle onto whatever the crosshair is on.
    const target = this.cast(origin, direction, 200)?.point ?? origin.clone().addScaledVector(direction, 200);
    let start = this.muzzle();
    if (this.cast(origin, direction, 1.2)) start = origin.clone();
    const velocity = target.sub(start).normalize().multiplyScalar(38);
    const mesh = new Mesh(new CylinderGeometry(0.07, 0.07, 0.45, 8), new MeshStandardMaterial({ color: 0x45502f }));
    mesh.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), velocity.clone().normalize());
    mesh.position.copy(start);
    this.scene.add(mesh);
    this.rockets.push({ mesh, velocity, life: 6 });
    this.effects.flash(start, 0xffaa55, 18);
    this.audio.launch();
  }

  shotgun() {
    const [origin, direction] = this.aim();
    const muzzle = this.muzzle();
    for (let i = 0; i < 12; i++) {
      const spread = new Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5);
      const dir = direction.clone().addScaledVector(spread, 0.11).normalize();
      const hit = this.cast(origin, dir, 60);
      const end = hit?.point ?? origin.clone().addScaledVector(dir, 60);
      this.effects.tracer(muzzle, end);
      if (!hit) continue;
      this.effects.dust(hit.point, 3, 0xbbaa99, 0.5);
      if (hit.chunk) {
        const falloff = Math.max(0.25, 1 - origin.distanceTo(hit.point) / 35);
        this.destruction.hit(hit.chunk, 24 * falloff, hit.point, dir, 1.2);
      }
    }
    this.effects.flash(muzzle, 0xffcc77, 14);
    this.effects.shake(0.012);
    this.audio.shotgun();
  }

  c4() {
    const [origin, direction] = this.aim();
    const mesh = createC4Mesh();
    // Don't spawn on the far side of a wall we're touching.
    const near = this.cast(origin, direction, 0.7);
    mesh.position.copy(origin).addScaledVector(direction, near ? 0 : 0.6);
    this.scene.add(mesh);
    const velocity = direction.multiplyScalar(13).add(new Vector3(0, 2.5, 0)).add(this.player.velocity);
    this.charges.push({ mesh, velocity, stuck: false, chunk: null, offset: new Vector3(), rotation: new Quaternion() });
    this.audio.throwCharge();
  }

  detonate() {
    if (!this.charges.length) return;
    this.audio.click();
    this.charges.forEach((charge, i) => this.queue.push({ charge, time: 0.08 + i * 0.07 }));
  }

  blast(point, kind) {
    const [radius, damage, impulse] = kind === 'c4' ? [3.2, 420, 60] : [2.5, 300, 40];
    this.destruction.explode(point, radius, damage, impulse);
    this.player.knockback(point, radius * 1.8, 13);
    this.effects.explosion(point, radius);
    const distance = point.distanceTo(this.camera.position);
    this.effects.shake(Math.min(0.06, 0.4 / (distance + 2)));
    this.audio.explosion(distance);
  }

  stepRocket(r, dt) {
    const length = r.velocity.length() * dt;
    const direction = r.velocity.clone().normalize();
    const hit = this.cast(r.mesh.position, direction, length);
    r.life -= dt;
    if (hit) {
      // Detonate just short of the surface.
      this.blast(hit.point.addScaledVector(direction, -0.1), 'rocket');
      return false;
    }
    r.mesh.position.addScaledVector(r.velocity, dt);
    this.effects.dust(r.mesh.position, 1, 0x999999, 0.2);
    return r.life > 0;
  }

  stepCharge(c, dt) {
    if (c.stuck) {
      if (!c.chunk) return; // stuck to the ground
      if (!c.chunk.removed) {
        const p = new Vector3(), q = new Quaternion();
        this.destruction.pose(c.chunk, p, q);
        c.mesh.position.copy(c.offset).applyQuaternion(q).add(p);
        c.mesh.quaternion.copy(q).multiply(c.rotation);
        return;
      }
      c.stuck = false; // whatever it was on got destroyed
      c.chunk = null;
      c.velocity.set(0, 0, 0);
    }
    c.velocity.y -= 12 * dt;
    const length = c.velocity.length() * dt;
    const direction = c.velocity.clone().normalize();
    const hit = length > 0 ? this.cast(c.mesh.position, direction, length + 0.05) : null;
    if (!hit) {
      c.mesh.position.addScaledVector(c.velocity, dt);
      c.mesh.rotation.x += dt * 7;
      return;
    }
    c.stuck = true;
    c.chunk = hit.chunk ?? null;
    c.mesh.position.copy(hit.point).addScaledVector(hit.normal, 0.05);
    c.mesh.quaternion.setFromUnitVectors(new Vector3(0, 0, 1), hit.normal);
    if (c.chunk) {
      const p = new Vector3(), q = new Quaternion();
      this.destruction.pose(c.chunk, p, q);
      q.invert();
      c.offset.copy(c.mesh.position).sub(p).applyQuaternion(q);
      c.rotation.copy(q).multiply(c.mesh.quaternion);
    }
    this.audio.click();
  }

  step(dt) {
    this.cooldown = Math.max(0, this.cooldown - dt);
    if (this.reloading > 0) {
      this.reloading -= dt;
      if (this.reloading <= 0) this.ammo[this.index] = this.current.mag;
    }
    this.rockets = this.rockets.filter((r) => {
      const alive = this.stepRocket(r, dt);
      if (!alive) this.scene.remove(r.mesh);
      return alive;
    });
    for (const c of this.charges) this.stepCharge(c, dt);
    for (const q of this.queue) q.time -= dt;
    while (this.queue.length && this.queue[0].time <= 0) {
      const { charge } = this.queue.shift();
      const i = this.charges.indexOf(charge);
      if (i < 0) continue;
      this.charges.splice(i, 1);
      this.scene.remove(charge.mesh);
      this.blast(charge.mesh.position.clone(), 'c4');
    }
  }
}
