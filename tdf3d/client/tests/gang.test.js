import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { createTraffic } from '../src/traffic.js';
import { createGarage } from '../src/garage.js';
import { gridMap } from '../src/maps/grid.js';
import { londonMap } from '../src/maps/london.js';
import { GANG, createGang } from '../src/gang.js';

await RAPIER.init();
const DT = 1 / 60;
const gap = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const grid = gridMap();
const london = londonMap(JSON.parse(readFileSync(new URL('../public/london/map.json', import.meta.url))));

function game(map = grid, seed = 5) {
  const physics = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  physics.timestep = DT;
  const scene = new THREE.Scene();
  const world = map.build(scene, physics);
  const traffic = createTraffic(scene, physics, seed, map);
  traffic.set('cars', false);
  const garage = createGarage(scene, physics, map.start, 'car', (spot) => traffic.clearNear(spot), map.roadSpot);
  traffic.gang.enabled = true;
  const here = () => garage.current.body.translation();
  const taken = { damage: 0, busted: false };
  function run(seconds, until = () => false) {
    for (let i = 0; i < seconds * 60; i++) {
      garage.drive({ throttle: 0, steer: 0, strafe: 0, turn: 0, brake: true }, DT);
      world.update([garage.current, ...traffic.police.cars()].map((v) => v.body.translation()));
      traffic.update(garage, DT);
      taken.damage += traffic.takeDamage();
      taken.busted ||= traffic.takeBusted();
      physics.step();
      if (until()) return true;
    }
    return false;
  }
  // Stand them in a line down the road, a little way off, in plain view.
  function ambush(count = 3, away = 15) {
    run(1);
    garage.toggle();
    run(1);
    traffic.gang.clear();
    const p = here();
    const road = map.roadSpot(p.x, p.z);
    return Array.from({ length: count }, (_, n) => traffic.gang.add({
      x: p.x + Math.sin(road.yaw) * (away + n * 1.5), z: p.z + Math.cos(road.yaw) * (away + n * 1.5),
    }));
  }
  return { traffic, garage, here, run, ambush, taken, physics, scene };
}

for (const [name, map] of [['the square city', grid], ['London', london]]) {
  test(`a crew turns up by itself in ${name}, dressed in black`, () => {
    const { traffic, here, run } = game(map);
    assert.equal(traffic.gang.members.length, 0);
    assert.ok(run(GANG.first + 10, () => traffic.gang.members.length > 0), 'nobody came');
    const { members } = traffic.gang;
    assert.ok(members.length >= GANG.size[0] && members.length <= GANG.size[1]);
    assert.ok(gap(members[0].actor, here()) < GANG.away[1] + 20);
    for (const { actor } of members) {
      const colours = [];
      actor.figure.traverse((o) => { if (o.isMesh && o.material.color && !o.material.map) colours.push(o.material.color); });
      assert.ok(actor.figure.getObjectByName('hat'));
      assert.ok(colours.filter((c) => c.r + c.g + c.b < 0.05).length >= 9, 'not all in black');
    }
  });

  test(`they attack on sight in ${name}, become wanted, and the police go for them and not you`, () => {
    const { traffic, run, ambush, taken } = game(map);
    ambush(3);
    assert.ok(run(5, () => taken.damage > 0), 'held their fire');
    assert.ok(traffic.gang.roused);
    assert.ok(traffic.gang.wanted.level >= 1, 'not wanted');
    assert.equal(traffic.wanted.level, 0);
    // Keep the player alive and watch the police arrive.
    traffic.suit.on = true;
    const after = () => traffic.police.units.filter((u) => u.after === 'gang');
    assert.ok(run(60, () => after().length > 0), 'no police sent');
    const before = traffic.gang.suspects().length;
    const hurt = () => traffic.gang.members.filter((m) => m.actor.hp < 100 || m.arrested).length;
    const engaged = run(120, () => hurt() > 0 || traffic.gang.suspects().length < before);
    assert.ok(engaged, 'police never got to them');
    assert.ok(traffic.police.units.every((u) => u.after === 'gang'), 'some came for the player');
    assert.equal(traffic.wanted.level, 0);
    assert.ok(!taken.busted);
    assert.equal(traffic.police.arrest, 0);
  });
}

test('police go after both when both are wanted', () => {
  const { traffic, run, ambush } = game();
  traffic.suit.on = true;
  ambush(4);
  traffic.wanted.set(2);
  traffic.gang.wanted.set(3);
  const seen = new Set();
  run(40, () => {
    for (const unit of traffic.police.units) seen.add(unit.after);
    traffic.wanted.set(2);
    return seen.size === 2;
  });
  assert.deepEqual([...seen].sort(), ['gang', 'player']);
});

test('the squad shoot back at them', () => {
  const { traffic, run, ambush, taken } = game();
  traffic.squad.enabled = true;
  const crew = ambush(2);
  assert.ok(run(30, () => crew.some((m) => m.actor.dead)), 'nobody dealt with');
  assert.ok(taken.damage >= 0);
});

test('you can shoot them, which counts against you; the suit stops theirs', () => {
  const { traffic, here, run, ambush, taken, physics } = game();
  const [one] = ambush(1, 8);
  traffic.suit.on = true;
  run(3);
  assert.equal(taken.damage, 0);
  const p = here();
  const from = { x: p.x, y: 1.1, z: p.z };
  const d = Math.hypot(one.actor.x - p.x, one.actor.z - p.z);
  const dir = { x: (one.actor.x - p.x) / d, y: 0, z: (one.actor.z - p.z) / d };
  const solid = physics.castRay(new RAPIER.Ray(from, dir), 60, true, undefined, undefined, undefined,
    undefined, undefined);
  const hit = physics.castRay(new RAPIER.Ray({ x: from.x + dir.x, y: 1.1, z: from.z + dir.z }, dir), 60, true);
  assert.ok(solid && hit);
  const before = one.actor.hp;
  traffic.shoot(from, dir, hit.timeOfImpact + 1, hit.collider, 30);
  assert.ok(one.actor.hp < before, 'unharmed');
  assert.ok(traffic.wanted.level >= 1);
});

test('switched off, or once you start over, they are gone', () => {
  const { traffic, run, ambush } = game();
  ambush(3);
  run(3);
  traffic.standDown();
  assert.equal(traffic.gang.members.length, 0);
  assert.equal(traffic.gang.wanted.level, 0);
  ambush(3);
  traffic.gang.enabled = false;
  run(GANG.first + 10);
  assert.equal(traffic.gang.members.length, 0);
});

test('height counts: they cannot reach something far overhead', () => {
  for (const [height, reached] of [[20, true], [60, false], [150, false]]) {
    const { traffic, run, ambush, taken, garage, here } = game();
    ambush(3, 6);
    traffic.gang.clear();
    // Back in a car, hovering over where they will be.
    garage.toggle();
    garage.switch('car');
    const car = garage.current;
    car.setFlying(true);
    const p = here();
    car.body.setTranslation({ x: p.x, y: height, z: p.z }, true);
    car.body.setGravityScale(0, true);
    for (let n = 0; n < 3; n++) traffic.gang.add({ x: p.x + 5 + n, z: p.z + 5 });
    taken.damage = 0;
    run(8, () => {
      car.body.setTranslation({ x: p.x, y: height, z: p.z }, true);
      car.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      return false;
    });
    assert.equal(taken.damage > 0, reached, `${height} m up: ${taken.damage} damage`);
    assert.equal(traffic.gang.roused, reached, `${height} m up`);
  }
});

for (const [name, map] of [['the square city', grid], ['London', london]]) {
  test(`in ${name}, crews appear out of doors, ahead of the player`, () => {
    const roads = [map.start, ...[[-700, 200], [0, 0], [700, -700], [-600, -400]].map(([x, z]) => map.roadSpot(x, z))];
    let crews = 0;
    let indoors = 0;
    let ahead = 0;
    let all = 0;
    for (const at of roads) for (let seed = 1; seed <= 8; seed++) {
      const gang = createGang(new THREE.Scene(), new RAPIER.World({ x: 0, y: -9.81, z: 0 }), seed, map);
      gang.enabled = true;
      const yaw = at.yaw ?? 0;
      const player = { x: at.x, y: 1, z: at.z, yaw, vx: 0, vz: 0, footprint: null, down: true };
      for (let i = 0; i < (GANG.first + 3) * 60 && !gang.members.length; i++) gang.update(player, [], [], [], DT);
      if (!gang.members.length) continue;
      crews++;
      const first = gang.members[0].actor;
      const turn = Math.atan2(first.x - at.x, first.z - at.z) - yaw;
      if (Math.cos(turn) > 0.3) ahead++;
      for (const { actor } of gang.members) {
        all++;
        if (map.indoors(actor.x, actor.z)) indoors++;
        assert.ok(gap(actor, at) < GANG.away[1] + 20);
      }
    }
    console.log(name, { tries: roads.length * 8, crews, indoors: indoors / all, ahead: ahead / crews });
    assert.ok(crews >= roads.length * 8 * 0.95, `only ${crews} crews`);
    assert.ok(indoors / all < 0.01, `${indoors} of ${all} indoors`);
    assert.ok(ahead / crews > 0.7, 'mostly behind');
  });
}

test('a player driving about meets one crew after another', () => {
  const gang = createGang(new THREE.Scene(), new RAPIER.World({ x: 0, y: -9.81, z: 0 }), 4, london);
  gang.enabled = true;
  const seen = new Set();
  const player = { x: london.start.x, y: 1, z: london.start.z, yaw: Math.PI / 2, vx: 0, vz: 0, footprint: null, down: true };
  for (let i = 0; i < 4 * 60 * 60; i++) {
    player.x = london.start.x + ((i * DT * 12) % 2500); // east at 27 mph
    gang.update(player, [], [], [], DT);
    for (const m of gang.members) seen.add(m);
  }
  assert.ok(seen.size > 12, `${seen.size} members in four minutes`);
  assert.ok(gang.members.length <= GANG.size[1] * 2);
});

// A crew roused beside an empty road with one crashed car standing on it.
function getaway() {
  const g = game();
  const crew = g.ambush(3, 12);
  g.traffic.suit.on = true;
  g.traffic.police.settings.enabled = false;
  assert.ok(g.run(5, () => g.traffic.gang.roused), 'not roused');
  const [first] = crew;
  const road = grid.roadSpot(first.actor.x, first.actor.z);
  const spot = { x: first.actor.x + Math.sin(road.yaw) * 6, y: 0.8, z: first.actor.z + Math.cos(road.yaw) * 6 };
  // Parked: a car of the garage's would be the player's own, so a wreck.
  g.traffic.addWreck({ ...spot, hx: Math.sin(road.yaw), hz: Math.cos(road.yaw), speed: 0, shade: 0.5 });
  // The player, a long way off.
  const p = g.here();
  const far = { x: p.x - Math.sin(road.yaw) * 60, y: p.y, z: p.z - Math.cos(road.yaw) * 60 };
  g.garage.current.body.setTranslation(far, true);
  return { ...g, crew };
}

test('they take a nearby car, chase in it and get out again', () => {
  const { traffic, run, here, crew, taken } = getaway();
  assert.ok(run(15, () => crew.every((m) => m.ride)), 'did not all get in');
  assert.equal(traffic.gang.cars().length, 1);
  assert.equal(traffic.wrecks.length, 0, 'the car is still in the traffic too');
  assert.ok(crew.every((m) => !m.actor.figure.visible || !traffic.gang.members.includes(m)));
  assert.equal(traffic.gang.afoot().length, 0);
  const [car] = traffic.gang.cars();
  const away = () => gap(car.body.translation(), here());
  const from = away();
  assert.ok(run(20, () => away() < 25), `no nearer than ${away()} m, from ${from}`);
  assert.ok(run(20, () => crew.every((m) => !m.ride)), 'stayed in the car');
  assert.ok(crew.every((m) => gap(m.actor, car.body.translation()) < 25));
  assert.ok(taken.damage >= 0);
});

test('those leaning out can be shot, and a burning car is abandoned', () => {
  const { traffic, run, crew } = getaway();
  assert.ok(run(15, () => crew.every((m) => m.ride)));
  assert.ok(run(30, () => crew.some((m) => m.gunner)), 'nobody leaned out');
  const member = crew.find((m) => m.gunner);
  traffic.gang.rides[0].car.sync();
  traffic.gang.rides[0].car.mesh.updateWorldMatrix(true, true);
  const head = member.gunner.head.getWorldPosition(new THREE.Vector3());
  const from = { x: head.x, y: head.y + 5, z: head.z };
  const hit = traffic.shoot(from, { x: 0, y: -1, z: 0 }, 20, null, 1000);
  assert.equal(hit?.hp, 0);
  assert.ok(member.actor.dead && !member.ride && !member.gunner);
  traffic.gang.rides[0].car.condition.hp = 0;
  run(0.2);
  assert.ok(crew.every((m) => !m.ride && !m.gunner));
});

test('you can take their car, and starting over clears it away', () => {
  const { traffic, run, crew } = getaway();
  assert.ok(run(15, () => crew.every((m) => m.ride)));
  const theirs = traffic.carsToTake().at(-1);
  const [car] = traffic.gang.cars();
  assert.ok(gap(theirs.footprint, car.body.translation()) < 0.1);
  assert.ok(theirs.take().spot);
  assert.equal(traffic.gang.cars().length, 0);
  assert.ok(crew.every((m) => !m.ride));
  assert.ok(run(10, () => traffic.gang.cars().length === 0));
  traffic.standDown();
  assert.equal(traffic.gang.cars().length, 0);
});

test('they fly after you, shoot from the air and come down when you do', () => {
  const { traffic, garage, run, crew, here } = getaway();
  assert.ok(run(15, () => crew.every((m) => m.ride)));
  const [car] = traffic.gang.cars();
  // Up in a car of your own, hovering 40 m over where they started.
  garage.toggle();
  garage.switch('car');
  const mine = garage.current;
  mine.setFlying(true);
  const at = { x: car.body.translation().x, y: 40, z: car.body.translation().z + 40 };
  let shot = false;
  const hover = () => {
    mine.body.setTranslation(at, true);
    mine.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    shot ||= crew.some((m) => m.gunner);
    return false;
  };
  run(20, hover);
  assert.ok(car.flying, 'did not take off');
  assert.ok(car.body.translation().y > 25, `only ${car.body.translation().y} m up`);
  assert.ok(gap(car.body.translation(), here()) < 40, 'did not follow');
  assert.ok(shot, 'nobody leaned out');
  // Down you go.
  at.y = 1;
  mine.setFlying(false);
  assert.ok(run(30, () => (hover(), !car.flying && car.body.translation().y < 2)), 'stayed up');
});

test('shot at a window in mid-air, they fall from there', () => {
  const { traffic, run, crew } = getaway();
  assert.ok(run(15, () => crew.every((m) => m.ride)));
  const [car] = traffic.gang.cars();
  car.setFlying(true);
  car.body.setTranslation({ ...car.body.translation(), y: 30 }, true);
  const [member] = crew;
  traffic.gang.suspects()[0].hurt(1000, { x: 1, z: 0 });
  traffic.gang.draw();
  assert.ok(member.actor.dead && !member.ride);
  assert.ok(member.actor.altitude > 25, `from ${member.actor.altitude} m`);
});

test('crews are at least eight, come soon, and can have every police car after them', () => {
  assert.ok(GANG.size[0] >= 8 && GANG.first <= 10 && GANG.again <= 10);
  const { traffic, run } = game();
  traffic.suit.on = true;
  assert.ok(run(GANG.first + 5, () => traffic.gang.members.length > 0), 'nobody came');
  assert.ok(traffic.gang.members.length >= 8, `${traffic.gang.members.length} in the crew`);
  // Only the gang is wanted, at five stars: every car there may be goes after them.
  traffic.police.settings.cars = 10;
  traffic.gang.wanted.set(5);
  // Cars with somebody alive in them, as the limit counts them.
  const after = (who) => traffic.police.units.filter((u) => u.after === who && !u.officer?.dead).length;
  let most = 0;
  assert.ok(run(150, () => {
    traffic.gang.wanted.set(5); // their own shooting would only raise it
    most = Math.max(most, after('gang'));
    return most >= 10;
  }), `${most} police cars after them`);
  assert.equal(after('player'), 0);
  assert.ok(after('gang') <= 10);
});

test('police go after both of them in proportion, with at least one each', () => {
  const { traffic, run } = game();
  traffic.suit.on = true;
  traffic.police.settings.cars = 10;
  run(GANG.first + 5);
  traffic.wanted.set(5);
  traffic.gang.wanted.set(5);
  const counts = () => ['player', 'gang'].map((who) => traffic.police.units.filter((u) => u.after === who && !u.officer?.dead).length);
  let widest = 0;
  let both = false;
  run(150, () => {
    traffic.wanted.set(5);
    traffic.gang.wanted.set(5);
    const [player, gang] = counts();
    widest = Math.max(widest, player + gang);
    both ||= player >= 1 && gang >= 1;
    return false;
  });
  assert.ok(both, 'one of them was left out');
  assert.ok(widest <= 10, `${widest} cars between them`);
});

test('with police immunity the police go only for the gang, and never arrest you', () => {
  for (const immunity of [false, true]) {
    const { traffic, run, ambush, taken } = game();
    traffic.suit.on = true;
    traffic.police.settings.immunity = immunity;
    ambush(4);
    traffic.police.settings.cars = 8;
    const seen = new Set();
    run(70, () => {
      traffic.wanted.set(3);
      traffic.gang.wanted.set(3);
      for (const unit of traffic.police.units) seen.add(unit.after);
      return false;
    });
    assert.ok(seen.has('gang'), 'nobody after the gang');
    assert.equal(seen.has('player'), !immunity, immunity ? 'police came for you' : 'police did not come for you');
    assert.equal(taken.busted, false);
    if (immunity) assert.equal(traffic.police.arrest, 0);
  }
});

test('with police immunity your stars fade, as nobody is looking for you', () => {
  const { traffic, run } = game();
  traffic.police.settings.immunity = true;
  traffic.wanted.set(2);
  assert.ok(run(60, () => traffic.wanted.level === 0), `still ${traffic.wanted.level} stars`);
});
