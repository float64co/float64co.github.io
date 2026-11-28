// Jumping out of a flying car, and landing.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { createGarage } from '../src/garage.js';
import { fallDamage } from '../src/knockdown.js';

await RAPIER.init();
const DT = 1 / 60;
const idle = { throttle: 0, steer: 0, strafe: 0, turn: 0, brake: false };

function setup(name = 'car') {
  const physics = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  physics.timestep = DT;
  physics.createCollider(RAPIER.ColliderDesc.cuboid(2000, 1, 2000).setTranslation(0, -1, 0));
  const garage = createGarage(new THREE.Scene(), physics, { x: 0, y: 1.5, z: 30 }, name);
  const run = (seconds, input = idle) => {
    for (let i = 0; i < seconds * 60; i++) {
      garage.drive(input, DT);
      physics.step();
      garage.sync();
    }
  };
  run(1);
  return { physics, garage, run };
}

// Fly to about `height`, hover, and jump.
function jumpFrom(height, name = 'car') {
  const game = setup(name);
  const { garage, run } = game;
  const car = garage.current;
  car.setFlying(true);
  while (car.body.translation().y < height) run(0.1, { ...idle, brake: true });
  run(2);
  const from = car.body.translation().y;
  assert.equal(garage.toggle(), null, 'could not get out');
  assert.equal(garage.current.name, 'on foot');
  assert.ok(Math.abs(garage.current.body.translation().y - from) < 2, 'not at the height of the car');
  run(8);
  return { ...game, car, from, hurt: garage.current.takeFall() };
}

test('a low jump is free, a higher one hurts, a very high one is fatal', () => {
  assert.equal(jumpFrom(1).hurt, 0);
  const middling = jumpFrom(8);
  assert.ok(middling.hurt > 15 && middling.hurt < 90, `${middling.hurt} from ${middling.from} m`);
  const high = jumpFrom(30);
  assert.ok(high.hurt >= 100, `${high.hurt} from ${high.from} m`);
  // Both come to rest on the ground, and the car falls and is damaged.
  for (const { garage, car } of [middling, high]) {
    assert.ok(garage.current.body.translation().y < 2);
    assert.ok(!car.flying);
    assert.ok(car.body.translation().y < 3);
  }
});

test('a bus can be jumped from too, and speed carries on', () => {
  assert.ok(jumpFrom(20, 'bus').hurt > 60);
  const { garage, run } = setup();
  const car = garage.current;
  car.setFlying(true);
  while (car.body.translation().y < 25) run(0.1, { ...idle, brake: true });
  run(4, { ...idle, throttle: 1, brake: false });
  const speed = car.body.linvel();
  assert.ok(Math.hypot(speed.x, speed.z) > 10);
  assert.equal(garage.toggle(), null);
  const from = { ...garage.current.body.translation() };
  run(1);
  const to = garage.current.body.translation();
  assert.ok(Math.hypot(to.x - from.x, to.z - from.z) > 8, 'stopped dead in the air');
});

test('landing on a roof leaves you on the roof', () => {
  const { physics, garage, run } = setup();
  physics.createCollider(RAPIER.ColliderDesc.cuboid(30, 10, 30).setTranslation(0, 10, 100));
  const car = garage.current;
  car.body.setTranslation({ x: 0, y: 32, z: 100 }, true);
  car.setFlying(true);
  assert.equal(garage.toggle(), null);
  run(10); // long enough to get up again
  const walker = garage.current;
  assert.ok(!walker.down);
  assert.ok(Math.abs(walker.body.translation().y - 20.85) < 0.3, `at ${walker.body.translation().y}`);
  assert.ok(walker.takeFall() > 20);
});

test('walking about costs nothing, and a moving car on the road must still be stopped', () => {
  const { garage, run } = setup();
  run(2, { ...idle, throttle: 1 });
  assert.equal(garage.toggle(), 'Stop before getting out');
  run(4, { ...idle, brake: true });
  assert.equal(garage.toggle(), null);
  run(3, { ...idle, throttle: 1, run: true });
  assert.equal(garage.current.takeFall(), 0);
  assert.equal(fallDamage(5), 0);
});

test('in the vapour suit a long fall is landed on their feet, unharmed', () => {
  const { garage, run } = setup();
  const car = garage.current;
  car.body.setTranslation({ x: 0, y: 60, z: 30 }, true);
  car.setFlying(true);
  assert.equal(garage.toggle(), null);
  let fell = false;
  for (let i = 0; i < 300; i++) {
    run(1 / 60, { ...idle, suit: true });
    fell ||= garage.current.down;
  }
  assert.ok(garage.current.body.translation().y < 2);
  assert.ok(!fell, 'knocked down');
  assert.equal(garage.current.takeFall(), 0);
});

for (const name of ['helicopter', 'spaceplane']) {
  test(`the ${name} can be jumped out of in flight, and carries on`, () => {
    const { garage, run } = setup(name);
    const craft = garage.current;
    craft.body.setTranslation({ x: 0, y: 80, z: 30 }, true);
    craft.body.setLinvel({ x: 0, y: 0, z: 40 }, true);
    assert.equal(garage.toggle(), null);
    assert.equal(garage.current.name, 'on foot');
    const from = craft.body.translation().z;
    run(1);
    assert.ok(craft.body.translation().z - from > 15, 'stopped dead');
    assert.ok(garage.current.body.translation().z > 45, 'the jumper stopped dead');
    run(10);
    assert.ok(garage.current.body.translation().y < 2);
    assert.ok(craft.body.translation().y < 3, 'still up there');
    assert.ok(garage.current.takeFall() >= 100);
  });

  test(`the ${name} can be jumped out of while moving on the ground`, () => {
    const { garage, run } = setup(name);
    run(2);
    const craft = garage.current;
    craft.body.setLinvel({ x: 0, y: 0, z: 20 }, true);
    assert.equal(garage.toggle(), null);
    run(1);
    assert.ok(garage.current.takeFall() > 0, 'no harm at 45 mph');
  });
}

test('standing still, an aircraft is simply got out of', () => {
  const { garage, run } = setup('helicopter');
  run(3);
  assert.equal(garage.toggle(), null);
  run(2);
  assert.equal(garage.current.takeFall(), 0);
});

// Bail at a given velocity, and follow what happens, step by step.
function bailAt(velocity, height, { name = 'car', suit = false } = {}) {
  const game = setup(name);
  const { garage, run } = game;
  const craft = garage.current;
  craft.body.setTranslation({ x: 0, y: height, z: 30 }, true);
  craft.setFlying?.(true);
  craft.body.setLinvel(velocity, true);
  assert.equal(garage.toggle(), null);
  const walker = garage.current;
  const log = { limpAtOnce: false, upInAir: false, up: null, hurt: 0 };
  for (let i = 0; i < 40 * 60; i++) {
    run(1 / 60, { ...idle, suit });
    if (i === 1) log.limpAtOnce = walker.down;
    log.hurt += walker.takeFall();
    if (walker.down && walker.body.translation().y > 3) log.high = true;
    if (!walker.down && walker.body.translation().y > 3) log.upInAir = true;
    if (log.limpAtOnce && !walker.down && log.up === null) log.up = i / 60;
  }
  return { ...log, walker };
}

for (const name of ['car', 'bus', 'helicopter', 'spaceplane']) {
  test(`jumping out of a fast ${name} leaves a ragdoll that gets up after landing`, () => {
    const log = bailAt({ x: 0, y: 0, z: 14 }, 6, { name });
    assert.ok(log.limpAtOnce, 'still on their feet');
    assert.ok(log.up > 3, `up after ${log.up} s`);
    assert.ok(log.hurt > 0 && log.hurt < 100, `${log.hurt} HP`);
    assert.ok(log.walker.body.translation().y < 2);
    assert.ok(log.walker.body.translation().z > 40, 'did not carry on');
  });
}

test('a long tumble keeps them limp all the way down', () => {
  const log = bailAt({ x: 0, y: 0, z: 20 }, 120);
  assert.ok(log.limpAtOnce && log.high);
  assert.ok(!log.upInAir, 'stood up in mid-air');
  assert.ok(log.hurt >= 100);
});

test('slowly, or in the suit, they stay on their feet', () => {
  assert.ok(!bailAt({ x: 0, y: 0, z: 5 }, 4).limpAtOnce, 'limp at 11 mph');
  const suited = bailAt({ x: 0, y: 0, z: 30 }, 20, { suit: true });
  assert.ok(!suited.limpAtOnce);
  assert.equal(suited.hurt, 0);
});
