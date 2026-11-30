// Level layout. Everything is boxes that sit face to face so the support graph can link them.

function wall(d, axis, from, to, fixed, thick, baseY, rows, material, openings = []) {
  const count = Math.round((to - from) / 0.75);
  const w = (to - from) / count;
  for (let i = 0; i < count; i++) {
    for (let r = 0; r < rows; r++) {
      if (openings.some(([i0, i1, r0, r1]) => i >= i0 && i <= i1 && r >= r0 && r <= r1)) continue;
      const a = from + w * (i + 0.5);
      const y = baseY + 0.75 * (r + 0.5);
      if (axis === 'x') d.addChunk(a, y, fixed, w, 0.75, thick, material);
      else d.addChunk(fixed, y, a, thick, 0.75, w, material);
    }
  }
}

/** Floor tiles covering a rectangle; `hole` = [x0, x1, z0, z1] is left open. */
function slab(d, x0, x1, z0, z1, y, material, hole) {
  const nx = Math.round((x1 - x0) / 0.75), nz = Math.round((z1 - z0) / 0.75);
  const w = (x1 - x0) / nx, l = (z1 - z0) / nz;
  for (let i = 0; i < nx; i++) {
    for (let j = 0; j < nz; j++) {
      const x = x0 + w * (i + 0.5), z = z0 + l * (j + 0.5);
      if (hole && x > hole[0] && x < hole[1] && z > hole[2] && z < hole[3]) continue;
      d.addChunk(x, y + 0.125, z, w, 0.25, l, material);
    }
  }
}

function house(d, ox, oz) {
  const x0 = ox - 6, x1 = ox + 6, z0 = oz - 4.5, z1 = oz + 4.5;
  for (let floor = 0; floor < 2; floor++) {
    const y = floor * 3.25;
    const material = floor ? 'plaster' : 'brick';
    // [firstColumn, lastColumn, firstRow, lastRow]
    const front = floor
      ? [[2, 3, 1, 2], [7, 8, 1, 2], [12, 13, 1, 2]]
      : [[2, 3, 1, 2], [7, 8, 0, 2], [12, 13, 1, 2]];
    const back = [[3, 4, 1, 2], [11, 12, 1, 2]];
    const side = [[4, 6, 1, 2]];
    wall(d, 'x', x0, x1, z1 - 0.125, 0.25, y, 4, material, front);
    wall(d, 'x', x0, x1, z0 + 0.125, 0.25, y, 4, material, back);
    wall(d, 'z', z0 + 0.25, z1 - 0.25, x0 + 0.125, 0.25, y, 4, material, side);
    wall(d, 'z', z0 + 0.25, z1 - 0.25, x1 - 0.125, 0.25, y, 4, material, side);
    for (const cx of [-2, 2]) {
      for (let r = 0; r < 4; r++) d.addChunk(ox + cx, y + 0.375 + r * 0.75, oz, 0.4, 0.75, 0.4, 'steel');
    }
    // Stairwell opening in the first floor only.
    const hole = floor === 0 ? [ox - 3.1, ox + 2.2, z0, z0 + 1.7] : null;
    slab(d, x0, x1, z0, z1, y + 3, floor ? 'wood' : 'concrete', hole);
  }
  // Stairs along the back wall, climbing towards -x.
  for (let i = 0; i < 13; i++) {
    const h = 0.25 * (i + 1);
    d.addChunk(ox + 2.9 - i * 0.45, h / 2, z0 + 0.95, 0.45, h, 1.3, 'concrete');
  }
}

function tower(d, ox, oz) {
  for (const [dx, dz] of [[-1.3, -1.3], [1.3, -1.3], [-1.3, 1.3], [1.3, 1.3]]) {
    for (let r = 0; r < 8; r++) d.addChunk(ox + dx, 0.375 + r * 0.75, oz + dz, 0.4, 0.75, 0.4, 'wood');
  }
  slab(d, ox - 1.5, ox + 1.5, oz - 1.5, oz + 1.5, 6, 'wood');
  const y = 6.25;
  wall(d, 'x', ox - 1.5, ox + 1.5, oz - 1.375, 0.25, y, 3, 'brick', [[1, 2, 1, 1]]);
  wall(d, 'x', ox - 1.5, ox + 1.5, oz + 1.375, 0.25, y, 3, 'brick', [[1, 2, 1, 1]]);
  wall(d, 'z', oz - 1.25, oz + 1.25, ox - 1.375, 0.25, y, 3, 'brick');
  wall(d, 'z', oz - 1.25, oz + 1.25, ox + 1.375, 0.25, y, 3, 'brick');
}

export function buildLevel(d) {
  house(d, 0, 0);
  tower(d, 13, -3);
  wall(d, 'z', -4.5, 4.5, -11, 0.4, 0, 3, 'concrete');
  d.build();
}
