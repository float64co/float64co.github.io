// The shotgun, the rocket launcher and C4.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { createTraffic } from '../src/traffic.js';
import { createGarage } from '../src/garage.js';
import { createCombat } from '../src/combat.js';
import { gridMap } from '../src/maps/grid.js';
import { WEAPONS, PLAYER_HP } from '../src/weapons.js';
import { C4, ROCKET } from '../src/ordnance.js';

await RAPIER.init();
const DT = 1 / 60;
const map = gridMap();

function game() {
  const physics = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  physics.timestep = DT;
  const scene = new THREE.Scene();
  const world = map.build(scene, physics);
  const traffic = createTraffic(scene, physics, 5, map);
  traffic.set('cars', false);
  traffic.set('peds', false);
  traffic.police.settings.enabled = false;
  const garage = createGarage(scene, physics, map.start, 'car', () => {}, map.roadSpot);
  const camera = new THREE.PerspectiveCamera(65, 1, 0.1, 1000);
  const combat = createCombat(scene, camera, physics, traffic);
  const taken = { damage: 0 };
  const run = (seconds) => {
    for (let i = 0; i < Math.round(seconds * 60); i++) {
      garage.drive({ throttle: 0, steer: 0, strafe: 0, turn: 0, brake: true }, DT);
      world.update([garage.current].map((v) => v.body.translation()));
      traffic.update(garage, DT);
      combat.step(garage, DT);
      combat.update(DT, garage.current.name === 'on foot' ? garage.current : null, false);
      taken.damage += traffic.takeDamage();
      physics.step();
      garage.sync();
    }
  };
  run(1);
  garage.toggle();
  run(1);
  const [parked] = [...garage.parked.values()];
  const walker = () => garage.current;
  const here = () => walker().body.translation();
  // Take a weapon out and look from behind the walker at a point.
  const take = (name) => {
    while (combat.arsenal.weapon.name !== name) combat.arsenal.cycle(1);
    run(0.5);
  };
  const lookAt = (point) => {
    const p = here();
    const d = new THREE.Vector3(point.x - p.x, 0, point.z - p.z).normalize();
    camera.position.set(p.x - d.x * 3, p.y + 1.2, p.z - d.z * 3);
    camera.lookAt(point.x, point.y, point.z);
  };
  return { traffic, garage, combat, camera, run, parked, walker, here, take, lookAt, taken };
}

test('there are three new weapons, after the old ones', () => {
  assert.deepEqual(WEAPONS.map((w) => w.name),
    ['unarmed', 'Glock 17', 'BRN-180', 'Shotgun', 'Rocket launcher', 'C4']);
});

test('a shotgun blast kills at close range, and counts as one crime', () => {
  const { traffic, combat, here, take, lookAt, walker, run } = game();
  traffic.gang.enabled = true;
  traffic.gang.clear();
  const p = here();
  const member = traffic.gang.add({ x: p.x + 5, z: p.z });
  take('Shotgun');
  lookAt({ x: member.actor.x, y: 1.1, z: member.actor.z });
  const hit = combat.fire(walker());
  assert.equal(hit.hp, 0, 'still standing');
  assert.equal(combat.arsenal.ammo, 7);
  assert.equal(combat.pellets.filter((l) => l.visible).length, 12);
  run(0.1);
  assert.ok(traffic.wanted.level <= 2, `${traffic.wanted.level} stars from one shot`);
});

test('a rocket flies, wrecks the car it hits and is used up', () => {
  const { combat, parked, take, lookAt, walker, run } = game();
  take('Rocket launcher');
  parked.body.setTranslation({ x: walker().body.translation().x, y: 0.9, z: walker().body.translation().z + 20 }, true);
  run(1);
  lookAt(parked.body.translation());
  assert.ok(combat.fire(walker()));
  assert.equal(combat.ordnance.rockets.length, 1);
  assert.equal(combat.arsenal.ammo, 3);
  run(1);
  assert.equal(combat.ordnance.rockets.length, 0);
  assert.ok(parked.condition.hp <= 0, `car on ${parked.condition.hp}`);
});

test('C4 is thrown, sticks, waits, and goes off when told', () => {
  const { combat, parked, take, lookAt, walker, run, here, taken } = game();
  take('C4');
  const p = here();
  parked.body.setTranslation({ x: p.x, y: 0.9, z: p.z + 8 }, true);
  run(1);
  lookAt(parked.body.translation());
  assert.ok(combat.fire(walker()));
  run(3);
  const [charge] = combat.ordnance.charges;
  assert.ok(charge.stuck && charge.body?.handle === parked.body.handle, 'not on the car');
  // It rides along.
  parked.body.setTranslation({ x: p.x, y: 0.9, z: p.z + 35 }, true);
  run(0.1);
  assert.ok(charge.mesh.position.distanceTo(parked.body.translation()) < 3);
  assert.equal(parked.condition.hp, 100);
  assert.equal(combat.detonate(), 1);
  assert.equal(combat.detonate(), 0, 'set off twice');
  run(0.5);
  assert.equal(combat.ordnance.charges.length, 0);
  assert.ok(parked.condition.hp <= 0);
  assert.equal(taken.damage, 0, 'hurt from 30 m away');
  // No more than so many at once.
  for (let n = 0; n < C4.most + 3; n++) {
    combat.fire(walker());
    run(0.5);
  }
  assert.equal(combat.ordnance.charges.length, C4.most);
});

test('your own explosion hurts you, unless suited', () => {
  for (const suited of [false, true]) {
    const { traffic, garage, here, run, taken, walker } = game();
    traffic.suit.on = suited;
    const p = here();
    traffic.explode(garage, new THREE.Vector3(p.x + ROCKET.radius / 2, p.y, p.z), ROCKET);
    assert.ok(walker().down, 'still standing');
    run(0.1);
    if (suited) assert.equal(taken.damage, 0);
    else assert.ok(taken.damage > 20 && taken.damage < PLAYER_HP, `${taken.damage}`);
  }
});
