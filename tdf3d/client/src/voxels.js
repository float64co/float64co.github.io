// A building's footprint and height, cut into boxes that touch face to face: a
// hollow shell of walls with a roof. Pure data. See destruction.js.
import { inRing } from './london-data.js';

const FEWEST = 1.5;   // metres: the smallest a chunk is
const MOST_ROWS = 14; // tall buildings get taller chunks
const GLASS_FROM = 45; // metres

// How far (x, z) is from the outline, and which way the nearest wall runs.
const edgeDistance = (ring, x, z) => {
  let best = Infinity;
  let yaw = 0;
  for (let n = 0; n < ring.length; n++) {
    const [ax, az] = ring[n];
    const [bx, bz] = ring[(n + 1) % ring.length];
    const dx = bx - ax;
    const dz = bz - az;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
    const d = Math.hypot(x - (ax + dx * t), z - (az + dz * t));
    if (d < best) {
      best = d;
      yaw = Math.atan2(dz, dx);
    }
  }
  return { distance: best, yaw };
};

// building: { ring: [[x, z]], height }. most: the most chunks to make. Returns
// [{ x, y, z, sx, sy, sz, material }].
export function voxelize({ ring, height }, most = 700) {
  const xs = ring.map((p) => p[0]);
  const zs = ring.map((p) => p[1]);
  const [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
  const rows = Math.max(1, Math.min(MOST_ROWS, Math.round(height / 1.6)));
  const sy = height / rows;
  const wall = height > GLASS_FROM ? 'glass' : 'brick';
  for (let size = Math.max(FEWEST, Math.max(x1 - x0, z1 - z0) / 14); ; size *= 1.25) {
    const nx = Math.max(1, Math.round((x1 - x0) / size));
    const nz = Math.max(1, Math.round((z1 - z0) / size));
    const [sx, sz] = [(x1 - x0) / nx, (z1 - z0) / nz];
    const found = [];
    const cells = [];
    for (let i = 0; i < nx; i++) {
      for (let j = 0; j < nz; j++) {
        const x = x0 + sx * (i + 0.5);
        const z = z0 + sz * (j + 0.5);
        if (!inRing(x, z, ring)) continue;
        const near = edgeDistance(ring, x, z);
        cells.push({ x, z, i, j, edge: near.distance <= 1.25 * Math.max(sx, sz), yaw: near.yaw });
      }
    }
    // Too small, or too oddly shaped, to hold a cell: one block.
    if (!cells.length) cells.push({ x: (x0 + x1) / 2, z: (z0 + z1) / 2, i: 0, j: 0, edge: true, yaw: 0 });
    for (let r = 0; r < rows; r++) {
      for (const cell of cells) {
        const top = r === rows - 1;
        if (!top && !cell.edge) continue;
        found.push({
          x: cell.x, y: sy * (r + 0.5), z: cell.z, sx, sy, sz, material: top ? 'roof' : wall, yaw: cell.yaw,
          lattice: [cell.i, r, cell.j],
        });
      }
    }
    if (found.length <= most) return found;
  }
}
