// The whole game, played on London.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { londonMap } from '../src/maps/london.js';
import { createTraffic } from '../src/traffic.js';
import { createGarage } from '../src/garage.js';
import { createEnding } from '../src/ending.js';
import { carjack } from '../src/carjack.js';
import { PLAYER_HP } from '../src/weapons.js';

await RAPIER.init();
const DT = 1 / 60;
const map = londonMap(JSON.parse(readFileSync(new URL('../public/london/map.json', import.meta.url))));
const gap = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

function game() {
  const physics = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  physics.timestep = DT;
  const scene = new THREE.Scene();
  const world = map.build(scene, physics);
  const traffic = createTraffic(scene, physics, 5, map);
  const garage = createGarage(scene, physics, map.start, 'car', (spot) => traffic.clearNear(spot), map.roadSpot);
  const player = { hp: PLAYER_HP };
  const ending = createEnding({
    words: { style: {} }, screen: { style: {} }, garage, traffic, player, site: map.site,
  });
  const here = () => garage.current.body.translation();
  function run(seconds, each = () => false) {
    const input = { throttle: 0, steer: 0, strafe: 0, turn: 0, brake: true };
    for (let i = 0; i < seconds * 60; i++) {
      garage.drive(input, DT);
      world.update([garage.current, ...garage.parked.values(), ...traffic.wrecks.map((w) => w.car), ...traffic.police.cars()]
        .map((v) => v.body.translation()));
      traffic.update(garage, DT);
      ending.step(DT, { damage: traffic.takeDamage(), busted: traffic.takeBusted() });
      physics.step();
      if (each()) return true;
    }
    return false;
  }
  return { physics, scene, world, traffic, garage, player, ending, here, run };
}

test('the map answers: roads, routes, sites, walls and furniture', () => {
  const { roads } = map;
  // Follow the way from the start to St Paul's.
  const goal = roads.nearest({ x: 650, z: -750 });
  const at = { x: map.start.x, z: map.start.z };
  let steps = 0;
  while (gap(at, goal) > 25 && steps++ < 900) {
    const next = roads.waypoint(at, goal);
    const d = gap(at, next) || 1;
    at.x += ((next.x - at.x) / d) * Math.min(8, d);
    at.z += ((next.z - at.z) / d) * Math.min(8, d);
  }
  assert.ok(gap(at, goal) <= 25, `got to ${gap(at, goal)} m away after ${steps} steps`);

  for (const kind of ['hospital', 'police']) {
    const site = map.site(kind, 0, 0);
    assert.ok(gap(site.car, site.door) < 15, site.name);
    assert.ok(map.city.onRoad(site.car.x, site.car.z), `${site.name}: car off the road`);
    assert.ok(map.walls(site.door, site.door, 0.5).length === 0, `${site.name}: door in a wall`);
  }
  assert.ok(map.walls({ x: 0, z: 0 }, { x: 60, z: 0 }, 40).length > 20);
  const lamps = map.furniture.within(map.start, 300, 'lamp');
  assert.ok(lamps.length > 100 && lamps.length < map.furniture.most(600), `${lamps.length} lamps`);
  assert.ok(map.furniture.within(map.start, 450, 'light').length > 30);
});

test('traffic, people, lights and flying cars fill London', () => {
  const { traffic, here, run, garage } = game();
  run(8);
  traffic.draw(here(), true);
  assert.ok(traffic.air.cars.length > 20, `${traffic.air.cars.length} flying`);
  assert.equal(garage.current.name, 'car');
});

test('police find the player, and arrest sends them to a London station', () => {
  const { traffic, here, run, garage, ending } = game();
  run(3);
  assert.equal(garage.toggle(), null); // on foot
  traffic.wanted.set(1);
  let closest = Infinity;
  const caught = run(120, () => {
    for (const unit of traffic.police.units) closest = Math.min(closest, gap(unit.car.body.translation(), here()));
    return ending.kind === 'busted';
  });
  console.log({ caught, closest, units: traffic.police.units.length });
  assert.ok(caught, `not arrested; nearest car got to ${closest} m`);
  run(6);
  assert.ok(map.sites.police.some((s) => gap(s.door, here()) < 25), 'not at a police station');
  assert.equal(traffic.wanted.level, 0);
});

test('police shoot, and the player wakes at a London hospital', () => {
  const { traffic, here, run, garage, ending } = game();
  run(3);
  garage.toggle();
  traffic.wanted.set(5);
  traffic.squad.enabled = false;
  const died = run(150, () => {
    return ending.kind !== null;
  });
  assert.ok(died, 'nothing happened to a five star suspect standing still');
  const kind = ending.kind;
  run(6);
  const sites = map.sites[kind === 'wasted' ? 'hospital' : 'police'];
  assert.ok(sites.some((s) => gap(s.door, here()) < 25), `${kind} but not at the right place`);
});

test('shooting and taking cars work, and the squad follows', () => {
  const { traffic, here, run, garage } = game();
  traffic.squad.enabled = true;
  run(6);
  garage.toggle();
  run(2);
  const walker = garage.current;

  // Shoot someone from close by.
  const ped = [...traffic.sim.peds].sort((a, b) => gap(a, here()) - gap(b, here()))[0];
  const from = { x: ped.x - 3, y: 1.2, z: ped.z };
  const hp = ped.hp;
  traffic.shoot(from, { x: 1, y: 0, z: 0 }, 20, undefined, 40);
  assert.ok(ped.hp < hp || traffic.sim.fallen.some((f) => f.ped.hp < hp), 'unharmed');

  // Take the nearest car that has stopped or is slow.
  const offers = traffic.carsToTake().filter((c) => gap(c.footprint, here()) < 200 && c.footprint.halfL < 3);
  assert.ok(offers.length > 3);
  const npc = offers[0].footprint;
  walker.body.setTranslation({ x: npc.x + npc.hz * 2.2, y: 0.9, z: npc.z - npc.hx * 2.2 }, true);
  for (const offer of traffic.carsToTake()) {
    offer.footprint.vx = 0;
    offer.footprint.vz = 0;
  }
  const took = carjack(garage, { carsToTake: () => traffic.carsToTake().map((c) => ({
    ...c, footprint: { ...c.footprint, vx: 0, vz: 0 },
  })) });
  assert.ok(took, 'could not take it');
  run(8);
  assert.notEqual(garage.current.name, 'on foot');
  assert.ok(traffic.squad.members.every((m) => m.hp > 0));
});

test('driving into a traffic light knocks it down', () => {
  const { traffic, run, garage, here } = game();
  run(3);
  // A light with a clear run at it along +x: no wall, lamp or other light.
  const others = [...map.furniture.within(here(), 450, 'light'), ...map.furniture.within(here(), 450, 'lamp')];
  const light = map.furniture.within(here(), 400, 'light').find((l) => {
    const start = { x: l.x - 8, z: l.z };
    return map.walls(start, l, 2.5).length === 0
      && !others.some((o) => o !== l && o.x > l.x - 11 && o.x < l.x + 1 && Math.abs(o.z - l.z) < 2);
  });
  assert.ok(light, 'no clear light');
  const { body } = garage.current;
  traffic.set('cars', false);
  body.setTranslation({ x: light.x - 8, y: 0.8, z: light.z }, true);
  body.setRotation({ x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 }, true);
  body.setLinvel({ x: 25, y: 0, z: 0 }, true);
  run(2);
  assert.ok(traffic.poles.down.size > 0, 'nothing fell');
});

test('bailing out of a flying car high over London is fatal', () => {
  const { garage, run, ending, player } = game();
  run(3);
  const car = garage.current;
  car.setFlying(true);
  const p = car.body.translation();
  car.body.setTranslation({ x: p.x, y: 40, z: p.z }, true);
  run(0.5);
  assert.equal(garage.toggle(), null);
  const died = run(10, () => ending.kind === 'wasted');
  assert.ok(died, `still alive with ${player.hp} HP at ${garage.current.body.translation().y} m`);
});

test('in the vapour suit, falls and vehicles do no harm', () => {
  const { garage, run, ending, player, traffic } = game();
  traffic.suit.on = true;
  run(3);
  const car = garage.current;
  car.setFlying(true);
  const p = car.body.translation();
  car.body.setTranslation({ x: p.x, y: 40, z: p.z }, true);
  run(0.5);
  assert.equal(garage.toggle(), null);
  run(10);
  assert.equal(ending.kind, null);
  assert.equal(player.hp, PLAYER_HP);
});
