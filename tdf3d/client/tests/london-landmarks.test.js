import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readLondon, inRing } from '../src/london-data.js';
import { LANDMARKS, clearForLandmarks } from '../src/london-landmarks.js';

const city = readLondon(JSON.parse(readFileSync(new URL('../public/london/map.json', import.meta.url))));
const { kept, replaced } = clearForLandmarks(city.buildings);

test('every block a landmark stands in for is found and removed', () => {
  for (const [key, mark] of Object.entries(LANDMARKS))
    assert.equal(replaced[key]?.length ?? 0, mark.replaces.length, mark.name);
});

test('no ordinary building pokes into a landmark', () => {
  for (const mark of Object.values(LANDMARKS)) {
    for (const ring of mark.ground) {
      const xs = ring.map((p) => p[0]);
      const zs = ring.map((p) => p[1]);
      const into = new Map();
      for (let x = Math.min(...xs); x <= Math.max(...xs); x += 0.5)
        for (let z = Math.min(...zs); z <= Math.max(...zs); z += 0.5) {
          if (!inRing(x, z, ring)) continue;
          for (const b of kept) {
            if (Math.abs(b.x - x) > 300 || Math.abs(b.z - z) > 300 || !inRing(x, z, b.ring)) continue;
            into.set(b, (into.get(b) ?? 0) + 0.25);
          }
        }
      // A square metre or two where walls touch is nothing.
      for (const [b, area] of into) assert.ok(area < 2, `${mark.name}: ${area} m² of a ${b.height} m building`);
    }
  }
});

test('the road runs clear between the piers of Tower Bridge', () => {
  const { towers, ground } = LANDMARKS.towerBridge;
  for (const { x, z } of towers) assert.ok(city.onRoad(x, z), `no road through the tower at ${x} ${z}`);
  for (const ring of ground) {
    const x = ring.reduce((sum, p) => sum + p[0], 0) / 4;
    const z = ring.reduce((sum, p) => sum + p[1], 0) / 4;
    assert.ok(!city.onRoad(x, z, -1), 'a pier in the road');
  }
});

test('Buckingham Palace stands clear of roads, buildings and water, facing the memorial', () => {
  const palace = LANDMARKS.buckingham;
  const [ring] = palace.ground;
  const xs = ring.map((p) => p[0]);
  const zs = ring.map((p) => p[1]);
  for (let x = Math.min(...xs); x <= Math.max(...xs); x += 2) {
    for (let z = Math.min(...zs); z <= Math.max(...zs); z += 2) {
      if (!inRing(x, z, ring)) continue;
      assert.ok(!city.onRoad(x, z, 0), `a road through the palace at ${x.toFixed(0)} ${z.toFixed(0)}`);
      assert.ok(!city.inWater(x, z), 'the palace is in the water');
    }
  }
  // Its front faces the Queen Victoria Memorial, which is the 26 m block east of it.
  const memorial = kept.find((b) => Math.hypot(b.x + 2259, b.z - 574) < 5);
  assert.ok(memorial, 'no memorial block');
  const front = { x: palace.x + Math.sin(palace.yaw), z: palace.z + Math.cos(palace.yaw) };
  const to = { x: memorial.x - palace.x, z: memorial.z - palace.z };
  const along = (front.x - palace.x) * to.x + (front.z - palace.z) * to.z;
  assert.ok(along / Math.hypot(to.x, to.z) > 0.99, 'not facing it');
  // 108 m wide and 70 m deep.
  const corner = Math.hypot(ring[0][0] - palace.x, ring[0][1] - palace.z);
  assert.ok(Math.abs(corner - Math.hypot(54, 35)) < 1e-6);
});
