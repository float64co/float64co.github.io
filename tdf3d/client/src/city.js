// Pure city generation: no three.js or Rapier, no Math.random.
export const SEED = 1337;
export const BLOCKS = 80;      // blocks per side
export const PITCH = 60;       // block + road, metres
export const ROAD = 14;
export const SIZE = BLOCKS * PITCH;

// mulberry32
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Hospitals and police stations: nine of each, spread evenly. Each takes a
// whole block, with its building at the back and a forecourt facing -z.
const SITES = { hospital: [14, 41, 68], police: [11, 38, 65] };
export const SITE_COLOURS = { hospital: 0xf2f2f2, police: 0x44597a };
const BUILDINGS = { hospital: { w: 34, h: 16, d: 20 }, police: { w: 30, h: 11, d: 20 } };
const siteAt = (i, j) => Object.keys(SITES).find((kind) => SITES[kind].includes(i) && SITES[kind].includes(j));
const middle = (i) => (i + 0.5) * PITCH - SIZE / 2;

// The hospital or police station nearest to (x, z): where it is, where someone
// leaving it appears, and where a car waits for them.
export function nearestSite(kind, x, z) {
  const [cx, cz] = SITES[kind].flatMap((i) => SITES[kind].map((j) => [middle(i), middle(j)]))
    .sort((a, b) => Math.hypot(a[0] - x, a[1] - z) - Math.hypot(b[0] - x, b[1] - z))[0];
  return {
    x: cx,
    z: cz,
    door: { x: cx, y: 1, z: cz - 12, yaw: Math.PI },
    car: { x: cx + 9, y: 0.9, z: cz - 14, yaw: -Math.PI / 2 },
  };
}

// London's materials, for ordinary buildings and for tall ones.
const BRICKS = [0xc3a26b, 0x9c4a36, 0x7d5240, 0xe9e3d3, 0xcdc4b0, 0xb98d5a]; // stock, red, brown, stucco, Portland
const TOWERS = [0x6d8798, 0x8fa6b2, 0xcdc4b0, 0x4f6272]; // glass, and a little stone
const TOWER_FROM = 30; // metres

// The clock tower, in a square of its own near the start.
const CLOCK = { i: 41, j: 38, w: 11, d: 11, h: 62 };

// Red telephone boxes and pillar boxes on a few pavements, set back from where
// people walk. Their own random stream, so the buildings stay as they were.
function furniture(i, j, x, z, seed) {
  const random = rng(seed ^ Math.imul(i + 7, 2654435761) ^ Math.imul(j + 3, 40503));
  const found = [];
  const along = () => -14 + random() * 28;
  if (random() < 0.12) found.push({ kind: 'phone', x: x + along(), z: z + 20.55, w: 0.9, d: 0.9, h: 2.5 });
  if (random() < 0.1) found.push({ kind: 'post', x: x - 20.55, z: z + along(), w: 0.55, d: 0.55, h: 1.5 });
  return found;
}

// Each block has its own stream, so changing one never shifts the others.
export function block(i, j, seed = SEED) {
  const random = rng(seed ^ Math.imul(i + 1, 73856093) ^ Math.imul(j + 1, 19349663));
  const x = (i + 0.5) * PITCH - SIZE / 2;
  const z = (j + 0.5) * PITCH - SIZE / 2;
  const clock = i === CLOCK.i && j === CLOCK.j;
  const site = clock ? 'clock' : siteAt(i, j);
  const park = !site && random() < 0.08;
  const buildings = [];
  if (clock) buildings.push({ x, z, w: CLOCK.w, d: CLOCK.d, h: CLOCK.h, shade: 0.5, site, colour: 0xc9ac72 });
  else if (site) buildings.push({ x, z: z + 8, ...BUILDINGS[site], shade: 0.5, site });
  else if (!park) {
    const inner = PITCH - ROAD - 6;               // leave a pavement
    const n = random() < 0.35 ? 1 : 2;            // 1x1 or 2x2 lots
    const lot = inner / n;
    // Taller towards the centre.
    const downtown = Math.max(0, 1 - Math.hypot(x, z) / (SIZE / 2));
    for (let a = 0; a < n; a++) {
      for (let b = 0; b < n; b++) {
        buildings.push({
          x: x - inner / 2 + (a + 0.5) * lot,
          z: z - inner / 2 + (b + 0.5) * lot,
          w: lot * (0.65 + random() * 0.3),
          d: lot * (0.65 + random() * 0.3),
          h: 6 + random() * 14 + downtown ** 2 * random() * 80,
          shade: random(),
        });
      }
    }
  }
  for (const b of buildings) {
    if (b.site) continue;
    const palette = b.h > TOWER_FROM ? TOWERS : BRICKS;
    b.colour = palette[Math.floor(b.shade * palette.length) % palette.length];
  }
  const street = furniture(i, j, (i + 0.5) * PITCH - SIZE / 2, (j + 0.5) * PITCH - SIZE / 2, seed);
  return { x, z, park, site, buildings, street };
}

export function generateCity(seed = SEED) {
  const blocks = [];
  for (let i = 0; i < BLOCKS; i++)
    for (let j = 0; j < BLOCKS; j++) blocks.push(block(i, j, seed));
  return blocks;
}
