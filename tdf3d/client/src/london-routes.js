// Finding the way round London's streets, for police cars. Pure data. Emergency
// vehicles take no notice of one-way streets.
import { nearestOnSegment } from './london-data.js';

const CELL = 40;
const LOOK = 14;       // how far along the route to steer for
const CORNER = 0.7;    // radians: a bend this sharp is slowed for
const KEPT = 8;        // destinations remembered

export function buildRoutes(graph) {
  const places = [];
  for (let n = 0; n < graph.nodes.length; n += 2) places.push([graph.nodes[n] / 10, graph.nodes[n + 1] / 10]);
  const edges = [];
  for (const [a, b, width, flags, , ...flat] of graph.edges) {
    if (!(flags & 2)) continue; // part of the streets you can get round
    const points = [places[a]];
    for (let n = 0; n < flat.length; n += 2) points.push([flat[n] / 10, flat[n + 1] / 10]);
    points.push(places[b]);
    const along = [0];
    for (let n = 1; n < points.length; n++)
      along.push(along[n - 1] + Math.hypot(points[n][0] - points[n - 1][0], points[n][1] - points[n - 1][1]));
    if (along.at(-1) < 0.5) continue;
    edges.push({ a, b, width, points, along, length: along.at(-1), index: edges.length });
  }
  const leaving = places.map(() => []);
  for (const e of edges) {
    leaving[e.a].push(e);
    leaving[e.b].push(e);
  }

  const grid = new Map();
  const cell = (v) => Math.floor(v / CELL);
  for (const edge of edges) {
    for (let n = 1; n < edge.points.length; n++) {
      const [p, q] = [edge.points[n - 1], edge.points[n]];
      for (let i = cell(Math.min(p[0], q[0])); i <= cell(Math.max(p[0], q[0])); i++)
        for (let j = cell(Math.min(p[1], q[1])); j <= cell(Math.max(p[1], q[1])); j++) {
          if (!grid.has(`${i},${j}`)) grid.set(`${i},${j}`, []);
          grid.get(`${i},${j}`).push({ edge, n, p, q });
        }
    }
  }

  // The nearest point of a road: { x, z, distance, hx, hz, edge, s }.
  function nearest(at) {
    let best = null;
    let found = Infinity;
    const [ci, cj] = [cell(at.x), cell(at.z)];
    for (let ring = 0; ring < 60 && ring - 1 <= found / CELL; ring++) {
      for (let i = ci - ring; i <= ci + ring; i++)
        for (let j = cj - ring; j <= cj + ring; j++) {
          if (Math.max(Math.abs(i - ci), Math.abs(j - cj)) !== ring) continue;
          for (const segment of grid.get(`${i},${j}`) ?? []) {
            const hit = nearestOnSegment(at.x, at.z, segment.p, segment.q);
            if (hit.distance >= found) continue;
            found = hit.distance;
            best = { hit, segment };
          }
        }
    }
    const { hit, segment: { edge, n, p, q } } = best;
    const length = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
    return {
      x: hit.x, z: hit.z, distance: hit.distance, hx: (q[0] - p[0]) / length, hz: (q[1] - p[1]) / length,
      edge, s: edge.along[n - 1] + Math.hypot(hit.x - p[0], hit.z - p[1]),
    };
  }

  const pointAt = (edge, s) => {
    let n = 1;
    while (n < edge.along.length - 1 && edge.along[n] < s) n++;
    const [p, q] = [edge.points[n - 1], edge.points[n]];
    const t = Math.max(0, Math.min(1, (s - edge.along[n - 1]) / (edge.along[n] - edge.along[n - 1] || 1)));
    return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
  };
  // The points passed driving along an edge from s to t.
  const stretch = (edge, s, t) => {
    const inner = edge.points.filter((_, n) => edge.along[n] > Math.min(s, t) && edge.along[n] < Math.max(s, t));
    if (t < s) inner.reverse();
    return [pointAt(edge, s), ...inner, pointAt(edge, t)];
  };

  // Distances from every junction to a spot on `edge`, and which road to leave by.
  const fields = new Map();
  function fieldTo(edge, s) {
    const key = `${edge.index} ${Math.round(s / 20)}`;
    if (fields.has(key)) return fields.get(key);
    const distance = new Map();
    const by = new Map(); // junction -> edge towards the goal
    const queue = []; // binary heap of [distance, junction]
    const push = (item) => {
      let n = queue.push(item) - 1;
      while (n > 0) {
        const up = (n - 1) >> 1;
        if (queue[up][0] <= item[0]) break;
        queue[n] = queue[up];
        n = up;
      }
      queue[n] = item;
    };
    const pop = () => {
      const top = queue[0];
      const last = queue.pop();
      if (queue.length) {
        let n = 0;
        for (;;) {
          let child = n * 2 + 1;
          if (child + 1 < queue.length && queue[child + 1][0] < queue[child][0]) child++;
          if (child >= queue.length || queue[child][0] >= last[0]) break;
          queue[n] = queue[child];
          n = child;
        }
        queue[n] = last;
      }
      return top;
    };
    const offer = (node, d, via) => {
      if (d >= (distance.get(node) ?? Infinity)) return;
      distance.set(node, d);
      by.set(node, via);
      push([d, node]);
    };
    offer(edge.a, s, edge);
    offer(edge.b, edge.length - s, edge);
    while (queue.length) {
      const [d, node] = pop();
      if (d > distance.get(node)) continue;
      for (const next of leaving[node]) offer(next.a === node ? next.b : next.a, d + next.length, next);
    }
    const field = { distance, by };
    fields.set(key, field);
    if (fields.size > KEPT) fields.delete(fields.keys().next().value);
    return field;
  }

  // Where to steer for, to get from p to goal. `turn` is set when there is a
  // corner coming to slow down for.
  function waypoint(p, goal) {
    const direct = { x: goal.x, z: goal.z, turn: null };
    if (Math.hypot(goal.x - p.x, goal.z - p.z) < 20) return direct;
    const from = nearest(p);
    if (from.distance > from.edge.width / 2 + 4) return { x: from.x, z: from.z, turn: null };
    const to = nearest(goal);
    let path;
    if (from.edge === to.edge) {
      path = stretch(from.edge, from.s, to.s);
    } else {
      const field = fieldTo(to.edge, to.s);
      const { edge } = from;
      const viaA = from.s + (field.distance.get(edge.a) ?? Infinity);
      const viaB = edge.length - from.s + (field.distance.get(edge.b) ?? Infinity);
      if (!Number.isFinite(Math.min(viaA, viaB))) return direct;
      let node = viaA < viaB ? edge.a : edge.b;
      path = stretch(edge, from.s, node === edge.a ? 0 : edge.length);
      let travelled = Math.abs((node === edge.a ? 0 : edge.length) - from.s);
      for (let hops = 0; hops < 30 && travelled < 60; hops++) {
        const next = field.by.get(node);
        const start = next.a === node ? 0 : next.length;
        if (next === to.edge) {
          path.push(...stretch(next, start, to.s).slice(1));
          break;
        }
        path.push(...stretch(next, start, next.length - start).slice(1));
        travelled += next.length;
        node = next.a === node ? next.b : next.a;
      }
    }

    let travelled = 0;
    let first = null; // the way the route sets off
    let target = null;
    let turn = null;
    for (let n = 1; n < path.length && travelled < 45; n++) {
      const [a, b] = [path[n - 1], path[n]];
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (length < 0.3) continue;
      const heading = Math.atan2(b[0] - a[0], b[1] - a[1]);
      first ??= heading;
      const bend = Math.abs(Math.atan2(Math.sin(heading - first), Math.cos(heading - first)));
      if (!turn && bend > CORNER) turn = { x: a[0], z: a[1] };
      if (!target && travelled + length >= LOOK) {
        const t = (LOOK - travelled) / length;
        target = { x: a[0] + (b[0] - a[0]) * t, z: a[1] + (b[1] - a[1]) * t };
      }
      travelled += length;
    }
    if (!target) target = { x: path.at(-1)[0], z: path.at(-1)[1] };
    return { ...target, turn };
  }

  return {
    edges,
    nearest,
    waypoint,
    // The nearest point of a road to someone well off all of them, or null.
    kerbside(p) {
      const at = nearest(p);
      return at.distance < at.edge.width / 2 + 1 ? null : { x: at.x, z: at.z };
    },
    // Somewhere on a road about `distance` from the player, facing them, or null.
    spawn(player, distance, random) {
      const angle = random() * Math.PI * 2;
      const at = nearest({ x: player.x + Math.cos(angle) * distance, z: player.z + Math.sin(angle) * distance });
      if (Math.abs(Math.hypot(at.x - player.x, at.z - player.z) - distance) > 25) return null;
      const way = at.hx * (player.x - at.x) + at.hz * (player.z - at.z) < 0 ? -1 : 1;
      return { x: at.x, y: 0.8, z: at.z, yaw: Math.atan2(at.hx * way, at.hz * way) };
    },
  };
}
