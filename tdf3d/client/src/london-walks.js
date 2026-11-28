// Where people walk: a pavement down each side of every road, and at each
// junction the corners and crossings that join them. Pure data.
//
// Returns { paths: [{ points, light, crossing, ends: [[ways], [ways]] }] }.
// A "way" is path * 2 + direction (0 forwards, 1 back), and ends[direction]
// lists the ways that can be taken on arriving.
import { offsetLeft, trim, lengthOf } from './london-lanes.js';
import { nearestOnSegment } from './london-data.js';

const OFF_KERB = 1.3; // metres from the edge of the road
const MOST_NEXT = 6;

export function buildWalks(graph, signals = null) {
  const places = [];
  for (let n = 0; n < graph.nodes.length; n += 2) places.push([graph.nodes[n] / 10, graph.nodes[n + 1] / 10]);
  const arms = places.map(() => []); // at each junction: the pavement ends there
  const paths = [];
  const points = []; // every path end: { path, end, at: [x, z] }

  const lines = graph.edges.map(([a, b, width, , , ...flat]) => {
    const line = [places[a]];
    for (let n = 0; n < flat.length; n += 2) line.push([flat[n] / 10, flat[n + 1] / 10]);
    line.push(places[b]);
    return { a, b, width, line };
  });
  const widest = new Array(places.length).fill(0);
  for (const { a, b, width } of lines) {
    widest[a] = Math.max(widest[a], width);
    widest[b] = Math.max(widest[b], width);
  }
  // Road segments by area, to ask whether a spot is in the road.
  const grid = new Map();
  const cell = (v) => Math.floor(v / 40);
  for (const { line, width } of lines) {
    for (let n = 1; n < line.length; n++) {
      const [p, q] = [line[n - 1], line[n]];
      for (let i = cell(Math.min(p[0], q[0]) - 8); i <= cell(Math.max(p[0], q[0]) + 8); i++)
        for (let j = cell(Math.min(p[1], q[1]) - 8); j <= cell(Math.max(p[1], q[1]) + 8); j++) {
          if (!grid.has(`${i},${j}`)) grid.set(`${i},${j}`, []);
          grid.get(`${i},${j}`).push([p, q, width]);
        }
    }
  }
  const inRoad = (x, z) => (grid.get(`${cell(x)},${cell(z)}`) ?? [])
    .some(([p, q, width]) => nearestOnSegment(x, z, p, q).distance < width / 2 - 0.5);
  // The share of a line's length that lies in some road.
  const overlap = (walk) => {
    let on = 0;
    let all = 0;
    for (let n = 1; n < walk.length; n++) {
      const [p, q] = [walk[n - 1], walk[n]];
      const length = Math.hypot(q[0] - p[0], q[1] - p[1]);
      for (let d = Math.min(1, length / 2); d < length; d += 2) {
        all++;
        if (inRoad(p[0] + ((q[0] - p[0]) * d) / length, p[1] + ((q[1] - p[1]) * d) / length)) on++;
      }
    }
    return all ? on / all : 0;
  };

  lines.forEach(({ a, b, width, line }, edge) => {
    if (lengthOf(line) < 1) return;
    for (const side of [1, -1]) {
      const shifted = offsetLeft(line, side * (width / 2 + OFF_KERB));
      const whole = lengthOf(shifted);
      // Stop short of whatever crosses at either end.
      const back = (node) => Math.min(widest[node] / 2 + 2.5, whole * 0.4);
      const walk = trim(shifted, back(a), back(b));
      // No pavement where it would be in the road, as between the two halves of
      // a dual carriageway.
      if (walk.length < 2 || overlap(walk) > 0.3) continue;
      const path = paths.push({ points: walk, crossing: false, light: -1, ends: [[], []] }) - 1;
      arms[a].push({ path, end: 0, edge, at: walk[0] });
      arms[b].push({ path, end: 1, edge, at: walk.at(-1) });
    }
  });

  // Which lights govern the traffic on an edge, at a junction.
  const lightAt = (junction, edge) => signals?.edgeLight.get(`${edge} ${junction}`) ?? -1;

  arms.forEach((ends, junction) => {
    if (!ends.length) return;
    const [cx, cz] = places[junction];
    ends.sort((p, q) => Math.atan2(p.at[1] - cz, p.at[0] - cx) - Math.atan2(q.at[1] - cz, q.at[0] - cx));
    // Round the junction: between the two sides of one road is a crossing,
    // between one road and the next just a corner.
    ends.forEach((from, n) => {
      const to = ends[(n + 1) % ends.length];
      if (from === to || (ends.length === 2 && n === 1 && from.edge !== to.edge)) return;
      if (Math.hypot(to.at[0] - from.at[0], to.at[1] - from.at[1]) < 0.1) return;
      const crossing = from.edge === to.edge;
      const link = paths.push({
        points: [from.at, to.at], crossing, light: crossing ? lightAt(junction, from.edge) : -1, ends: [[], []],
        // Drivers look out for anyone here: some corners cut across a side road.
        exposed: crossing || overlap([from.at, to.at]) > 0.15,
      }) - 1;
      points.push([from, link, 0], [to, link, 1]);
    });
  });

  // Join up: arriving at one end of a path, what leads away from there.
  const touching = new Map(); // "path end" -> ways that start there
  const add = (path, end, way) => {
    const key = `${path} ${end}`;
    if (!touching.has(key)) touching.set(key, []);
    touching.get(key).push(way);
  };
  for (const [arm, link, linkEnd] of points) {
    add(arm.path, arm.end, link * 2 + linkEnd);   // from the pavement on to the link
    add(link, linkEnd, arm.path * 2 + arm.end);   // and off the link on to the pavement
  }
  paths.forEach((path, n) => {
    // Going forwards you arrive at end 1; going back, at end 0.
    for (const direction of [0, 1]) {
      const end = 1 - direction;
      const onward = touching.get(`${n} ${end}`) ?? [];
      path.ends[direction] = (onward.length ? onward : [n * 2 + (1 - direction)]).slice(0, MOST_NEXT);
    }
  });
  return { paths };
}
