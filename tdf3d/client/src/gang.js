// A gang dressed all in black. A few of them hang about together; the moment
// one sees you or your friends they all open fire. Their shooting earns them a
// wanted level of their own, and the police come for them.
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { rng } from './city.js';
import { createOfficer, separate, pushOut, OFFICER } from './officers.js';
import { headGeometry, personOf } from './head.js';
import { createWanted } from './wanted.js';
import { SHOT_GROUPS } from './parts.js';

export const GANG = {
  size: [3, 5],      // members in a crew
  first: 20,         // seconds before the first crew turns up
  again: 30,         // and between one being dealt with, or left behind, and the next
  away: [45, 60],    // metres from the player that they appear: just out of sight range
  left: 120,         // a crew that has not seen you and is this far off is left behind
  sight: 40,         // metres at which they spot you
  lose: 90,          // further than this they give up on a target
  gone: 180,         // and further than this from you they are cleared away
  close: 18,         // metres they come to before standing their ground
  damage: 5,
  interval: 0.9,     // seconds between one member's shots
  accuracy: 0.45,
  range: 45,
  cover: 0.5,        // share of a hit that gets into a vehicle
  draw: 0.8,         // seconds to take aim
};
const BLACK = 0x0a0a0c;
const TRACE = 0.06;
const GUNS = ['Glock 17', 'Glock 17', 'BRN-180'];

export function createGang(scene, physics, seed = 1, map) {
  const random = rng(seed ^ 0x6a76);
  const wanted = createWanted();
  const members = []; // { actor, gun, home, cooldown, arrested }
  const tracers = [];
  const streak = new THREE.LineBasicMaterial({ color: 0xff9a6a });
  let enabled = false;
  let wait = GANG.first;
  let roused = false; // they have seen someone, and are after them
  let recruits = 0;

  const standing = () => members.filter((m) => !m.actor.dead && !m.arrested);

  function clear() {
    for (const m of members.splice(0)) m.actor.dispose();
    for (const t of tracers.splice(0)) scene.remove(t.line);
    wanted.clear();
    roused = false;
    wait = GANG.again;
  }

  function add(spot) {
    const person = personOf(recruits % 10);
    const actor = createOfficer(scene, physics, spot, {
      look: { face: headGeometry(person), skin: person.skin, top: BLACK, bottom: BLACK, sleeves: true, hat: BLACK },
    });
    actor.speed = 4;
    members.push({
      actor, gun: GUNS[recruits++ % GUNS.length], home: { x: spot.x, z: spot.z },
      cooldown: GANG.draw, arrested: false,
    });
    return members.at(-1);
  }

  // Nothing built between the two, going by the map.
  function open(from, to) {
    const far = Math.hypot(to.x - from.x, to.z - from.z);
    for (let d = 2; d < far; d += 2)
      if (map.indoors(from.x + ((to.x - from.x) * d) / far, from.z + ((to.z - from.z) * d) / far)) return false;
    return true;
  }

  // Where a crew might stand: on the pavement of a road ahead of the player.
  // Each try is less fussy than the last.
  function meetingPlace(player) {
    for (let attempt = 0; attempt < 60; attempt++) {
      const ahead = attempt < 30 && player.yaw !== undefined;
      const angle = ahead ? player.yaw + (random() - 0.5) * 1.4 : random() * Math.PI * 2;
      const away = GANG.away[0] + random() * (GANG.away[1] - GANG.away[0]);
      const road = map.roadSpot(player.x + Math.sin(angle) * away, player.z + Math.cos(angle) * away);
      const out = map.verge(road.x, road.z);
      for (const side of [1, -1]) {
        const spot = { x: road.x + Math.cos(road.yaw) * out * side, z: road.z - Math.sin(road.yaw) * out * side };
        const far = Math.hypot(spot.x - player.x, spot.z - player.z);
        if (far < GANG.away[0] - 5 || far > GANG.away[1] + 15 || map.indoors(spot.x, spot.z)) continue;
        if (attempt < 45 && !open(player, spot)) continue;
        return { ...spot, along: road.yaw, yaw: Math.atan2(player.x - spot.x, player.z - spot.z) };
      }
    }
    return null;
  }

  function arrive(player) {
    const meet = meetingPlace(player);
    if (!meet) return false;
    const size = GANG.size[0] + Math.floor(random() * (GANG.size[1] - GANG.size[0] + 1));
    // In a huddle along the pavement.
    for (let n = 0; n < size; n++) {
      const along = (n - (size - 1) / 2) * 1.1;
      const spot = { x: meet.x + Math.sin(meet.along) * along, z: meet.z + Math.cos(meet.along) * along, yaw: meet.yaw };
      if (map.indoors(spot.x, spot.z)) Object.assign(spot, { x: meet.x, z: meet.z });
      add(spot);
    }
    return true;
  }

  const eyes = (actor) => ({ x: actor.x, y: 1.4, z: actor.z });
  // In a straight line, so that something high overhead is far off.
  const rangeTo = (actor, t) => Math.hypot(t.x - actor.x, t.y - 1.4, t.z - actor.z);
  // Walls and vehicles block the view; people's hit boxes don't.
  function inSight(from, to, ignore) {
    const dir = { x: to.x - from.x, y: to.y - from.y, z: to.z - from.z };
    const length = Math.hypot(dir.x, dir.y, dir.z) || 1;
    for (const k of ['x', 'y', 'z']) dir[k] /= length;
    return !physics.castRay(new RAPIER.Ray(from, dir), Math.max(0, length - 0.4), true,
      RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, SHOT_GROUPS, undefined, ignore);
  }

  function trace(from, to) {
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([from, to]), streak);
    line.frustumCulled = false;
    scene.add(line);
    tracers.push({ line, left: TRACE });
  }

  function hurt(member, amount, vx = 0, vz = 0) {
    return member.actor.hurt(amount, vx, vz);
  }

  // Shoot at `target`. Returns the damage done to the player.
  function fire(member, target, dt, result) {
    const { actor } = member;
    actor.yaw = Math.atan2(target.x - actor.x, target.z - actor.z);
    member.cooldown -= dt;
    if (member.cooldown > 0) return 0;
    member.cooldown += GANG.interval * (0.8 + random() * 0.4);
    const from = new THREE.Vector3(actor.x + Math.sin(actor.yaw) * 0.6, 1.35, actor.z + Math.cos(actor.yaw) * 0.6);
    const distance = Math.hypot(target.x - from.x, target.y - from.y, target.z - from.z);
    const speed = Math.hypot(target.vx ?? 0, target.vz ?? 0);
    const hit = random() < (GANG.accuracy * (1 - 0.6 * (distance / GANG.range))) / (1 + speed / 8);
    const wide = hit ? 0 : 1 + random();
    trace(from, new THREE.Vector3(target.x + Math.cos(actor.yaw) * wide, target.y, target.z - Math.sin(actor.yaw) * wide));
    result.shots.push({ x: actor.x, z: actor.z });
    wanted.report('gunfire');
    if (!hit) return 0;
    wanted.report('punch');
    if (target.player) return GANG.damage * (target.footprint ? GANG.cover : 1);
    target.hurt(GANG.damage, { x: Math.sin(actor.yaw), z: Math.cos(actor.yaw) });
    return 0;
  }

  return {
    members,
    wanted,
    get enabled() { return enabled; },
    set enabled(on) {
      enabled = on;
      if (!on) clear();
      else wait = Math.min(wait, GANG.first);
    },
    // Are any of them after somebody just now?
    get roused() { return roused && standing().length > 0; },
    clear,
    // Put a crew's member at a given spot: for tests.
    add,
    afoot: () => members.filter((m) => !m.actor.down && !m.arrested).map((m) => m.actor),
    // Those the police can go after, and what they can do to them.
    suspects: () => standing().filter((m) => !m.actor.down).map((m) => ({
      x: m.actor.x, y: 1.1, z: m.actor.z, vx: 0, vz: 0, footprint: null, down: false, gang: true,
      hurt: (amount, dir) => hurt(m, amount, dir.x * 3, dir.z * 3),
      arrest: () => { m.arrested = true; },
    })),
    // Those the player's friends shoot at.
    attackers: () => (roused ? standing().filter((m) => !m.actor.down) : []).map((m) => ({
      x: m.actor.x, y: 1.2, z: m.actor.z, shooting: true,
      hurt: (amount, dir, speed = 3) => hurt(m, amount, dir.x * speed, dir.z * speed),
    })),
    owns: (collider) => members.some((m) => m.actor.owns(collider)),
    // A shot that struck `collider` at height y. Returns { hp } if it was one of them.
    shoot(collider, y, amount, vx, vz) {
      const member = members.find((m) => m.actor.owns(collider));
      if (!member) return null;
      roused = true; // that gets their attention
      const head = !member.actor.down && y > 1.4;
      return { hp: hurt(member, amount * (head ? OFFICER.headshot : 1), vx, vz) };
    },
    // Knock down any that one of these is driving into. Returns how many.
    strike(strikers, overlaps, dt) {
      let hit = 0;
      for (const { actor } of members) {
        if (actor.down) continue;
        const box = { x: actor.x, z: actor.z, hx: 0, hz: 1, halfL: 0.25, halfW: 0.25 };
        const by = strikers.find((s) => !(s.y > 2.5) && Math.hypot(s.vx, s.vz) > 1.5
          && (overlaps(s, box, 0.15) || overlaps({ ...s, x: s.x + s.vx * dt * 2, z: s.z + s.vz * dt * 2 }, box, 0.15)));
        if (!by) continue;
        actor.hurt(Math.max(0, (Math.hypot(by.vx, by.vz) - 4) * 8), by.vx, by.vz);
        actor.knock(by.vx, by.vz);
        roused = true;
        hit++;
      }
      return hit;
    },
    // player: { x, y, z, vx, vz, footprint, body, down }. friends: the squad, as
    // squad.targets(). police: officers after the gang, as police.responders().
    // boxes: vehicle footprints. seen: whether any police can see one of them.
    // Returns { damage (to the player), shots }. Call before physics.step().
    update(player, friends, police, boxes, dt, seen = false) {
      const result = { damage: 0, shots: [] };
      for (let n = tracers.length - 1; n >= 0; n--) {
        tracers[n].left -= dt;
        if (tracers[n].left > 0) continue;
        scene.remove(tracers[n].line);
        tracers[n].line.geometry.dispose();
        tracers.splice(n, 1);
      }
      if (!enabled) return result;
      const far = (m) => Math.hypot(m.actor.x - player.x, m.actor.z - player.z);
      // Clear away those left behind: the bodies, the arrested, and a crew that
      // never noticed you.
      for (let n = members.length - 1; n >= 0; n--) {
        const m = members[n];
        const most = m.arrested ? 40 : m.actor.dead ? GANG.gone * 0.7 : roused ? GANG.gone : GANG.left;
        if (far(m) <= most) continue;
        m.actor.dispose();
        members.splice(n, 1);
      }
      // Another crew once there is nobody left standing, whatever lies about.
      if (!standing().length) {
        roused = false;
        wanted.clear();
        wait -= dt;
        if (wait <= 0 && !arrive(player)) wait = 2;
      } else wait = GANG.again;
      wanted.update(dt, seen);

      const you = { ...player, y: player.y + (player.footprint ? 0.5 : 0.3), player: true };
      const side = player.down ? friends : [you, ...friends];
      // One of them spotting you rouses the lot.
      let sighted = false;
      for (const m of standing()) {
        const { actor } = m;
        if (!roused && !actor.down) {
          sighted ||= side.some((t) => rangeTo(actor, t) < GANG.sight
            && inSight(eyes(actor), t, player.body));
        }
      }
      roused ||= sighted;

      let anyone = false; // is there still somebody within reach to be after?
      for (const m of members) {
        const { actor } = m;
        actor.step(dt);
        actor.reaching = false;
        actor.aiming = false;
        if (actor.down || m.arrested) {
          actor.moving = 0;
          continue;
        }
        const targets = (roused ? [...side, ...police] : police)
          .map((t) => [rangeTo(actor, t), t])
          .filter(([d]) => d < GANG.lose)
          .sort((a, b) => a[0] - b[0]);
        anyone ||= targets.some(([, t]) => side.includes(t));
        if (!targets.length) {
          // Back to where they were hanging about.
          actor.equip(null);
          const gap = Math.hypot(m.home.x - actor.x, m.home.z - actor.z);
          actor.speed = 1.4;
          if (gap > 1) actor.walk(m.home, boxes, dt, map.walls(actor, m.home));
          else actor.moving = 0;
          continue;
        }
        actor.equip(m.gun);
        const clearShot = targets.find(([d, t]) => d <= GANG.range && inSight(eyes(actor), t, player.body));
        const [distance, target] = clearShot ?? targets[0];
        actor.speed = 4;
        // Close in along the ground, whatever the height.
        if (!clearShot || Math.min(distance, Math.hypot(target.x - actor.x, target.z - actor.z)) > GANG.close) actor.walk(target, boxes, dt, map.walls(actor, target));
        else actor.moving = 0;
        if (clearShot) {
          actor.aiming = true;
          result.damage += fire(m, target, dt, result);
        } else m.cooldown = Math.max(m.cooldown, GANG.draw);
      }
      if (!anyone) roused = false;
      const walking = members.filter((m) => !m.arrested).map((m) => m.actor);
      separate(walking, [...boxes, ...walking.flatMap((a) => map.walls(a, a, 2))],
        player.footprint ? [] : [player]);
      return result;
    },
    draw() {
      for (const m of members) {
        m.actor.figure.visible = !m.arrested;
        m.actor.draw();
      }
    },
  };
}
