import test from 'node:test';
import assert from 'node:assert/strict';
import { createPerf } from '../src/perf.js';
import { createPerfChart } from '../src/perf-chart.js';

test('averages each section over the frames, and does nothing while off', () => {
  let clock = 0;
  const element = { hidden: true, textContent: '' };
  const renderer = { info: { render: { calls: 12, triangles: 34000 } }, domElement: { width: 800, height: 600 } };
  const perf = createPerf(element, renderer, () => clock);
  const work = (ms) => () => { clock += ms; return ms; };
  perf.frame();
  assert.equal(perf.time('a', work(3)), 3);
  assert.equal(element.textContent, '');

  perf.set(true);
  for (let n = 0; n < 40; n++) {
    perf.frame();
    perf.time('simulate', work(4));
    perf.time('simulate', work(2)); // twice in a frame
    perf.render(work(3));
    clock += 11; // waiting for the screen
  }
  assert.match(element.textContent, /frame 20\.0 ms \(worst 20\)/);
  assert.match(element.textContent, /simulate +6\.0/);
  assert.match(element.textContent, /submit drawing +3\.0/);
  assert.match(element.textContent, /idle\/waiting +11\.0/);
  assert.match(element.textContent, /graphics card +n\/a/);
  assert.match(element.textContent, /draw calls 12\ntriangles 34k\npixels 800x600/);
  perf.set(false);
  assert.ok(element.hidden);
});

test('level 2 charts each frame of the last five seconds', () => {
  let clock = 0;
  const drawn = [];
  let shown = false;
  const chart = { show: (on) => { shown = on; }, draw: (samples) => drawn.push(samples.map((s) => ({ ...s }))) };
  const perf = createPerf({}, {}, () => clock, chart);
  const run = (frames) => {
    for (let n = 0; n < frames; n++) {
      perf.frame();
      perf.time('simulate', () => { clock += 5; });
      clock += 15;
    }
  };
  perf.set(1);
  run(10);
  assert.ok(!shown && !drawn.length);
  perf.set(2);
  assert.ok(shown);
  run(400); // eight seconds
  const samples = drawn.at(-1);
  assert.ok(samples.length >= 250 && samples.length <= 251, `${samples.length} kept`);
  assert.deepEqual([samples.at(-1).ms, samples.at(-1).busy, samples.at(-1).gpu], [20, 5, null]);
  clock += 60000; // a long hitch, as after leaving the tab
  run(2);
  assert.equal(drawn.at(-1).length, 1);
  perf.set(0);
  assert.ok(!shown);
});

test('the chart draws its lines, and nothing without a canvas', () => {
  createPerfChart({}).draw([]);
  const calls = [];
  const context = new Proxy({}, { get: (_, name) => (...args) => calls.push([name, ...args]), set: () => true });
  const canvas = { getContext: () => context };
  const chart = createPerfChart(canvas, 2);
  assert.equal(canvas.width, 640);
  chart.draw([{ at: 0, ms: 20, busy: 5, gpu: 3 }, { at: 20, ms: 90, busy: 6, gpu: null }]);
  assert.ok(calls.every(([, ...args]) => args.every((a) => typeof a !== 'number' || Number.isFinite(a))));
  assert.ok(calls.some(([name, text]) => name === 'fillText' && text === '100'), 'scale fits the slowest');
});
