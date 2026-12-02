// Buildings that can be broken.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { voxelize } from '../src/voxels.js';
import { Destruction } from '../src/destruction.js';
import { createRubble } from '../src/rubble.js';
import { createTraffic } from '../src/traffic.js';
import { createGarage } from '../src/garage.js';
import { gridMap } from '../src/maps/grid.js';
import { londonMap } from '../src/maps/london.js';
import { ROCKET } from '../src/ordnance.js';
import { addWindows } from '../src/windows.js';

await RAPIER.init();
const DT = 1 / 60;
const ground = (physics) => physics.createCollider(RAPIER.ColliderDesc.cuboid(500, 1, 500).setTranslation(0, -1, 0));
const house = { ring: [[-6, -4], [6, -4], [6, 4], [-6, 4]], height: 9 };
const grid = gridMap();
const london = londonMap(JSON.parse(readFileSync(new URL('../public/london/map.json', import.meta.url))));

test('a building becomes a hollow shell with a roof, in boxes that touch', () => {
  const chunks = voxelize(house);
  assert.ok(chunks.length > 40 && chunks.length <= 700, `${chunks.length} chunks`);
  const top = Math.max(...chunks.map((c) => c.y + c.sy / 2));
  assert.ok(Math.abs(top - 9) < 1e-6);
  assert.ok(chunks.every((c) => c.y - c.sy / 2 > -1e-6));
  // Hollow below the roof: nothing in the middle at ground level.
  assert.ok(!chunks.some((c) => c.y < 1 && Math.abs(c.x) < 1.5 && Math.abs(c.z) < 1));
  assert.ok(chunks.some((c) => c.material === 'roof'));
  // Odd shapes: an L, a sliver and a tower.
  const L = voxelize({ ring: [[0, 0], [20, 0], [20, 6], [6, 6], [6, 20], [0, 20]], height: 12 });
  const sliver = voxelize({ ring: [[0, 0], [30, 0], [30, 0.4], [0, 0.4]], height: 6 });
  const tower = voxelize({ ring: [[0, 0], [30, 0], [30, 30], [0, 30]], height: 200 });
  for (const found of [L, sliver, tower]) assert.ok(found.length > 0 && found.length <= 700);
});

function standing() {
  const physics = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  physics.timestep = DT;
  ground(physics);
  const d = new Destruction(physics);
  const building = d.addBuilding({}, voxelize(house), 0x9c4a36);
  const step = (seconds) => {
    for (let i = 0; i < seconds * 60; i++) {
      physics.step();
      d.update(DT);
    }
  };
  return { physics, d, building, step };
}

test('left alone it stands; a blast takes out a wall and what hung from it', () => {
  const { d, building, step } = standing();
  const before = d.chunks.size;
  step(3);
  assert.equal(d.chunks.size, before);
  assert.equal(d.clusters.size, 0);
  assert.ok(!building.damaged);
  const count = (y) => [...building.statics].filter((c) => c.pos.y > y).length;
  const upper = count(5);
  // Under the middle of one wall, from outside.
  d.explode(new THREE.Vector3(0, 1.5, 4.5), 5, 400, 12);
  assert.ok(building.damaged);
  assert.ok(d.chunks.size > before - 200 && [...building.statics].length < before, 'nothing broke');
  step(4);
  assert.ok(d.clusters.size > 0, 'nothing fell');
  assert.ok(count(5) < upper, 'the upper wall stayed up');
  // The rest holds.
  assert.ok(building.statics.size > before * 0.4);
});

test('a bullet chips a block, which takes several, and the damage shows', () => {
  const { d, building } = standing();
  const wall = [...building.statics].find((c) => c.pos.z > 3 && c.pos.y < 1);
  const damaged = [];
  d.onDamage = (c) => damaged.push(c);
  const point = new THREE.Vector3().copy(wall.pos);
  const dir = new THREE.Vector3(0, 0, -1);
  d.hit(wall, 25, point, dir);
  assert.ok(!wall.removed && wall.hp < wall.maxHp);
  assert.deepEqual(damaged, [wall]);
  for (let n = 0; n < 12 && !wall.removed; n++) d.hit(wall, 25, point, dir);
  assert.ok(wall.removed);
  assert.ok(d.chunkOf({ handle: -1 }) === undefined);
});

test('taking an untouched building away leaves nothing behind', () => {
  const { physics, d, building } = standing();
  const bodies = physics.bodies.len();
  const colliders = physics.colliders.len();
  d.removeBuilding(building);
  assert.equal(d.chunks.size, 0);
  assert.equal(physics.colliders.len(), colliders - voxelize(house).length);
  assert.equal(physics.bodies.len(), bodies);
});

for (const [name, map] of [['the square city', grid], ['London', london]]) {
  test(`in ${name}, buildings near you are swapped for boxes, and swapped back`, () => {
    const physics = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    physics.timestep = DT;
    const scene = new THREE.Scene();
    const world = map.build(scene, physics);
    const rubble = createRubble(scene, physics, world.buildings, world.chunkMaterial);
    const at = map.start;
    world.update([at]);
    const near = world.buildings.near(at.x, at.z, 90);
    assert.ok(near.length > 3, `${near.length} buildings`);
    const [target] = near;
    const solid = () => physics.colliders.len();
    const whole = solid();
    // Off until asked.
    for (let n = 0; n < 30; n++) rubble.update(at);
    assert.equal(rubble.stats.buildings, 0);
    assert.equal(rubble.radius, 200, 'default radius');
    rubble.on = true;
    rubble.radius = 90;
    for (let n = 0; n < 6 * (near.length + 5); n++) rubble.update(at);
    assert.equal(rubble.stats.buildings, near.length);
    assert.ok(rubble.stats.chunks > 100);
    assert.ok(rubble.mesh.count > 100);
    // Where the building stood is boxes now, not the old shape.
    const shell = [...rubble.destruction.buildings].find((b) => b.source === target);
    assert.ok(shell && shell.statics.size > 10);
    // A bullet breaks a block; so does the world moving on: streaming does not bring the old one back.
    world.update([{ x: at.x + 3000, z: at.z }]);
    world.update([at]);
    const hit = shell.statics.values().next().value;
    rubble.destruction.hit(hit, 1e6, hit.pos.clone(), new THREE.Vector3(0, 0, 1));
    assert.ok(hit.removed && shell.damaged);
    // Walking away puts back what is whole, and keeps what is damaged.
    const away = { x: at.x + 600, z: at.z + 600 };
    for (let n = 0; n < 2000; n++) rubble.update(away);
    const left = [...rubble.destruction.buildings].map((b) => b.source).filter((b) => near.includes(b));
    assert.deepEqual(left, [target], 'only the damaged building should stay');
    rubble.on = false;
    assert.equal(rubble.stats.buildings, 0);
    assert.equal(rubble.stats.chunks, 0);
    assert.equal(rubble.mesh.count, 0);
    world.update([at]);
    assert.equal(solid(), whole, 'colliders not back as they were');
  });
}

test('a rocket at a wall blows a hole in it and counts as a crime; bullets chip it', () => {
  const physics = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  physics.timestep = DT;
  const scene = new THREE.Scene();
  const world = grid.build(scene, physics);
  const traffic = createTraffic(scene, physics, 5, grid);
  traffic.set('cars', false);
  traffic.set('peds', false);
  const garage = createGarage(scene, physics, grid.start, 'car', () => {}, grid.roadSpot);
  const rubble = createRubble(scene, physics, world.buildings, world.chunkMaterial);
  traffic.attach(rubble);
  rubble.on = true;
  rubble.radius = 60;
  const at = grid.start;
  world.update([at]);
  for (let n = 0; n < 600; n++) rubble.update(at);
  const tall = [...rubble.destruction.buildings].sort((a, b) => b.statics.size - a.statics.size)[0];
  const before = tall.statics.size;
  const low = [...tall.statics].filter((c) => c.anchored).sort((a, b) => a.pos.z - b.pos.z)[0];
  traffic.explode(garage, new THREE.Vector3(low.pos.x, low.pos.y, low.pos.z - 2), ROCKET);
  assert.ok(tall.statics.size < before - 3, `${before} -> ${tall.statics.size}`);
  assert.ok(tall.damaged);
  // A bullet found by ray.
  physics.step();
  const target = [...tall.statics].filter((c) => c.anchored).sort((a, b) => b.pos.z - a.pos.z)[0];
  const from = { x: target.pos.x, y: target.pos.y, z: target.pos.z - 20 };
  const solid = physics.castRay(new RAPIER.Ray(from, { x: 0, y: 0, z: 1 }), 40, true);
  const chunk = rubble.chunkOf(solid.collider);
  assert.ok(chunk);
  const hp = chunk.hp;
  traffic.shoot(from, { x: 0, y: 0, z: 1 }, solid.timeOfImpact, solid.collider, 25);
  assert.ok(chunk.removed || chunk.hp < hp);
});

for (const [name, map] of [['the square city', grid], ['London', london]]) {
  test(`in ${name}, the boxes are the colours of the building they replace, and share its windows`, () => {
    const physics = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    const scene = new THREE.Scene();
    const world = map.build(scene, physics);
    const rubble = createRubble(scene, physics, world.buildings, world.chunkMaterial);
    rubble.on = true;
    const at = map.start;
    for (let n = 0; n < 40; n++) rubble.update(at);
    assert.ok(rubble.mesh.material === world.chunkMaterial);
    assert.ok(rubble.mesh.geometry.attributes.restCentre);
    assert.ok(rubble.mesh.geometry.attributes.wallYaw);
    const unharmed = [...rubble.destruction.buildings].slice(0, 8);
    assert.ok(unharmed.length > 3);
    const colour = new THREE.Color();
    const same = (a, b) => assert.ok(Math.abs(a.r - b.r) + Math.abs(a.g - b.g) + Math.abs(a.b - b.b) < 1e-6, `${a.getHexString()} vs ${b.getHexString()}`);
    for (const building of unharmed) {
      const look = world.buildings.describe(building.source);
      for (const chunk of building.statics) {
        const wanted = chunk.material === 'roof' ? look.roofColour ?? look.colour : look.colour;
        rubble.mesh.getColorAt(rubble.slotOf(chunk), colour);
        same(colour, new THREE.Color(wanted));
      }
      // And the same height and footprint: the top of the roof is where the old one was.
      const top = Math.max(...[...building.statics].map((c) => c.pos.y + c.half.y));
      assert.ok(Math.abs(top - look.height) < 1e-6);
    }
    // Roofs are not the colour of walls in London, as they were not before.
    if (map === london) {
      const b = unharmed[0];
      const wall = [...b.statics].find((c) => c.material !== 'roof');
      const roof = [...b.statics].find((c) => c.material === 'roof');
      assert.notEqual(wall.tint, roof.tint);
    }
  });
}

test('falling debris hurts and knocks over the player, pedestrians, squad and police', () => {
  const physics = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  physics.timestep = DT;
  const scene = new THREE.Scene();
  const world = grid.build(scene, physics);
  const traffic = createTraffic(scene, physics, 5, grid);
  traffic.set('cars', false);
  traffic.police.settings.enabled = false;
  traffic.squad.enabled = true;
  const garage = createGarage(scene, physics, grid.start, 'car', () => {}, grid.roadSpot);
  const rubble = createRubble(scene, physics, world.buildings, world.chunkMaterial);
  traffic.attach(rubble);
  rubble.on = true;
  const run = (seconds) => {
    for (let i = 0; i < Math.round(seconds * 60); i++) {
      garage.drive({ throttle: 0, steer: 0, strafe: 0, turn: 0, brake: true }, DT);
      world.update([garage.current.body.translation()]);
      traffic.update(garage, DT);
      physics.step();
      rubble.step(DT);
      traffic.takeDamage();
    }
  };
  run(2);
  garage.toggle();
  run(4);
  const walker = () => garage.current;
  const player = walker().body.translation();
  const squad = traffic.squad.members.map((m) => m.actor).filter(Boolean);
  const gangster = traffic.gang.add({ x: player.x + 6, z: player.z });
  assert.ok(squad.length === 3);
  // Pedestrians walk on, so drop blocks on everyone who is near, from not so high.
  const crowd = traffic.sim.peds.filter((p) => Math.hypot(p.x - player.x, p.z - player.z) < 40).slice(0, 12);
  assert.ok(crowd.length >= 3, `${crowd.length} people about`);
  const beside = (x, z) => ({ x, z });
  // A big block, up high over each, falling.
  const drop = (x, z) => {
    const building = rubble.destruction.addBuilding({}, [{ x, y: 6, z, sx: 2.5, sy: 2.5, sz: 2.5, material: 'brick' }], 0x888888);
    const [chunk] = building.statics;
    rubble.destruction.spawnCluster([chunk]);
  };
  const before = {
    squad: traffic.squad.members.map((m) => m.hp),
    gang: gangster.actor.hp, ped: crowd.map((p) => p.hp),
  };
  const seen = { player: false, squad: new Set(), gang: false, ped: false };
  let hurt = 0;
  drop(player.x, player.z);
  drop(player.x + 6, player.z);
  for (const p of crowd) drop(p.x + p.hx * 0.7, p.z + p.hz * 0.7);
  for (const actor of squad) drop(actor.x, actor.z);
  for (let i = 0; i < 4 * 60; i++) {
    run(1 / 60);
    hurt += traffic.takeDamage();
    seen.player ||= walker().down;
    traffic.squad.members.forEach((m, n) => { if (m.actor.down || m.hp < 100) seen.squad.add(n); });
    seen.gang ||= gangster.actor.down || gangster.actor.hp < before.gang;
    seen.ped ||= traffic.sim.fallen.length > 0 || crowd.some((p, n) => p.hp < before.ped[n]);
  }
  assert.ok(seen.player, 'the player was not knocked over');
  assert.equal(seen.squad.size, 3, 'squad untouched');
  assert.ok(seen.gang, 'gang untouched');
  assert.ok(seen.ped, 'pedestrian untouched');
}
);

test('the windows of a piece of building go with it, not over it', () => {
  // The shader, as it is made for a moving box and for one that does not move.
  const shaderFor = (options) => {
    const material = new THREE.MeshLambertMaterial();
    addWindows(material, options);
    const shader = { uniforms: {}, vertexShader: '#include <project_vertex>', fragmentShader: '#include <color_fragment>\n#include <emissivemap_fragment>' };
    material.onBeforeCompile(shader);
    return shader.vertexShader;
  };
  const moving = shaderFor({ rest: true });
  assert.match(moving, /attribute vec3 restCentre/);
  assert.match(moving, /transformed \* windowSize \+ restCentre/);
  assert.doesNotMatch(moving, /instanceMatrix \* windowPoint/, 'still follows the world');
  assert.match(shaderFor({}), /instanceMatrix \* windowPoint/);

  // And the place it is made from stays where the box was made.
  const physics = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  physics.timestep = DT;
  ground(physics);
  const rubble = createRubble(new THREE.Scene(), physics, {
    near: () => [], describe: () => ({}), hide() {}, show() {},
  }, new THREE.MeshLambertMaterial());
  rubble.on = true;
  const building = rubble.destruction.addBuilding({}, [
    { x: 3, y: 8, z: -2, sx: 2, sy: 2, sz: 2, material: 'brick', yaw: 0.4 },
  ], 0x888888);
  const [chunk] = building.statics;
  rubble.destruction.spawnCluster([chunk]);
  const start = rubble.restOf(chunk);
  assert.deepEqual([start.x, start.y, start.z], [3, 8, -2]);
  for (let i = 0; i < 90; i++) {
    physics.step();
    rubble.step(DT);
    rubble.draw();
  }
  const now = new THREE.Vector3();
  rubble.destruction.pose(chunk, now);
  assert.ok(now.y < 7, `it did not fall: ${now.y}`);
  const after = rubble.restOf(chunk);
  assert.deepEqual([after.x, after.y, after.z], [3, 8, -2], 'the pattern moved with the world');
  // A fragment of it starts from where it was broken off.
  rubble.destruction.hit(chunk, 1e6, now.clone(), new THREE.Vector3(0, 0, 1));
  const pieces = [...rubble.destruction.chunks];
  for (const piece of pieces) {
    const at = rubble.restOf(piece);
    assert.ok(at.distanceTo(now) < 3, 'a fragment is not where it broke off');
  }
});

// A game with a building to break, an empty bit of road, and a crowd.
function scene(police = false) {
  const physics = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  physics.timestep = DT;
  const sc = new THREE.Scene();
  const world = grid.build(sc, physics);
  const traffic = createTraffic(sc, physics, 5, grid);
  traffic.set('cars', false);
  traffic.police.settings.enabled = police;
  const garage = createGarage(sc, physics, grid.start, 'car', () => {}, grid.roadSpot);
  const rubble = createRubble(sc, physics, world.buildings, world.chunkMaterial);
  traffic.attach(rubble);
  rubble.on = true;
  rubble.radius = 80;
  const run = (seconds) => {
    for (let i = 0; i < Math.round(seconds * 60); i++) {
      garage.drive({ throttle: 0, steer: 0, strafe: 0, turn: 0, brake: true }, DT);
      world.update([garage.current.body.translation()]);
      rubble.update(garage.current.body.translation());
      traffic.update(garage, DT);
      physics.step();
      rubble.step(DT);
      traffic.takeDamage();
    }
  };
  run(8);
  garage.toggle();
  run(1);
  return { physics, traffic, garage, rubble, run, world };
}

test('breaking a building is a crime, more for bringing a lot of it down', () => {
  const { traffic, garage, rubble, physics } = scene();
  assert.equal(traffic.wanted.level, 0);
  // A blast in the open breaks nothing.
  const p = garage.current.body.translation();
  traffic.explode(garage, new THREE.Vector3(p.x, 40, p.z), ROCKET);
  assert.equal(traffic.wanted.level, 0, 'a blast in thin air');
  // A bullet that only chips it, and one that breaks a block.
  const [building] = [...rubble.destruction.buildings].sort((a, b) => b.statics.size - a.statics.size);
  const wall = [...building.statics].filter((c) => c.anchored)[0];
  const solid = (c) => {
    physics.step();
    const from = { x: c.pos.x, y: c.pos.y, z: c.pos.z - 30 };
    const found = physics.castRay(new RAPIER.Ray(from, { x: 0, y: 0, z: 1 }), 80, true);
    return { from, found };
  };
  const shot = solid(wall);
  const chunk = rubble.chunkOf(shot.found.collider);
  traffic.shoot(shot.from, { x: 0, y: 0, z: 1 }, shot.found.timeOfImpact, shot.found.collider, 1);
  const chipped = traffic.wanted.level;
  chunk.hp = 1;
  traffic.shoot(shot.from, { x: 0, y: 0, z: 1 }, shot.found.timeOfImpact, shot.found.collider, 25);
  assert.ok(chunk.removed);
  // Each is on top of the gunfire itself, which is one star.
  assert.ok(traffic.wanted.level >= chipped);
  // A blast that brings the building down.
  traffic.wanted.clear();
  const low = [...building.statics].filter((c) => c.anchored);
  const middle = low[Math.floor(low.length / 2)];
  traffic.explode(garage, new THREE.Vector3(middle.pos.x, 2, middle.pos.z), { radius: 30, damage: 2000, push: 14 });
  assert.ok(traffic.wanted.level >= 2, `${traffic.wanted.level} stars for flattening a building`);
});

test('a small blast at a building is one crime; the same blast at nothing is none', () => {
  for (const nothing of [true, false]) {
    const { traffic, garage, rubble } = scene();
    const [building] = [...rubble.destruction.buildings];
    const hole = [...building.statics].find((c) => c.anchored);
    const at = nothing ? new THREE.Vector3(hole.pos.x, 600, hole.pos.z) : new THREE.Vector3(hole.pos.x, hole.pos.y, hole.pos.z);
    traffic.explode(garage, at, { radius: 3, damage: 500, push: 10 });
    assert.equal(traffic.wanted.level > 0, !nothing);
  }
});

test('people killed by what you brought down count against you; others do not', () => {
  for (const blame of [true, false]) {
    const { traffic, garage, rubble, run } = scene();
    const crowd = traffic.sim.peds.filter((p) => Math.hypot(p.x - garage.current.body.translation().x,
      p.z - garage.current.body.translation().z) < 40).slice(0, 8);
    assert.ok(crowd.length >= 3);
    rubble.destruction.blame = blame;
    for (const ped of crowd) {
      const building = rubble.destruction.addBuilding({}, [
        { x: ped.x + ped.hx * 0.7, y: 3.5, z: ped.z + ped.hz * 0.7, sx: 4, sy: 4, sz: 4, material: 'brick' },
      ], 0x888888);
      rubble.destruction.spawnCluster([...building.statics]);
    }
    rubble.destruction.blame = false;
    traffic.wanted.clear();
    run(3);
    assert.ok(traffic.sim.fallen.length > 0, 'nobody was hit');
    assert.equal(traffic.wanted.level > 0, blame, blame ? 'no crime for the dead' : 'a crime nobody committed');
  }
});

test('blame goes with the pieces as they split and break further', () => {
  const physics = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  physics.timestep = DT;
  ground(physics);
  const d = new Destruction(physics);
  const building = d.addBuilding({}, voxelize(house), 0x9c4a36);
  const point = new THREE.Vector3(0, 1.5, 4.5);
  const result = d.explode(point, 5, 400, 12, true);
  assert.ok(result.broken > 0 && result.loosed > 0, JSON.stringify(result));
  assert.ok(d.clusters.size > 0);
  assert.ok([...d.clusters].every((c) => c.blame), 'something fell that was not blamed');
  assert.ok(!d.blame, 'blame left on');
  for (let i = 0; i < 240; i++) {
    physics.step();
    d.update(DT);
  }
  assert.ok([...d.clusters].every((c) => c.blame), 'splitting lost it');
  assert.ok(building.damaged);
  // The same, not by the player.
  const other = new Destruction(physics);
  other.addBuilding({}, voxelize({ ring: [[20, -4], [32, -4], [32, 4], [20, 4]], height: 9 }), 0x9c4a36);
  other.explode(new THREE.Vector3(26, 1.5, 4.5), 5, 400, 12);
  assert.ok([...other.clusters].every((c) => !c.blame));
});
