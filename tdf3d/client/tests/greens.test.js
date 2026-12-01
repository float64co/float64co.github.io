// Police (and the gang, who drive the same way) come on to the grass after you.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { block, BLOCKS, PITCH } from '../src/city.js';
import { gridMap } from '../src/maps/grid.js';
import { londonMap } from '../src/maps/london.js';
import { chase } from '../src/police.js';
import { createGroundVehicle } from '../src/ground.js';

await RAPIER.init();
const DT = 1 / 60;
const grid = gridMap();
const london = londonMap(JSON.parse(readFileSync(new URL('../public/london/map.json', import.meta.url))));

// Drive a car with chase() at someone standing at `to`; returns how near it got.
function drive(map, from, to, seconds = 30) {
  const physics = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  physics.timestep = DT;
  const scene = new THREE.Scene();
  const world = map.build(scene, physics);
  const car = createGroundVehicle('car', scene, physics, from);
  const player = { x: to.x, y: 1, z: to.z, vx: 0, vz: 0, footprint: null };
  const memory = {};
  let nearest = Infinity;
  for (let i = 0; i < seconds * 60; i++) {
    const p = car.body.translation();
    const q = car.body.rotation();
    const v = car.body.linvel();
    const hx = 2 * (q.x * q.z + q.w * q.y);
    const hz = 1 - 2 * (q.x * q.x + q.y * q.y);
    car.drive(chase({ x: p.x, z: p.z, hx, hz, speed: v.x * hx + v.z * hz }, player, [], 28, memory, DT, map.roads), DT);
    world.update([car.body.translation()]);
    physics.step();
    nearest = Math.min(nearest, Math.hypot(p.x - to.x, p.z - to.z));
  }
  return nearest;
}

test('in the square city they drive on to a park after you', () => {
  let park;
  for (let i = BLOCKS / 2; !park; i++)
    for (let j = BLOCKS / 2 - 5; j < BLOCKS / 2 + 5 && !park; j++) if (block(i, j).park) park = block(i, j);
  assert.ok(grid.roads.green(park.x, park.z));
  assert.ok(!grid.roads.green(park.x + PITCH / 2, park.z));
  // Along the road beside it, and from a couple of blocks away.
  for (const from of [{ x: park.x - 20, y: 1, z: park.z - PITCH / 2, yaw: Math.PI / 2 },
    { x: park.x - PITCH * 2.5, y: 1, z: park.z - PITCH / 2, yaw: Math.PI / 2 }]) {
    const nearest = drive(grid, from, park);
    assert.ok(nearest < 10, `stopped ${nearest} m short`);
  }
});

test('in London they drive on to the greens', () => {
  const { roads, city } = london;
  // Spots well into a park, away from any road.
  const spots = [];
  for (let x = -city.halfX; x < city.halfX && spots.length < 400; x += 25)
    for (let z = -city.halfZ; z < city.halfZ; z += 25) {
      if (!roads.green(x, z) || city.inWater(x, z)) continue;
      const road = roads.nearest({ x, z });
      if (road.distance > 20 && road.distance < 60) spots.push({ x, z, road });
    }
  assert.ok(spots.length > 20);
  const reachable = spots.filter((s) => roads.overGreen({ x: s.road.x, z: s.road.z }, s));
  assert.ok(reachable.length > spots.length * 0.5, `${reachable.length} of ${spots.length}`);
  let reached = 0;
  const sample = reachable.filter((_, n) => n % Math.ceil(reachable.length / 6) === 0);
  for (const spot of sample) {
    const start = city.roadSpot(spot.road.x, spot.road.z);
    if (drive(london, { ...start, y: 1 }, spot, 25) < 12) reached++;
  }
  console.log({ spots: spots.length, reachable: reachable.length, reached, tried: sample.length });
  assert.ok(reached >= sample.length - 1, `${reached} of ${sample.length}`);
});
