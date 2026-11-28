// London's simulation with the same face as the square city's (traffic-sim.js),
// so that everything built on that works in London too: crashes, shooting,
// punching, ragdolls, police and friends.
import { createLondonSim } from './london-sim.js';
import { limitsFor, RADIUS } from './traffic-sim.js';
import { PED_HP, HEADSHOT } from './weapons.js';
import { nearestOnSegment } from './london-data.js';

export const SHARE = { cars: 0.75, peds: 0.45 }; // of the square city's numbers
const BUMP = 1.5;     // m/s: a vehicle slower than this knocks nobody over
const GET_UP = 6;     // seconds on the ground
const FORGET = 150;   // metres: bodies further off are cleared away
const MOST_FALLEN = 40;
const SQUARE = 8;     // metres: bigger than half the longest vehicle

export function createLondonTrafficSim(network, extras, seed) {
  const london = createLondonSim(network, seed, extras);
  const enabled = { cars: true, peds: true };
  const fallen = []; // { ped, x, z, vx, vz, age, stays }
  const peds = [];   // those on their feet
  let radius = RADIUS.default;
  let time = 0;
  let hits = 0;
  let focusNow = { x: 0, z: 0 };

  function apply() {
    for (const [kind, set] of [['cars', london.setLimits], ['peds', london.setPedLimits]]) {
      const { count, near, max, keep } = limitsFor(kind, radius);
      set({ count: enabled[kind] ? Math.round(count * SHARE[kind]) : 0, near, max, keep });
    }
  }
  apply();

  // Give cars and people what the square city's have. A car is halted by being
  // given nothing to cruise at.
  const described = new WeakSet();
  function describePed(ped) {
    if (described.has(ped)) return;
    described.add(ped);
    Object.defineProperty(ped, 'onRoad', { get: () => ped.exposed !== 0 });
    ped.hp = PED_HP;
  }
  function describe(car) {
    if (described.has(car)) return;
    described.add(car);
    Object.defineProperties(car, {
      cruise: { get: () => (car.halted ? 0 : 10), set: (v) => { if (v === 0) london.halt(car); } },
      waited: { value: 0, writable: true },
      path: { value: false },
    });
  }

  function refresh() {
    london.cars.forEach(describe);
    peds.length = 0;
    const alive = new Set(london.peds);
    for (const ped of london.peds) {
      describePed(ped);
      if (!ped.down) peds.push(ped);
    }
    for (let n = fallen.length - 1; n >= 0; n--) if (!alive.has(fallen[n].ped)) fallen.splice(n, 1);
  }
  function lie(ped, vx, vz, stays = false) {
    if (fallen.length >= MOST_FALLEN) london.removePed(fallen.shift().ped);
    fallen.push({ ped, x: ped.x, z: ped.z, vx, vz, age: 0, stays });
    const n = peds.indexOf(ped);
    if (n >= 0) peds.splice(n, 1);
    hits++;
  }
  function knockOver(ped, vx, vz) {
    london.knock(ped);
    lie(ped, vx, vz);
    london.alarm(ped.x, ped.z, 12);
  }

  const within = (p, o, margin) => {
    const dx = p.x - o.x;
    const dz = p.z - o.z;
    return Math.abs(dx * o.hx + dz * o.hz) < o.halfL + margin && Math.abs(dz * o.hx - dx * o.hz) < o.halfW + margin;
  };

  function strike(obstacles, poles) {
    // A falling pole takes people with it.
    for (const pole of poles) {
      const speed = Math.max(Math.hypot(pole.avx, pole.avz), Math.hypot(pole.bvx, pole.bvz));
      if (speed < 2) continue;
      for (const ped of [...peds]) {
        const near = nearestOnSegment(ped.x, ped.z, [pole.ax, pole.az], [pole.bx, pole.bz]);
        if (near.distance < 0.5) knockOver(ped, (pole.avx + pole.bvx) / 2, (pole.avz + pole.bvz) / 2);
      }
    }
    // People by area, so that each vehicle only looks at those beside it.
    const near = new Map();
    for (const ped of peds) {
      const key = Math.floor(ped.x / SQUARE) * 65536 + Math.floor(ped.z / SQUARE);
      const list = near.get(key);
      if (list) list.push(ped);
      else near.set(key, [ped]);
    }
    function beside(x, z, act) {
      const i = Math.floor(x / SQUARE);
      const j = Math.floor(z / SQUARE);
      for (let a = i - 1; a <= i + 1; a++)
        for (let b = j - 1; b <= j + 1; b++)
          for (const ped of near.get(a * 65536 + b) ?? []) if (!ped.down) act(ped);
    }
    // A vehicle of the player's, or loose.
    for (const o of obstacles) {
      if (!o.vehicle || !(o.speed > BUMP)) continue;
      beside(o.x, o.z, (ped) => {
        if (within(ped, o, 0.3 + o.speed / 30)) knockOver(ped, o.vx, o.vz);
      });
    }
    // Traffic brakes for people, so only what is right in front of it.
    for (const car of london.cars) {
      const { speed } = car;
      if (speed < 4) continue;
      const { x, z, hx, hz, half } = car;
      beside(x, z, (ped) => {
        const dx = ped.x - x;
        const dz = ped.z - z;
        const along = dx * hx + dz * hz;
        if (along > half * 0.6 && along < half && Math.abs(dz * hx - dx * hz) < 1) knockOver(ped, hx * speed, hz * speed);
      });
    }
  }

  function tend(dt, obstacles) {
    for (let n = fallen.length - 1; n >= 0; n--) {
      const entry = fallen[n];
      entry.age += dt;
      const { ped } = entry;
      if (Math.hypot(entry.x - focusNow.x, entry.z - focusNow.z) > FORGET) {
        fallen.splice(n, 1);
        london.removePed(ped);
        continue;
      }
      const covered = () => obstacles.some((o) => o.vehicle && within(entry, o, 0.15));
      if (ped.hp <= 0 || entry.stays || entry.age < GET_UP || covered()) continue;
      london.getUp(ped, entry.x, entry.z);
      if (ped.down === 0) {
        fallen.splice(n, 1);
        peds.push(ped);
      } else entry.stays = true; // too far from the pavement to find the way back
    }
  }

  const sim = {
    get cars() { return london.cars; },
    peds,
    fallen,
    enabled,
    stats: { get stuck() { return 0; }, get hits() { return hits; } },
    get time() { return time; },
    get radius() { return radius; },
    colour: london.colour,
    setRadius(metres) {
      radius = metres;
      apply();
    },
    set(kind, on) {
      enabled[kind] = on;
      apply();
      if (!on && kind === 'cars') london.clear();
      if (!on && kind === 'peds') {
        london.clearPeds();
        fallen.length = 0;
      }
      refresh();
    },
    // How many cars are out of the traffic: nothing to do here.
    set crashed(count) {},
    returnCar: () => false,
    setPole() {},
    takeCar(car) {
      london.take(car);
      refresh();
    },
    alarm: london.alarm,
    dropDriver({ x, z, hx, hz, vx, vz, shade }) {
      const ped = london.dropDriver({ x, z, hx, hz, shade });
      if (!ped) return false;
      refresh();
      lie(ped, vx, vz, true);
      return true;
    },
    // The nearest standing person on a ray: { ped, distance, head } or null.
    raycast(from, dir, reach) {
      let best = null;
      const flat = dir.x * dir.x + dir.z * dir.z;
      for (const ped of peds) {
        const dx = ped.x - from.x;
        const dz = ped.z - from.z;
        const along = flat > 1e-9 ? (dx * dir.x + dz * dir.z) / flat : 0;
        const aside = (dx - dir.x * along) ** 2 + (dz - dir.z * along) ** 2;
        if (aside > 0.1) continue;
        const distance = along - Math.sqrt((0.1 - aside) / Math.max(flat, 1e-9));
        if (distance < 0 || distance > (best?.distance ?? reach)) continue;
        const y = from.y + dir.y * distance;
        if (y < 0 || y > 1.8) continue;
        best = { ped, distance, head: y > 1.42 };
      }
      return best;
    },
    damage(ped, amount, { head = false, vx = 0, vz = 0 } = {}) {
      ped.hp = Math.max(0, ped.hp - amount * (head ? HEADSHOT : 1));
      if (!ped.hp && !ped.down) knockOver(ped, vx, vz);
      return ped.hp;
    },
    clearNear(position, distance = 10) {
      for (const car of [...london.cars])
        if (Math.hypot(car.x - position.x, car.z - position.z) < distance + car.half) london.take(car);
      for (const ped of [...london.peds])
        if (Math.hypot(ped.x - position.x, ped.z - position.z) < distance / 3) london.removePed(ped);
      refresh();
    },
    // obstacles and poles: as for the square city's simulation.
    step(dt, focus, obstacles = [], poles = []) {
      time += dt;
      focusNow = { x: focus.x, z: focus.z };
      const blocks = [];
      for (const o of obstacles) {
        // A long one counts as a row of circles.
        const long = Math.max(0, (o.halfL ?? 0) - (o.halfW ?? 0));
        const r = o.vehicle ? o.halfW + 0.4 : o.r;
        for (const k of long > 0.8 ? [-1, 0, 1] : [0]) {
          const block = { x: o.x + (o.hx ?? 0) * long * k, z: o.z + (o.hz ?? 0) * long * k, r, vx: o.vx, vz: o.vz };
          // People get the vehicle's true shape, from its middle.
          if (o.vehicle) Object.assign(block, k ? { halfL: -1 } : { hx: o.hx, hz: o.hz, halfL: o.halfL, halfW: o.halfW });
          blocks.push(block);
        }
      }
      // Fallen poles are walked round.
      for (const { ax, az, bx, bz } of poles) {
        const pieces = Math.max(1, Math.round(Math.hypot(bx - ax, bz - az) / 0.8));
        for (let k = 0; k <= pieces; k++)
          blocks.push({ x: ax + ((bx - ax) * k) / pieces, z: az + ((bz - az) * k) / pieces, r: 0.15 });
      }
      // Only so many can be told to it: the nearest matter most.
      const away = (b) => (b.x - focus.x) ** 2 + (b.z - focus.z) ** 2;
      blocks.sort((a, b) => away(a) - away(b));
      london.step(dt, focus, blocks);
      refresh();
      strike(obstacles, poles);
      tend(dt, obstacles);
    },
  };
  return sim;
}
