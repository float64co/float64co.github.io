import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { run, createCompletion } from '../src/console.js';
import { createCommands } from '../src/commands.js';
import { createVariables } from '../src/variables.js';
import { createGarage } from '../src/garage.js';
import { createTraffic } from '../src/traffic.js';
import { createClock } from '../src/clock.js';

await RAPIER.init();

function setup() {
  const physics = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  const scene = new THREE.Scene();
  const garage = createGarage(scene, physics, { x: 0, y: 1.5, z: 30 });
  const traffic = createTraffic(scene, physics);
  let distance = 1600;
  let shown = false;
  let measuring = 0;
  const view = { get: () => distance, set: (n) => { distance = n; } };
  const fps = { isOn: () => shown, toggle: () => { shown = !shown; } };
  const variables = createVariables({
    garage, view, fps, traffic, clock: createClock(),
    perf: { isOn: () => measuring > 0, level: () => measuring, set: (n) => { measuring = n; } }, radio: { on: true, volume: 0.6, folder: null, stations: [] }, resolution: { get: () => 1, set() {} },
    lighting: { tonemap: true, sky: true, shading: true, glow: true },
    rubble: { on: false, radius: 100 },
  });
  const commands = createCommands({ garage });
  return { garage, traffic, variables, fps, say: (line) => run(commands, variables, line) };
}

test('variables show and change settings', () => {
  const { say, garage, traffic, fps } = setup();
  assert.equal(say('var_peds'), 'var_peds = 1');
  assert.equal(say('var_peds=0'), 'var_peds = 0');
  assert.equal(traffic.isOn('peds'), false);
  assert.equal(say('var_perf = 1'), 'var_perf = 1');
  assert.ok(fps.isOn(), 'the frame rate comes with it');
  assert.equal(say('var_perf=2'), 'var_perf = 2');
  assert.ok(fps.isOn());
  assert.match(say('var_perf=3'), /^cannot set/);
  assert.equal(say('var_perf=0'), 'var_perf = 0');
  assert.ok(!fps.isOn());
  assert.equal(say('var_fps=1'), 'unknown variable: var_fps');
  assert.equal(say('var_view=900'), 'var_view = 900');
  assert.equal(say('var_radius=200'), 'var_radius = 200');
  assert.equal(traffic.radius(), 200);
  assert.equal(say('var_vehicle=bicycle'), 'var_vehicle = bicycle');
  assert.equal(garage.current.name, 'bicycle');
  assert.match(say('help'), /var_name=value/);
});

test('bad input changes nothing', () => {
  const { say, variables } = setup();
  const snapshot = () => Object.values(variables).map((v) => v.get());
  const before = snapshot();
  for (const bad of ['var_peds=2', 'var_peds=', 'var_view=5', 'var_radius=9999', 'var_radius=x',
    'var_vehicle=tank', 'var_engine=-1', 'var_engine=nope', 'var_nothing=1', 'var_toString=1', 'constructor'])
    assert.match(say(bad), /cannot set|unknown/, bad);
  assert.deepEqual(snapshot(), before);
});

test('tuning is remembered for each vehicle type', () => {
  const { say, garage } = setup();
  say('var_engine=5000');
  say('var_walk=4'); // only the walker has this, so it can be set from the car
  say('var_vehicle=bicycle');
  assert.equal(garage.current.tune.engine, 140);
  say('var_vehicle=car');
  assert.equal(garage.current.tune.engine, 5000);
  assert.equal(say('var_climb'), 'var_climb = 18');
  say('var_vehicle=spaceplane');
  assert.equal(say('var_engine'), 'var_engine = -', 'car, motorbike or bicycle: ambiguous');
  assert.equal(say('var_walk'), 'var_walk = 4');
});

test('tab completion lists matches and cycles both ways', () => {
  const menu = createCompletion(['var_cars', 'var_car_radius', 'var_peds', 'tp']);
  assert.ok(menu.open('var_'));
  assert.equal(menu.matches.length, 3);
  assert.deepEqual([menu.move(1), menu.move(1), menu.move(1), menu.move(1)],
    ['var_cars', 'var_car_radius', 'var_peds', 'var_cars']);
  assert.equal(menu.move(-1), 'var_peds');
  assert.ok(menu.open('var_car'));
  assert.equal(menu.move(-1), 'var_car_radius');
  assert.ok(!menu.open('zzz'));
});

test('tab completion matches any part of a name, prefixes first', () => {
  const menu = createCompletion(['var_cars', 'var_car_radius', 'var_ped_radius', 'reset', 'pos']);
  assert.ok(menu.open('radius'));
  assert.deepEqual(menu.matches, ['var_car_radius', 'var_ped_radius']);
  assert.ok(menu.open('RE'));
  assert.deepEqual(menu.matches, ['reset']);
  assert.ok(menu.open('s'));
  assert.deepEqual(menu.matches, ['var_cars', 'var_car_radius', 'var_ped_radius', 'reset', 'pos'].filter((n) => n.includes('s')));
  assert.ok(menu.open('p'));
  assert.deepEqual(menu.matches, ['pos', 'var_ped_radius']);
});

test('the console list is wide enough for the longest name', async () => {
  const { createConsole } = await import('../src/console.js');
  const set = {};
  const element = () => ({
    hidden: true, textContent: '', value: '', style: { setProperty: (k, v) => { set[k] = v; } },
    addEventListener() {}, querySelector: () => element(), replaceChildren() {}, append() {}, focus() {}, blur() {},
  });
  const page = new Map();
  const before = { document: globalThis.document, addEventListener: globalThis.addEventListener };
  globalThis.document = { getElementById: (id) => (page.has(id) ? page.get(id) : page.set(id, element()).get(id)), createElement: element };
  globalThis.addEventListener = () => {};
  try {
    const { variables } = setup();
    const longest = Math.max(...Object.keys(variables).map((name) => name.length));
    createConsole({}, variables, () => {});
    assert.ok(Object.keys(variables).includes('var_destructible_radius'));
    assert.ok(parseInt(set['--name'], 10) > longest, `${set['--name']} for names up to ${longest}`);
  } finally {
    Object.assign(globalThis, before);
  }
});
