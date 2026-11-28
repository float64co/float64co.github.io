import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { readLondon, nearestOnSegment } from '../src/london-data.js';
import { buildLondon, prism } from '../src/london-world.js';
import { createGarage } from '../src/garage.js';

await RAPIER.init();
const raw = JSON.parse(readFileSync(new URL('../public/london/map.json', import.meta.url)));
const city = readLondon(raw);
const DT = 1 / 60;
const START = { x: -1380, z: -80 };
// Map metres for a latitude and longitude, as the converter does it.
const place = (lat, lon) => ({
  x: (lon - raw.origin[1]) * 111320 * Math.cos((raw.origin[0] * Math.PI) / 180),
  z: -(lat - raw.origin[0]) * 111250,
});

test('it is central London: the right size, with the river, bridges and parks in place', () => {
  assert.match(raw.attribution, /OpenStreetMap/);
  assert.ok(city.halfX > 2500 && city.halfZ > 1500);
  assert.ok(city.roads.length > 5000 && city.buildings.length > 10000, `${city.buildings.length}`);
  const thames = [[51.5036, -0.1215], [51.5088, -0.1100], [51.5086, -0.0955]];
  for (const [lat, lon] of thames) {
    const p = place(lat, lon);
    assert.ok(city.inWater(p.x, p.z) || city.onRoad(p.x, p.z), `dry at ${lat}, ${lon}`);
  }
  assert.ok(!city.inWater(...Object.values(place(51.5080, -0.1281))), 'Trafalgar Square is wet');
  // Westminster, Waterloo and Tower bridges are marked as bridges over water.
  for (const [lat, lon] of [[51.5008, -0.1220], [51.5086, -0.1170], [51.5055, -0.0754]]) {
    const p = place(lat, lon);
    const found = city.segmentsNear(p.x, p.z).some((s) => s.road.bridge && nearestOnSegment(p.x, p.z, s.a, s.b).distance < 30);
    assert.ok(found, `no bridge at ${lat}, ${lon}`);
  }
  assert.ok(city.parks.length > 100);
});

test('walls keep out of the roads', () => {
  const walls = city.embankments();
  assert.ok(walls.length > 200, `${walls.length}`);
  for (const [ax, az, bx, bz] of walls) {
    const x = (ax + bx) / 2;
    const z = (az + bz) / 2;
    assert.ok(!city.onRoad(x, z, -1), `a wall across the road at ${x.toFixed(0)}, ${z.toFixed(0)}`);
  }
});

test('building walls face outwards and roofs upwards, whichever way they were drawn', () => {
  const square = [[0, 0], [10, 0], [10, 10], [0, 10]];
  for (const ring of [square, [...square].reverse()]) {
    const { walls, roof } = prism({ ring, height: 8 });
    for (const faces of [walls, roof]) {
      for (let n = 0; n < faces.length; n += 3) {
        const [a, b, c] = [0, 1, 2].map((k) => new THREE.Vector3(...faces[n + k].position));
        const normal = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a)).normalize();
        assert.ok(normal.dot(new THREE.Vector3(...faces[n].normal)) > 0.99, 'wound the wrong way');
        const middle = a.add(b).add(c).divideScalar(3);
        if (faces === walls) assert.ok(normal.dot(middle.sub(new THREE.Vector3(5, middle.y, 5))) > 0, 'faces in');
      }
    }
    assert.equal(walls.at(-1).along, 30);
  }
});

function setup() {
  const physics = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  physics.timestep = DT;
  const scene = new THREE.Scene();
  const world = buildLondon(scene, physics, city);
  const garage = createGarage(scene, physics, city.roadSpot(START.x, START.z), 'car', () => {}, city.roadSpot);
  const step = (input = { throttle: 0, steer: 0, brake: true }) => {
    garage.drive(input, DT);
    world.update([garage.current.body.translation()]);
    physics.step();
  };
  for (let i = 0; i < 90; i++) step();
  return { physics, scene, world, garage, step };
}

test('you start on a road, can drive along it, and buildings are solid', () => {
  const r = setup();
  const p = () => r.garage.current.body.translation();
  assert.ok(city.onRoad(p().x, p().z), 'not on a road');
  assert.ok(p().y > 0.3 && p().y < 1.5);
  const start = { ...p() };
  for (let i = 0; i < 90; i++) r.step({ throttle: 1, steer: 0, brake: false });
  assert.ok(Math.hypot(p().x - start.x, p().z - start.z) > 4, 'did not move');

  // Straight at the nearest tall enough building: stopped at its wall.
  const b = [...city.buildings].filter((o) => o.height > 10)
    .sort((m, n) => Math.hypot(m.x - p().x, m.z - p().z) - Math.hypot(n.x - p().x, n.z - p().z))[0];
  r.world.update([{ x: b.x, z: b.z }]);
  r.physics.step();
  const from = { x: b.x - 80, y: 3, z: b.z };
  const hit = r.physics.castRay(new RAPIER.Ray(from, { x: 1, y: 0, z: 0 }), 100, true,
    RAPIER.QueryFilterFlags.EXCLUDE_DYNAMIC);
  assert.ok(hit && hit.timeOfImpact < 82, 'nothing solid there');
});

test('reset puts you back on a road wherever you are', () => {
  const r = setup();
  for (const [x, z] of [[900, 400], [-2000, 900], [1500, -1200]]) {
    r.garage.current.body.setTranslation({ x, y: 1.5, z }, true);
    r.garage.reset();
    const p = r.garage.current.body.translation();
    assert.ok(city.onRoad(p.x, p.z), `off road at ${p.x}, ${p.z}`);
    assert.ok(Math.hypot(p.x - x, p.z - z) < 300);
  }
});

test('cars are kept out of the river by the bank', () => {
  const r = setup();
  const walls = city.embankments();
  // A long stretch of bank, driven at from the land side.
  const [ax, az, bx, bz] = walls.filter((w) => Math.hypot(w[2] - w[0], w[3] - w[1]) > 2.5)
    .find(([x, z, u, v]) => {
      const mx = (x + u) / 2;
      const mz = (z + v) / 2;
      const length = Math.hypot(u - x, v - z);
      const side = [-(v - z) / length, (u - x) / length];
      return city.inWater(mx + side[0] * 4, mz + side[1] * 4) && !city.inWater(mx - side[0] * 4, mz - side[1] * 4);
    });
  const length = Math.hypot(bx - ax, bz - az);
  const into = [-(bz - az) / length, (bx - ax) / length];
  const middle = [(ax + bx) / 2, (az + bz) / 2];
  const ray = new RAPIER.Ray({ x: middle[0] - into[0] * 3, y: 0.5, z: middle[1] - into[1] * 3 },
    { x: into[0], y: 0, z: into[1] });
  r.physics.step();
  const hit = r.physics.castRay(ray, 6, true, RAPIER.QueryFilterFlags.EXCLUDE_DYNAMIC);
  assert.ok(hit && Math.abs(hit.timeOfImpact - 2.8) < 0.2, `${hit?.timeOfImpact}`);
});

test('seen from above, tarmac runs the whole length of every road', () => {
  const physics = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  const scene = new THREE.Scene();
  const { surfaces } = buildLondon(scene, physics, city);
  scene.updateMatrixWorld();
  // A ray cast downwards passes through triangles that face away, as drawing does.
  const ray = new THREE.Raycaster();
  const down = new THREE.Vector3(0, -1, 0);
  const grid = new Map();
  for (const mesh of surfaces.tarmac) {
    mesh.geometry.computeBoundingBox();
    grid.set(mesh, mesh.geometry.boundingBox);
  }
  const covered = (x, z) => {
    ray.set(new THREE.Vector3(x, 5, z), down);
    const near = [...grid].filter(([, b]) => x >= b.min.x && x <= b.max.x && z >= b.min.z && z <= b.max.z);
    return ray.intersectObjects(near.map(([mesh]) => mesh), false).length > 0;
  };
  // Middles of long straight stretches, well away from any joint.
  const stretches = city.roads.flatMap((road) => road.points.slice(1).map((b, n) => ({ a: road.points[n], b, road })))
    .filter(({ a, b }) => Math.hypot(b[0] - a[0], b[1] - a[1]) > 25);
  assert.ok(stretches.length > 1000);
  for (let n = 0; n < stretches.length; n += 17) {
    const { a, b, road } = stretches[n];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    // Along the middle, and off to each side of it.
    for (const t of [0.35, 0.5, 0.65]) {
      for (const side of [0, 0.25, -0.25]) {
        const out = side * (road.width - 2);
        const x = a[0] + (b[0] - a[0]) * t - ((b[1] - a[1]) / length) * out;
        const z = a[1] + (b[1] - a[1]) * t + ((b[0] - a[0]) / length) * out;
        assert.ok(covered(x, z), `no tarmac at ${x.toFixed(1)}, ${z.toFixed(1)} on a ${road.kind} road`);
      }
    }
  }
});
