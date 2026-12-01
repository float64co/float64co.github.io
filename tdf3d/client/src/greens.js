// Driving on to a green after someone, rather than stopping at the kerb. Pure
// data. Used by police.js's chase(), for the police and the gang alike.
const STEP = 2;     // metres between places looked at along the way
const HALF = 1.4;   // half the width a car needs
const FAR = 200;    // metres: further than this, stick to the roads
const CELL = 4;     // the ways on are remembered until they move this far
const RING = 60;    // metres out to look for other roads to come on from

// green(x, z): grass. blocked(x, z): a building or water. street(x, z): road or
// pavement. nearest(point): the nearest point of a road.
export function greenWays({ green, blocked, street, nearest }) {
  // Can a car be driven straight from a to b, over nothing but grass and street?
  function clear(a, b) {
    const far = Math.hypot(b.x - a.x, b.z - a.z);
    if (far > FAR) return false;
    const [ux, uz] = far ? [(b.x - a.x) / far, (b.z - a.z) / far] : [0, 0];
    for (let d = 0; ; d = Math.min(far, d + STEP)) {
      for (const side of [0, -HALF, HALF]) {
        const x = a.x + ux * d - uz * side;
        const z = a.z + uz * d + ux * side;
        if (blocked(x, z) || !(green(x, z) || street(x, z))) return false;
      }
      if (d >= far) return true;
    }
  }

  const known = new Map(); // where they are -> points of road with a clear run to them
  function entries(to) {
    const key = `${Math.round(to.x / CELL)},${Math.round(to.z / CELL)}`;
    if (!known.has(key)) {
      const around = Array.from({ length: 8 }, (_, n) => ({
        x: to.x + Math.cos((n * Math.PI) / 4) * RING, z: to.z + Math.sin((n * Math.PI) / 4) * RING,
      }));
      known.set(key, [to, ...around].map((p) => nearest(p)).map(({ x, z }) => ({ x, z })).filter((p) => clear(p, to)));
      if (known.size > 16) known.delete(known.keys().next().value);
    }
    return known.get(key);
  }

  // For a car at `from` going after `to`: null if they are not on a green (or no
  // way on to it is known); { direct: true } if it can drive straight at them;
  // else { entry }, the point of road to make for.
  return function overGreen(from, to) {
    if (!green(to.x, to.z)) return null;
    if (clear(from, to)) return { direct: true };
    const gap = (p) => Math.hypot(p.x - from.x, p.z - from.z) + Math.hypot(p.x - to.x, p.z - to.z);
    const [entry] = [...entries(to)].sort((a, b) => gap(a) - gap(b));
    return entry ? { entry } : null;
  };
}
