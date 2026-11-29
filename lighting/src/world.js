// Scene description shared by the renderer (main thread) and the physics worker.
// Must stay free of three.js and Rapier imports.

export const GM = 60;           // gravitational parameter of the cube
export const CUBE_HALF = 1.1;
export const MAX_BODIES = 100; // orbiting things; the path tracer's cost grows with each

const PHI = (1 + Math.sqrt(5)) / 2;

function polyhedron(kind, r) {
  let v;
  if (kind === 'octahedron') {
    v = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
  } else {
    v = [];
    for (const a of [-1, 1]) for (const b of [-PHI, PHI]) v.push([0, a, b], [a, b, 0], [b, 0, a]);
  }
  return v.flatMap((p) => {
    const s = r / Math.hypot(...p);
    return p.map((c) => c * s);
  });
}

// Small seeded generator so every load and reset gives the same scene.
function mulberry32(seed) {
  return () => {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SHAPES = ['sphere', 'box', 'torus', 'icosahedron', 'octahedron'];
const MATERIALS = ['glass', 'chrome', 'brushed', 'wax', 'glow'];

// A body on a roughly circular, slightly tilted orbit around the origin.
function orbiter(rand, shape, material, dist, angle) {
  const range = (a, b) => a + (b - a) * rand();
  const r = range(0.24, 0.5);
  const body = { shape, material, r, hue: rand() };
  if (shape === 'box') body.half = r * 0.75;
  if (shape === 'torus') body.tube = r * 0.32;
  if (shape === 'icosahedron' || shape === 'octahedron') body.vertices = polyhedron(shape, r * 1.15);

  const tilt = range(-0.3, 0.3);
  const c = Math.cos(angle), s = Math.sin(angle);
  const speed = Math.sqrt(GM / dist) * range(0.95, 1.05);
  body.pos = [c * dist * Math.cos(tilt), dist * Math.sin(tilt), s * dist * Math.cos(tilt)];
  body.vel = [-s * speed, 0, c * speed];
  body.spin = [range(-1.5, 1.5), range(-1.5, 1.5), range(-1.5, 1.5)];
  return body;
}

// The starting scene: the cube first, then `count` things in a thick disc.
export function createBodies(count = 36) {
  const rand = mulberry32(7);
  const bodies = [{ shape: 'cube', material: 'core', half: CUBE_HALF, pos: [0, 0, 0], vel: [0, 0, 0] }];
  for (let i = 0; i < count; i++) {
    const material = MATERIALS[(i * 3 + Math.floor(i / 5)) % MATERIALS.length];
    // Golden angle, so neighbours start well apart.
    bodies.push(orbiter(rand, SHAPES[i % SHAPES.length], material, 3.2 + (i / count) * 5.5, i * 2.39996));
  }
  return bodies;
}

// A thing of random shape and material orbiting `centre`, placed as far from the
// `occupied` points as a few random tries can manage.
export function randomBody(centre, occupied) {
  const pick = (list) => list[Math.floor(Math.random() * list.length)];
  const shape = pick(SHAPES), material = pick(MATERIALS);
  let best = null, bestGap = -1;
  for (let attempt = 0; attempt < 20; attempt++) {
    const body = orbiter(Math.random, shape, material, 3.5 + Math.random() * 5, Math.random() * Math.PI * 2);
    body.pos = body.pos.map((v, i) => v + centre[i]);
    const gap = Math.min(Infinity, ...occupied.map((p) => Math.hypot(...body.pos.map((v, i) => v - p[i]))));
    if (gap > bestGap) { best = body; bestGap = gap; }
    if (gap > 1.2) break;
  }
  return best;
}
