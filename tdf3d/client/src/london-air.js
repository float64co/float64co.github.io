// London's flying traffic: lanes over the long main roads, so that it never
// meets a building. As in the square city, where each car is depends only on
// the time. Pure data.
import { SPACING, SPEED, HEIGHT } from './air-traffic.js';

const MAIN = 10;       // metres wide
const SHORTEST = 350;  // a route worth flying
const ACROSS = 3.5;

const hash = (a, b) => {
  const n = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return n - Math.floor(n);
};

// edges: from buildRoutes().
export function airRoutes(edges) {
  const wide = edges.filter((e) => e.width >= MAIN);
  const at = new Map();
  for (const e of wide) for (const node of [e.a, e.b]) {
    if (!at.has(node)) at.set(node, []);
    at.get(node).push(e);
  }
  const used = new Set();
  const heading = (a, b) => Math.atan2(b[0] - a[0], b[1] - a[1]);
  // Follow the straightest road on from the end of `points`.
  function extend(points, node) {
    for (;;) {
      const now = heading(points.at(-2), points.at(-1));
      let best = null;
      for (const e of at.get(node) ?? []) {
        if (used.has(e)) continue;
        const line = e.a === node ? e.points : [...e.points].reverse();
        const bend = Math.abs(Math.atan2(Math.sin(heading(line[0], line[1]) - now), Math.cos(heading(line[0], line[1]) - now)));
        if (bend < (best?.bend ?? 0.6)) best = { e, line, bend };
      }
      if (!best) return;
      used.add(best.e);
      points.push(...best.line.slice(1));
      node = best.e.a === node ? best.e.b : best.e.a;
    }
  }
  const routes = [];
  for (const start of [...wide].sort((a, b) => b.length - a.length)) {
    if (used.has(start)) continue;
    used.add(start);
    const points = [...start.points];
    extend(points, start.b);
    points.reverse();
    extend(points, start.a);
    const along = [0];
    for (let n = 1; n < points.length; n++)
      along.push(along[n - 1] + Math.hypot(points[n][0] - points[n - 1][0], points[n][1] - points[n - 1][1]));
    if (along.at(-1) < SHORTEST) continue;
    const xs = points.map((p) => p[0]);
    const zs = points.map((p) => p[1]);
    const [first, last] = [points[0], points.at(-1)];
    routes.push({
      points, along, length: along.at(-1),
      // Crossing routes pass over and under.
      y: Math.abs(last[0] - first[0]) > Math.abs(last[1] - first[1]) ? HEIGHT.x : HEIGHT.z,
      box: [Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs)],
    });
  }
  return routes;
}

// The same shape of answer as airCars() in air-traffic.js.
export const londonAirCars = (routes) => (time, focus, radius) => {
  const found = [];
  routes.forEach((route, r) => {
    const [x0, z0, x1, z1] = route.box;
    if (focus.x < x0 - radius || focus.x > x1 + radius || focus.z < z0 - radius || focus.z > z1 + radius) return;
    const slots = Math.ceil(route.length / SPACING);
    const loop = slots * SPACING;
    for (const way of [1, -1]) {
      const speed = SPEED * (0.85 + 0.3 * hash(r, way));
      for (let n = 0; n < slots; n++) {
        const u = (((hash(way, r) * SPACING + way * speed * time + n * SPACING) % loop) + loop) % loop;
        if (u >= route.length) continue;
        let k = 1;
        while (k < route.along.length - 1 && route.along[k] < u) k++;
        const [a, b] = [route.points[k - 1], route.points[k]];
        const length = route.along[k] - route.along[k - 1] || 1;
        const t = (u - route.along[k - 1]) / length;
        const hx = (way * (b[0] - a[0])) / length;
        const hz = (way * (b[1] - a[1])) / length;
        // Keep to the left of the way of travel.
        const x = a[0] + (b[0] - a[0]) * t + hz * ACROSS;
        const z = a[1] + (b[1] - a[1]) * t - hx * ACROSS;
        if (Math.hypot(x - focus.x, z - focus.z) > radius) continue;
        found.push({ id: `${r} ${way} ${n}`, x, y: route.y, z, hx, hz, speed, shade: hash(n, r * 2 + way) });
      }
    }
  });
  return found;
};
