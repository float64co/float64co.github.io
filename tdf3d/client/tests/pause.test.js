// Pausing stops everything that runs on its own: the time of day, the flashing of
// light bars, smoke, and sparks.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { createClock } from '../src/clock.js';
import { createTraffic } from '../src/traffic.js';
import { createGarage } from '../src/garage.js';
import { gridMap } from '../src/maps/grid.js';

await RAPIER.init();

test('the time of day stops while paused, and carries on from where it was', () => {
  let ms = Date.UTC(2026, 0, 1, 12, 0, 0);
  const now = () => new Date(ms);
  const clock = createClock(now);
  const first = clock.hour();
  ms += 30 * 60 * 1000;
  assert.ok(Math.abs(clock.hour() - first - 0.5) < 1e-6, 'does not follow the clock');
  clock.hold(true);
  const held = clock.hour();
  ms += 3 * 60 * 60 * 1000; // three hours of being paused
  assert.equal(clock.hour(), held);
  clock.hold(true); // already held: nothing changes
  assert.equal(clock.hour(), held);
  clock.hold(false);
  assert.ok(Math.abs(clock.hour() - held) < 1e-6, 'jumped on resuming');
  ms += 15 * 60 * 1000;
  assert.ok(Math.abs(clock.hour() - held - 0.25) < 1e-6);
  // Set by hand, it was never moving.
  clock.set(21);
  clock.hold(true);
  ms += 1e7;
  assert.equal(clock.hour(), 21);
});

test('drawing with no time passed leaves lights, smoke and sparks where they were', () => {
  const map = gridMap();
  const physics = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  const scene = new THREE.Scene();
  map.build(scene, physics);
  const traffic = createTraffic(scene, physics, 5, map);
  const garage = createGarage(scene, physics, map.start, 'car', () => {}, map.roadSpot);
  traffic.police.settings.cars = 2;
  traffic.wanted.set(3);
  for (let i = 0; i < 60 * 40; i++) {
    traffic.update(garage, 1 / 60);
    physics.step();
  }
  assert.ok(traffic.police.units.length > 0, 'no police');
  const lights = () => {
    const found = [];
    traffic.police.glows(true, (point, colour) => found.push(`${colour}:${point.x.toFixed(2)}`));
    return found.join();
  };
  // The bars flash side to side: running time shows it.
  const seen = new Set();
  for (let n = 0; n < 12; n++) {
    traffic.draw(garage.current.body.translation(), true, 0.1);
    seen.add(lights());
  }
  assert.ok(seen.size > 1, 'the lights never flashed');
  // Paused: every frame the same, however many.
  traffic.draw(garage.current.body.translation(), true, 0.1);
  const before = lights();
  const clock = traffic.trailsClock?.() ?? null;
  for (let n = 0; n < 30; n++) traffic.draw(garage.current.body.translation(), true, 0);
  assert.equal(lights(), before, 'the lights kept flashing');
  assert.equal(traffic.trailsClock?.() ?? null, clock);
});
