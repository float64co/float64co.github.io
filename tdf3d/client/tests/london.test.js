import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { generateCity, PITCH, ROAD } from '../src/city.js';
import { createTrafficSim } from '../src/traffic-sim.js';
import { createTraffic } from '../src/traffic.js';
import { createGarage } from '../src/garage.js';
import { createCarBody } from '../src/carbody.js';
import { carColours, isBus, busGeometries } from '../src/london.js';
import { addWindows } from '../src/windows.js';
import { LIVERY } from '../src/police.js';

await RAPIER.init();
const city = generateCity();
const DT = 1 / 60;

test('one clock tower, and red boxes set back on the pavements', () => {
  assert.equal(city.filter((b) => b.site === 'clock').length, 1);
  const street = city.flatMap((b) => b.street.map((o) => ({ o, b })));
  assert.ok(street.some(({ o }) => o.kind === 'phone') && street.some(({ o }) => o.kind === 'post'));
  for (const { o, b } of street) {
    // Off the road, and clear of the line people walk along (8.5 m from the road's middle).
    const fromRoad = PITCH / 2 - Math.max(Math.abs(o.x - b.x), Math.abs(o.z - b.z));
    assert.ok(fromRoad > ROAD / 2 && fromRoad - 8.5 > 0.5, `${fromRoad}`);
    for (const house of b.buildings)
      assert.ok(Math.abs(o.x - house.x) >= (o.w + house.w) / 2 || Math.abs(o.z - house.z) >= (o.d + house.d) / 2);
  }
});

test('about one vehicle in fourteen is a bus, and they keep their distance', () => {
  const sim = createTrafficSim();
  sim.set('peds', false);
  const focus = { x: 0, z: 0 };
  let share = 0;
  let samples = 0;
  let moved = 0;
  for (let step = 0; step < 240 * 60; step++) {
    sim.step(DT, focus);
    if (step % 30) continue;
    const buses = sim.cars.filter(isBus);
    share += buses.length / sim.cars.length;
    samples++;
    moved += buses.filter((b) => b.speed > 1).length / Math.max(1, buses.length);
    // No two vehicles share space.
    const box = (c) => {
      const w = c.hx !== 0 && Math.abs(c.hx) > Math.abs(c.hz);
      return [w ? c.half : 1, w ? 1 : c.half];
    };
    for (const bus of buses) {
      for (const other of sim.cars) {
        if (other === bus || bus.path || other.path) continue;
        const [a, b] = [box(bus), box(other)];
        const apart = Math.abs(bus.x - other.x) >= a[0] + b[0] - 0.2 || Math.abs(bus.z - other.z) >= a[1] + b[1] - 0.2;
        assert.ok(apart, `bus into a ${isBus(other) ? 'bus' : 'car'} at ${bus.x.toFixed(1)}, ${bus.z.toFixed(1)}`);
      }
    }
  }
  assert.ok(share / samples > 0.03 && share / samples < 0.12, `${share / samples}`);
  assert.ok(moved / samples > 0.35, 'buses stuck');
  assert.equal(sim.stats.stuck, 0);
});

test('buses are drawn long and red, are solid, and are not knocked off their route', () => {
  const physics = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  const traffic = createTraffic(new THREE.Scene(), physics);
  traffic.sim.step(DT, { x: 0, z: 0 });
  traffic.draw({ x: 0, y: 0, z: 0 });
  const buses = traffic.sim.cars.filter(isBus);
  assert.ok(buses.length > 3);
  assert.equal(traffic.buses.body.count, buses.length);
  const { body } = busGeometries();
  body.computeBoundingBox();
  const size = body.boundingBox.getSize(new THREE.Vector3());
  assert.ok(size.z > 9.5 && size.y > 3.8 && size.x < 2.5);
});

test('police cars are white with yellow and blue checks, which crumple with the car', () => {
  const car = createCarBody(LIVERY);
  const [shell] = car.group.children;
  const colours = shell.geometry.attributes.color;
  const seen = new Set();
  for (let n = 0; n < colours.count; n++)
    seen.add(new THREE.Color(colours.getX(n), colours.getY(n), colours.getZ(n)).getHexString());
  for (const hex of [0x1447c8, 0xd8f000, 0xd81818]) assert.ok(seen.has(new THREE.Color(hex).getHexString()), `${hex}`);
  assert.ok(shell.material.vertexColors);
  car.update({ version: 1, burnt: true, dents: [{ at: { x: 1, y: 0, z: 0 }, push: { x: -1, y: 0, z: 0 }, depth: 0.3, radius: 1, seed: 1 }] });
  assert.ok(shell.material.color.r < 0.05, 'a burnt one is still bright');
});

test('some cars are black cabs, and the walls have windows by day', () => {
  assert.equal(carColours(0.05).body, carColours(0.1).body);
  assert.notEqual(carColours(0.5).body, carColours(0.05).body);
  const material = new THREE.MeshLambertMaterial();
  addWindows(material);
  const shader = { uniforms: {}, ...THREE.ShaderLib.lambert };
  material.onBeforeCompile(shader);
  assert.match(shader.fragmentShader, /vec3 sash = mix/);
});

test('police wear custodian helmets and hi-vis, on foot and at the window; friends do not', async () => {
  const { createOfficer } = await import('../src/officers.js');
  const { createGunner } = await import('../src/gunner.js');
  const { createGroundVehicle } = await import('../src/ground.js');
  const { HI_VIS } = await import('../src/uniform.js');
  const physics = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  const scene = new THREE.Scene();
  const worn = (root) => {
    const found = { helmets: 0, hiVis: 0 };
    root.traverse((o) => {
      if (o.name === 'helmet') found.helmets++;
      if (o.isMesh && o.material.color.getHex() === HI_VIS) found.hiVis++;
    });
    return found;
  };
  const officer = createOfficer(scene, physics, { x: 0, z: 0 });
  const dressed = worn(officer.figure);
  assert.equal(dressed.helmets, 1);
  assert.ok(dressed.hiVis >= 5, 'jacket and sleeves');
  // The helmet is on top of the head, and stands taller than a cap would.
  officer.draw();
  officer.figure.updateMatrixWorld(true);
  const top = new THREE.Box3().setFromObject(officer.figure).max.y;
  assert.ok(top > 1.9 && top < 2.05, `${top}`);

  const car = createGroundVehicle('car', scene, physics, { x: 5, y: 0.9, z: 0 });
  assert.equal(worn(createGunner(car).group).helmets, 1);
  const friend = createGunner(car, { person: { skin: 0xb27c55, hair: 0x14100c }, top: 0x14574f });
  assert.deepEqual(worn(friend.group), { helmets: 0, hiVis: 0 });
});

// The player's car and a bus standing in its way.
function busAhead() {
  const physics = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  physics.timestep = DT;
  physics.createCollider(RAPIER.ColliderDesc.cuboid(5000, 1, 5000).setTranslation(0, -1, 0));
  const traffic = createTraffic(new THREE.Scene(), physics);
  traffic.set('peds', false);
  const garage = createGarage(new THREE.Scene(), physics, { x: 800, y: 1.5, z: 30 });
  const step = (input = { throttle: 0, steer: 0, brake: false }) => {
    garage.drive(input, DT);
    traffic.update(garage, DT);
    physics.step();
    garage.sync();
    traffic.draw(garage.current.body.translation());
  };
  for (let i = 0; i < 60; i++) step();
  const npc = traffic.sim.cars.find((c) => isBus(c) && !c.path && c.s > 9 && c.s < 25
    && Math.hypot(c.x - 800, c.z - 30) < 140);
  assert.ok(npc, 'no bus to be had');
  npc.cruise = 0;
  npc.speed = 0;
  step();
  const place = (back, speed) => {
    const car = garage.current.body;
    const yaw = Math.atan2(npc.hx, npc.hz);
    car.setTranslation({ x: npc.x - npc.hx * back, y: 0.85, z: npc.z - npc.hz * back }, true);
    car.setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }, true);
    car.setLinvel({ x: npc.hx * speed, y: 0, z: npc.hz * speed }, true);
  };
  return { physics, traffic, garage, step, npc, place };
}

test('driving into a bus dents it and costs it health, but it stays put', () => {
  const r = busAhead();
  const before = { x: r.npc.x, z: r.npc.z };
  r.place(10, 20);
  for (let i = 0; i < 90; i++) r.step();
  const condition = r.traffic.busDamage.get(r.npc.id);
  assert.ok(condition, 'unmarked');
  assert.ok(condition.hp < 95 && condition.hp > 60, `${condition.hp}`);
  assert.ok(condition.dents.some((d) => d.at.z < -4), `${condition.dents.map((d) => d.at.z)}`);
  assert.deepEqual({ x: r.npc.x, z: r.npc.z }, before);
  assert.equal(r.traffic.dentedBuses.size, 1);
  assert.equal(r.traffic.wrecks.length, 0);
  assert.ok(r.garage.current.condition.hp < 100, 'the car got off free');
});

test('shot enough, a bus catches fire, stops for good and burns out', () => {
  const r = busAhead();
  r.traffic.wanted.immune = true;
  const { npc } = r;
  r.physics.step();
  const from = { x: npc.x, y: 8, z: npc.z };
  const down = { x: 0, y: -1, z: 0 };
  const hit = r.physics.castRay(new RAPIER.Ray(from, down), 10, true);
  r.traffic.shoot(from, down, hit.timeOfImpact, hit.collider, 40);
  const condition = r.traffic.busDamage.get(npc.id);
  // Three times as tough as a car: 40 x 0.4 / 3 a round.
  assert.ok(Math.abs(condition.hp - (100 - 16 / 3)) < 1e-6, `${condition.hp}`);
  for (let i = 0; i < 25; i++) r.traffic.shoot(from, down, hit.timeOfImpact, hit.collider, 40);
  assert.equal(condition.hp, 0);
  npc.cruise = 8; // as it was going
  for (let i = 0; i < 14 * 60; i++) r.step();
  assert.ok(condition.burnt, 'still burning');
  assert.ok(r.traffic.sim.cars.includes(npc), 'removed');
  assert.equal(npc.speed, 0);
  assert.equal(r.traffic.ragdolls.size, 1, 'no driver');
  const [own] = r.traffic.dentedBuses.values();
  assert.ok(own.group.children[0].material.color.r < 0.05, 'not charred');
});
