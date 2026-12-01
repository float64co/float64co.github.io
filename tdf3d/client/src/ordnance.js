// Rockets in flight and C4 charges, as in ../destructible. They go off through
// traffic.explode(), which says what that does to everything about.
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { material, part } from './parts.js';

export const ROCKET = { speed: 60, life: 5, radius: 6, damage: 300, push: 14 };
export const C4 = { throw: 13, lift: 2.5, gravity: 12, most: 8, radius: 8, damage: 420, push: 20 };
const BALL = 0.25; // seconds a fireball lasts
const SMOKE = 1.6; // and the smoke after it

export function createC4Mesh() {
  const mesh = new THREE.Group();
  part(mesh, new THREE.BoxGeometry(0.32, 0.2, 0.09), material(0xc9bd8a), 0, 0, 0);
  part(mesh, new THREE.BoxGeometry(0.07, 0.215, 0.1), material(0x222222), 0, 0, 0);
  part(mesh, new THREE.BoxGeometry(0.04, 0.04, 0.02), new THREE.MeshBasicMaterial({ color: 0xff2020 }), 0.09, 0.04, 0.055);
  return mesh;
}

export function createOrdnance(scene, physics, traffic) {
  const rockets = []; // { mesh, velocity, life, ignore }
  const charges = []; // { mesh, velocity, stuck, body, offset, rotation, ignore }
  const queue = [];   // { charge, time }: going off one after another
  const blasts = [];  // { ball, puffs, age, radius }
  let shake = 0;

  const sphere = new THREE.SphereGeometry(1, 14, 10);
  const smoke = new THREE.SphereGeometry(1, 7, 5);
  function show(at, radius) {
    const ball = new THREE.Mesh(sphere, new THREE.MeshBasicMaterial({
      color: 0xffb040, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    ball.position.copy(at);
    const grey = new THREE.MeshBasicMaterial({ color: 0x55514c, transparent: true, depthWrite: false });
    const puffs = Array.from({ length: 10 }, () => {
      const puff = new THREE.Mesh(smoke, grey);
      puff.position.copy(at);
      puff.userData.drift = new THREE.Vector3(Math.random() - 0.5, Math.random() * 0.7, Math.random() - 0.5)
        .multiplyScalar(radius);
      return puff;
    });
    scene.add(ball, ...puffs);
    blasts.push({ ball, puffs, age: 0, radius });
  }

  function blast(garage, point, spec) {
    traffic.explode(garage, point, spec);
    show(point, spec.radius);
    const p = garage.current.body.translation();
    shake = Math.min(0.5, shake + 2 / (Math.hypot(p.x - point.x, p.y - point.y, p.z - point.z) + 3));
  }

  // The first solid thing, or person, along a step. Returns { distance, collider }.
  function cast(from, dir, length, ignore, people) {
    const hit = physics.castRayAndGetNormal(new RAPIER.Ray(from, dir), length, true,
      people ? undefined : RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, undefined, ignore);
    // People in the street, officers at windows and cars overhead have no solid shape.
    const other = people ? traffic.sight(from, dir, hit?.timeOfImpact ?? length, ignore) : Infinity;
    if (hit && !(other < hit.timeOfImpact - 1e-6))
      return { distance: hit.timeOfImpact, collider: hit.collider, normal: hit.normal };
    return other < length - 1e-6 ? { distance: other } : null;
  }

  const along = (velocity) => velocity.clone().normalize();
  const up = new THREE.Vector3(0, 1, 0);
  const out = new THREE.Vector3(0, 0, 1);

  function stepRocket(garage, r, dt) {
    const dir = along(r.velocity);
    const length = r.velocity.length() * dt;
    const hit = cast(r.mesh.position, dir, length, r.ignore, true);
    r.life -= dt;
    if (hit) {
      // Just short of the surface.
      blast(garage, r.mesh.position.clone().addScaledVector(dir, Math.max(0, hit.distance - 0.15)), ROCKET);
      return false;
    }
    r.mesh.position.addScaledVector(r.velocity, dt);
    return r.life > 0;
  }

  function stepCharge(c, dt) {
    if (c.stuck) {
      if (!c.body) return; // on something that does not move
      if (c.body.isValid()) {
        const q = new THREE.Quaternion().copy(c.body.rotation());
        c.mesh.position.copy(c.offset).applyQuaternion(q).add(c.body.translation());
        c.mesh.quaternion.copy(q).multiply(c.rotation);
        return;
      }
      // Whatever it was on has gone.
      Object.assign(c, { stuck: false, body: null });
      c.velocity.set(0, 0, 0);
    }
    c.velocity.y -= C4.gravity * dt;
    const length = c.velocity.length() * dt;
    const dir = along(c.velocity);
    const hit = length > 0 ? cast(c.mesh.position, dir, length + 0.05, c.ignore, false) : null;
    if (!hit) {
      c.mesh.position.addScaledVector(c.velocity, dt);
      c.mesh.rotation.x += dt * 7;
      // Never through the ground.
      if (c.mesh.position.y > 0.05) return;
      c.mesh.position.y = 0.05;
      c.mesh.rotation.set(-Math.PI / 2, 0, 0);
      c.stuck = true;
      return;
    }
    c.stuck = true;
    const normal = new THREE.Vector3().copy(hit.normal);
    c.mesh.position.addScaledVector(dir, hit.distance).addScaledVector(normal, 0.05);
    c.mesh.quaternion.setFromUnitVectors(out, normal);
    const body = hit.collider.parent();
    if (!body || body.isFixed()) return;
    // On a car or the like: it goes where that goes.
    const q = new THREE.Quaternion().copy(body.rotation()).invert();
    c.body = body;
    c.offset = c.mesh.position.clone().sub(body.translation()).applyQuaternion(q);
    c.rotation = q.multiply(c.mesh.quaternion);
  }

  return {
    rockets,
    charges,
    // from, towards: world points. ignore: the shooter's body.
    rocket(from, towards, ignore) {
      const velocity = towards.clone().sub(from).normalize().multiplyScalar(ROCKET.speed);
      const mesh = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.45, 8), material(0x45502f));
      mesh.quaternion.setFromUnitVectors(up, along(velocity));
      mesh.position.copy(from);
      scene.add(mesh);
      rockets.push({ mesh, velocity, life: ROCKET.life, ignore });
    },
    get full() { return charges.length >= C4.most; },
    charge(from, towards, ignore, carried) {
      const mesh = createC4Mesh();
      mesh.position.copy(from);
      scene.add(mesh);
      const velocity = towards.clone().sub(from).normalize().multiplyScalar(C4.throw);
      velocity.y += C4.lift;
      velocity.add(carried);
      charges.push({ mesh, velocity, stuck: false, body: null, offset: null, rotation: null, ignore });
    },
    detonate() {
      const waiting = charges.filter((charge) => !queue.some((q) => q.charge === charge));
      waiting.forEach((charge, n) => queue.push({ charge, time: 0.08 + n * 0.07 }));
      return waiting.length;
    },
    // Call once per physics step.
    step(garage, dt) {
      for (let n = rockets.length - 1; n >= 0; n--) {
        if (stepRocket(garage, rockets[n], dt)) continue;
        scene.remove(rockets[n].mesh);
        rockets.splice(n, 1);
      }
      for (const c of charges) stepCharge(c, dt);
      for (const q of queue) q.time -= dt;
      while (queue.length && queue[0].time <= 0) {
        const { charge } = queue.shift();
        charges.splice(charges.indexOf(charge), 1);
        scene.remove(charge.mesh);
        blast(garage, charge.mesh.position.clone(), C4);
      }
      shake *= Math.exp(-6 * dt);
      for (let n = blasts.length - 1; n >= 0; n--) {
        const b = blasts[n];
        b.age += dt;
        b.ball.scale.setScalar(0.3 + b.radius * 0.7 * Math.min(1, b.age / BALL));
        b.ball.material.opacity = Math.max(0, 1 - b.age / BALL);
        for (const puff of b.puffs) {
          puff.position.addScaledVector(puff.userData.drift, dt * Math.exp(-2 * b.age));
          puff.scale.setScalar(b.radius * (0.1 + 0.15 * b.age));
          puff.material.opacity = Math.max(0, 0.6 * (1 - b.age / SMOKE));
        }
        if (b.age < SMOKE) continue;
        scene.remove(b.ball, ...b.puffs);
        b.ball.material.dispose();
        b.puffs[0].material.dispose();
        blasts.splice(n, 1);
      }
    },
    // Jolt the view. Call after the camera has been placed.
    shake(camera) {
      if (shake < 0.005) return;
      camera.position.x += (Math.random() - 0.5) * shake;
      camera.position.y += (Math.random() - 0.5) * shake;
    },
  };
}
