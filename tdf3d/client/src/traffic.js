// Draws the traffic simulation and gives NPC cars solid bodies.
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { gridMap } from './maps/grid.js';
import { limitsFor, LIMITS, RADIUS as REACH } from './traffic-sim.js';
import { createRagdoll } from './ragdoll.js';
import { createCrowd } from './crowd.js';
import { createLamps } from './lamps.js';
import { npcLamps, beam, MOUNTS } from './headlights.js';
import { createBlobs, createGlows } from './effects.js';
import { rollWheels, RADIUS as WHEEL_RADIUS } from './wheels.js';
import { createWrecks, overlaps, MAX_WRECKS } from './wrecks.js';
import { createWanted } from './wanted.js';
import { isBus, carColours, busGeometries, createBusBody, BUS_DAMAGE } from './london.js';
import { createSquad } from './squad.js';
import { createGang } from './gang.js';
import { createPolice, LIVERY, UNMARKED } from './police.js';
import { createCarBody } from './carbody.js';
import { createSmoke } from './smoke.js';
import { createSparkTrails } from './spark-trails.js';
import { createCondition, watch, burn, collide, shot, onFire, SMOKING, BURN_HURT } from './damage.js';
import { runDown } from './knockdown.js';
import { nearestOn } from './officers.js';
import { createSuit, SUIT } from './suit.js';
import { createPoles, PARTS } from './poles.js';
import { addCabin, SHOT_GROUPS } from './parts.js';
import { CABIN } from './carbody.js';

const RADIUS = { car: 1.8, bus: 3, motorbike: 0.8, bicycle: 0.7, helicopter: 2, spaceplane: 4, 'on foot': 0.4 };
const LIGHT = { green: 0x00e676, amber: 0xffc400, red: 0xff1744 };
// Half length and half width of each vehicle's footprint.
const FOOTPRINT = {
  car: [2, 1], bus: [5, 1.15], motorbike: [0.9, 0.35], bicycle: [0.8, 0.3], helicopter: [2, 1], spaceplane: [4, 1.5],
};
const WHEELS = [[-0.9, 1.4], [0.9, 1.4], [-0.9, -1.4], [0.9, -1.4]]; // across, along
const DARK = 0x222222; // a light that has been knocked down
const SELF = 0.4;      // share of an explosion's damage that the player takes
const BIG = 30;        // blocks brought down at once that make a collapse

export function createTraffic(scene, physics, seed, map = gridMap()) {
  const sim = map.sim(seed);
  // Instance buffers are sized for the largest radius.
  const most = { cars: limitsFor('cars', REACH.max).count, peds: limitsFor('peds', REACH.max).count };
  const mostLights = map.furniture.most(REACH.max);
  const bodies = new Map(); // car id -> kinematic body
  const ragdolls = new Map(); // fallen entry -> ragdoll
  const wrecks = createWrecks(physics, sim, map.recovers);
  const poles = createPoles(physics, (x, z, down) => sim.setPole(x, z, down), map.furniture);
  const wanted = createWanted();
  const suit = createSuit();
  const squad = createSquad(scene, physics, seed, map.walls);
  const gang = createGang(scene, physics, seed, map);

  // Real cars with somebody else in charge of them: the police's and the gang's.
  const npcCars = () => [...police.cars(), ...gang.cars()];

  // The player's friends, after the police have had their turn.
  function companions(garage, dt) {
    const { current } = garage;
    const p = current.body.translation();
    const v = current.body.linvel();
    const q = current.body.rotation();
    const size = FOOTPRINT[current.name];
    const player = {
      vehicle: current, body: current.body, x: p.x, y: p.y, z: p.z, vx: v.x, vz: v.z,
      yaw: Math.atan2(2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y)),
      footprint: size ? wrecks.footprint(current.body, ...size) : null,
    };
    const boxes = [
      ...[...garage.parked.values()].filter((o) => FOOTPRINT[o.name]).map((o) => wrecks.footprint(o.body, ...FOOTPRINT[o.name])),
      ...[...npcCars(), ...wrecks.list.map((w) => w.car)].map((car) => wrecks.footprint(car.body)),
      ...(player.footprint ? [player.footprint] : []),
    ].filter((box) => !(box.y > 3));
    // What could run them down: anything but what the player is driving.
    const strikers = [
      ...sim.cars.map((car) => ({
        x: car.x, z: car.z, hx: car.hx, hz: car.hz, halfL: car.half, halfW: 1.1,
        vx: car.hx * car.speed, vz: car.hz * car.speed,
      })),
      ...[...npcCars(), ...wrecks.list.map((w) => w.car)].map((car) => wrecks.footprint(car.body)),
    ];
    const mine = current.condition;
    const result = squad.update(player, [...police.attackers(), ...gang.attackers()], boxes, dt, {
      strikers, overlaps, calm: !wanted.level && !gang.roused, burning: mine && onFire(mine) ? BURN_HURT : 0,
    });
    for (let n = 0; n < result.kills; n++) wanted.report('squadKill');
    for (const shot of result.shots) sim.alarm(shot.x, shot.z, 40);
  }
  const police = createPolice(scene, physics, { footprint: wrecks.footprint, overlaps }, seed, map);
  let busted = false;
  let damage = 0; // done to the player and not yet collected
  let gangSeen = false;
  let drawnAt = null;
  let drawTime = 0; // game seconds drawn so far

  // Where the rest of the player is while they lie on the ground.
  function sprawl(current) {
    const doll = current.down ? current.ragdoll : null;
    if (!doll) return null;
    return [doll.torso, doll.head, ...doll.legs, ...doll.shins].map((part) => {
      const { x, z } = part.translation();
      return { x, z };
    });
  }

  // Run the police for one step.
  function patrol(garage, dt) {
    const { current } = garage;
    const p = current.body.translation();
    const v = current.body.linvel();
    const size = FOOTPRINT[current.name];
    const player = {
      x: p.x, y: p.y, z: p.z, vx: v.x, vz: v.z, body: current.body, down: Boolean(current.down), suit: suit.on,
      parts: sprawl(current) ?? undefined,
      footprint: size ? wrecks.footprint(current.body, ...size) : null,
    };
    const near = (o) => Math.abs(o.x - p.x) < 260 && Math.abs(o.z - p.z) < 260;
    const others = [
      ...sim.cars.filter(near),
      // Officers brake for people in the road.
      ...sim.peds.filter((ped) => ped.onRoad && near(ped)),
      ...wrecks.list.map(({ car }) => car.body.translation()),
      ...[...garage.parked.values()].map((parked) => parked.body.translation()),
    ];
    const moving = (body, size) => wrecks.footprint(body, ...size);
    const theirs = gang.cars().map((car) => wrecks.footprint(car.body));
    const parked = [...garage.parked.values()].filter((o) => FOOTPRINT[o.name])
      .map((o) => moving(o.body, FOOTPRINT[o.name]));
    const crashed = wrecks.list.map(({ car }) => wrecks.footprint(car.body));
    const result = police.update(player, wanted.level, [...others, ...theirs],
      [...parked, ...crashed, ...theirs], dt, squad.targets(),
      { level: gang.wanted.level, suspects: gang.suspects(wrecks.footprint) });
    gangSeen = result.gangSeen;
    // The gang, who shoot at you, your friends, and the police sent for them.
    // Which way the player is heading, so that a crew can turn up ahead.
    const q = current.body.rotation();
    const heading = Math.hypot(v.x, v.z) > 3 ? Math.atan2(v.x, v.z)
      : Math.atan2(2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y));
    const raid = gang.update({ ...player, yaw: heading }, squad.targets(), police.responders(),
      [...parked, ...crashed, ...police.cars().map((car) => wrecks.footprint(car.body))], dt, gangSeen,
      { footprint: wrecks.footprint, candidates: carsForGang });
    if (!suit.on) damage += raid.damage;
    if (raid.damage && current.condition)
      shot(current.condition, { x: 1, y: 0.2, z: 0 }, { x: -1, y: 0, z: 0 }, raid.damage);
    for (const one of raid.shots) sim.alarm(one.x, one.z, 40);
    // Running one of them down counts against you like anyone else.
    if (player.footprint && gang.strike([player.footprint], overlaps, dt)) wanted.report('runover');
    gang.strike(crashed, overlaps, dt);
    if (result.rammed) wanted.report('ram');
    if (!suit.on) damage += result.damage; // bullets don't get through the suit
    // Rounds that reach the driver go through the car to get there.
    if (result.damage && current.condition) {
      const side = (result.shots.length % 2) * 2 - 1;
      shot(current.condition, { x: side, y: 0.2, z: (wanted.level % 3) * 0.5 - 0.5 }, { x: -side, y: 0, z: 0 }, result.damage);
    }
    for (const shot of result.shots) sim.alarm(shot.x, shot.z, 40);
    // Running an officer over counts against you; anyone else's doing doesn't.
    if (player.footprint && police.strike([player.footprint], overlaps, dt)) wanted.report('hitOfficer');
    police.strike([...crashed, ...theirs], overlaps, dt);
    wanted.update(dt, result.seen);
    // Dragged out of the vehicle and dumped on the road.
    if (result.pulled && garage.eject(result.pulled.spot)) {
      const { spot, away } = result.pulled;
      garage.current.knock((away.x - spot.x) * 2, (away.z - spot.z) * 2);
    }
    // The police stay where they are: the arrest is there to be seen.
    if (result.busted) busted = true;
  }

  // A car's driver, thrown out of the right-hand door, as traffic keeps left.
  function ejectDriver(f, shade) {
    const out = { x: -f.hz, z: f.hx };
    sim.dropDriver({
      x: f.x + out.x * 1.7, z: f.z + out.z * 1.7, hx: f.hx, hz: f.hz,
      vx: out.x * 2.5, vz: out.z * 2.5, shade: (shade + 0.37) % 1,
    });
    syncRagdolls();
  }
  const spotFor = (f) => ({ x: f.x, y: 0.8, z: f.z, yaw: Math.atan2(f.hx, f.hz) });

  // Cars off the road that can be taken, by the player or the gang:
  // { footprint, take() }. take() removes it, leaves its driver on the road and
  // returns { spot, colours, condition, kind }.
  function civilianCars() {
    const civilian = (footprint, shade, remove, condition, kind) => ({
      footprint,
      take() {
        remove();
        ejectDriver(footprint, shade);
        return { spot: spotFor(footprint), colours: carColours(shade), police: false, condition, kind };
      },
    });
    return [
      ...sim.cars.filter((car) => !isBus(car)).map((car) => civilian(
        { x: car.x, z: car.z, hx: car.hx, hz: car.hz, halfL: 2, halfW: 1, vx: car.hx * car.speed, vz: car.hz * car.speed },
        car.shade,
        () => {
          wrecks.scarred.delete(car.id);
          sim.takeCar(car);
          syncBodies();
        },
        wrecks.scarred.get(car.id),
      )),
      ...wrecks.list.filter((entry) => entry.car.condition.hp > 0).map((entry) => civilian(
        wrecks.footprint(entry.car.body), entry.shade, () => wrecks.remove(entry), entry.car.condition, entry.car.name)),
    ];
  }
  // Not buses: only cars for them.
  const carsForGang = () => civilianCars().filter((c) => c.footprint.halfL < 3);

  // One instanced mesh per part, so draw calls don't grow with the crowd.
  function instances(geometry, count, mat = new THREE.MeshLambertMaterial()) {
    const mesh = new THREE.InstancedMesh(geometry, mat, count);
    mesh.frustumCulled = false; // instances move; a cached bounding sphere would be wrong
    mesh.count = 0;
    scene.add(mesh);
    return mesh;
  }
  const box = (w, h, d, y = 0, z = 0) => new THREE.BoxGeometry(w, h, d).translate(0, y, z);
  const dark = new THREE.MeshLambertMaterial({ color: 0x151515 });

  const shells = instances(box(2, 0.8, 4, 0.75), most.cars + MAX_WRECKS);
  const cabins = instances(box(1.7, 0.65, 2, 1.45, -0.3), most.cars + MAX_WRECKS);
  // Same size and placing as the wheels on the player's car.
  const wheels = instances(
    new THREE.CylinderGeometry(WHEEL_RADIUS, WHEEL_RADIUS, 0.35, 12).rotateZ(Math.PI / 2),
    (most.cars + MAX_WRECKS) * 4, dark,
  );
  // A bar across each face, so that the spin can be seen.
  const spokes = instances(box(0.37, 0.55, 0.09), (most.cars + MAX_WRECKS) * 4,
    new THREE.MeshLambertMaterial({ color: 0x9e9e9e }));
  // Headlights, only drawn at night.
  const lamp = npcLamps();
  const headlamps = instances(lamp.front, most.cars + MAX_WRECKS, lamp.white);
  const taillamps = instances(lamp.tail, most.cars + MAX_WRECKS, lamp.red);
  const light = beam();
  const beams = instances(light.geometry, most.cars + MAX_WRECKS, light.material);
  // Flying cars. One that is hit drops out of the layer into the wrecks.
  const air = map.air(scene, (car) => wrecks.addFalling(car), overlaps);
  const hurtBuses = new Map(); // bus id -> condition
  const dentedBuses = new Map(); // condition -> the body drawn for it
  const crashedBuses = new Set(); // physics buses whose models are in the scene
  const damageOf = (npc) => {
    if (!hurtBuses.has(npc.id)) hurtBuses.set(npc.id, createCondition(BUS_DAMAGE));
    return hurtBuses.get(npc.id);
  };
  const busFacing = (npc) => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(npc.hx, npc.hz));
  const struckBy = new WeakMap(); // physics body -> when it may next hurt a bus

  // Vehicles running into buses, and buses on fire.
  function damageBuses(garage, dt) {
    const buses = sim.cars.filter(isBus);
    const alive = new Set(buses.map((b) => b.id));
    for (const id of hurtBuses.keys()) if (!alive.has(id)) hurtBuses.delete(id);
    const moving = solidCars(garage).concat([...garage.parked.values()].filter((v) => !v.condition))
      .concat(garage.current.name !== 'on foot' && !garage.current.condition ? [garage.current] : []);
    for (const npc of buses) {
      const box = { x: npc.x, z: npc.z, hx: npc.hx, hz: npc.hz, halfL: npc.half, halfW: 1.15 };
      for (const vehicle of moving) {
        const f = wrecks.footprint(vehicle.body);
        if (f.y > 5 || Math.abs(f.x - npc.x) > 12 || Math.abs(f.z - npc.z) > 12) continue;
        // How fast the two are closing on each other.
        const [dx, dz] = [npc.x - f.x, npc.z - f.z];
        const d = Math.hypot(dx, dz) || 1;
        const closing = ((f.vx - npc.hx * npc.speed) * dx + (f.vz - npc.hz * npc.speed) * dz) / d;
        if (closing < 3 || (struckBy.get(vehicle.body) ?? 0) > sim.time) continue;
        if (!overlaps(f, box, 0.15) && !overlaps({ ...f, x: f.x + f.vx * dt * 3, z: f.z + f.vz * dt * 3 }, box, 0.15)) continue;
        if (vehicle.name === 'bus') {
          // Bus on bus: off its route before they touch, so that the physics
          // shares out the blow. The damage follows from that.
          wrecks.addBus(npc, hurtBuses.get(npc.id));
          hurtBuses.delete(npc.id);
          syncBodies();
          break;
        }
        struckBy.set(vehicle.body, sim.time + 1);
        // Pushed from the side the blow came from, as hard as it was.
        const [px, pz] = Math.abs(dx * npc.hz - dz * npc.hx) > 1.15
          ? [npc.hz * Math.sign(dx * npc.hz - dz * npc.hx), -npc.hx * Math.sign(dx * npc.hz - dz * npc.hx)]
          : [npc.hx * Math.sign(dx * npc.hx + dz * npc.hz), npc.hz * Math.sign(dx * npc.hx + dz * npc.hz)];
        collide(damageOf(npc), busFacing(npc), { x: px * closing, y: 0, z: pz * closing });
      }
      const condition = hurtBuses.get(npc.id);
      if (!condition || condition.hp > 0 || !sim.cars.includes(npc)) continue;
      // On fire: it goes no further, and the driver gets out.
      burn(condition, dt);
      Object.assign(npc, { cruise: 0, speed: 0, waited: 0 });
      if (condition.empty) continue;
      condition.empty = true;
      sim.dropDriver({
        x: npc.x - npc.hz * 2.1, z: npc.z + npc.hx * 2.1, hx: npc.hx, hz: npc.hz,
        vx: -npc.hz * 2, vz: npc.hx * 2, shade: npc.shade,
      });
      syncRagdolls();
    }
  }

  const bus = busGeometries();
  const mostBuses = Math.ceil(most.cars / 10);
  const buses = instances(bus.body, mostBuses, new THREE.MeshLambertMaterial({ vertexColors: true }));
  const glazing = new THREE.MeshBasicMaterial();
  const busWindows = instances(bus.windows, mostBuses, glazing);
  const crumpled = new Map(); // condition -> the dented body drawn for it
  const smoke = createSmoke(scene);
  const trails = createSparkTrails(scene);
  const rolling = new WeakMap(); // NPC car -> wheel state
  const turn = new THREE.Euler(0, 0, 0, 'YXZ'); // steer, then spin about the axle
  const local = new THREE.Quaternion();

  // Wheel and spoke, given the car's rotation (in `rotation`).
  function putWheel(index, x, y, z, spin, steer) {
    local.setFromEuler(turn.set(spin, steer, 0)).premultiply(rotation);
    put(wheels, index, x, y, z, local);
    put(spokes, index, x, y, z, local);
  }
  const crowd = createCrowd(scene, most.peds + LIMITS.fallen);
  // Drawn the same size as the colliders.
  const solid = ({ half: [w, h, d], y }) => box(w * 2, h * 2, d * 2, y);
  const posts = instances(mergeGeometries([solid(PARTS.base), solid(PARTS.shaft)]), mostLights, dark);
  const lamps = instances(solid(PARTS.head), mostLights, new THREE.MeshBasicMaterial());

  const lamplight = createLamps(scene, poles, REACH.max, map.furniture);

  // Soft shadows underneath things, and glows around lights.
  const blobs = createBlobs(scene);
  const glows = createGlows(scene);
  const effects = { shading: true, glow: true, blobs, glows };
  const pavement = map.pavement ?? 0; // how far the pavements stand up
  const tinted = new THREE.Color();

  // Soft dark patches under cars and people near the focus.
  function ground(focus) {
    blobs.begin();
    if (effects.shading) {
      const near = (x, z) => Math.abs(x - focus.x) < 160 && Math.abs(z - focus.z) < 160;
      for (const car of sim.cars)
        if (near(car.x, car.z)) blobs.add(car.x, 0.03, car.z, 2.9, car.half * 2 + 1.1, car.hx, car.hz);
      const own = driver ? [driver.current, ...driver.parked.values()] : [];
      const vehicles = [...own.filter((v) => FOOTPRINT[v.name]), ...npcCars(), ...wrecks.list.map((w) => w.car)];
      for (const vehicle of vehicles) {
        const f = wrecks.footprint(vehicle.body);
        const height = f.y - (vehicle.name === 'bus' ? 2.2 : 0.8);
        // The shadow spreads and goes as its owner leaves the ground.
        if (height > 3 || !near(f.x, f.z)) continue;
        const size = 1 - Math.max(0, height) / 3;
        blobs.add(f.x, 0.03, f.z, (f.halfW * 2 + 0.9) * size, (f.halfL * 2 + 1.1) * size, f.hx, f.hz);
      }
      const person = (x, z) => near(x, z) && blobs.add(x, pavement + 0.03, z, 0.9, 0.9);
      for (const ped of sim.peds) person(ped.x, ped.z);
      for (const o of [...police.officers(), ...squad.afoot(), ...gang.afoot()]) if (!o.down && !(o.altitude > 1)) person(o.x, o.z);
      if (driver?.current.name === 'on foot') {
        const p = driver.current.body.translation();
        if (p.y < 2.5) person(p.x, p.z);
      }
    }
    blobs.end();
  }

  // A glow around everything that shines.
  function shine(focus, night, sparking) {
    glows.begin();
    if (!effects.glow) {
      glows.end();
      return;
    }
    const near = (x, z, reach = 260) => Math.abs(x - focus.x) < reach && Math.abs(z - focus.z) < reach;
    for (const wheel of sparking) if (near(wheel.x, wheel.z)) glows.add(wheel.x, wheel.y - 0.2, wheel.z, 0x3aa8ff, 1.5, 0.5);
    police.glows(night, (p, colour, size, fx = 0, fz = 0) => glows.add(p.x, p.y, p.z, colour, size, 0.9, fx, fz));
    if (!night) {
      glows.end();
      return;
    }
    for (const lamp of lamplight.shining) if (near(lamp.x, lamp.z, 400)) glows.add(lamp.x, lamp.y - 0.1, lamp.z, 0xffd27a, 3.2, 0.55);
    // A pair each of headlamps and tail lamps, `up` above (x, z).
    const lampsOf = (x, y, z, hx, hz) => {
      for (const across of [-0.65, 0.65]) {
        const sx = x + hz * across;
        const sz = z - hx * across;
        glows.add(sx + hx * 2.05, y, sz + hz * 2.05, 0xfff4d0, 1.6, 0.8, hx, hz);
        glows.add(sx - hx * 2.05, y, sz - hz * 2.05, 0xff2a20, 1.1, 0.9, -hx, -hz);
      }
    };
    for (const car of sim.cars) if (!isBus(car) && near(car.x, car.z)) lampsOf(car.x, 0.8, car.z, car.hx, car.hz);
    for (const car of gang.cars()) {
      const f = wrecks.footprint(car.body);
      if (near(f.x, f.z) && car.condition.hp > 0) lampsOf(f.x, f.y, f.z, f.hx, f.hz);
    }
    for (const car of air.cars) if (near(car.x, car.z, 400)) lampsOf(car.x, car.y + 0.05, car.z, car.hx, car.hz);
    const current = driver?.current;
    const mount = MOUNTS[current?.name];
    if (mount && current.model) {
      current.mesh.updateWorldMatrix(true, true);
      const point = new THREE.Vector3();
      const ahead = new THREE.Vector3(0, 0, 1).transformDirection(current.model.matrixWorld);
      for (const x of mount.across) {
        current.model.localToWorld(point.set(x, mount.up, mount.front + 0.03));
        glows.add(point.x, point.y, point.z, 0xfff4d0, 1.6, 0.8, ahead.x, ahead.z);
        current.model.localToWorld(point.set(x, mount.up, mount.back - 0.03));
        glows.add(point.x, point.y, point.z, 0xff2a20, 1.1, 0.9, -ahead.x, -ahead.z);
      }
    }
    if (lit()) {
      for (const place of map.furniture.within(focus, 220, 'light')) {
        if (poles.down.has(place.key)) continue;
        tinted.set(LIGHT[map.furniture.colour(place, sim)]);
        glows.add(place.x, PARTS.head.y, place.z, tinted, 1.8, 0.7);
      }
    }
    glows.end();
  }

  const matrix = new THREE.Matrix4();
  const position = new THREE.Vector3();
  const rotation = new THREE.Quaternion();
  const swing = new THREE.Quaternion();
  const unit = new THREE.Vector3(1, 1, 1);
  const up = new THREE.Vector3(0, 1, 0);
  const side = new THREE.Vector3(1, 0, 0);
  const colour = new THREE.Color();

  function put(mesh, index, x, y, z, q) {
    mesh.setMatrixAt(index, matrix.compose(position.set(x, y, z), q, unit));
  }
  function finish(mesh, count) {
    mesh.count = count;
    // Upload only the part in use.
    mesh.instanceMatrix.clearUpdateRanges();
    mesh.instanceMatrix.addUpdateRange(0, Math.max(1, count) * 16);
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }

  function syncBodies() {
    const alive = new Set();
    for (const car of sim.cars) {
      alive.add(car.id);
      const q = rotation.setFromAxisAngle(up, Math.atan2(car.hx, car.hz));
      let body = bodies.get(car.id);
      if (!body) {
        body = physics.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased()
          .setTranslation(car.x, 0.8, car.z).setRotation(q));
        physics.createCollider(isBus(car)
          ? RAPIER.ColliderDesc.cuboid(1.15, 1.9, car.half).setTranslation(0, 1.4, 0)
          : RAPIER.ColliderDesc.cuboid(1, 0.4, 2), body);
        if (!isBus(car)) addCabin(physics, body, CABIN.size, CABIN.at);
        bodies.set(car.id, body);
      }
      body.setNextKinematicTranslation({ x: car.x, y: 0.8, z: car.z });
      body.setNextKinematicRotation(q);
    }
    for (const [id, body] of bodies) {
      if (alive.has(id)) continue;
      physics.removeRigidBody(body);
      bodies.delete(id);
    }
  }

  // Keep one ragdoll for each fallen person, and tell the simulation where it is.
  function syncRagdolls() {
    for (const entry of sim.fallen) {
      let doll = ragdolls.get(entry);
      if (!doll) {
        const { ped, vx, vz } = entry;
        const speed = Math.hypot(vx, vz);
        const scale = Math.min(1.1, 30 / (speed || 1));
        doll = createRagdoll(physics, { x: ped.x, z: ped.z, yaw: Math.atan2(ped.hx, ped.hz) },
          { x: vx * scale, y: Math.min(2 + speed * 0.15, 7), z: vz * scale });
        ragdolls.set(entry, doll);
      } else {
        const p = doll.torso.translation();
        entry.x = p.x;
        entry.z = p.z;
      }
    }
    const down = new Set(sim.fallen);
    for (const [entry, doll] of ragdolls) {
      if (down.has(entry)) continue;
      doll.dispose();
      ragdolls.delete(entry);
    }
  }

  const lit = () => sim.enabled.cars || sim.enabled.peds;

  function updatePoles(garage, focus, dt) {
    const bodies = [
      ...npcCars().map((car) => [car.body, FOOTPRINT.car]),
      ...[garage.current, ...garage.parked.values()].map((v) => [v.body, FOOTPRINT[v.name]]),
      ...wrecks.list.map(({ car }) => [car.body, FOOTPRINT.car]),
    ];
    const vehicles = bodies.filter(([, size]) => size).map(([body, size]) => {
      const footprint = wrecks.footprint(body, ...size);
      return { footprint, momentum: body.mass() * Math.hypot(footprint.vx, footprint.vz) };
    });
    // There are no traffic lights while the traffic is switched off.
    const positions = bodies.map(([body]) => body.translation());
    poles.update(positions, vehicles, focus, sim.radius, dt, lit());
  }

  // Anything fast that is about to hit the player on foot.
  function strikePlayer(garage, dt) {
    const walker = garage.current;
    if (walker.name !== 'on foot') return;
    const fall = walker.takeFall();
    if (!suit.on) damage += fall;
    const strikers = [
      ...sim.cars.map((car) => ({
        x: car.x, z: car.z, hx: car.hx, hz: car.hz, halfL: car.half, halfW: 1.1,
        vx: car.hx * car.speed, vz: car.hz * car.speed,
      })),
      ...[...npcCars(), ...wrecks.list.map((w) => w.car)].map((car) => wrecks.footprint(car.body)),
      ...[...garage.parked.values()].filter((v) => FOOTPRINT[v.name])
        .map((v) => wrecks.footprint(v.body, ...FOOTPRINT[v.name])),
    ];
    // In the suit you are still thrown about, but not hurt.
    const hit = runDown(walker, strikers, overlaps, dt);
    if (!suit.on) damage += hit;
  }

  // Every car there is a physics body for.
  const solidCars = (garage) => [
    ...[garage.current, ...garage.parked.values()].filter((v) => v.condition),
    ...npcCars(),
    ...wrecks.list.map((entry) => entry.car),
  ];

  // Collisions and fires.
  function damageCars(garage, dt) {
    for (const car of solidCars(garage)) {
      watch(car);
      burn(car.condition, dt);
    }
    for (const [id, condition] of wrecks.scarred) {
      if (!sim.cars.some((c) => c.id === id)) wrecks.scarred.delete(id);
      else burn(condition, dt);
    }
    // A driver whose crashed car catches fire gets thrown clear.
    for (const { car, shade } of wrecks.list) {
      if (car.condition.hp > 0 || car.condition.empty) continue;
      car.condition.empty = true;
      const f = wrecks.footprint(car.body);
      sim.dropDriver({
        x: f.x - f.hz * 1.9, z: f.z + f.hx * 1.9, hx: f.hx, hz: f.hz,
        vx: -f.hz * 2, vz: f.hx * 2, shade: (shade + 0.37) % 1,
      });
      syncRagdolls();
    }
    driver = garage;
    const mine = garage.current.condition;
    if (mine && onFire(mine)) damage += BURN_HURT * dt;
  }
  let driver = null; // the garage, once known
  // Asked afresh each time: a car may have been removed since the last step, and
  // touching a removed body crashes the physics engine.
  const cars = () => (driver ? solidCars(driver) : []);

  // Which car a bullet struck, if any, and damage it there.
  function shootCar(from, dir, reach, collider, amount) {
    const handle = collider.parent()?.handle;
    let car = cars().find((c) => c.body.handle === handle);
    if (!car) {
      // One still on rails is knocked out of the traffic by it.
      const id = [...bodies].find(([, body]) => body.handle === handle)?.[0];
      const npc = sim.cars.find((c) => c.id === id);
      if (!npc) return;
      if (isBus(npc)) {
        // It stays on its route, but takes the damage.
        const turn = busFacing(npc).invert();
        const point = new THREE.Vector3(from.x + dir.x * reach - npc.x, from.y + dir.y * reach,
          from.z + dir.z * reach - npc.z).applyQuaternion(turn);
        shot(damageOf(npc), point, new THREE.Vector3(dir.x, dir.y, dir.z).applyQuaternion(turn), amount);
        return;
      }
      wrecks.wreck(npc, 1 / 60);
      car = wrecks.list.at(-1).car;
      syncBodies();
    }
    const turn = new THREE.Quaternion().copy(car.body.rotation()).invert();
    const p = car.body.translation();
    const point = new THREE.Vector3(from.x + dir.x * reach - p.x, from.y + dir.y * reach - p.y,
      from.z + dir.z * reach - p.z).applyQuaternion(turn);
    // A bus's panels are measured from the ground, not from its middle.
    if (car.condition.centre) point.y += car.condition.centre;
    shot(car.condition, point, new THREE.Vector3(dir.x, dir.y, dir.z).applyQuaternion(turn), amount);
  }

  const used = new Set(); // conditions drawn this frame
  function dented(condition, shade, position, quaternion) {
    let body = crumpled.get(condition);
    if (!body) {
      body = createCarBody(carColours(shade));
      crumpled.set(condition, body);
      scene.add(body.group);
    }
    body.update(condition);
    body.group.position.copy(position);
    body.group.quaternion.copy(quaternion);
    used.add(condition);
  }

  // Where smoke and flames come from: the engine of each badly damaged car.
  function fumes() {
    const hood = new THREE.Vector3();
    const from = (condition, position, quaternion) => {
      if (condition.hp >= SMOKING) return [];
      const at = condition.engine ?? { x: 0, y: 0.5, z: 1.4 };
      hood.set(at.x, at.y, at.z).applyQuaternion(quaternion).add(position);
      return [{
        x: hood.x, y: hood.y, z: hood.z,
        smoke: condition.burnt ? 2 : onFire(condition) ? 14 : 5,
        flame: onFire(condition) ? 40 : 0,
      }];
    };
    // A bus has its engine at the back.
    const engines = [...hurtBuses].flatMap(([id, condition]) => {
      const npc = sim.cars.find((c) => c.id === id);
      return npc && condition.hp < SMOKING ? [{
        x: npc.x - npc.hx * 4, y: 2.2, z: npc.z - npc.hz * 4,
        smoke: condition.burnt ? 3 : onFire(condition) ? 22 : 7,
        flame: onFire(condition) ? 60 : 0,
      }] : [];
    });
    return [
      ...engines,
      ...cars().flatMap((car) => from(car.condition, car.body.translation(), car.body.rotation())),
      ...[...wrecks.scarred].flatMap(([id, condition]) => {
        const car = sim.cars.find((c) => c.id === id);
        return car ? from(condition, new THREE.Vector3(car.x, 0.75, car.z),
          new THREE.Quaternion().setFromAxisAngle(up, Math.atan2(car.hx, car.hz))) : [];
      }),
    ];
  }

  // How far along a ray the first thing is, without harming it.
  function sight(from, dir, reach, ignore) {
    const solid = physics.castRay(new RAPIER.Ray(from, dir), reach, true,
      undefined, SHOT_GROUPS, undefined, ignore);
    const upTo = solid ? solid.timeOfImpact : reach;
    const standing = sim.raycast(from, dir, upTo)?.distance ?? upTo;
    const leaning = police.sightGunner(from, dir, standing) ?? standing;
    const near = gang.sightGunner(from, dir, leaning) ?? leaning;
    return air.raycast(from, dir, near)?.distance ?? near;
  }

  // The nearest person standing within arm's reach of `from`, within `arc` of
  // the heading `yaw`: { x, z, distance, hit(damage) -> their HP } or null.
  function inReach(from, yaw, reach, arc) {
    const measure = (o) => {
      const distance = Math.hypot(o.x - from.x, o.z - from.z);
      const turn = Math.atan2(o.x - from.x, o.z - from.z) - yaw;
      return distance <= reach && Math.abs(Math.atan2(Math.sin(turn), Math.cos(turn))) <= arc ? distance : null;
    };
    // With the suit on, one blow sends anyone flying.
    const push = (o) => {
      const d = Math.hypot(o.x - from.x, o.z - from.z) || 1;
      const speed = suit.on ? SUIT.punch : 3;
      return [((o.x - from.x) / d) * speed, ((o.z - from.z) / d) * speed];
    };
    const blow = (amount) => (suit.on ? Infinity : amount);
    const found = [];
    for (const ped of sim.peds) {
      const distance = measure(ped);
      if (distance === null) continue;
      found.push({
        x: ped.x, z: ped.z, distance,
        hit(amount) {
          const [vx, vz] = push(ped);
          const hp = sim.damage(ped, Math.min(blow(amount), 1e6), { vx, vz });
          sim.alarm(from.x, from.z, 12);
          wanted.report(hp ? 'punch' : 'kill');
          syncRagdolls();
          return hp;
        },
      });
    }
    for (const actor of gang.afoot()) {
      const distance = measure(actor);
      if (distance === null) continue;
      found.push({
        x: actor.x, z: actor.z, distance,
        hit(amount) {
          const hp = actor.hurt(blow(amount), ...push(actor));
          wanted.report(hp ? 'punch' : 'kill');
          return hp;
        },
      });
    }
    for (const officer of police.officers()) {
      const distance = officer.down ? null : measure(officer);
      if (distance === null) continue;
      found.push({
        x: officer.x, z: officer.z, distance,
        hit(amount) {
          const hp = officer.hurt(blow(amount), ...push(officer));
          wanted.report('hitOfficer');
          return hp;
        },
      });
    }
    if (suit.on) found.push(...vehiclesInReach(measure, from));
    return found.sort((a, b) => a.distance - b.distance)[0] ?? null;
  }

  // With the suit on, vehicles can be punched too. measure() gives the distance
  // to a point if it is within reach and in front.
  function vehiclesInReach(measure, from) {
    const found = [];
    const consider = (footprint, send) => {
      const side = nearestOn(footprint, from.x, from.z);
      const distance = measure(side);
      if (distance !== null) found.push({ x: side.x, z: side.z, distance, hit: () => send(side) });
    };
    // Away from the puncher, up, and turning end over end.
    const fling = (body, side) => {
      const p = body.translation();
      const d = Math.hypot(p.x - from.x, p.z - from.z) || 1;
      const [x, z] = [(p.x - from.x) / d, (p.z - from.z) / d];
      const { away, up: rise, tumble } = SUIT.fling;
      body.setLinvel({ x: x * away, y: rise, z: z * away }, true);
      // Off-centre blows spin it as well.
      const off = Math.sign((side.x - p.x) * z - (side.z - p.z) * x) || 1;
      body.setAngvel({ x: z * tumble, y: off * tumble * 0.7, z: -x * tumble }, true);
    };
    // A car notices the blow as any other collision, and is dented by it.
    const strike = (car, side, crime) => {
      const v = car.body.linvel();
      if (car.condition) car.lastVelocity = { x: v.x, z: v.z };
      fling(car.body, side);
      if (crime) wanted.report(crime);
      return undefined; // nobody's HP to report
    };
    const parked = driver ? [...driver.parked.values()] : [];
    for (const car of parked) consider(wrecks.footprint(car.body, ...FOOTPRINT[car.name]), (side) => strike(car, side));
    for (const car of police.cars()) consider(wrecks.footprint(car.body), (side) => strike(car, side, 'ram'));
    for (const car of gang.cars()) consider(wrecks.footprint(car.body), (side) => strike(car, side, 'punch'));
    for (const { car } of wrecks.list) consider(wrecks.footprint(car.body), (side) => strike(car, side));
    // A bus is too heavy to throw, but a blow from the suit stoves its side in.
    for (const npc of sim.cars.filter(isBus)) {
      consider({ x: npc.x, z: npc.z, hx: npc.hx, hz: npc.hz, halfL: npc.half, halfW: 1.15 }, () => {
        const d = Math.hypot(npc.x - from.x, npc.z - from.z) || 1;
        collide(damageOf(npc), busFacing(npc), { x: ((npc.x - from.x) / d) * SUIT.fling.away, y: 0, z: ((npc.z - from.z) / d) * SUIT.fling.away });
        wanted.report('punch');
      });
    }
    for (const npc of sim.cars.filter((c) => !isBus(c))) {
      consider({ x: npc.x, z: npc.z, hx: npc.hx, hz: npc.hz, halfL: 2, halfW: 1 }, (side) => {
        // Off its rails first, so that there is something to throw.
        wrecks.wreck(npc, 1 / 60);
        syncBodies();
        return strike(wrecks.list.at(-1).car, side, 'punch');
      });
    }
    return found;
  }

  // A shot along a ray that is stopped at `reach` by `collider` (if any).
  function shoot(from, dir, reach, collider, amount) {
    wanted.report('gunfire');
    sim.alarm(from.x, from.z, 50);
    // An officer leaning out of a car is hit before the car is.
    const gunner = police.shootGunner(from, dir, reach, amount);
    if (gunner) {
      wanted.report('shootPolice');
      return gunner;
    }
    const outlaw = gang.shootGunner(from, dir, reach, amount);
    if (outlaw) {
      wanted.report(outlaw.hp ? 'hurt' : 'kill');
      return outlaw;
    }
    // A flying car in the way is brought down.
    const flier = air.raycast(from, dir, reach);
    if (flier) {
      const { car } = air.drop(flier.car);
      const turn = new THREE.Quaternion().copy(car.body.rotation()).invert();
      const at = new THREE.Vector3(from.x + dir.x * flier.distance - flier.car.x,
        from.y + dir.y * flier.distance - flier.car.y, from.z + dir.z * flier.distance - flier.car.z);
      shot(car.condition, at.applyQuaternion(turn), new THREE.Vector3(dir.x, dir.y, dir.z).applyQuaternion(turn), amount);
      wanted.report('punch');
      return { hp: undefined, distance: flier.distance };
    }
    const standing = sim.raycast(from, dir, reach);
    if (standing) {
      const hp = sim.damage(standing.ped, amount, { head: standing.head, vx: dir.x * 2, vz: dir.z * 2 });
      wanted.report(hp ? 'hurt' : 'kill');
      syncRagdolls();
      return { hp, distance: standing.distance };
    }
    if (!collider) return null;
    // A building that can be broken.
    const chunk = rubble?.chunkOf(collider);
    if (chunk) {
      const broke = rubble.destruction.hit(chunk, amount,
        new THREE.Vector3(from.x + dir.x * reach, from.y + dir.y * reach, from.z + dir.z * reach),
        new THREE.Vector3(dir.x, dir.y, dir.z), 3, true);
      if (broke.broken) wanted.report('vandalism');
      if (broke.loosed >= BIG) wanted.report('collapse');
      return { hp: undefined, distance: reach };
    }
    const member = gang.shoot(collider, from.y + dir.y * reach, amount, dir.x * 2, dir.z * 2);
    if (member) {
      wanted.report(member.hp ? 'hurt' : 'kill');
      return { hp: member.hp, distance: reach };
    }
    if (police.owns(collider)) wanted.report('shootPolice');
    shootCar(from, dir, reach, collider, amount);
    const officer = police.shoot(collider, from.y + dir.y * reach, amount, dir.x * 2, dir.z * 2);
    if (officer) {
      wanted.report('shootPolice');
      return { hp: officer.hp, distance: reach };
    }
    // Or someone already on the ground: their ragdoll stopped the shot.
    for (const [entry, doll] of ragdolls) {
      const bodies = [doll.torso, ...doll.arms, ...doll.forearms, ...doll.legs, ...doll.shins];
      const struck = bodies.find((body) => body.handle === collider.parent()?.handle);
      if (!struck) continue;
      struck.applyImpulse({ x: dir.x * 8, y: dir.y * 8, z: dir.z * 8 }, true);
      return { hp: sim.damage(entry.ped, amount), distance: reach };
    }
    return null;
  }

  let rubble = null; // buildings that can be broken, once there are any (see rubble.js)

  // Falling debris, and anything else of buildings flying about, hurts and knocks
  // over whoever it hits. Returns obstacles for the pedestrians it has hit, which
  // is what knocks them over.
  const hitUntil = new WeakMap(); // who -> when they can next be hit
  function debris(garage) {
    if (!rubble?.on || !rubble.dangerous) return [];
    const targets = [];
    const at = (who, x, z, feet, hit) => {
      if ((hitUntil.get(who) ?? 0) <= sim.time) targets.push({ who, x, z, feet, height: 1.8, hit });
    };
    const { current } = garage;
    if (current.name === 'on foot' && !current.down) {
      const p = current.body.translation();
      at(current, p.x, p.z, p.y - 0.85, (hit) => {
        if (!suit.on) damage += hit.amount;
        current.knock(hit.vx, hit.vz);
      });
    }
    const down = [];
    for (const ped of sim.peds) {
      at(ped, ped.x, ped.z, 0, (hit) => {
        const hp = sim.damage(ped, hit.amount, { vx: hit.vx, vz: hit.vz });
        if (hit.blame) wanted.report(hp ? 'hurt' : 'kill');
        // The simulation knocks over whoever a fast thing is beside.
        down.push({ x: ped.x, z: ped.z, r: 0.4, speed: Math.max(3, Math.hypot(hit.vx, hit.vz)), vehicle: true,
          hx: 0, hz: 1, halfL: 0.4, halfW: 0.4, vx: hit.vx, vz: hit.vz });
      });
    }
    const officers = new Set(police.officers());
    for (const actor of [...officers, ...gang.afoot()]) {
      if (actor.down) continue;
      at(actor, actor.x, actor.z, actor.altitude ?? 0, (hit) => {
        if (hit.blame) wanted.report(officers.has(actor) ? 'shootPolice' : actor.hp > hit.amount ? 'hurt' : 'kill');
        if (actor.hurt(hit.amount, hit.vx, hit.vz) > 0) actor.knock(hit.vx, hit.vz);
      });
    }
    for (const actor of squad.afoot()) at(actor, actor.x, actor.z, 0, (hit) => squad.struck(actor, hit.amount, hit.vx, hit.vz));
    for (const hit of rubble.hits(targets)) {
      hitUntil.set(hit.target.who, sim.time + 0.7);
      hit.target.hit(hit);
    }
    if (down.length) syncRagdolls();
    return down;
  }

  // Several hits at once count as one of each crime they amount to.
  function volley(work) {
    const { report } = wanted;
    const crimes = new Set();
    wanted.report = (crime) => crimes.add(crime);
    try {
      work();
    } finally {
      wanted.report = report;
    }
    for (const crime of crimes) wanted.report(crime);
  }

  // Something goes off at `point`: { radius, damage, push }. Damage and the
  // shove fall away with distance, and walls shelter from both.
  function explode(garage, point, { radius, damage: most, push }) {
    // What gets to `at`: { amount, dir, vx, vz }, or null.
    function reach(at, size = 0) {
      const dir = new THREE.Vector3(at.x - point.x, at.y - point.y, at.z - point.z);
      const far = dir.length();
      const gap = Math.max(0, far - size);
      if (gap >= radius) return null;
      if (far > 1e-6) dir.divideScalar(far);
      else dir.set(0, 1, 0);
      if (far > size + 0.3 && physics.castRay(new RAPIER.Ray(point, dir), far - size, true,
        RAPIER.QueryFilterFlags.ONLY_FIXED | RAPIER.QueryFilterFlags.EXCLUDE_SENSORS)) return null;
      const strength = 1 - gap / radius;
      return { amount: most * strength, strength, dir, vx: dir.x * push * strength, vz: dir.z * push * strength };
    }
    // A car's shove, dents and damage. `condition` may be missing.
    function batter(car, hit) {
      const { body } = car;
      const share = Math.min(1, 1200 / body.mass()) * hit.strength * push;
      const v = body.linvel();
      const flung = { x: v.x + hit.dir.x * share, y: v.y + (hit.dir.y * 0.5 + 0.5) * share, z: v.z + hit.dir.z * share };
      body.setLinvel(flung, true);
      body.setAngvel({ x: hit.dir.z * share * 0.15, y: (Math.random() - 0.5) * share * 0.1, z: -hit.dir.x * share * 0.15 }, true);
      // The damage is done here, not again as a collision.
      car.lastVelocity = { x: flung.x, z: flung.z };
      if (car.condition) dentIn(car.condition, new THREE.Quaternion().copy(body.rotation()), hit);
    }
    function dentIn(condition, facing, hit) {
      const dir = hit.dir.clone().applyQuaternion(facing.invert());
      shot(condition, { x: -dir.x * 2, y: 0.2, z: -dir.z * 2 }, dir, hit.amount);
    }

    sim.alarm(point.x, point.z, 60);
    volley(() => {
      const crimes = (result, hurt, killed) => {
        if (result.hurt) wanted.report(hurt);
        if (result.killed) wanted.report(killed);
      };
      for (const ped of [...sim.peds]) {
        const hit = reach({ x: ped.x, y: 1, z: ped.z });
        if (hit) wanted.report(sim.damage(ped, hit.amount, { vx: hit.vx, vz: hit.vz }) ? 'hurt' : 'kill');
      }
      for (const doll of ragdolls.values()) {
        for (const body of [doll.torso, ...doll.arms, ...doll.forearms, ...doll.legs, ...doll.shins]) {
          const hit = reach(body.translation());
          if (hit) body.applyImpulse({ x: hit.vx * 2, y: hit.strength * 12, z: hit.vz * 2 }, true);
        }
      }
      crimes(gang.blast(reach), 'hurt', 'kill');
      crimes(police.blast(reach), 'shootPolice', 'shootPolice');
      for (const friend of squad.targets()) {
        const hit = reach(friend);
        if (hit) friend.hurt(hit.amount);
      }

      // Cars still on rails are knocked out of the traffic first.
      for (const npc of [...sim.cars]) {
        const hit = reach({ x: npc.x, y: 0.8, z: npc.z }, 1.5);
        if (!hit) continue;
        wanted.report('punch');
        if (isBus(npc)) dentIn(damageOf(npc), busFacing(npc), hit);
        else wrecks.wreck(npc, 1 / 60);
      }
      syncBodies();
      for (const flier of [...air.cars]) {
        if (!reach(flier, 1.5)) continue;
        air.drop(flier);
        wanted.report('punch');
      }
      const { current } = garage;
      const parked = [...garage.parked.values()];
      const theirs = police.cars();
      for (const car of [...(current.name === 'on foot' ? [] : [current]), ...parked, ...npcCars(),
        ...wrecks.list.map((w) => w.car)]) {
        const at = car.body.translation();
        const hit = reach(at, 1.5);
        if (!hit) continue;
        if (theirs.includes(car)) wanted.report('shootPolice');
        batter(car, hit);
      }
      poles.blast(point, radius, push);

      // The player: thrown if on foot, and hurt unless suited.
      if (current.name !== 'on foot') return;
      const hit = reach(current.body.translation());
      if (!hit) return;
      if (!suit.on) damage += hit.amount * SELF;
      if (hit.strength > 0.2 && !current.down) current.knock(hit.vx, hit.vz);
    });
    // Walls take what they shelter from.
    const broke = rubble?.destruction.explode(new THREE.Vector3(point.x, point.y, point.z), radius, most, push, true);
    if (broke && broke.broken + broke.loosed > 0) wanted.report('demolish');
    if (broke && broke.loosed >= BIG) wanted.report('collapse');
  }

  return {
    sim,
    shoot,
    explode,
    volley,
    attach(destructible) { rubble = destructible; },
    report: (crime) => wanted.report(crime),
    buses: { body: buses, windows: busWindows },
    sight,
    inReach,
    suit,
    squad,
    gang,
    ragdolls,
    wrecks: wrecks.list,
    // Leave a car standing with nobody in it: for tests.
    addWreck: wrecks.addFalling,
    poles,
    lamps: lamplight,
    bodies: crowd.bodies, // the instanced parts of everyone on foot
    wanted,
    police,
    // Every car the player could take: { footprint, take() }. take() removes it
    // from the world, leaves its driver on the road, and returns what is needed to
    // put the player in it: { spot, colours, police }.
    carsToTake() {
      return [
        ...sim.cars.filter(isBus).map((npc) => {
          const footprint = {
            x: npc.x, z: npc.z, hx: npc.hx, hz: npc.hz, halfL: npc.half, halfW: 1.15,
            vx: npc.hx * npc.speed, vz: npc.hz * npc.speed,
          };
          return {
            footprint,
            take() {
              const condition = hurtBuses.get(npc.id);
              hurtBuses.delete(npc.id);
              sim.takeCar(npc);
              syncBodies();
              ejectDriver(footprint, npc.shade);
              wanted.report('jack');
              return { spot: spotFor(footprint), police: false, condition, kind: 'bus' };
            },
          };
        }).filter((_, n) => !(hurtBuses.get(sim.cars.filter(isBus)[n].id)?.hp <= 0)),
        ...civilianCars().map(({ footprint, take }) => ({
          footprint,
          take() {
            const taken = take();
            wanted.report('jack');
            return taken;
          },
        })),
        // One the gang are using: they are thrown out of it.
        ...gang.rides.filter(({ car }) => car.condition.hp > 0 && car.body.translation().y < 3).map(({ car }) => {
          const footprint = wrecks.footprint(car.body);
          return {
            footprint,
            take() {
              const { condition } = car;
              const colours = car.colours;
              gang.surrender(car);
              return { spot: spotFor(footprint), colours, police: false, condition };
            },
          };
        }),
        ...police.units.map((unit) => {
          const footprint = wrecks.footprint(unit.car.body);
          return {
            footprint,
            take() {
              const { condition } = unit.car;
              const { unmarked } = unit;
              police.hijack(unit, footprint);
              wanted.report('jackPolice');
              return {
                spot: spotFor(footprint), colours: unmarked ? UNMARKED.paint : LIVERY,
                police: unmarked ? 'unmarked' : true, condition,
              };
            },
          };
        }),
      ];
    },
    // How much the player has been hurt since last asked.
    takeDamage() {
      const was = damage;
      damage = 0;
      return was;
    },
    // The player is gone: call off the search. The police then leave in their
    // own time, as they do when they lose someone.
    standDown() {
      wanted.clear();
      busted = false;
      damage = 0;
      squad.revive();
      gang.clear();
    },
    // True once, after the player has been arrested.
    takeBusted() {
      const was = busted;
      busted = false;
      return was;
    },
    // Call once per physics step, before physics.step().
    update(garage, dt) {
      // Aircraft overhead are not in anyone's way.
      const obstacles = [garage.current, ...garage.parked.values()]
        .filter((v) => v.body.translation().y < 4)
        .map((v) => {
          const p = v.body.translation();
          const s = v.body.linvel();
          const obstacle = { x: p.x, z: p.z, r: RADIUS[v.name], speed: Math.hypot(s.x, s.z) };
          const size = FOOTPRINT[v.name];
          if (!size) return obstacle; // on foot
          const q = v.body.rotation();
          const hx = 2 * (q.x * q.z + q.w * q.y);
          const hz = 1 - 2 * (q.x * q.x + q.y * q.y);
          const flat = Math.hypot(hx, hz) || 1;
          return Object.assign(obstacle, {
            vehicle: true, hx: hx / flat, hz: hz / flat, halfL: size[0], halfW: size[1], vx: s.x, vz: s.z,
          });
        });
      // People walk round all of a player who is down, not just their middle.
      for (const part of sprawl(garage.current) ?? []) obstacles.push({ ...part, r: 0.15, speed: 0 });
      // Cars stop for officers and friends on foot, and people walk round them.
      for (const o of [...police.officers(), ...squad.afoot(), ...gang.afoot()]) if (!o.down) obstacles.push({ x: o.x, z: o.z, r: 0.4, speed: 0 });
      // Police and crashed cars are in the way too, and can knock people over.
      // Not ones overhead.
      for (const car of [...npcCars(), ...wrecks.list.map((w) => w.car)].filter((c) => c.body.translation().y < 4)) {
        const f = wrecks.footprint(car.body);
        obstacles.push({ ...f, r: RADIUS.car, speed: Math.hypot(f.vx, f.vz), vehicle: true });
      }
      const p = garage.current.body.translation();
      obstacles.push(...debris(garage));
      sim.step(dt, { x: p.x, z: p.z }, obstacles, poles.segments());
      syncBodies();
      // Anyone newly down beside the player's moving vehicle was run over by it.
      const velocity = garage.current.body.linvel();
      if (FOOTPRINT[garage.current.name] && Math.hypot(velocity.x, velocity.z) > 1.5 && p.y < 4) {
        for (const entry of sim.fallen)
          if (!ragdolls.has(entry) && Math.hypot(entry.x - p.x, entry.z - p.z) < 5) wanted.report('runover');
      }
      strikePlayer(garage, dt);
      patrol(garage, dt);
      companions(garage, dt);
      const up = [garage.current.body, ...npcCars().map((car) => car.body)]
        .map((body) => wrecks.footprint(body));
      air.update(sim.time, p, sim.radius, up, dt, sim.enabled.cars);
      damageCars(garage, dt);
      damageBuses(garage, dt);
      const strikers = [garage.current, ...garage.parked.values()]
        .filter((v) => FOOTPRINT[v.name])
        .map((v) => wrecks.footprint(v.body, ...FOOTPRINT[v.name]))
        .concat(npcCars().map((car) => wrecks.footprint(car.body)));
      // A recovering driver also gives way to people.
      const people = [...sim.peds.filter((ped) => ped.onRoad), ...sim.fallen]
        .map((o) => ({ x: o.x, z: o.z, r: 0.5 }));
      if (garage.current.name === 'on foot') people.push({ x: p.x, z: p.z, r: 0.5, own: true });
      for (const o of [...police.officers(), ...gang.afoot()]) people.push({ x: o.x, z: o.z, r: 0.5 });
      // A recovering driver also steers clear of standing lights.
      for (const pole of poles.standing.values()) people.push({ x: pole.x, z: pole.z, r: 0.3 });
      wrecks.update(strikers, p, dt, people);
      syncBodies(); // drop the rails bodies of cars that just became wrecks
      syncRagdolls();
      updatePoles(garage, p, dt);
    },
    clearNear(spot) {
      sim.clearNear(spot);
      wrecks.clearNear(spot);
      police.clearNear(spot);
      gang.clearNear(spot);
      squad.regroup();
      syncBodies();
      syncRagdolls();
    },
    set(kind, on) {
      sim.set(kind, on);
      if (kind === 'cars' && !on) wrecks.clear();
      syncBodies();
      syncRagdolls();
    },
    isOn: (kind) => sim.enabled[kind],
    radius: () => sim.radius,
    setRadius(metres) {
      sim.setRadius(metres);
      syncBodies();
      syncRagdolls();
    },
    smoke,
    trailsClock: () => drawTime, // game seconds drawn so far, for tests
    trails,
    effects,
    crumpled,
    busDamage: hurtBuses,
    dentedBuses,
    air,
    // Call once per rendered frame. elapsed: game seconds since the last, which is
    // nothing while paused. Without it, the time on the clock.
    draw(focus, night = false, elapsed = undefined) {
      const now = performance.now();
      const frame = elapsed !== undefined ? Math.min(0.1, elapsed)
        : drawnAt === null ? 0 : Math.min(0.1, (now - drawnAt) / 1000);
      drawTime += frame;
      police.draw(frame, night);
      squad.draw();
      gang.draw();
      drawnAt = now;
      used.clear();
      air.draw(night);
      // Sparks under everything that is flying, the player's and police included.
      const sparking = [
        ...cars().filter((car) => car.flying).flatMap((car) => {
          const { x: vx, z: vz } = car.body.linvel();
          return car.hubs().map((at) => ({ x: at.x, y: at.y, z: at.z, vx, vz }));
        }),
        ...air.wheels(focus),
      ];
      trails.draw(elapsed !== undefined ? drawTime : now / 1000, sparking);
      let riding = 0; // buses drawn
      sim.cars.forEach((car, n) => {
        rotation.setFromAxisAngle(up, Math.atan2(car.hx, car.hz));
        put(shells, n, car.x, 0, car.z, rotation);
        put(cabins, n, car.x, 0, car.z, rotation);
        if (night) for (const mesh of [headlamps, taillamps, beams]) put(mesh, n, car.x, 0, car.z, rotation);
        const damaged = wrecks.scarred.get(car.id);
        if (damaged) {
          // Its own body takes the place of the plain one.
          for (const mesh of [shells, cabins]) put(mesh, n, car.x, -100, car.z, rotation);
          dented(damaged, car.shade, new THREE.Vector3(car.x, 0.75, car.z), rotation);
        }
        const { body: paintwork, cabin } = carColours(car.shade);
        shells.setColorAt(n, colour.set(paintwork));
        cabins.setColorAt(n, colour.set(cabin));
        if (!rolling.has(car)) rolling.set(car, {});
        const { spin, steer } = rollWheels(rolling.get(car), car.x, car.z, Math.atan2(car.hx, car.hz));
        WHEELS.forEach(([across, along], k) => putWheel(n * 4 + k,
          car.x + car.hz * across + car.hx * along, WHEEL_RADIUS,
          car.z - car.hx * across + car.hz * along, spin, along > 0 ? steer : 0));
        if (!isBus(car) || riding >= mostBuses) return;
        // A bus instead: put everything that made a car of it out of sight.
        rotation.setFromAxisAngle(up, Math.atan2(car.hx, car.hz));
        for (const mesh of [shells, cabins, headlamps, taillamps, beams]) put(mesh, n, car.x, -100, car.z, rotation);
        for (let k = 0; k < 4; k++) {
          put(wheels, n * 4 + k, car.x, -100, car.z, rotation);
          put(spokes, n * 4 + k, car.x, -100, car.z, rotation);
        }
        const condition = hurtBuses.get(car.id);
        if (condition?.version) {
          // A damaged one is drawn on its own.
          let own = dentedBuses.get(condition);
          if (!own) {
            own = createBusBody();
            dentedBuses.set(condition, own);
            scene.add(own.group);
          }
          own.update(condition, night);
          own.group.position.set(car.x, 0, car.z);
          own.group.quaternion.copy(rotation);
          used.add(condition);
          return;
        }
        put(buses, riding, car.x, 0, car.z, rotation);
        put(busWindows, riding, car.x, 0, car.z, rotation);
        riding++;
      });
      for (const car of crashedBuses) {
        if (wrecks.list.some((entry) => entry.car === car)) continue;
        scene.remove(car.mesh);
        crashedBuses.delete(car);
      }
      for (const [condition, own] of dentedBuses) {
        if (used.has(condition)) continue;
        own.dispose();
        dentedBuses.delete(condition);
      }
      finish(buses, riding);
      finish(busWindows, riding);
      glazing.color.set(night ? 0xffe6a8 : 0x26313d);
      let total = sim.cars.length;
      for (const entry of wrecks.list) {
        const { car, shade } = entry;
        const p = car.body.translation();
        rotation.copy(car.body.rotation());
        // The instanced parts are modelled from the ground; the body's origin is 0.75 up.
        const at = (along) => new THREE.Vector3(0, -0.75, along).applyQuaternion(rotation).add(p);
        const base = at(0);
        if (car.name === 'bus') {
          // Its own model, wheels and all, in place of the car parts.
          for (const mesh of [shells, cabins, headlamps, taillamps, beams]) put(mesh, total, p.x, -100, p.z, rotation);
          for (let k = 0; k < 4; k++) {
            put(wheels, total * 4 + k, p.x, -100, p.z, rotation);
            put(spokes, total * 4 + k, p.x, -100, p.z, rotation);
          }
          if (!car.mesh.parent) scene.add(car.mesh);
          crashedBuses.add(car);
          car.sync();
          total++;
          continue;
        }
        for (const mesh of [shells, cabins]) put(mesh, total, base.x, -100, base.z, rotation);
        dented(entry.car.condition, shade, p, rotation);
        if (night) {
          put(headlamps, total, base.x, base.y, base.z, rotation);
          put(taillamps, total, base.x, base.y, base.z, rotation);
          // The patch of light only makes sense under a car that is the right way up.
          const level = 1 - 2 * (rotation.x ** 2 + rotation.z ** 2) > 0.95 && base.y < 0.4;
          put(beams, total, base.x, level ? 0 : -50, base.z, rotation);
        }
        shells.setColorAt(total, colour.setHSL(shade, 0.55, 0.5));
        cabins.setColorAt(total, colour.setHSL(shade, 0.45, 0.35));
        // A crashed car is a physics car, so its wheels come from the simulation.
        WHEELS.forEach(([across, along], k) => {
          // WHEELS and the physics car list left and right in the same order.
          const { y, spin, steer } = car.wheel(k);
          const hub = new THREE.Vector3(across, y, along).applyQuaternion(rotation).add(p);
          putWheel(total * 4 + k, hub.x, hub.y, hub.z, spin, steer);
        });
        total++;
      }
      finish(shells, total);
      for (const [condition, body] of crumpled) {
        if (used.has(condition)) continue;
        body.dispose();
        crumpled.delete(condition);
      }
      smoke.update(frame, fumes());
      for (const mesh of [headlamps, taillamps, beams]) finish(mesh, night ? total : 0);
      finish(cabins, total);
      finish(wheels, total * 4);
      finish(spokes, total * 4);

      crowd.draw(focus, sim.peds, ragdolls);

      // Lights at every junction within the traffic radius.
      let n = 0;
      if (lit()) {
        rotation.identity();
        for (const place of map.furniture.within(focus, sim.radius, 'light')) {
          if (n >= mostLights) break;
          const fallen = poles.down.get(place.key);
          if (fallen) {
            const { x, y, z } = fallen.position;
            swing.copy(fallen.rotation);
            put(posts, n, x, y, z, swing);
            put(lamps, n, x, y, z, swing);
            lamps.setColorAt(n, colour.set(DARK));
          } else {
            put(posts, n, place.x, 0, place.z, rotation);
            put(lamps, n, place.x, 0, place.z, rotation);
            lamps.setColorAt(n, colour.set(LIGHT[map.furniture.colour(place, sim)]));
          }
          n++;
        }
      }
      finish(posts, n);
      finish(lamps, n);
      lamplight.draw(focus, sim.radius, night);
      ground(focus);
      shine(focus, night, sparking);
    },
  };
}
