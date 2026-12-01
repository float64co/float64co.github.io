// The square city, as a "map": everything the game needs to know about the
// streets it is played on. maps/london.js answers the same questions for London.
import { generateCity, nearestSite, block, PITCH, ROAD, SIZE, BLOCKS, SEED } from '../city.js';
import { greenWays } from '../greens.js';
import { buildWorld } from '../world.js';
import { createTrafficSim } from '../traffic-sim.js';
import { createAirTraffic } from '../air-traffic.js';
import { wallsBetween } from '../walls.js';
import { signal } from '../signals.js';
import { roadSpot } from '../garage.js';
import { waypoint, kerbside } from '../police.js';
import { polePlace, poleKey, lampPlace, lampKey, hasLamp, APPROACHES } from '../poles.js';

const EDGE = BLOCKS / 2 - 1; // outermost junction traffic uses
const line = (v) => Math.round(v / PITCH) * PITCH;
const clamp = (v) => Math.max(-EDGE, Math.min(EDGE, v));

// The traffic lights and street lamps standing at junction (i, j).
function atJunction(i, j, lit, found) {
  if (lit) {
    APPROACHES.forEach((approach, k) => found.push({
      key: poleKey(i, j, k), kind: 'light', yaw: 0, ...polePlace(i, j, approach), i, j, axis: approach[0] ? 0 : 1,
    }));
  }
  for (let n = 0; n < 4; n++) {
    if (hasLamp(i, j, n)) found.push({ key: lampKey(i, j, n), kind: 'lamp', ...lampPlace(i, j, n) });
  }
}

export const furniture = {
  // Those that might be close to p.
  around(p, lit = true) {
    const found = [];
    const ci = Math.round(p.x / PITCH);
    const cj = Math.round(p.z / PITCH);
    for (let i = Math.max(-EDGE, ci - 1); i <= Math.min(EDGE, ci + 1); i++)
      for (let j = Math.max(-EDGE, cj - 1); j <= Math.min(EDGE, cj + 1); j++) atJunction(i, j, lit, found);
    return found;
  },
  // Those to draw: of one kind, within `radius` of the focus.
  within(focus, radius, kind) {
    const found = [];
    const ci = Math.round(focus.x / PITCH);
    const cj = Math.round(focus.z / PITCH);
    const span = Math.ceil(radius / PITCH) + 1;
    for (let i = clamp(ci - span); i <= clamp(ci + span); i++)
      for (let j = clamp(cj - span); j <= clamp(cj + span); j++) {
        const here = [];
        atJunction(i, j, kind === 'light', here);
        for (const item of here) {
          const centre = kind === 'light' ? { x: i * PITCH, z: j * PITCH } : item;
          if (item.kind === kind && Math.hypot(centre.x - focus.x, centre.z - focus.z) <= radius) found.push(item);
        }
      }
    return found;
  },
  colour: (light, sim) => signal(light.i, light.j, light.axis, sim.time).colour,
  // The most of one kind that can be within `radius`.
  most: (radius) => Math.ceil(Math.PI * (radius / PITCH + 2) ** 2) * 4,
};

// Parks take up a whole block, up to the road.
const parks = new Map();
function green(x, z) {
  const i = Math.floor((x + SIZE / 2) / PITCH);
  const j = Math.floor((z + SIZE / 2) / PITCH);
  if (i < 0 || j < 0 || i >= BLOCKS || j >= BLOCKS) return false;
  const key = i * BLOCKS + j;
  if (!parks.has(key)) parks.set(key, block(i, j));
  const b = parks.get(key);
  return b.park && Math.abs(x - b.x) <= (PITCH - ROAD) / 2 && Math.abs(z - b.z) <= (PITCH - ROAD) / 2;
}

export const roads = {
  waypoint,
  kerbside,
  // The nearest point on a road's centre line, and which way the road runs.
  nearest(p) {
    const alongZ = Math.abs(p.x - line(p.x)) < Math.abs(p.z - line(p.z));
    const x = alongZ ? line(p.x) : p.x;
    const z = alongZ ? p.z : line(p.z);
    return { x, z, distance: Math.hypot(p.x - x, p.z - z), hx: alongZ ? 0 : 1, hz: alongZ ? 1 : 0 };
  },
  // Somewhere on a road `distance` from the player, facing them, or null.
  spawn(player, distance, random) {
    const sign = random() < 0.5 ? -1 : 1;
    const vertical = random() < 0.5;
    const x = vertical ? line(player.x) : player.x + sign * distance;
    const z = vertical ? player.z + sign * distance : line(player.z);
    if (Math.max(Math.abs(x), Math.abs(z)) > SIZE / 2 - PITCH) return null;
    const yaw = vertical ? (sign > 0 ? Math.PI : 0) : (sign > 0 ? -Math.PI / 2 : Math.PI / 2);
    return { x, y: 0.8, z, yaw };
  },
};

roads.green = green;
roads.overGreen = greenWays({
  green,
  blocked: () => false, // a park block has no buildings, and there is no water
  street: (x, z) => Math.min(Math.abs(x - line(x)), Math.abs(z - line(z))) <= ROAD / 2 + 0.5,
  nearest: roads.nearest,
});

export const gridMap = () => ({
  name: 'city',
  label: `seed ${SEED}`,
  half: { x: SIZE / 2, z: SIZE / 2 },
  start: { x: 0, y: 1.5, z: PITCH / 2 },
  build: (scene, physics) => buildWorld(scene, physics, generateCity()),
  sim: (seed) => createTrafficSim(seed),
  air: createAirTraffic,
  walls: wallsBetween,
  // Is this spot inside a building?
  indoors: (x, z) => wallsBetween({ x, z }, { x, z }, 0.5)
    .some((w) => Math.abs(x - w.x) < w.halfW && Math.abs(z - w.z) < w.halfL),
  // How far the pavement is from the middle of the road at (x, z).
  verge: () => 8.5,
  site: nearestSite,
  roadSpot,
  roads,
  furniture,
  // Crashed drivers can find their way back into the traffic.
  recovers: true,
  pavement: 0.1,
});
