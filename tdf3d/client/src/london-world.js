// Builds real central London: ground, roads, water, parks and buildings, with
// colliders for what is solid. Geometry is merged by area, so that what is out
// of view is skipped.
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { addWindows } from './windows.js';

const AREA = 250;       // metres: side of one merged piece of the world
const SOLID_CELL = 80;  // and of one batch of building colliders
const SOLID = 2;        // cells either side of a vehicle that are solid
const BRICKS = [0xc3a26b, 0x9c4a36, 0x7d5240, 0xe9e3d3, 0xcdc4b0, 0xb98d5a];
const GLASS = [0x6d8798, 0x8fa6b2, 0x4f6272];
const ROOF = 0x4a4f57;
const GLASS_FROM = 45;  // metres
const WALL = 1;         // height of a parapet or embankment

const random = (n) => {
  const v = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return v - Math.floor(v);
};

// Twice the signed area of a ring in (x, z).
const turning = (ring) => ring.reduce((sum, [x, z], n) => {
  const [px, pz] = ring[(n + ring.length - 1) % ring.length];
  return sum + px * z - x * pz;
}, 0);

// Collects triangles for each area of the map.
function createPieces(attributes) {
  const pieces = new Map();
  return {
    at(x, z) {
      const key = `${Math.floor(x / AREA)},${Math.floor(z / AREA)}`;
      if (!pieces.has(key)) pieces.set(key, Object.fromEntries(Object.keys(attributes).map((a) => [a, []])));
      return pieces.get(key);
    },
    build(material, scene) {
      const meshes = [];
      for (const piece of pieces.values()) {
        const geometry = new THREE.BufferGeometry();
        piece.geometry = geometry; // so that part of it can be taken out again
        for (const [name, size] of Object.entries(attributes))
          geometry.setAttribute(name, new THREE.Float32BufferAttribute(piece[name], size));
        if (!attributes.normal) geometry.computeVertexNormals();
        geometry.computeBoundingSphere();
        const mesh = new THREE.Mesh(geometry, material);
        scene.add(mesh);
        meshes.push(mesh);
      }
      return meshes;
    },
  };
}

// A flat layer, drawn over anything with a lower `layer` at the same height.
const flatMaterial = (colour, layer) => new THREE.MeshLambertMaterial({
  color: colour, polygonOffset: true, polygonOffsetFactor: -layer, polygonOffsetUnits: -layer * 4,
});

// A road as a strip `width` wide, with round joints, at height y.
function ribbon(pieces, points, width, y) {
  const half = width / 2;
  const put = (piece, ...corners) => {
    for (const [x, z] of corners) {
      piece.position.push(x, y, z);
      piece.normal.push(0, 1, 0);
    }
  };
  for (let n = 1; n < points.length; n++) {
    const [ax, az] = points[n - 1];
    const [bx, bz] = points[n];
    const length = Math.hypot(bx - ax, bz - az);
    if (length < 0.01) continue;
    const [ox, oz] = [(-(bz - az) / length) * half, ((bx - ax) / length) * half];
    const piece = pieces.at(ax, az);
    // Wound to face upwards: the other way round they are not drawn at all.
    put(piece, [ax + ox, az + oz], [bx + ox, bz + oz], [bx - ox, bz - oz]);
    put(piece, [ax + ox, az + oz], [bx - ox, bz - oz], [ax - ox, az - oz]);
  }
  for (const [x, z] of points) {
    const piece = pieces.at(x, z);
    for (let k = 0; k < 8; k++) {
      const [a, b] = [(k / 8) * Math.PI * 2, ((k + 1) / 8) * Math.PI * 2];
      put(piece, [x, z], [x + Math.cos(b) * half, z + Math.sin(b) * half], [x + Math.cos(a) * half, z + Math.sin(a) * half]);
    }
  }
}

// A polygon with holes, lying flat at height y.
function area(pieces, { outer, holes }, y) {
  const shape = (ring) => ring.map(([x, z]) => new THREE.Vector2(x, z));
  const all = [outer, ...holes].flat();
  const faces = THREE.ShapeUtils.triangulateShape(shape(outer), holes.map(shape));
  for (const face of faces) {
    const [a, b, c] = face.map((n) => all[n]);
    // Whichever way round faces upwards.
    const up = (b[1] - a[1]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[1] - a[1]) > 0;
    const piece = pieces.at(a[0], a[1]);
    for (const [x, z] of up ? [a, b, c] : [a, c, b]) {
      piece.position.push(x, y, z);
      piece.normal.push(0, 1, 0);
    }
  }
}

// The walls and flat roof of one building, as plain numbers.
export function prism({ ring, height }) {
  // Walls face out if the corners are taken the right way round.
  const corners = turning(ring) > 0 ? [...ring].reverse() : ring;
  const walls = [];
  let along = 0;
  corners.forEach((a, n) => {
    const b = corners[(n + 1) % corners.length];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (length < 0.01) return;
    const normal = [-(b[1] - a[1]) / length, 0, (b[0] - a[0]) / length];
    const at = (p, y, u) => ({ position: [p[0], y, p[1]], normal, along: u });
    const [low, lowNext] = [at(a, 0, along), at(b, 0, along + length)];
    const [high, highNext] = [at(a, height, along), at(b, height, along + length)];
    walls.push(low, lowNext, highNext, low, highNext, high);
    along += length;
  });
  const faces = THREE.ShapeUtils.triangulateShape(corners.map(([x, z]) => new THREE.Vector2(x, z)), []);
  const roof = faces.flatMap((face) => {
    const [a, b, c] = face.map((n) => corners[n]);
    const up = (b[1] - a[1]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[1] - a[1]) > 0;
    return (up ? [a, b, c] : [a, c, b]).map(([x, z]) => ({ position: [x, height, z], normal: [0, 1, 0], along: 0 }));
  });
  return { walls, roof };
}

// Building colliders (the same shapes) only near the given positions.
function createStreamer(physics, buildings) {
  const cell = (v) => Math.floor(v / SOLID_CELL);
  const cells = new Map();
  for (const b of buildings) {
    const key = `${cell(b.x)},${cell(b.z)}`;
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(b);
  }
  const loaded = new Map(); // cell -> Map(building -> collider)
  const hidden = new Set(); // buildings that something else stands in for
  const solid = (b) => {
    const { walls, roof } = prism(b);
    const points = new Float32Array([...walls, ...roof].flatMap((v) => v.position));
    const index = Uint32Array.from({ length: points.length / 3 }, (_, n) => n);
    return physics.createCollider(RAPIER.ColliderDesc.trimesh(points, index));
  };
  const keyOf = (b) => `${cell(b.x)},${cell(b.z)}`;
  // Take a building's collider away, or give it back.
  function suppress(b, on) {
    const collider = loaded.get(keyOf(b))?.get(b);
    if (on) {
      hidden.add(b);
      if (collider) {
        physics.removeCollider(collider, false);
        loaded.get(keyOf(b)).delete(b);
      }
    } else if (hidden.delete(b) && loaded.has(keyOf(b))) loaded.get(keyOf(b)).set(b, solid(b));
  }
  let last = '';
  return Object.assign(function update(positions) {
    const here = positions.map((p) => [cell(p.x), cell(p.z)]);
    const signature = here.join(';');
    if (signature === last) return;
    last = signature;
    const wanted = new Set();
    for (const [i, j] of here)
      for (let a = i - SOLID; a <= i + SOLID; a++)
        for (let b = j - SOLID; b <= j + SOLID; b++) if (cells.has(`${a},${b}`)) wanted.add(`${a},${b}`);
    for (const [key, colliders] of loaded) {
      if (wanted.has(key)) continue;
      for (const collider of colliders.values()) physics.removeCollider(collider, false);
      loaded.delete(key);
    }
    for (const key of wanted) {
      if (loaded.has(key)) continue;
      loaded.set(key, new Map(cells.get(key).filter((b) => !hidden.has(b)).map((b) => [b, solid(b)])));
    }
  }, { suppress, cells, cell });
}

export function buildLondon(scene, physics, city) {
  const surfaces = {}; // the flat layers, by name
  const { halfX, halfZ } = city;
  // Pavement everywhere that nothing else covers, and far beyond for aircraft.
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(60000, 60000, 256, 256).rotateX(-Math.PI / 2).translate(0, -0.02, 0),
    new THREE.MeshLambertMaterial({ color: 0x8c8b86, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 8 }),
  );
  scene.add(ground);
  physics.createCollider(RAPIER.ColliderDesc.cuboid(30000, 1, 30000).setTranslation(0, -1, 0));
  for (const [x, z, hx, hz] of [[0, halfZ + 1, halfX, 1], [0, -halfZ - 1, halfX, 1],
    [halfX + 1, 0, 1, halfZ], [-halfX - 1, 0, 1, halfZ]])
    physics.createCollider(RAPIER.ColliderDesc.cuboid(hx, 10, hz).setTranslation(x, 10, z));

  const flat = { position: 3, normal: 3 };
  const parks = createPieces(flat);
  for (const park of city.parks) area(parks, park, 0.004);
  surfaces.parks = parks.build(flatMaterial(0x55854a, 1), scene);
  const water = createPieces(flat);
  for (const lake of city.water) area(water, lake, 0.008);
  surfaces.water = water.build(flatMaterial(0x4a6272, 2), scene);

  // Layered strips give each road a kerb and double yellow lines, and where
  // roads cross, the tarmac on top clears the junction.
  const layers = [
    { colour: 0xb9b8b2, inset: -0.6 }, // kerb
    { colour: 0xe0bc1e, inset: 0.3 },
    { colour: 0x35363a, inset: 0.55 },
    { colour: 0xe0bc1e, inset: 0.8 },
    { colour: 0x35363a, inset: 1.05 },
  ];
  layers.forEach(({ colour, inset }, n) => {
    const strips = createPieces(flat);
    for (const road of city.roads) {
      if (road.kind === 'pedestrian') {
        if (n === 4) ribbon(strips, road.points, road.width, 0.012);
        continue;
      }
      ribbon(strips, road.points, road.width - inset, 0.012 + n * 0.002);
    }
    surfaces[n === layers.length - 1 ? 'tarmac' : `road ${n}`] = strips.build(flatMaterial(colour, 3 + n), scene);
  });

  // Embankments and bridge parapets, solid.
  const stone = [];
  for (const [ax, az, bx, bz] of city.embankments()) {
    const length = Math.hypot(bx - ax, bz - az);
    if (length < 0.3) continue;
    const yaw = Math.atan2(bx - ax, bz - az);
    const middle = { x: (ax + bx) / 2, y: WALL / 2, z: (az + bz) / 2 };
    physics.createCollider(RAPIER.ColliderDesc.cuboid(0.2, WALL / 2, length / 2)
      .setTranslation(middle.x, middle.y, middle.z)
      .setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }));
    stone.push({ ...middle, yaw, length });
  }
  const parapets = new THREE.InstancedMesh(new THREE.BoxGeometry(0.4, WALL, 1),
    new THREE.MeshLambertMaterial({ color: 0xb3ab9a }), Math.max(1, stone.length));
  const matrix = new THREE.Matrix4();
  const up = new THREE.Vector3(0, 1, 0);
  stone.forEach((w, n) => parapets.setMatrixAt(n, matrix.compose(new THREE.Vector3(w.x, w.y, w.z),
    new THREE.Quaternion().setFromAxisAngle(up, w.yaw), new THREE.Vector3(1, 1, w.length))));
  parapets.count = stone.length;
  scene.add(parapets);

  const walls = createPieces({ position: 3, normal: 3, color: 3, along: 1 });
  const roofs = createPieces({ position: 3, normal: 3, color: 3 });
  const colour = new THREE.Color();
  const ranges = new Map(); // building -> where its triangles are in the merged pieces
  city.buildings.forEach((b, n) => {
    const palette = b.height > GLASS_FROM ? GLASS : BRICKS;
    colour.set(palette[Math.floor(random(n) * palette.length)]);
    b.paint = colour.getHex();
    const shape = prism(b);
    const wall = walls.at(b.x, b.z);
    const roofPiece = roofs.at(b.x, b.z);
    ranges.set(b, [
      { piece: wall, start: wall.position.length / 3, count: shape.walls.length },
      { piece: roofPiece, start: roofPiece.position.length / 3, count: shape.roof.length },
    ]);
    for (const v of shape.walls) {
      wall.position.push(...v.position);
      wall.normal.push(...v.normal);
      wall.color.push(colour.r, colour.g, colour.b);
      wall.along.push(v.along);
    }
    colour.set(ROOF).offsetHSL(0, 0, (random(n + 7) - 0.5) * 0.12);
    b.roofPaint = colour.getHex();
    const roof = roofs.at(b.x, b.z);
    for (const v of shape.roof) {
      roof.position.push(...v.position);
      roof.normal.push(...v.normal);
      roof.color.push(colour.r, colour.g, colour.b);
    }
  });
  const brickwork = new THREE.MeshLambertMaterial({ vertexColors: true });
  const setNight = addWindows(brickwork, { byLength: true });
  walls.build(brickwork, scene);
  roofs.build(new THREE.MeshLambertMaterial({ vertexColors: true }), scene);

  // Buildings, as something else may replace them (see rubble.js).
  const streamer = createStreamer(physics, city.buildings);
  const saved = new Map(); // building -> what was in its triangles
  const chunkMaterial = new THREE.MeshLambertMaterial();
  const setChunkNight = addWindows(chunkMaterial, { byYaw: true, rest: true });
  const buildings = {
    near(x, z, radius) {
      const found = [];
      const reach = Math.ceil(radius / SOLID_CELL) + 1;
      for (let i = streamer.cell(x) - reach; i <= streamer.cell(x) + reach; i++)
        for (let j = streamer.cell(z) - reach; j <= streamer.cell(z) + reach; j++)
          for (const b of streamer.cells.get(`${i},${j}`) ?? []) if (Math.hypot(b.x - x, b.z - z) < radius) found.push(b);
      return found;
    },
    describe: (b) => ({ ring: b.ring, height: b.height, colour: b.paint, roofColour: b.roofPaint }),
    hide(b) {
      saved.set(b, ranges.get(b).map(({ piece, start, count }) => {
        const at = piece.geometry.attributes.position;
        const copy = at.array.slice(start * 3, (start + count) * 3);
        at.array.fill(0, start * 3, (start + count) * 3); // flat, so drawn as nothing
        at.needsUpdate = true;
        return copy;
      }));
      streamer.suppress(b, true);
    },
    show(b) {
      ranges.get(b).forEach(({ piece, start }, k) => {
        const at = piece.geometry.attributes.position;
        at.array.set(saved.get(b)[k], start * 3);
        at.needsUpdate = true;
      });
      saved.delete(b);
      streamer.suppress(b, false);
    },
  };
  return {
    update: streamer,
    setNight: (on) => { setNight(on); setChunkNight(on); },
    surfaces, buildings, chunkMaterial,
  };
}
