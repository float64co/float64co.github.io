import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { createOfficer } from '../src/officers.js';
import { createGunner } from '../src/gunner.js';
import { createGarage } from '../src/garage.js';
import { createPolice, UNMARKED, HIDDEN_BLUES } from '../src/police.js';
import { robotFigure, EVERY } from '../src/police-robot.js';
import { overlaps, createWrecks } from '../src/wrecks.js';
import { gridMap } from '../src/maps/grid.js';

await RAPIER.init();
const DT = 1 / 60;
const world = () => {
  const physics = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  physics.timestep = DT;
  physics.createCollider(RAPIER.ColliderDesc.cuboid(3000, 1, 3000).setTranslation(0, -1, 0));
  return { physics, scene: new THREE.Scene() };
};

test('the robot is about the size of a person, with one eye and no helmet', () => {
  const { scene, physics } = world();
  const robot = createOfficer(scene, physics, { x: 0, z: 0 }, { robot: true });
  robot.draw();
  scene.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(robot.figure);
  assert.ok(box.max.y > 1.7 && box.max.y < 2.05, `${box.max.y} tall`);
  assert.ok(box.min.y > -0.08 && box.min.y < 0.08, `feet at ${box.min.y}`);
  assert.ok(box.max.x - box.min.x < 0.9);
  assert.ok(robot.figure.getObjectByName('eye'));
  assert.ok(!robot.figure.getObjectByName('helmet'));
  // The head is narrow.
  const { head } = robotFigure();
  const size = new THREE.Box3().setFromObject(head).getSize(new THREE.Vector3());
  assert.ok(size.x < 0.2 && size.y > size.x * 2, `${size.x} by ${size.y}`);
  // It can be armed, shot down and drawn lying there.
  robot.equip('Glock 17');
  robot.hurt(1000, 2, 0);
  for (let i = 0; i < 60; i++) {
    physics.step();
    robot.step(DT);
    robot.draw();
  }
  assert.ok(robot.dead && robot.down);
});

test('a robot can lean out of a car', () => {
  const { scene, physics } = world();
  const garage = createGarage(scene, physics, { x: 0, y: 1.5, z: 30 });
  const gunner = createGunner(garage.current, null, 0.35, null, true);
  assert.ok(gunner.robot && gunner.group.getObjectByName('eye') && !gunner.group.getObjectByName('helmet'));
});

test('someone leaning out of a car looks where they are firing', () => {
  const { scene, physics } = world();
  const garage = createGarage(scene, physics, { x: 0, y: 1.5, z: 30 });
  for (const robot of [false, true]) {
    const gunner = createGunner(garage.current, null, 0.35, null, robot);
    for (const [x, y, z] of [[20, 1, 60], [-15, 8, 30], [5, 0, -10]]) {
      const target = new THREE.Vector3(x, y, z);
      gunner.aim(target, 'Glock 17');
      const at = gunner.head.getWorldPosition(new THREE.Vector3());
      const facing = gunner.head.getWorldDirection(new THREE.Vector3());
      assert.ok(facing.dot(target.sub(at).normalize()) > 0.999);
    }
    gunner.remove();
  }
});

// Run the police against a standing player at `level` until several have arrived.
function chase(level) {
  const { scene, physics } = world();
  const map = gridMap();
  const wrecks = createWrecks(physics, map.sim(1));
  const police = createPolice(scene, physics, { footprint: wrecks.footprint, overlaps }, 4, map);
  const player = { x: 0, y: 1, z: 30, vx: 0, vz: 0, body: null, footprint: null };
  const seen = new Set();
  for (let i = 0; i < 90 * 60; i++) {
    police.update(player, level, [], [], DT);
    physics.step();
    for (const unit of police.units) seen.add(unit);
    // Keep fresh ones coming.
    if (i % 300 === 299 && police.units.length) police.clearNear(player, 5000);
  }
  police.draw(0.1, true);
  return { seen: [...seen], police };
}

test('one officer in five is a robot, and some cars at five stars are unmarked', () => {
  const calm = chase(3).seen;
  assert.ok(calm.length > 10, `${calm.length} sent`);
  assert.equal(calm.filter((u) => u.robot).length, Math.floor(calm.length / EVERY));
  assert.ok(calm.every((u) => !u.unmarked), 'unmarked below five stars');
  const top = chase(5).seen;
  const unmarked = top.filter((u) => u.unmarked).length;
  assert.ok(unmarked > 0 && unmarked < top.length, `${unmarked} of ${top.length}`);
  assert.equal(unmarked, Math.ceil(top.length / UNMARKED.every));
  for (const unit of top.filter((u) => u.unmarked)) {
    const lamps = unit.car.model.children.filter((m) => HIDDEN_BLUES.some(([x, y, z]) => m.position.distanceTo(new THREE.Vector3(x, y, z)) < 0.01));
    assert.equal(lamps.length, HIDDEN_BLUES.length);
    assert.ok(!unit.car.model.children.some((m) => m.position.y === 1.2), 'has a light bar');
  }
  for (const unit of top) if (unit.officer) assert.equal(unit.officer.robot, unit.robot);
});
