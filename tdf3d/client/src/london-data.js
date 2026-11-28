// The real London map (from tools/build_london.py) as plain data, with the
// questions asked of it. East is +x and north is -z. No three.js here.
const CELL = 60;

const pairs = (flat) => {
  const points = [];
  for (let n = 0; n < flat.length; n += 2) points.push([flat[n] / 10, flat[n + 1] / 10]);
  return points;
};

export function inRing(x, z, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, az] = ring[i];
    const [bx, bz] = ring[j];
    if ((az > z) !== (bz > z) && x < ((bx - ax) * (z - az)) / (bz - az) + ax) inside = !inside;
  }
  return inside;
}

// The nearest point to (x, z) on the segment a-b, and how far it is.
export function nearestOnSegment(x, z, [ax, az], [bx, bz]) {
  const [dx, dz] = [bx - ax, bz - az];
  const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
  const px = ax + dx * t;
  const pz = az + dz * t;
  return { x: px, z: pz, distance: Math.hypot(x - px, z - pz) };
}

export function readLondon(map) {
  const [halfX, halfZ] = map.half;
  const roads = map.roads.map((r) => ({
    points: pairs(r.p), width: r.w, kind: r.k, bridge: Boolean(r.b), oneway: Boolean(r.o),
  }));
  const polygon = (rings) => ({ outer: pairs(rings[0]), holes: rings.slice(1).map(pairs) });
  const water = map.water.map(polygon);
  const parks = map.parks.map(polygon);
  const buildings = map.buildings.map((b) => {
    const ring = pairs(b.p);
    const x = ring.reduce((sum, p) => sum + p[0], 0) / ring.length;
    const z = ring.reduce((sum, p) => sum + p[1], 0) / ring.length;
    return { ring, height: b.h, x, z };
  });

  // Road segments by the cells they cross.
  const cells = new Map();
  const key = (i, j) => i * 100000 + j;
  const at = (v) => Math.floor(v / CELL);
  for (const road of roads) {
    for (let n = 1; n < road.points.length; n++) {
      const [a, b] = [road.points[n - 1], road.points[n]];
      const segment = { a, b, road };
      for (let i = at(Math.min(a[0], b[0]) - 10); i <= at(Math.max(a[0], b[0]) + 10); i++)
        for (let j = at(Math.min(a[1], b[1]) - 10); j <= at(Math.max(a[1], b[1]) + 10); j++) {
          if (!cells.has(key(i, j))) cells.set(key(i, j), []);
          cells.get(key(i, j)).push(segment);
        }
    }
  }
  const segmentsNear = (x, z) => cells.get(key(at(x), at(z))) ?? [];

  // Is (x, z) on a road's surface, give or take `margin`?
  const onRoad = (x, z, margin = 0) => segmentsNear(x, z)
    .some(({ a, b, road }) => nearestOnSegment(x, z, a, b).distance < road.width / 2 + margin);

  const inWater = (x, z) => water.some((w) => inRing(x, z, w.outer) && !w.holes.some((h) => inRing(x, z, h)));

  // The nearest point of a road for vehicles, and which way it runs there:
  // { x, z, y, yaw }, heading whichever way is closer to `yaw`.
  function roadSpot(x, z, yaw = 0) {
    let best = null;
    for (let reach = 1; !best && reach < 80; reach++) {
      for (let i = at(x) - reach; i <= at(x) + reach; i++)
        for (let j = at(z) - reach; j <= at(z) + reach; j++)
          for (const segment of cells.get(key(i, j)) ?? []) {
            if (segment.road.kind === 'pedestrian') continue;
            const found = nearestOnSegment(x, z, segment.a, segment.b);
            if (!best || found.distance < best.distance) best = { ...found, segment };
          }
    }
    if (!best) return { x: 0, y: 1.5, z: 0, yaw };
    const { a, b } = best.segment;
    let way = Math.atan2(b[0] - a[0], b[1] - a[1]);
    if (Math.cos(way - yaw) < 0) way += Math.PI;
    return { x: best.x, y: 1.5, z: best.z, yaw: Math.atan2(Math.sin(way), Math.cos(way)) };
  }

  // Low walls that keep things out of the water: along the banks where no road
  // goes, and along both sides of bridges. Each is [ax, az, bx, bz].
  function embankments(step = 3) {
    const walls = [];
    const trace = (a, b, keep) => {
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const pieces = Math.max(1, Math.ceil(length / step));
      let start = null;
      const point = (n) => [a[0] + ((b[0] - a[0]) * n) / pieces, a[1] + ((b[1] - a[1]) * n) / pieces];
      for (let n = 0; n <= pieces; n++) {
        const wanted = n < pieces && keep(...point(n + 0.5));
        if (wanted && start === null) start = n;
        if (!wanted && start !== null) {
          walls.push([...point(start), ...point(n)]);
          start = null;
        }
      }
    };
    const edgeOfMap = (x, z) => Math.abs(x) > halfX - 3 || Math.abs(z) > halfZ - 3;
    for (const { outer, holes } of water)
      for (const ring of [outer, ...holes])
        ring.forEach((p, n) => trace(p, ring[(n + 1) % ring.length], (x, z) => !edgeOfMap(x, z) && !onRoad(x, z, 0.6)));
    for (const road of roads.filter((r) => r.bridge)) {
      for (let n = 1; n < road.points.length; n++) {
        const [a, b] = [road.points[n - 1], road.points[n]];
        const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        for (const side of [1, -1]) {
          const out = road.width / 2 + 0.2;
          const off = [(-(b[1] - a[1]) / length) * out * side, ((b[0] - a[0]) / length) * out * side];
          // Not across another carriageway of the same bridge.
          trace([a[0] + off[0], a[1] + off[1]], [b[0] + off[0], b[1] + off[1]],
            (x, z) => inWater(x, z) && !onRoad(x, z, 0));
        }
      }
    }
    return walls;
  }

  return { halfX, halfZ, graph: map.graph, signals: map.signals, roads, water, parks, buildings, segmentsNear, onRoad, inWater, roadSpot, embankments };
}
