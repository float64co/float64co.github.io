import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readLondon, nearestOnSegment } from '../src/london-data.js';
import { buildLanes, offsetLeft, trim, lengthOf } from '../src/london-lanes.js';
import { createLondonSim } from '../src/london-sim.js';

const raw = JSON.parse(readFileSync(new URL('../public/london/map.json', import.meta.url)));
const city = readLondon(raw);
const network = buildLanes(raw.graph);
const DT = 1 / 60;
const LIMITS = { count: 300, near: 100, max: 450, keep: 550 };

test('lanes keep to the left and stop short of junctions', () => {
  // Heading north (-z), the left is west (-x).
  const [[x]] = offsetLeft([[0, 0], [0, -10]], 3);
  assert.equal(x, -3);
  const cut = trim([[0, 0], [10, 0], [10, 10]], 4, 6);
  assert.deepEqual(cut, [[4, 0], [10, 0], [10, 4]]);
  assert.equal(lengthOf(cut), 10);

  assert.ok(network.lanes.length > 8000, `${network.lanes.length}`);
  const oneway = network.lanes.filter((l) => l.oneway);
  assert.ok(oneway.length > 2000);
  // Every lane leads somewhere, so no car can be trapped.
  assert.ok(network.lanes.every((l) => l.next.length > 0));
  for (const lane of network.lanes) {
    for (const n of lane.next) assert.equal(network.lanes[n].from, lane.to);
  }
  // A one-way stretch has a lane in one direction only.
  const ways = new Map();
  for (const l of network.lanes) ways.set(l.edge, (ways.get(l.edge) ?? 0) + 1);
  assert.ok(oneway.every((l) => ways.get(l.edge) === 1));
});

function run(seconds, focus = { x: -1380, z: -80 }, seed = 5) {
  const sim = createLondonSim(network, seed);
  sim.setLimits(LIMITS);
  for (let i = 0; i < seconds * 60; i++) sim.step(DT, focus);
  return sim;
}

// Distance from the middle of the nearest road, and that road's direction there.
function road(x, z) {
  let best = { distance: Infinity };
  for (const s of city.segmentsNear(x, z)) {
    if (s.road.kind === 'pedestrian') continue;
    const found = nearestOnSegment(x, z, s.a, s.b);
    if (found.distance < best.distance) best = { ...found, ...s };
  }
  return best;
}

test('cars and buses fill the streets, stay on them and keep moving', () => {
  const focus = { x: -1380, z: -80 };
  const sim = createLondonSim(network, 9);
  sim.setLimits(LIMITS);
  let samples = 0;
  let moving = 0;
  let off = 0;
  let overlapping = 0;
  let buses = 0;
  const seen = new Map(); // id -> where it was
  let travelled = 0;
  for (let i = 0; i < 240 * 60; i++) {
    sim.step(DT, focus);
    if (i % 60) continue;
    for (const [n, car] of sim.cars.entries()) {
      samples++;
      if (car.speed > 1) moving++;
      if (car.half > 3) buses++;
      const before = seen.get(car.id);
      if (before) travelled += Math.hypot(car.x - before[0], car.z - before[1]);
      seen.set(car.id, [car.x, car.z]);
      const r = road(car.x, car.z);
      if (!(r.distance < (r.road?.width ?? 0) / 2 + 2.5)) off++;
      for (const other of sim.cars.slice(n + 1))
        if (Math.hypot(car.x - other.x, car.z - other.z) < 1.5) overlapping++;
    }
  }
  const result = {
    cars: sim.cars.length, moving: moving / samples, off: off / samples,
    overlapping: overlapping / samples, buses: buses / samples, travelled: travelled / samples,
  };
  console.log(result);
  assert.ok(result.cars > LIMITS.count * 0.85, `only ${result.cars}`);
  assert.ok(result.moving > 0.55, `gridlock: ${result.moving}`);
  assert.ok(result.off < 0.01, `off the road: ${result.off}`);
  assert.ok(result.overlapping < 0.02, `driving through one another: ${result.overlapping}`);
  assert.ok(result.buses > 0.03 && result.buses < 0.12);
});

test('on one-way streets everyone goes the same way; on others they keep left', () => {
  const sim = run(60);
  let oneway = 0;
  let wrong = 0;
  let twoway = 0;
  let right = 0;
  for (let i = 0; i < 30 * 60; i++) {
    sim.step(DT, { x: -1380, z: -80 });
    if (i % 30) continue;
    for (const car of sim.cars) {
      const r = road(car.x, car.z);
      if (!r.road || r.distance > r.road.width / 2) continue;
      const [dx, dz] = [r.b[0] - r.a[0], r.b[1] - r.a[1]];
      const length = Math.hypot(dx, dz);
      // Only mid-stretch on a straight, where which road it is can't be mistaken.
      if (length < 40 || Math.hypot(r.x - r.a[0], r.z - r.a[1]) < 12 || Math.hypot(r.x - r.b[0], r.z - r.b[1]) < 12) continue;
      const along = (car.hx * dx + car.hz * dz) / length;
      if (Math.abs(along) < 0.97) continue;
      if (r.road.oneway) {
        oneway++;
        if (along < 0) wrong++;
      } else {
        // To the left of the heading is (hz, -hx).
        const side = (car.x - r.x) * car.hz - (car.z - r.z) * car.hx;
        if (Math.abs(side) < 0.8) continue;
        twoway++;
        if (side < 0) right++;
      }
    }
  }
  console.log({ oneway, wrong, twoway, right });
  assert.ok(oneway > 200 && twoway > 200);
  assert.ok(wrong / oneway < 0.01, `${wrong} of ${oneway} the wrong way`);
  assert.ok(right / twoway < 0.01, `${right} of ${twoway} on the right`);
});

test('they stop for something in the road, and can be taken out', () => {
  const sim = run(20);
  const car = sim.cars.find((c) => c.speed > 6);
  const block = { x: car.x + car.hx * 14, z: car.z + car.hz * 14, r: 1.5 };
  for (let i = 0; i < 5 * 60; i++) sim.step(DT, { x: -1380, z: -80 }, [block]);
  assert.ok(Math.hypot(car.x - block.x, car.z - block.z) > 3, 'drove through it');
  const id = car.id;
  sim.take(car);
  assert.ok(!sim.cars.some((c) => c.id === id));
  sim.clear();
  assert.equal(sim.cars.length, 0);
});

const { buildSignals } = await import('../src/london-signals.js');
const { buildWalks } = await import('../src/london-walks.js');
const signals = buildSignals(raw.signals, network);
const walks = buildWalks(raw.graph, signals);

function busy(seed = 3) {
  const sim = createLondonSim(network, seed, { signals, walks });
  sim.setLimits(LIMITS);
  sim.setPedLimits({ count: 900, near: 100, max: 450, keep: 550 });
  return sim;
}

test('traffic lights stand where London has them, in two phases that never both go', () => {
  const lit = signals.light.filter((l) => l >= 0);
  assert.ok(signals.clusters > 150 && lit.length > 500, `${signals.clusters} controllers, ${lit.length} approaches`);
  const sim = busy();
  const controllers = [...new Set(lit.map((l) => l >> 1))].slice(0, 60);
  let greens = 0;
  for (let i = 0; i < 80 * 60; i++) {
    sim.step(DT, { x: 0, z: 0 });
    if (i % 30) continue;
    for (const c of controllers) {
      const pair = [sim.colour(c * 2), sim.colour(c * 2 + 1)];
      assert.ok(pair.includes('red'), `both ways open at ${c}: ${pair}`);
      greens += pair.includes('green') ? 1 : 0;
    }
  }
  assert.ok(greens > 0);
  assert.ok(walks.paths.some((p) => p.crossing && p.light >= 0), 'no signalled crossings');
});

test('cars stop at red lights, and traffic still flows', () => {
  const sim = busy();
  const focus = { x: -1380, z: -80 };
  for (let i = 0; i < 30 * 60; i++) sim.step(DT, focus);
  // The end of each lane with a light.
  const ends = network.lanes.map((lane, n) => ({ light: signals.light[n], p: lane.points.at(-1), q: lane.points.at(-2) }))
    .filter((e) => e.light >= 0);
  let ran = 0;
  let passed = 0;
  let samples = 0;
  let moving = 0;
  const before = new Map();
  for (let i = 0; i < 120 * 60; i++) {
    sim.step(DT, focus);
    if (i % 6) continue;
    for (const car of sim.cars) {
      samples++;
      if (car.speed > 1) moving++;
      for (const e of ends) {
        if (Math.abs(car.x - e.p[0]) > 8 || Math.abs(car.z - e.p[1]) > 8) continue;
        const d = Math.hypot(e.p[0] - e.q[0], e.p[1] - e.q[1]) || 1;
        const [hx, hz] = [(e.p[0] - e.q[0]) / d, (e.p[1] - e.q[1]) / d];
        if (car.hx * hx + car.hz * hz < 0.9 || Math.abs((car.x - e.p[0]) * hz - (car.z - e.p[1]) * hx) > 1) continue;
        const along = (car.x - e.p[0]) * hx + (car.z - e.p[1]) * hz;
        const key = `${car.id} ${e.light} ${e.p}`;
        const was = before.get(key);
        // Crossed the stop line since last looked?
        if (was !== undefined && was < -0.5 && along >= -0.5 && car.speed > 4) {
          passed++;
          if (sim.colour(e.light) === 'red') ran++;
        }
        before.set(key, along);
      }
    }
  }
  console.log({ passed, ran, moving: moving / samples });
  assert.ok(passed > 100);
  assert.ok(ran / passed < 0.06, `${ran} of ${passed} ran a red`);
  assert.ok(moving / samples > 0.4, 'gridlock');
});

test('people fill the pavements, keep off the road mostly, and apart', () => {
  const sim = busy(11);
  const focus = { x: -1380, z: -80 };
  for (let i = 0; i < 20 * 60; i++) sim.step(DT, focus);
  let samples = 0;
  let road = 0;
  let close = 0;
  const first = new Map(sim.peds.map((p) => [p.id, [p.x, p.z]]));
  for (let i = 0; i < 40 * 60; i++) {
    sim.step(DT, focus);
    if (i % 120) continue;
    for (const [n, ped] of sim.peds.entries()) {
      samples++;
      if (city.onRoad(ped.x, ped.z, -1)) road++;
      for (const other of sim.peds.slice(n + 1))
        if (Math.abs(other.x - ped.x) < 0.4 && Math.hypot(other.x - ped.x, other.z - ped.z) < 0.35) close++;
    }
  }
  const walked = sim.peds.filter((p) => first.has(p.id))
    .map((p) => Math.hypot(p.x - first.get(p.id)[0], p.z - first.get(p.id)[1]));
  const result = { people: sim.peds.length, road: road / samples, close: close / samples, walked: walked.reduce((a, b) => a + b, 0) / walked.length };
  console.log(result);
  assert.ok(result.people > 800);
  assert.ok(result.road < 0.2, `in the road ${result.road}`);
  assert.ok(result.close < 0.02, `on top of one another ${result.close}`);
  assert.ok(result.walked > 15, 'standing about');
});

test('knocked over, they lie where they fall, get up, and flee a fright', () => {
  const sim = busy();
  const focus = { x: -1380, z: -80 };
  for (let i = 0; i < 10 * 60; i++) sim.step(DT, focus);
  const ped = [...sim.peds].sort((a, b) => Math.hypot(a.x - focus.x, a.z - focus.z) - Math.hypot(b.x - focus.x, b.z - focus.z))[0];
  sim.knock(ped);
  const at = [ped.x, ped.z];
  for (let i = 0; i < 120; i++) sim.step(DT, focus);
  assert.deepEqual([ped.x, ped.z, ped.down], [...at, 1]);
  sim.getUp(ped, ped.x + 1, ped.z);
  sim.step(DT, focus);
  assert.equal(ped.down, 0);
  const near = sim.peds.filter((p) => Math.hypot(p.x - ped.x, p.z - ped.z) < 30);
  const [x, z] = [ped.x, ped.z];
  const gap = () => near.reduce((sum, p) => sum + Math.hypot(p.x - x, p.z - z), 0) / near.length;
  const before = gap();
  sim.alarm(x, z, 30);
  for (let i = 0; i < 4 * 60; i++) sim.step(DT, focus);
  assert.ok(gap() > before + 3, `${before} to ${gap()}`);
});

test('drivers brake for people crossing, so hardly anyone is run over', () => {
  const sim = busy(21);
  const focus = { x: -1380, z: -80 };
  for (let i = 0; i < 20 * 60; i++) sim.step(DT, focus);
  let struck = 0;
  const hit = new Set();
  for (let i = 0; i < 60 * 60; i++) {
    sim.step(DT, focus);
    if (i % 6) continue;
    for (const car of sim.cars) {
      if (car.speed < 5) continue;
      for (const ped of sim.peds) {
        const dx = ped.x - car.x;
        const dz = ped.z - car.z;
        if (Math.abs(dx) > 6 || Math.abs(dz) > 6 || hit.has(ped.id)) continue;
        const along = dx * car.hx + dz * car.hz;
        if (along > car.half * 0.6 && along < car.half && Math.abs(dz * car.hx - dx * car.hz) < 0.9) {
          hit.add(ped.id);
          struck++;
        }
      }
    }
  }
  console.log({ struck });
  assert.ok(struck < 15, `${struck} run into in a minute`);
});

test('people jump out of the way of something fast, though not instantly', () => {
  const sim = busy();
  const focus = { x: -1380, z: -80 };
  for (let i = 0; i < 20 * 60; i++) sim.step(DT, focus);
  const near = [...sim.peds].filter((p) => !p.exposed)
    .sort((a, b) => Math.hypot(a.x - focus.x, a.z - focus.z) - Math.hypot(b.x - focus.x, b.z - focus.z)).slice(0, 30);
  let dodged = 0;
  for (const ped of near) {
    // A car coming straight at where they are, at 20 m/s.
    const [x, z] = [ped.x, ped.z];
    let from = x - 18;
    let closest = Infinity;
    for (let i = 0; i < 54; i++) {
      from += 20 * DT;
      sim.step(DT, focus, [{ x: from, z, r: 1.2, vx: 20, vz: 0 }]);
      if (Math.abs(from - ped.x) < 1) closest = Math.min(closest, Math.abs(ped.z - z));
    }
    if (closest > 1) dodged++;
  }
  console.log({ dodged, of: near.length });
  assert.ok(dodged > near.length * 0.5, `only ${dodged} got out of the way`);
});
