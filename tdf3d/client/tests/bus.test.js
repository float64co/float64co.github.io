import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { PITCH } from '../src/city.js';
import { createGarage } from '../src/garage.js';
import { createTraffic } from '../src/traffic.js';
import { carjack } from '../src/carjack.js';
import { isBus } from '../src/london.js';
import { createGroundVehicle } from '../src/ground.js';
import { watch } from '../src/damage.js';

await RAPIER.init();
const DT = 1 / 60;
const idle = { throttle: 0, strafe: 0, turn: 0, steer: 0, brake: false, descend: false };

function world() {
  const physics = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  physics.timestep = DT;
  physics.createCollider(RAPIER.ColliderDesc.cuboid(5000, 1, 5000).setTranslation(0, -1, 0));
  return physics;
}

test('a bus sits on its wheels, drives, brakes and turns without falling over', () => {
  const physics = world();
  const bus = createGroundVehicle('bus', new THREE.Scene(), physics, { x: 0, y: 1.5, z: 0 });
  const run = (seconds, input = {}) => {
    for (let i = 0; i < seconds * 60; i++) {
      bus.drive({ ...idle, ...input }, DT);
      physics.step();
      bus.sync();
    }
  };
  const up = () => new THREE.Vector3(0, 1, 0).applyQuaternion(bus.body.rotation()).y;
  run(3);
  assert.ok(Math.abs(bus.body.translation().y - 2.15) < 0.2, `rides at ${bus.body.translation().y}`);
  run(8, { throttle: 1 });
  console.log({ speed: bus.speed(), z: bus.body.translation().z });
  assert.ok(bus.speed() > 8 && bus.speed() <= 26, `${bus.speed()}`);
  run(4, { throttle: 1, steer: 1 });
  assert.ok(up() > 0.93, `leaning ${up()}`);
  assert.ok(Math.abs(bus.body.translation().x) > 3, 'did not turn');
  run(6, { brake: true });
  assert.ok(Math.abs(bus.speed()) < 0.5, 'will not stop');
});

test('a bus flies like a car, wheels flat, and falls when told', () => {
  const physics = world();
  const bus = createGroundVehicle('bus', new THREE.Scene(), physics, { x: 0, y: 2.3, z: 0 });
  const run = (seconds, input = {}) => {
    for (let i = 0; i < seconds * 60; i++) {
      bus.drive({ ...idle, ...input }, DT);
      physics.step();
      watch(bus); // as the game does, for collisions and falls
      bus.sync();
    }
  };
  run(2);
  assert.ok(bus.setFlying(true));
  run(3, { brake: true });
  assert.ok(bus.body.translation().y > 30);
  run(3, { throttle: 1 });
  assert.ok(bus.body.translation().z > 40);
  assert.equal(bus.hubs().length, 4);
  assert.ok(bus.hubs().every((h) => h.y < bus.body.translation().y - 1.7), `${bus.hubs().map((h) => h.y - bus.body.translation().y)}`);
  bus.setFlying(false);
  run(12);
  assert.ok(bus.body.translation().y < 2.6, 'did not come down');
  assert.ok(bus.condition.hp < 100, 'a 30 m drop did nothing');
});

test('take a bus from traffic, drive it, fly it, get out and back in', () => {
  const physics = world();
  const traffic = createTraffic(new THREE.Scene(), physics);
  traffic.set('peds', false);
  traffic.wanted.immune = true; // or the police would have you out of it
  const garage = createGarage(new THREE.Scene(), physics, { x: 0, y: 1.5, z: PITCH / 2 });
  const step = (input = {}) => {
    garage.drive({ ...idle, ...input }, DT);
    traffic.update(garage, DT);
    physics.step();
    garage.sync();
    traffic.draw(garage.current.body.translation());
  };
  for (let i = 0; i < 90; i++) step();
  assert.equal(garage.toggle(), null);
  const npc = traffic.sim.cars.find((c) => isBus(c) && !c.path && Math.hypot(c.x, c.z) < 250);
  Object.assign(npc, { cruise: 0, speed: 0 });
  // Beside its middle.
  garage.current.body.setTranslation({ x: npc.x + npc.hz * 2.2, y: 0.9, z: npc.z - npc.hx * 2.2 }, true);
  assert.ok(carjack(garage, traffic));
  assert.equal(garage.current.name, 'bus');
  assert.ok(!traffic.sim.cars.includes(npc));
  assert.equal(traffic.ragdolls.size, 1, 'no driver in the road');
  for (let i = 0; i < 120; i++) step({ brake: true });
  const start = { ...garage.current.body.translation() };
  for (let i = 0; i < 180; i++) step({ throttle: 1 });
  const now = garage.current.body.translation();
  assert.ok(Math.hypot(now.x - start.x, now.z - start.z) > 5, 'would not drive');
  for (let i = 0; i < 360; i++) step({ brake: true });
  assert.ok(garage.current.setFlying(true));
  for (let i = 0; i < 90; i++) step({ brake: true });
  assert.ok(garage.current.body.translation().y > 10);
  assert.ok(traffic.trails.mesh.count > 0);
  garage.current.setFlying(false);
  for (let i = 0; i < 600; i++) step({ brake: true });
  assert.equal(garage.toggle(), null, 'could not get out');
  for (let i = 0; i < 60; i++) step();
  const walker = garage.current.body.translation();
  assert.ok(walker.y < 1.5, `left on the roof: ${walker.y}`);
  assert.equal(garage.toggle(), null, 'could not get back in');
  assert.equal(garage.current.name, 'bus');
});

test('your friends ride a bus and can lean out of it', () => {
  const physics = world();
  const traffic = createTraffic(new THREE.Scene(), physics);
  traffic.set('peds', false);
  traffic.set('cars', false);
  traffic.squad.enabled = true;
  const garage = createGarage(new THREE.Scene(), physics, { x: 0, y: 2.3, z: 30 }, 'bus');
  const step = () => {
    garage.drive({ ...idle, brake: true }, DT);
    traffic.update(garage, DT);
    physics.step();
    garage.sync();
    traffic.draw(garage.current.body.translation());
  };
  for (let i = 0; i < 240; i++) step();
  assert.ok(traffic.squad.members.every((m) => m.aboard));
  const p = garage.current.body.translation();
  traffic.police.attackers = () => [{ x: p.x + 15, y: 1.2, z: p.z, shooting: true, hurt: () => 100 }];
  for (let i = 0; i < 60; i++) step();
  const leaning = traffic.squad.members.filter((m) => m.gunner);
  assert.ok(leaning.length >= 1);
  garage.current.mesh.updateWorldMatrix(true, true);
  for (const m of leaning) {
    const at = garage.current.mesh.worldToLocal(m.gunner.arm.getWorldPosition(new THREE.Vector3()));
    assert.ok(Math.abs(at.x) > 1.15 && at.y < 0.2, `window at ${at.x}, ${at.y}`);
  }
});

// The player's bus driven at a standing one. angle: 0 from behind, then round.
function bump(angle, speed) {
  const physics = world();
  const traffic = createTraffic(new THREE.Scene(), physics);
  traffic.set('peds', false);
  traffic.wanted.immune = true;
  const garage = createGarage(new THREE.Scene(), physics, { x: 800, y: 2.3, z: 30 }, 'bus');
  const step = () => {
    garage.drive({ ...idle }, DT);
    traffic.update(garage, DT);
    physics.step();
    garage.sync();
    traffic.draw(garage.current.body.translation());
  };
  for (let i = 0; i < 90; i++) step();
  const npc = traffic.sim.cars.find((c) => isBus(c) && !c.path && c.s > 9 && c.s < 25
    && Math.hypot(c.x - 800, c.z - 30) < 140);
  Object.assign(npc, { cruise: 0, speed: 0 });
  step();
  const yaw = Math.atan2(npc.hx, npc.hz) + angle;
  const [x, z] = [Math.sin(yaw), Math.cos(yaw)];
  const back = angle === Math.PI / 2 ? 9 : 14;
  const { body } = garage.current;
  body.setTranslation({ x: npc.x - x * back, y: 2.2, z: npc.z - z * back }, true);
  body.setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }, true);
  body.setLinvel({ x: x * speed, y: 0, z: z * speed }, true);
  const at = { x: npc.x, z: npc.z };
  let closest = Infinity;
  for (let i = 0; i < 150; i++) {
    step();
    const other = traffic.wrecks[0]?.car.body.translation();
    if (other) {
      const mine = body.translation();
      closest = Math.min(closest, Math.hypot(mine.x - other.x, mine.z - other.z));
    }
  }
  return { traffic, garage, npc, at, closest, step, body };
}

for (const [label, angle, speed] of [['rear', 0, 15], ['side', Math.PI / 2, 15], ['head-on', Math.PI, 12]]) {
  test(`${label}: a bus hit by a bus is shoved, both are damaged, and neither passes through`, () => {
    const r = bump(angle, speed);
    assert.ok(!r.traffic.sim.cars.includes(r.npc), 'still on its route');
    const [wreck] = r.traffic.wrecks;
    assert.equal(wreck.car.name, 'bus');
    const p = wreck.car.body.translation();
    const moved = Math.hypot(p.x - r.at.x, p.z - r.at.z);
    const hp = { mine: r.garage.current.condition.hp, theirs: wreck.car.condition.hp };
    console.log(label, { moved, closest: r.closest, ...hp });
    assert.ok(moved > 1, `only moved ${moved}`);
    assert.ok(r.closest > 2.2, `through one another: ${r.closest}`);
    assert.ok(hp.mine < 100 && hp.theirs < 100, JSON.stringify(hp));
    assert.ok(wreck.car.condition.dents.length, 'unmarked');
    assert.ok(wreck.car.mesh.parent, 'not drawn');
    assert.ok(p.y > 0.8 && p.y < 3.5, `at height ${p.y}`);
  });
}

test('a slow touch does not knock one off its route, and a car never can', () => {
  const r = bump(0, 2);
  assert.ok(r.traffic.sim.cars.includes(r.npc));
  assert.equal(r.traffic.wrecks.length, 0);
});
