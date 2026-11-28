// The London traffic and pedestrian simulation (native/london.cpp, compiled to
// WebAssembly) with a JavaScript face. After editing the C++, run `npm run wasm`.
import binary from './wasm/london-wasm.js';
import { GREEN, AMBER, CLEAR } from './signals.js';

const module = await WebAssembly.compile(Uint8Array.from(atob(binary), (c) => c.charCodeAt(0)));
const CAR_FIELDS = ['id', 'x', 'z', 'hx', 'hz', 'speed', 'half', 'shade', 'halted']; // as in struct Car
const PED_FIELDS = ['id', 'x', 'z', 'hx', 'hz', 'pace', 'stride', 'shade', 'walking', 'hp', 'down', 'exposed']; // struct Ped
const COLOURS = ['green', 'amber', 'red'];

// A view of one row of numbers, with a property for each name.
function rowClass(fields) {
  class Row {
    constructor(data) { this.data = data; }
  }
  fields.forEach((name, k) => Object.defineProperty(Row.prototype, name, {
    get() { return this.data[k]; },
    set(value) { this.data[k] = value; },
  }));
  return Row;
}
const Car = rowClass(CAR_FIELDS);
const Ped = rowClass(PED_FIELDS);

// network: from buildLanes(). signals and walks: from buildSignals() and
// buildWalks(), or left out.
export function createLondonSim({ junctions, lanes }, seed = 1337, { signals, walks } = {}) {
  const wasm = new WebAssembly.Instance(module).exports;
  wasm.init(seed >>> 0);
  wasm.set_signals(GREEN, AMBER, CLEAR);
  junctions.forEach(([x, z], n) => wasm.set_node(n, x, z));
  lanes.forEach((lane, n) => {
    wasm.add_lane(lane.to, lane.speed, signals?.light[n] ?? -1);
    for (const [x, z] of lane.points) wasm.add_point(x, z);
  });
  lanes.forEach((lane, n) => lane.next.forEach((next) => wasm.add_next(n, next)));
  if (wasm.lanes_length() !== lanes.length) throw new Error('the road network is too big for the simulation');
  for (const path of walks?.paths ?? []) {
    wasm.add_path(path.light, path.crossing ? 1 : 0, path.exposed ? 1 : 0);
    for (const [x, z] of path.points) wasm.add_path_point(x, z);
  }
  walks?.paths.forEach((path, n) => path.ends.forEach((ways, direction) => {
    for (const way of ways) wasm.add_onward(n, direction, way);
  }));
  if (walks && wasm.paths_length() !== walks.paths.length) throw new Error('too many pavements for the simulation');

  const obstacles = new Float64Array(wasm.memory.buffer, wasm.obstacle_data(), wasm.obstacle_capacity() * 9);
  // Stable objects in a list that follows the C++ one. This runs every step for
  // well over a thousand things, so it makes nothing new unless something is.
  function follow(View, length, stride, listAt, dataAt, most) {
    const list = new Int32Array(wasm.memory.buffer, listAt, most);
    const rows = new Array(most);  // slot -> its numbers
    const views = new Array(most); // slot -> { id, item } there last time
    let live = [];
    let tick = 0;
    const items = [];
    // Anything gone keeps its last values.
    const detach = (item) => {
      if (!item.detached) item.data = item.data.slice();
      item.detached = true;
    };
    return {
      items,
      sync() {
        tick++;
        const count = length();
        items.length = count;
        for (let n = 0; n < count; n++) {
          const slot = list[n];
          const data = rows[slot] ??= new Float64Array(wasm.memory.buffer, dataAt + slot * stride * 8, stride);
          let item = views[slot];
          if (!item || item.detached || item.key !== data[0]) {
            item = new View(data);
            item.key = data[0];
            item.detached = false;
            views[slot] = item;
          }
          item.seen = tick;
          items[n] = item;
        }
        for (const item of live) if (item.seen !== tick) detach(item);
        live.length = count;
        for (let n = 0; n < count; n++) live[n] = items[n];
      },
      detach,
    };
  }
  const cars = follow(Car, wasm.cars_length, wasm.car_stride(), wasm.car_list(), wasm.car_data(), wasm.max_cars());
  const peds = follow(Ped, wasm.peds_length, wasm.ped_stride(), wasm.ped_list(), wasm.ped_data(), wasm.max_peds());
  const sync = () => {
    cars.sync();
    peds.sync();
  };

  return {
    cars: cars.items,
    peds: peds.items,
    setLimits({ count, near, max, keep }) { wasm.set_limits(count, near, max, keep); },
    setPedLimits({ count, near, max, keep }) { wasm.set_ped_limits(count, near, max, keep); },
    // 'green', 'amber' or 'red', for light number `light`.
    colour: (light) => COLOURS[wasm.light_colour(light)],
    // obstacles: [{ x, z, r }] for cars to stop for and people to step round.
    step(dt, focus, blocks = []) {
      const count = Math.min(blocks.length, wasm.obstacle_capacity());
      for (let n = 0; n < count; n++) {
        const { x, z, r, vx = 0, vz = 0, hx = 0, hz = 1, halfL = 0, halfW = 0 } = blocks[n];
        obstacles.set([x, z, r, vx, vz, hx, hz, halfL, halfW], n * 9);
      }
      wasm.step(dt, focus.x, focus.z, count);
      sync();
    },
    take(car) {
      // Keep its numbers before the slot is reused.
      cars.detach(car);
      wasm.remove_car(car.id);
      sync();
    },
    knock(ped) { wasm.knock(ped.id); },
    halt(car) { wasm.halt(car.id); },
    removePed(ped) {
      peds.detach(ped);
      wasm.remove_ped_id(ped.id);
      sync();
    },
    getUp(ped, x, z) { wasm.get_up(ped.id, x, z); },
    dropDriver({ x, z, hx, hz, shade }) {
      const id = wasm.drop_driver(x, z, hx, hz, shade);
      sync();
      return peds.items.find((p) => p.id === id) ?? null;
    },
    alarm(x, z, reach) { wasm.alarm(x, z, reach); },
    clearPeds() {
      wasm.clear_peds();
      sync();
    },
    clear() {
      wasm.clear();
      sync();
    },
  };
}
