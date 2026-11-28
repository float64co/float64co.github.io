// Turns the road network into lanes to drive along: one each way (one only on a
// one-way street), keeping left, stopping short of the junctions at either end.
// Pure data. East is +x and north is -z, so the left of a heading (hx, hz) is
// (hz, -hx).
const MAX_OFFSET = 3.2;

// Shift a polyline `by` metres to the left of the way it runs.
export function offsetLeft(points, by) {
  const normals = points.slice(1).map((b, n) => {
    const a = points[n];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [(b[1] - a[1]) / length, -(b[0] - a[0]) / length];
  });
  return points.map(([x, z], n) => {
    const [ax, az] = normals[n - 1] ?? normals[n];
    const [bx, bz] = normals[n] ?? normals[n - 1];
    let [nx, nz] = [ax + bx, az + bz];
    // Mitred, so that the lane stays the same distance out round a bend.
    const scale = Math.min(1.6, 2 / Math.max(0.5, nx * nx + nz * nz));
    return [x + nx * scale * by, z + nz * scale * by];
  });
}

export const lengthOf = (points) => points.slice(1)
  .reduce((sum, p, n) => sum + Math.hypot(p[0] - points[n][0], p[1] - points[n][1]), 0);

// Cut `from` metres off the start and `to` off the end.
export function trim(points, from, to) {
  const total = lengthOf(points);
  const end = total - to;
  const out = [];
  let along = 0;
  const at = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  for (let n = 1; n < points.length; n++) {
    const [a, b] = [points[n - 1], points[n]];
    const step = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (!out.length && along + step >= from) out.push(at(a, b, (from - along) / (step || 1)));
    if (out.length) {
      if (along + step >= end) {
        out.push(at(a, b, (end - along) / (step || 1)));
        break;
      }
      out.push(b);
    }
    along += step;
  }
  return out.filter((p, n) => !n || Math.hypot(p[0] - out[n - 1][0], p[1] - out[n - 1][1]) > 0.05);
}

// graph: { nodes: [dm...], edges: [[from, to, width, flags, speed, dm...]] }.
// Returns { junctions: [[x, z]], lanes: [{ points, from, to, length, speed,
// edge, oneway, next: [lane numbers] }] } for the circulating part.
export function buildLanes(graph) {
  const junctions = [];
  for (let n = 0; n < graph.nodes.length; n += 2) junctions.push([graph.nodes[n] / 10, graph.nodes[n + 1] / 10]);
  const edges = graph.edges.map(([a, b, width, flags, speed, ...flat]) => {
    const points = [junctions[a]];
    for (let n = 0; n < flat.length; n += 2) points.push([flat[n] / 10, flat[n + 1] / 10]);
    points.push(junctions[b]);
    return { a, b, width, oneway: Boolean(flags & 1), live: Boolean(flags & 2), speed, points };
  }).map((e, index) => ({ ...e, index })).filter((e) => e.live);

  // How far back from each junction to stop: wider roads, further.
  const degree = new Array(junctions.length).fill(0);
  const widest = new Array(junctions.length).fill(0);
  for (const e of edges) {
    for (const node of [e.a, e.b]) {
      degree[node]++;
      widest[node] = Math.max(widest[node], e.width);
    }
  }
  const clear = (node) => (degree[node] <= 2 ? 0.4 : Math.max(3.5, Math.min(8, widest[node] / 2 + 1.5)));

  const lanes = [];
  edges.forEach((e) => {
    const edge = e.index; // its place in the graph
    const length = lengthOf(e.points);
    const offset = e.oneway ? 0 : Math.min(MAX_OFFSET, e.width / 4 + 0.3);
    for (const way of e.oneway ? [1] : [1, -1]) {
      const line = way === 1 ? e.points : [...e.points].reverse();
      const [from, to] = way === 1 ? [e.a, e.b] : [e.b, e.a];
      const shifted = offset ? offsetLeft(line, offset) : line;
      const whole = lengthOf(shifted);
      const points = trim(shifted, Math.min(clear(from), whole * 0.4), Math.min(clear(to), whole * 0.4));
      if (points.length < 2 || length < 0.5) continue;
      lanes.push({ points, from, to, length: lengthOf(points), speed: e.speed, edge, oneway: e.oneway, next: [] });
    }
  });

  const leaving = junctions.map(() => []);
  lanes.forEach((lane, n) => leaving[lane.from].push(n));
  for (const lane of lanes) {
    const onward = leaving[lane.to].filter((n) => lanes[n].edge !== lane.edge);
    // Turning round only where there is nothing else to do.
    lane.next = (onward.length ? onward : leaving[lane.to]).slice(0, 8);
  }
  return { junctions, lanes };
}
