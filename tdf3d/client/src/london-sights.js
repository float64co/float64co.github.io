// Things that stand in London: phone boxes and pillar boxes, hospitals and
// police stations, and the landmarks.
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { furnitureShapes, clockTower } from './streetscape.js';
import { inRing } from './london-data.js';
import { LANDMARKS } from './london-landmarks.js';
import { prism } from './london-world.js';

// The same flattening of latitude and longitude as tools/build_london.py.
const LAT0 = 51.507;
const LON0 = -0.108;
const PER_LAT = 111250;
const PER_LON = 111320 * Math.cos((LAT0 * Math.PI) / 180);
export const place = (lat, lon) => ({ x: (lon - LON0) * PER_LON, z: -(lat - LAT0) * PER_LAT });

export const SITES = {
  hospital: [
    { name: "St Thomas' Hospital", ...place(51.4988, -0.1180) },
    { name: "Guy's Hospital", ...place(51.5030, -0.0868) },
    { name: "St Bartholomew's Hospital", ...place(51.5175, -0.1000) },
  ],
  police: [
    { name: 'Charing Cross Police Station', ...place(51.5095, -0.1250) },
    { name: 'West End Central Police Station', ...place(51.5115, -0.1405) },
    { name: 'Bishopsgate Police Station', ...place(51.5175, -0.0812) },
  ],
};

// Where each site meets the road: { name, x, z, door, car }.
export function siteSpots(city) {
  const spots = {};
  for (const [kind, list] of Object.entries(SITES)) {
    spots[kind] = list.map(({ name, x, z }) => {
      const road = city.roadSpot(x, z);
      const width = Math.max(8, ...city.segmentsNear(road.x, road.z).map((s) => s.road.width));
      // Left of the way the road runs.
      const [lx, lz] = [Math.cos(road.yaw), -Math.sin(road.yaw)];
      const out = width / 2 + 1.5;
      return {
        name, x: road.x, z: road.z,
        door: { x: road.x + lx * out, y: 1, z: road.z + lz * out, yaw: road.yaw },
        car: { x: road.x + lx * 2.5, y: 0.9, z: road.z + lz * 2.5, yaw: road.yaw },
      };
    });
  }
  return spots;
}

// Phone boxes and pillar boxes along the pavements: [{ kind, x, z, yaw }].
export function boxSpots(city, edges) {
  const found = [];
  const random = (n) => {
    const v = Math.sin(n * 91.3 + 17.7) * 43758.5453;
    return v - Math.floor(v);
  };
  const near = new Map();
  for (const b of city.buildings) {
    const key = `${Math.floor(b.x / 60)},${Math.floor(b.z / 60)}`;
    if (!near.has(key)) near.set(key, []);
    near.get(key).push(b);
  }
  const built = (x, z) => {
    for (const dx of [-60, 0, 60])
      for (const dz of [-60, 0, 60])
        for (const b of near.get(`${Math.floor((x + dx) / 60)},${Math.floor((z + dz) / 60)}`) ?? [])
          if (inRing(x, z, b.ring)) return true;
    return false;
  };
  edges.forEach((edge, n) => {
    const roll = random(n);
    if (edge.length < 25 || roll > 0.12) return;
    const middle = Math.max(1, edge.along.findIndex((s) => s >= edge.length / 2));
    const [a, b] = [edge.points[middle - 1], edge.points[middle]];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const side = random(n + 5000) < 0.5 ? 1 : -1;
    const out = edge.width / 2 + 2.3;
    const x = (a[0] + b[0]) / 2 + ((b[1] - a[1]) / length) * out * side;
    const z = (a[1] + b[1]) / 2 - ((b[0] - a[0]) / length) * out * side;
    if (city.onRoad(x, z, 1) || built(x, z) || city.inWater(x, z)) return;
    found.push({ kind: roll < 0.07 ? 'phone' : 'post', x, z, yaw: Math.atan2(b[0] - a[0], b[1] - a[1]) });
  });
  return found;
}

const SIZES = { phone: [0.45, 1.25, 0.45], post: [0.28, 0.75, 0.28] };

// replaced: the map's blocks that made way for the landmarks.
export function buildSights(scene, physics, city, edges, replaced = {}) {
  const solid = (x, y, z, hx, hy, hz) => physics.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y, z));

  const shapes = furnitureShapes();
  const paint = new THREE.MeshLambertMaterial({ vertexColors: true });
  const spots = boxSpots(city, edges);
  const matrix = new THREE.Matrix4();
  const up = new THREE.Vector3(0, 1, 0);
  const unit = new THREE.Vector3(1, 1, 1);
  for (const kind of ['phone', 'post']) {
    const mine = spots.filter((s) => s.kind === kind);
    const mesh = new THREE.InstancedMesh(shapes[kind], paint, Math.max(1, mine.length));
    mine.forEach((s, n) => {
      mesh.setMatrixAt(n, matrix.compose(new THREE.Vector3(s.x, 0, s.z),
        new THREE.Quaternion().setFromAxisAngle(up, s.yaw), unit));
      const [hx, hy, hz] = SIZES[kind];
      solid(s.x, hy, s.z, hx, hy, hz);
    });
    mesh.count = mine.length;
    mesh.frustumCulled = false;
    scene.add(mesh);
  }

  const add = (geometry, colour, x, y, z, basic = false) => {
    const Material = basic ? THREE.MeshBasicMaterial : THREE.MeshLambertMaterial;
    const mesh = new THREE.Mesh(geometry, new Material({ color: colour }));
    mesh.position.set(x, y, z);
    scene.add(mesh);
    return mesh;
  };

  // A tall sign at the kerb marks each hospital and police station.
  for (const [kind, list] of Object.entries(siteSpots(city))) {
    for (const { door } of list) {
      const x = door.x + Math.sin(door.yaw) * 3;
      const z = door.z + Math.cos(door.yaw) * 3;
      add(new THREE.CylinderGeometry(0.1, 0.1, 5, 8), 0x303236, x, 2.5, z);
      solid(x, 2.5, z, 0.12, 2.5, 0.12);
      if (kind === 'hospital') {
        add(new THREE.BoxGeometry(1.8, 1.8, 1.8), 0xf2f2f2, x, 5.8, z, true);
        for (const [w, h, d] of [[1.4, 0.45, 1.84], [0.45, 1.4, 1.84], [1.84, 0.45, 1.4], [1.84, 1.4, 0.45]])
          add(new THREE.BoxGeometry(w, h, d), 0xd01525, x, 5.8, z, true);
      } else {
        add(new THREE.BoxGeometry(1.4, 1.1, 1.4), 0x1f5bd8, x, 5.4, z, true);
        add(new THREE.ConeGeometry(0.8, 0.7, 4).rotateY(Math.PI / 4), 0x1b1d22, x, 6.3, z);
      }
    }
  }

  // A solid box turned to face along `yaw`.
  const turned = (x, y, z, hx, hy, hz, yaw) => physics.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz)
    .setTranslation(x, y, z).setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }));

  // The Elizabeth Tower.
  {
    const { x, z } = LANDMARKS.elizabeth;
    const tower = { x, z, w: 11, d: 11, h: 90 };
    add(new THREE.BoxGeometry(tower.w, tower.h, tower.d), 0xc9ac72, x, tower.h / 2, z);
    solid(x, tower.h / 2, z, tower.w / 2, tower.h / 2, tower.d / 2);
    scene.add(clockTower(tower));
  }
  // Buckingham Palace, long and low in Portland stone, with its portico, balcony and
  // end pavilions on the east front. Solid, and not one of the map's buildings, so
  // nothing can break it.
  {
    const { x, z, yaw, wide, deep } = LANDMARKS.buckingham;
    const stone = new THREE.MeshLambertMaterial({ color: 0xcfc7b2 });
    const pale = new THREE.MeshLambertMaterial({ color: 0xdcd5c2 });
    const dark = new THREE.MeshLambertMaterial({ color: 0x2c3541 });
    const roof = new THREE.MeshLambertMaterial({ color: 0x6d737a });
    const palace = new THREE.Group();
    palace.position.set(x, 0, z);
    palace.rotation.y = yaw;
    const piece = (geometry, material, a, y, c) => {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.set(a, y, c);
      palace.add(mesh);
      return mesh;
    };
    // Where something at (a, c) across and out from the middle is in the world.
    const placed = (a, c) => ({
      x: x + a * Math.cos(yaw) + c * Math.sin(yaw), z: z - a * Math.sin(yaw) + c * Math.cos(yaw),
    });
    const block = (w, h, d, a, c, material = stone) => {
      piece(new THREE.BoxGeometry(w, h, d), material, a, h / 2, c);
      const at = placed(a, c);
      turned(at.x, h / 2, at.z, w / 2, h / 2, d / 2, yaw);
    };
    const front = deep / 2;
    block(wide, 22, deep, 0, 0);                                // the main block
    piece(new THREE.BoxGeometry(wide + 1, 1.2, deep + 1), roof, 0, 22.6, 0); // its parapet and roof
    block(30, 17, 9, 0, front + 4.5, pale);                      // the central portico
    for (const side of [-1, 1]) block(20, 24, 6, side * (wide / 2 - 10), front + 3, pale); // end pavilions
    // The pediment over the portico.
    const gable = new THREE.Shape([new THREE.Vector2(-16, 0), new THREE.Vector2(16, 0), new THREE.Vector2(0, 5.5)]);
    piece(new THREE.ExtrudeGeometry(gable, { depth: 9, bevelEnabled: false }), pale, 0, 17, front);
    // Columns and the balcony.
    for (let n = 0; n < 6; n++) {
      piece(new THREE.CylinderGeometry(0.9, 0.9, 12, 12), pale, -12.5 + n * 5, 7, front + 8.2);
    }
    piece(new THREE.BoxGeometry(16, 0.7, 5), dark, 0, 13.2, front + 6);
    // Rows of windows along the front and the back.
    const panes = [];
    for (const [c, turn] of [[front + 0.15, 1], [-front - 0.15, -1]]) {
      for (const y of [5, 12, 18.5]) {
        for (let a = -wide / 2 + 3; a <= wide / 2 - 3; a += 3.6) {
          // Not on the portico or the pavilions at the front.
          if (turn === 1 && (Math.abs(a) < 17 || Math.abs(a) > wide / 2 - 20)) continue;
          panes.push([a, y, c]);
        }
      }
    }
    const windows = new THREE.InstancedMesh(new THREE.BoxGeometry(1.8, 3.2, 0.3), dark, panes.length);
    const matrix = new THREE.Matrix4();
    panes.forEach(([a, y, c], n) => windows.setMatrixAt(n, matrix.makeTranslation(a, y, c)));
    windows.frustumCulled = false;
    palace.add(windows);
    // The flagstaff, with the Royal Standard flying.
    piece(new THREE.CylinderGeometry(0.15, 0.15, 14, 8), dark, 0, 29, 0);
    piece(new THREE.BoxGeometry(5, 3, 0.1), new THREE.MeshLambertMaterial({ color: 0xc8102e }), 2.6, 33.5, 0);
    scene.add(palace);
  }
  // Nelson's Column.
  {
    const { x, z } = LANDMARKS.nelson;
    add(new THREE.BoxGeometry(9, 7, 9), 0x8e8a82, x, 3.5, z);
    add(new THREE.CylinderGeometry(1.4, 1.8, 40, 12), 0xb9b3a6, x, 27, z);
    add(new THREE.BoxGeometry(4, 1.5, 4), 0xb9b3a6, x, 47.7, z);
    add(new THREE.CylinderGeometry(0.6, 1, 5, 8), 0x6f6a60, x, 51, z);
    solid(x, 3.5, z, 4.5, 3.5, 4.5);
    solid(x, 27, z, 1.6, 20, 1.6);
  }
  // St Paul's: the cathedral's own outline in Portland stone, and its dome.
  {
    const { x, z } = LANDMARKS.stpauls;
    for (const block of replaced.stpauls ?? []) {
      const { walls, roof } = prism({ ring: block.ring, height: 30 });
      const points = new Float32Array([...walls, ...roof].flatMap((v) => v.position));
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(points, 3));
      geometry.computeVertexNormals();
      add(geometry, 0xd6cfbd, 0, 0, 0);
      physics.createCollider(RAPIER.ColliderDesc.trimesh(points, Uint32Array.from({ length: points.length / 3 }, (_, n) => n)));
    }
    add(new THREE.CylinderGeometry(17, 17, 30, 24), 0xded8c8, x, 40, z);
    add(new THREE.SphereGeometry(17.5, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2), 0x7d8a90, x, 55, z);
    add(new THREE.CylinderGeometry(3, 3, 12, 10), 0xded8c8, x, 76, z);
    add(new THREE.SphereGeometry(2.2, 10, 8), 0xc9a23f, x, 84, z);
    solid(x, 43, z, 12, 13, 12);
  }
  // The Shard.
  {
    const { x, z } = LANDMARKS.shard;
    add(new THREE.ConeGeometry(28, 310, 4).rotateY(Math.PI / 4), 0x9fc4d6, x, 155, z);
    solid(x, 40, z, 17, 40, 17);
    solid(x, 140, z, 9, 60, 9);
  }
  // The Gherkin.
  {
    const { x, z } = LANDMARKS.gherkin;
    const profile = [[0, 0], [24, 0], [28, 45], [28, 75], [24, 120], [14, 160], [3, 178], [0, 180]]
      .map(([r, y]) => new THREE.Vector2(r, y));
    add(new THREE.LatheGeometry(profile, 24), 0x4f7c92, x, 0, z);
    physics.createCollider(RAPIER.ColliderDesc.cylinder(70, 24).setTranslation(x, 70, z));
  }
  // The London Eye: a wheel on its edge beside the river.
  {
    const { x, z } = LANDMARKS.eye;
    const wheel = new THREE.Group();
    wheel.position.set(x, 70, z);
    wheel.rotation.y = Math.PI / 2;
    const white = new THREE.MeshLambertMaterial({ color: 0xf1f3f5 });
    wheel.add(new THREE.Mesh(new THREE.TorusGeometry(60, 0.8, 8, 96), white));
    const pod = new THREE.SphereGeometry(2.4, 10, 8);
    const spoke = new THREE.CylinderGeometry(0.15, 0.15, 120, 4);
    for (let n = 0; n < 32; n++) {
      const angle = (n / 32) * Math.PI * 2;
      const capsule = new THREE.Mesh(pod, white);
      capsule.position.set(Math.cos(angle) * 62, Math.sin(angle) * 62, 0);
      wheel.add(capsule);
      if (n >= 16) continue;
      const line = new THREE.Mesh(spoke, white);
      line.rotation.z = angle;
      wheel.add(line);
    }
    scene.add(wheel);
    // Two legs lean in to the hub from the bank, which is to the east.
    const hub = new THREE.Vector3(x, 70, z);
    for (const side of [-1, 1]) {
      const foot = new THREE.Vector3(x + 20, 0, z + side * 18);
      const along = hub.clone().sub(foot);
      const middle = foot.clone().addScaledVector(along, 0.5);
      const leg = add(new THREE.CylinderGeometry(1, 1.4, along.length(), 8), 0xf1f3f5, middle.x, middle.y, middle.z);
      leg.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), along.normalize());
      solid(foot.x - 1, 4, foot.z - side, 2, 4, 2);
    }
  }
  // The two towers of Tower Bridge, and the walkway between them.
  {
    const { towers, yaw, x: mx, z: mz } = LANDMARKS.towerBridge;
    const facing = (mesh) => { mesh.rotation.y = yaw; return mesh; };
    for (const { x, z } of towers) {
      // Either side of the roadway, which runs through.
      for (const side of [-1, 1]) {
        const px = x + Math.cos(yaw) * side * 11;
        const pz = z - Math.sin(yaw) * side * 11;
        facing(add(new THREE.BoxGeometry(6, 55, 12), 0xb8b0a0, px, 27.5, pz));
        turned(px, 27.5, pz, 3, 27.5, 6, yaw);
        facing(add(new THREE.ConeGeometry(2.6, 10, 8), 0x4a5a66, px, 60, pz));
      }
      facing(add(new THREE.BoxGeometry(22, 18, 12), 0xb8b0a0, x, 37, z));
      facing(add(new THREE.ConeGeometry(9, 14, 4).rotateY(Math.PI / 4), 0x4a5a66, x, 53, z));
    }
    const span = Math.hypot(towers[0].x - towers[1].x, towers[0].z - towers[1].z);
    facing(add(new THREE.BoxGeometry(5, 4, span), 0x5b9bc4, mx, 43, mz));
  }
  return { spots };
}
