// Drives the real player and weapons against the level, with visuals and audio stubbed.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import RAPIER from '@dimforge/rapier3d-compat';
import { Scene, PerspectiveCamera, Vector3 } from 'three';
import { Destruction } from '../src/destruction.js';
import { buildLevel } from '../src/level.js';
import { Player } from '../src/player.js';
import { Weapons } from '../src/weapons.js';

before(() => RAPIER.init());

const stub = new Proxy({}, { get: () => () => {} });

function setup(x) {
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  world.createCollider(RAPIER.ColliderDesc.cuboid(100, 1, 100).setTranslation(0, -1, 0));
  const destruction = new Destruction(world);
  buildLevel(destruction);
  const camera = new PerspectiveCamera();
  const player = new Player(world, camera);
  const weapons = new Weapons({
    scene: new Scene(), world, destruction, player, camera,
    effects: stub, audio: stub, viewmodel: stub,
  });
  if (x !== undefined) {
    player.current.x = player.previous.x = x;
    player.body.setTranslation(player.current, true);
  }
  world.step();
  const run = (seconds) => {
    for (let i = 0; i < seconds * 60; i++) {
      player.step(1 / 60);
      weapons.step(1 / 60);
      world.step();
      destruction.update(1 / 60);
      player.updateCamera(1, 0);
    }
  };
  player.yaw = 0;
  player.pitch = 0;
  run(0.5);
  return { player, weapons, destruction, run };
}

const damaged = (d) => d.clusters.size > 0;

test('player lands, walks, jumps and is stopped by walls', () => {
  const { player, run } = setup();
  assert.ok(player.grounded);
  assert.ok(Math.abs(player.current.y - 0.87) < 0.1, `rest height ${player.current.y}`);
  player.keys.add('Space');
  run(0.25);
  assert.ok(player.current.y > 1.4, 'jumped');
  player.keys.delete('Space');
  run(1);
  player.keys.add('KeyW');
  run(4);
  assert.ok(player.current.z > 4.7 && player.current.z < 5.1, `stopped at the front wall, z=${player.current.z}`);
});

test('player can climb the stairs to the first floor', () => {
  const { player, run } = setup();
  player.current.set(4, 0.9, -3.55);
  player.previous.copy(player.current);
  player.body.setTranslation(player.current, true);
  player.yaw = Math.PI / 2; // face -x
  player.keys.add('KeyW');
  run(1.7);
  assert.ok(player.current.y > 3.8, `reached y=${player.current.y.toFixed(2)} x=${player.current.x.toFixed(2)}`);
});

test('rocket flies, explodes and damages the house', () => {
  const { weapons, destruction, run } = setup(-1);
  weapons.fire();
  assert.equal(weapons.rockets.length, 1);
  run(1);
  assert.equal(weapons.rockets.length, 0);
  assert.ok(damaged(destruction));
});

test('shotgun breaks a wall up close and reloads when empty', () => {
  const { player, weapons, destruction, run } = setup(-1);
  weapons.select(1);
  player.keys.add('KeyW');
  run(2);
  player.keys.clear();
  run(0.5);
  for (let i = 0; i < 8; i++) {
    weapons.fire();
    run(0.6);
  }
  assert.ok(damaged(destruction));
  run(2);
  assert.equal(weapons.ammo[1], 8);
});

test('C4 sticks to a wall and detonates on trigger', () => {
  const { player, weapons, destruction, run } = setup(-1);
  weapons.select(2);
  player.keys.add('KeyW');
  run(1);
  player.keys.clear();
  run(0.5);
  weapons.fire();
  run(1);
  assert.equal(weapons.charges.length, 1);
  assert.ok(weapons.charges[0].stuck && weapons.charges[0].chunk, 'stuck to a chunk');
  assert.ok(!damaged(destruction), 'nothing happens before the trigger');
  weapons.alt();
  run(0.5);
  assert.equal(weapons.charges.length, 0);
  assert.ok(damaged(destruction));
});
