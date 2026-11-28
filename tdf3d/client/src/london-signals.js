// Which junctions have traffic lights, from the real signal locations. Nearby
// junctions share one controller, and each approach belongs to one of two phases
// according to which way it comes in. Pure data.
const NEAR = 18;  // metres from a recorded signal to the junction it controls
const GROUP = 28; // junctions closer than this work together

export function buildSignals(signals, { junctions, lanes }) {
  const degree = new Array(junctions.length).fill(0);
  for (const lane of lanes) degree[lane.to]++;

  const grid = new Map();
  const key = (x, z) => `${Math.floor(x / 40)},${Math.floor(z / 40)}`;
  junctions.forEach(([x, z], n) => {
    if (degree[n] < 2) return;
    if (!grid.has(key(x, z))) grid.set(key(x, z), []);
    grid.get(key(x, z)).push(n);
  });
  const near = (x, z, within) => {
    const found = [];
    for (const dx of [-40, 0, 40])
      for (const dz of [-40, 0, 40])
        for (const n of grid.get(key(x + dx, z + dz)) ?? [])
          if (Math.hypot(junctions[n][0] - x, junctions[n][1] - z) < within) found.push(n);
    return found;
  };

  const lit = new Set();
  for (let n = 0; n < signals.length; n++) {
    const [x, z] = [signals[n][0] / 10, signals[n][1] / 10];
    for (const junction of near(x, z, NEAR)) lit.add(junction);
  }
  // Join neighbours into one controller.
  const cluster = new Map();
  let clusters = 0;
  for (const start of lit) {
    if (cluster.has(start)) continue;
    const queue = [start];
    cluster.set(start, clusters);
    while (queue.length) {
      const [x, z] = junctions[queue.pop()];
      for (const other of near(x, z, GROUP)) {
        if (!lit.has(other) || cluster.has(other)) continue;
        cluster.set(other, clusters);
        queue.push(other);
      }
    }
    clusters++;
  }

  const heading = (points) => {
    const [a, b] = [points.at(-2), points.at(-1)];
    return Math.atan2(b[0] - a[0], b[1] - a[1]);
  };
  // The way the first approach to each controller comes in sets its two phases.
  const axis = new Array(clusters).fill(null);
  const approaches = lanes.map((lane, n) => ({ lane, n }))
    .filter(({ lane }) => cluster.has(lane.to) && cluster.get(lane.to) !== cluster.get(lane.from))
    .sort((a, b) => b.lane.speed - a.lane.speed || b.lane.length - a.lane.length);
  const light = new Array(lanes.length).fill(-1); // cluster * 2 + phase
  for (const { lane, n } of approaches) {
    const id = cluster.get(lane.to);
    const angle = heading(lane.points);
    axis[id] ??= angle;
    light[n] = id * 2 + (Math.abs(Math.sin(angle - axis[id])) > Math.SQRT1_2 ? 1 : 0);
  }
  const edgeLight = new Map(); // "edge junction" -> the light for traffic arriving there
  lanes.forEach((lane, n) => {
    if (light[n] >= 0) edgeLight.set(`${lane.edge} ${lane.to}`, light[n]);
  });
  return { cluster, axis, light, clusters, edgeLight };
}
