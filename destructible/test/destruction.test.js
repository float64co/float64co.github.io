import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import RAPIER from '@dimforge/rapier3d-compat';
import { Vector3 } from 'three';
import { Destruction } from '../src/destruction.js';
import { buildLevel } from '../src/level.js';

before(() => RAPIER.init());

function setup() {
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  world.createCollider(RAPIER.ColliderDesc.cuboid(100, 1, 100).setTranslation(0, -1, 0));
  const d = new Destruction(world);
  buildLevel(d);
  return { world, d };
}

function run({ world, d }, steps) {
  for (let i = 0; i < steps; i++) {
    world.step();
    d.update(1 / 60);
  }
}

function assertConsistent(d) {
  assert.equal(d.byCollider.size, d.chunks.size, 'one collider per live chunk');
  for (const c of d.chunks) {
    assert.ok(!c.removed && c.collider);
    for (const n of c.links) assert.ok(!n.removed && n.cluster === c.cluster, 'links stay within one body');
    const p = d.pose(c, new Vector3());
    assert.ok(Number.isFinite(p.x + p.y + p.z));
  }
}

test('untouched level is fully supported', () => {
  const { d } = setup();
  assert.equal(d.supported().size, d.chunks.size);
});

test('rocket blast leaves a hole and debris', () => {
  const sim = setup();
  const before = sim.d.chunks.size;
  sim.d.explode(new Vector3(-3, 1.5, 4.5), 2.5, 300, 40);
  assert.ok(sim.d.clusters.size > 0);
  assert.notEqual(sim.d.chunks.size, before);
  run(sim, 120);
  assertConsistent(sim.d);
});

test('cutting the tower legs drops the tower', () => {
  const sim = setup();
  const top = () => Math.max(...[...sim.d.chunks]
    .map((c) => sim.d.pose(c, new Vector3()))
    .filter((p) => p.x > 10).map((p) => p.y));
  const start = top();
  for (const [x, z] of [[11.7, -4.3], [14.3, -4.3], [11.7, -1.7], [14.3, -1.7]]) {
    sim.d.explode(new Vector3(x, 1, z), 1.2, 400, 10);
  }
  run(sim, 300);
  assert.ok(top() < start - 2, `tower top ${start} -> ${top()}`);
  assertConsistent(sim.d);
});

test('sustained bombardment stays consistent and within budget', () => {
  const sim = setup();
  let seed = 1;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  let worst = 0, total = 0;
  for (let i = 0; i < 40; i++) {
    const t = performance.now();
    sim.d.explode(new Vector3(rnd() * 12 - 6, rnd() * 5, rnd() * 9 - 4.5), 3.2, 420, 60);
    worst = Math.max(worst, performance.now() - t);
    const s = performance.now();
    run(sim, 20);
    total += performance.now() - s;
    assert.ok(sim.d.clusters.size <= 360, `bodies: ${sim.d.clusters.size}`);
  }
  assertConsistent(sim.d);
  console.log(`worst blast ${worst.toFixed(1)} ms, mean step ${(total / 800).toFixed(2)} ms`);
});
