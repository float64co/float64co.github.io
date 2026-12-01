// A car's shell and cabin, finely divided so that they can be crumpled.
import * as THREE from 'three';

const CHARRED = 0x1c1a18;
// The block on top: its size, and where it sits from the middle of the shell.
export const CABIN = { size: [1.7, 0.7, 2], at: [0, 0.75, -0.3] };

// How much each place gives: broad folds, with a little grain. The same for any
// vertices that share a place, so that edges don't split.
const rough = (x, y, z, seed) => {
  const fold = Math.sin(x * 4.3 + seed * 1.7) * Math.sin(y * 6.1 + seed * 2.3) + Math.sin(z * 5.2 + seed * 3.1);
  const n = Math.sin(x * 127.1 + y * 311.7 + z * 74.7 + seed * 19.19) * 43758.5453;
  return 0.95 + 0.18 * fold + 0.2 * (n - Math.floor(n) - 0.5);
};

// Push in the vertices near each dent. parts: [{ geometry, rest }].
export function crumple(parts, dents) {
  for (const { geometry, rest } of parts) {
    const at = geometry.attributes.position.array;
    for (let n = 0; n < at.length; n += 3) {
      let x = rest[n];
      let y = rest[n + 1];
      let z = rest[n + 2];
      for (const d of dents) {
        const away = Math.hypot(rest[n] - d.at.x, rest[n + 1] - d.at.y, rest[n + 2] - d.at.z);
        if (away >= d.radius) continue;
        const much = d.depth * (1 - (away / d.radius) ** 2) * rough(rest[n], rest[n + 1], rest[n + 2], d.seed);
        x += d.push.x * much;
        y += d.push.y * much;
        z += d.push.z * much;
      }
      // However battered, no panel passes through the middle of the car.
      const hold = (value, from) => (from > 0.3 ? Math.max(0.2 * from, value)
        : from < -0.3 ? Math.min(0.2 * from, value) : value);
      at[n] = hold(x, rest[n]);
      at[n + 1] = Math.max(-0.45, y);
      at[n + 2] = hold(z, rest[n + 2]);
    }
    geometry.attributes.position.needsUpdate = true;
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();
  }
}

// Battenburg markings along the sides, and red and yellow chevrons behind, as on
// British police cars. Painted on the panels, so they crumple with them.
function policePaint(geometry, base) {
  const plain = geometry.toNonIndexed();
  const at = plain.attributes.position;
  const normal = plain.attributes.normal;
  const colours = new Float32Array(at.count * 3);
  const colour = new THREE.Color();
  for (let t = 0; t < at.count; t += 3) {
    const middle = (get) => (get.call(at, t) + get.call(at, t + 1) + get.call(at, t + 2)) / 3;
    const [x, y, z] = [middle(at.getX), middle(at.getY), middle(at.getZ)];
    colour.set(base);
    if (Math.abs(normal.getX(t)) > 0.9 && y < 0.2 && y > -0.35) {
      const square = (Math.floor(z * 2) + (y > -0.08 ? 1 : 0)) & 1;
      colour.set(square ? 0x1447c8 : 0xd8f000);
    } else if (normal.getZ(t) < -0.9 && y < 0.3) {
      colour.set(Math.floor((Math.abs(x) + y) * 3.5) & 1 ? 0xd81818 : 0xe8f000);
    }
    for (let k = 0; k < 3; k++) colours.set([colour.r, colour.g, colour.b], (t + k) * 3);
  }
  plain.setAttribute('color', new THREE.BufferAttribute(colours, 3));
  geometry.dispose();
  return plain;
}

export function createCarBody({ body = 0xd62828, cabin, livery } = {}) {
  const group = new THREE.Group(); // origin at the middle of the lower shell
  const paint = (colour) => new THREE.MeshLambertMaterial({ color: colour, flatShading: true });
  const lower = paint(livery ? 0xffffff : body);
  if (livery) lower.vertexColors = true;
  const upper = cabin === undefined ? (livery ? paint(body) : lower) : paint(cabin);
  const parts = [
    [livery === 'police' ? policePaint(new THREE.BoxGeometry(2, 0.8, 4, 8, 3, 16), body)
      : new THREE.BoxGeometry(2, 0.8, 4, 8, 3, 16), lower, [0, 0, 0]],
    [new THREE.BoxGeometry(...CABIN.size, 7, 3, 8), upper, CABIN.at],
  ].map(([geometry, material, [x, y, z]]) => {
    geometry.translate(x, y, z);
    group.add(new THREE.Mesh(geometry, material));
    return { geometry, rest: geometry.attributes.position.array.slice() };
  });
  let version = 0;

  return {
    group,
    // Bring the shape and colour up to date with a car's condition.
    update(condition) {
      if (condition.version === version) return;
      version = condition.version;
      crumple(parts, condition.dents);
      if (condition.burnt) for (const material of [lower, upper]) material.color.set(CHARRED);
    },
    dispose() {
      group.removeFromParent();
      for (const { geometry } of parts) geometry.dispose();
    },
  };
}
