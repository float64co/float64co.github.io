import { createSimulation, STEP } from './simulation.js';

let paused = false;
const queue = [];
let sim = null;

function handle(msg) {
  switch (msg.type) {
    case 'grab': sim.grab(msg.index, msg.point); break;
    case 'drag': sim.drag(msg.point); break;
    case 'release': sim.release(); break;
    case 'pause': paused = msg.value; break;
    case 'assist': sim.assist = msg.value; break;
    case 'reset': sim.reset(msg.count); publish(); break;
    case 'add': sim.add(msg.spec); publish(); break;
    case 'remove': sim.remove(); publish(); break;
  }
}

function publish() {
  const state = sim.snapshot();
  postMessage({ type: 'state', state }, [state.buffer]);
}

onmessage = (e) => (sim ? handle(e.data) : queue.push(e.data));

createSimulation().then((created) => {
  sim = created;
  queue.splice(0).forEach(handle);
  publish();

  let last = performance.now();
  let pending = 0;
  setInterval(() => {
    const now = performance.now();
    pending = Math.min(pending + (now - last) / 1000, 0.1);
    last = now;
    if (paused) { pending = 0; return; }
    let stepped = false;
    for (; pending >= STEP; pending -= STEP) { sim.step(); stepped = true; }
    if (stepped) publish();
  }, 1000 / 60);
}).catch((err) => postMessage({ type: 'error', message: String(err) }));
