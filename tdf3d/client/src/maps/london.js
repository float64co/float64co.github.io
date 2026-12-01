// Real central London, as a "map": it answers the same questions as the square
// city (maps/grid.js), so the same game is played on it.
import { readLondon, nearestOnSegment, inRing } from '../london-data.js';
import { buildLondon } from '../london-world.js';
import { buildLanes } from '../london-lanes.js';
import { buildSignals } from '../london-signals.js';
import { buildWalks } from '../london-walks.js';
import { buildRoutes } from '../london-routes.js';
import { airRoutes, londonAirCars } from '../london-air.js';
import { createLondonTrafficSim } from '../london-traffic-sim.js';
import { buildSights, siteSpots } from '../london-sights.js';
import { clearForLandmarks, landmarkFootprints } from '../london-landmarks.js';
import { createAirTraffic } from '../air-traffic.js';
import { SEED } from '../city.js';
import { greenWays } from '../greens.js';

const START = { x: -1380, z: -80 }; // by Trafalgar Square
const LAMP_SPACING = 32;
const FURNITURE_CELL = 40;
const WALL_CELL = 40;

// Traffic lights at the stop lines, and street lamps along the pavements.
function placeFurniture(city, graph, network, signals, edges) {
  const items = [];
  network.lanes.forEach((lane, n) => {
    const light = signals.light[n];
    if (light < 0) return;
    const [[ax, az], [bx, bz]] = lane.points.slice(-2);
    const length = Math.hypot(bx - ax, bz - az) || 1;
    const width = graph.edges[lane.edge][2];
    // From the middle of the lane out to the kerb: lanes of a two way road
    // are already some way to the left.
    const out = width / 2 + 0.6 - (lane.oneway ? 0 : Math.min(3.2, width / 4 + 0.3));
    const x = bx + ((bz - az) / length) * out;
    const z = bz - ((bx - ax) / length) * out;
    if (city.onRoad(x, z, -1)) return; // in some other road
    items.push({ key: `light ${n}`, kind: 'light', yaw: 0, x, z, light });
  });
  edges.forEach((edge, e) => {
    for (let s = LAMP_SPACING / 2, n = 0; s < edge.length; s += LAMP_SPACING, n++) {
      const k = Math.max(1, edge.along.findIndex((a) => a >= s));
      const [p, q] = [edge.points[k - 1], edge.points[k]];
      const length = edge.along[k] - edge.along[k - 1] || 1;
      const t = (s - edge.along[k - 1]) / length;
      const side = (n + e) % 2 ? 1 : -1;
      // Out from the middle of the road to this side.
      const [ox, oz] = [((q[1] - p[1]) / length) * side, (-(q[0] - p[0]) / length) * side];
      const x = p[0] + (q[0] - p[0]) * t + ox * (edge.width / 2 + 0.6);
      const z = p[1] + (q[1] - p[1]) * t + oz * (edge.width / 2 + 0.6);
      if (city.onRoad(x, z, 0)) continue;
      // The arm (local +x) reaches back over the road.
      items.push({ key: `lamp ${e} ${n}`, kind: 'lamp', x, z, yaw: Math.atan2(oz, -ox) });
    }
  });

  const cells = new Map();
  const cell = (v) => Math.floor(v / FURNITURE_CELL);
  for (const item of items) {
    const key = `${cell(item.x)},${cell(item.z)}`;
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(item);
  }
  return {
    items,
    around(p, lit = true) {
      const found = [];
      for (let i = cell(p.x) - 1; i <= cell(p.x) + 1; i++)
        for (let j = cell(p.z) - 1; j <= cell(p.z) + 1; j++)
          for (const item of cells.get(`${i},${j}`) ?? []) if (lit || item.kind === 'lamp') found.push(item);
      return found;
    },
    within(focus, radius, kind) {
      const found = [];
      for (let i = cell(focus.x - radius); i <= cell(focus.x + radius); i++)
        for (let j = cell(focus.z - radius); j <= cell(focus.z + radius); j++)
          for (const item of cells.get(`${i},${j}`) ?? [])
            if (item.kind === kind && Math.hypot(item.x - focus.x, item.z - focus.z) <= radius) found.push(item);
      return found;
    },
    colour: (light, sim) => sim.colour(light.light),
    most: () => 5000,
  };
}

// The walls of buildings as thin footprints, for people on foot to walk round.
function wallFinder(buildings) {
  const cells = new Map();
  const cell = (v) => Math.floor(v / WALL_CELL);
  for (const { ring } of buildings) {
    ring.forEach((a, n) => {
      const b = ring[(n + 1) % ring.length];
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (length < 0.3) return;
      const wall = {
        x: (a[0] + b[0]) / 2, z: (a[1] + b[1]) / 2,
        hx: (b[0] - a[0]) / length, hz: (b[1] - a[1]) / length, halfL: length / 2, halfW: 0.2, a, b,
      };
      for (let i = cell(Math.min(a[0], b[0])); i <= cell(Math.max(a[0], b[0])); i++)
        for (let j = cell(Math.min(a[1], b[1])); j <= cell(Math.max(a[1], b[1])); j++) {
          if (!cells.has(`${i},${j}`)) cells.set(`${i},${j}`, []);
          cells.get(`${i},${j}`).push(wall);
        }
    });
  }
  // Those within `room` of the line from a to b (or of a, if it is a long way).
  return function wallsBetween(a, b, room = 8) {
    const far = Math.hypot(b.x - a.x, b.z - a.z);
    const t = far > 30 ? 30 / far : 1;
    const end = { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
    const found = new Set();
    for (let i = cell(Math.min(a.x, end.x) - room); i <= cell(Math.max(a.x, end.x) + room); i++)
      for (let j = cell(Math.min(a.z, end.z) - room); j <= cell(Math.max(a.z, end.z) + room); j++)
        for (const wall of cells.get(`${i},${j}`) ?? []) {
          const near = nearestOnSegment(wall.x, wall.z, [a.x, a.z], [end.x, end.z]);
          if (near.distance < room + wall.halfL) found.add(wall);
        }
    return [...found];
  };
}

// Is a spot inside any of these buildings?
function insideFinder(buildings) {
  const cells = new Map();
  const cell = (v) => Math.floor(v / WALL_CELL);
  for (const { ring } of buildings) {
    const xs = ring.map((p) => p[0]);
    const zs = ring.map((p) => p[1]);
    for (let i = cell(Math.min(...xs)); i <= cell(Math.max(...xs)); i++)
      for (let j = cell(Math.min(...zs)); j <= cell(Math.max(...zs)); j++) {
        if (!cells.has(`${i},${j}`)) cells.set(`${i},${j}`, []);
        cells.get(`${i},${j}`).push(ring);
      }
  }
  return (x, z) => (cells.get(`${cell(x)},${cell(z)}`) ?? []).some((ring) => inRing(x, z, ring));
}

// Is a spot on the grass of a park?
function greenFinder(parks) {
  const boxed = parks.map((park) => ({
    ...park,
    low: [0, 1].map((k) => Math.min(...park.outer.map((p) => p[k]))),
    high: [0, 1].map((k) => Math.max(...park.outer.map((p) => p[k]))),
  }));
  return (x, z) => boxed.some(({ outer, holes, low, high }) => x >= low[0] && x <= high[0] && z >= low[1] && z <= high[1]
    && inRing(x, z, outer) && !holes.some((hole) => inRing(x, z, hole)));
}

// data: the parsed london/map.json.
export function londonMap(data) {
  const city = readLondon(data);
  // Landmarks take the place of the plain blocks the map has for them.
  const { kept, replaced } = clearForLandmarks(city.buildings);
  city.buildings = kept;
  const standing = [...kept, ...landmarkFootprints(replaced)];
  const network = buildLanes(city.graph);
  const signals = buildSignals(city.signals, network);
  const walks = buildWalks(city.graph, signals);
  const roads = buildRoutes(city.graph);
  const flying = londonAirCars(airRoutes(roads.edges));
  const sites = siteSpots(city);
  const furniture = placeFurniture(city, city.graph, network, signals, roads.edges);
  const indoors = insideFinder(standing);
  roads.green = greenFinder(city.parks);
  roads.overGreen = greenWays({
    green: roads.green,
    blocked: (x, z) => indoors(x, z) || city.inWater(x, z),
    street: (x, z) => {
      const at = roads.nearest({ x, z });
      return at.distance <= at.edge.width / 2 + 15; // and the open ground beside it
    },
    nearest: roads.nearest,
  });

  return {
    name: 'london',
    label: 'London',
    credit: '© OpenStreetMap contributors',
    city,
    network,
    signals,
    walks,
    half: { x: city.halfX, z: city.halfZ },
    start: city.roadSpot(START.x, START.z),
    build(scene, physics) {
      const world = buildLondon(scene, physics, city);
      buildSights(scene, physics, { ...city, buildings: standing }, roads.edges, replaced);
      return world;
    },
    sim: (seed = SEED) => createLondonTrafficSim(network, { signals, walks }, seed),
    air: (scene, knock, overlaps) => createAirTraffic(scene, knock, overlaps, 700, flying),
    walls: wallFinder(standing),
    indoors,
    verge: (x, z) => roads.nearest({ x, z }).edge.width / 2 + 1.3,
    replaced,
    // The nearest hospital or police station.
    site: (kind, x, z) => [...sites[kind]].sort((a, b) => Math.hypot(a.x - x, a.z - z) - Math.hypot(b.x - x, b.z - z))[0],
    sites,
    roadSpot: city.roadSpot,
    roads,
    furniture,
    recovers: false,
  };
}
