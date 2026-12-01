// The cabin on top of a car is as solid as the rest of it.
import test from 'node:test';
import assert from 'node:assert/strict';
import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { createGroundVehicle } from '../src/ground.js';
import { createTraffic } from '../src/traffic.js';
import { createGarage } from '../src/garage.js';
import { SHOT_GROUPS } from '../src/parts.js';
import { SEED } from '../src/city.js';

await RAPIER.init();
const DT = 1 / 60;
const world = () => {
  const physics = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  physics.timestep = DT;
  physics.createCollider(RAPIER.ColliderDesc.cuboid(2000, 1, 2000).setTranslation(0, -1, 0));
  return { physics, scene: new THREE.Scene() };
};
const down = (physics, x, z) => physics.castRay(new RAPIER.Ray({ x, y: 10, z }, { x: 0, y: -1, z: 0 }), 20, true);

test('a car on its roof rests on the cabin, not sunk into the road', () => {
  const { scene, physics } = world();
  const car = createGroundVehicle('car', scene, physics, { x: 0, y: 3, z: 0 });
  car.body.setRotation({ x: 0, y: 0, z: 1, w: 0 }, true);
  for (let i = 0; i < 300; i++) {
    car.drive({ throttle: 0, steer: 0, brake: true }, DT);
    physics.step();
  }
  car.sync();
  car.mesh.updateWorldMatrix(true, true);
  const lowest = new THREE.Box3().setFromObject(car.model, true).min.y;
  assert.ok(lowest > -0.05, `lowest point at ${lowest.toFixed(2)} m`);
});

test('the cabin is solid but not to bullets, and adds nothing to the weight', () => {
  const { scene, physics } = world();
  const car = createGroundVehicle('car', scene, physics, { x: 0, y: 0.9, z: 0 });
  physics.step();
  const hit = down(physics, 0, -0.3);
  assert.ok(Math.abs(10 - hit.timeOfImpact - (car.body.translation().y + 1.1)) < 0.05, 'no roof there');
  assert.equal(hit.collider.parent().handle, car.body.handle);
  // A shot along the car at roof height goes through, as through the windows.
  const along = new RAPIER.Ray({ x: 0, y: car.body.translation().y + 0.8, z: -10 }, { x: 0, y: 0, z: 1 });
  assert.ok(physics.castRay(along, 20, true));
  assert.equal(physics.castRay(along, 20, true, undefined, SHOT_GROUPS), null);
  assert.ok(Math.abs(car.body.mass() - 1200) < 0.1, `${car.body.mass()} kg`);
  assert.ok(Math.abs(car.body.localCom().y + 0.4) < 1e-3 && Math.abs(car.body.localCom().z) < 1e-3);
});

test('cars in the traffic have solid cabins too', () => {
  const { scene, physics } = world();
  const traffic = createTraffic(scene, physics, SEED);
  traffic.update(createGarage(scene, physics, { x: 0, y: 1.5, z: 30 }), DT);
  physics.step();
  let cars = 0;
  physics.forEachRigidBody((body) => {
    if (!body.isKinematic()) return;
    const shapes = Array.from({ length: body.numColliders() }, (_, n) => body.collider(n).halfExtents?.());
    if (!shapes.some((s) => s && Math.abs(s.y - 0.4) < 1e-6 && s.x === 1)) return; // not a car
    cars++;
    assert.equal(body.numColliders(), 2);
  });
  assert.ok(cars > 0);
});
