// Where London's landmarks stand, and what ground each covers. The map has an
// ordinary block where most of them are (the landmark itself, as an outline
// and a height), which has to make way. Pure data; london-sights.js draws them.

const rect = (x, z, hx, hz, yaw = 0) => [[-hx, -hz], [hx, -hz], [hx, hz], [-hx, hz]]
  .map(([a, b]) => [x + a * Math.cos(yaw) + b * Math.sin(yaw), z - a * Math.sin(yaw) + b * Math.cos(yaw)]);
const circle = (x, z, r) => Array.from({ length: 16 },
  (_, n) => [x + r * Math.cos((n * Math.PI) / 8), z + r * Math.sin((n * Math.PI) / 8)]);

// Positions are taken from the map data's own buildings of those names.
const NORTH = { x: 2278, z: 128 };
const SOUTH = { x: 2246, z: 202 };
const bridge = Math.atan2(NORTH.x - SOUTH.x, NORTH.z - SOUTH.z); // the way it runs

// Buckingham Palace is not in the map data at all. It stands where it really does,
// facing the Queen Victoria Memorial, which is the map's block just east of it.
const PALACE = { x: -2349, z: 623, wide: 108, deep: 70 };
const MEMORIAL = { x: -2259, z: 574 };
// The way its front faces: a box turned by this has its z axis pointing that way.
export const PALACE_YAW = Math.atan2(MEMORIAL.x - PALACE.x, MEMORIAL.z - PALACE.z);

// replaces: the middles of the map's blocks that the landmark stands in for.
// ground: the outlines it covers.
export const LANDMARKS = {
  elizabeth: {
    name: 'Elizabeth Tower', x: -1147, z: 700,
    replaces: [[-1148.2, 700.8]], ground: [rect(-1147, 700, 5.5, 5.5)],
  },
  nelson: {
    name: "Nelson's Column", x: -1381, z: -84,
    replaces: [[-1380.9, -84.2]], ground: [rect(-1381, -84, 4.5, 4.5)],
  },
  stpauls: {
    name: "St Paul's Cathedral", x: 668, z: -757,
    replaces: [[667.5, -755]], ground: [circle(668, -757, 17)],
    keepsOutline: true, // the cathedral keeps its shape, rebuilt in stone
  },
  shard: {
    name: 'The Shard', x: 1494, z: 290,
    replaces: [[1502.7, 288.7]], ground: [rect(1494, 290, 19.8, 19.8)],
  },
  gherkin: {
    name: 'The Gherkin', x: 1918, z: -832,
    replaces: [[1917.1, -831.7]], ground: [circle(1918, -832, 24)],
  },
  eye: {
    name: 'London Eye', x: -806, z: 394,
    replaces: [[-807.5, 405.3], [-809.1, 407], [-791.9, 410]],
    // The wheel, edge on, and the legs on the landward (east) side.
    ground: [rect(-806, 394, 3, 62), rect(-795, 394, 12, 22)],
  },
  buckingham: {
    name: 'Buckingham Palace', x: PALACE.x, z: PALACE.z, ...{ wide: PALACE.wide, deep: PALACE.deep },
    replaces: [], yaw: PALACE_YAW,
    ground: [rect(PALACE.x, PALACE.z, PALACE.wide / 2, PALACE.deep / 2, PALACE_YAW)],
  },
  towerBridge: {
    name: 'Tower Bridge', x: (NORTH.x + SOUTH.x) / 2, z: (NORTH.z + SOUTH.z) / 2,
    replaces: [[2279.3, 127.1], [2277.1, 127.5], [2246.4, 203.5], [2240, 201.3]],
    towers: [NORTH, SOUTH], yaw: bridge,
    // A pier either side of the road at each tower.
    ground: [NORTH, SOUTH].flatMap(({ x, z }) => [-1, 1].map((side) => rect(
      x + Math.cos(bridge) * side * 11, z - Math.sin(bridge) * side * 11, 3, 6, bridge))),
  },
};

const matches = (building, [x, z]) => Math.hypot(building.x - x, building.z - z) < 0.7;

// Split the map's buildings into those that stay and those a landmark replaces.
export function clearForLandmarks(buildings) {
  const replaced = {};
  const kept = buildings.filter((b) => {
    const found = Object.entries(LANDMARKS).find(([, mark]) => mark.replaces.some((at) => matches(b, at)));
    if (!found) return true;
    (replaced[found[0]] ??= []).push(b);
    return false;
  });
  return { kept, replaced };
}

// The outlines to be walked round and built clear of: landmarks as buildings.
export function landmarkFootprints(replaced) {
  return Object.entries(LANDMARKS).flatMap(([key, mark]) => (mark.keepsOutline ? replaced[key] ?? []
    : mark.ground.map((ring) => ({ ring, x: mark.x, z: mark.z, height: 10 }))));
}
