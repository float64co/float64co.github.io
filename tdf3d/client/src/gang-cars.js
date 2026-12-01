// The gang on wheels: they take cars off the road, pile in and give chase, with
// those not driving leaning out to shoot. See gang.js, which owns the members.
import { createGroundVehicle } from './ground.js';
import { createGunner } from './gunner.js';
import { nearestOn, beside, pushOut } from './officers.js';
import { chase, airChase } from './police.js';

export const RIDE = {
  far: 35,     // metres: someone further off than this is gone after by car
  flee: 4,     // m/s: and so is anyone driving faster than this
  seek: 40,    // metres they will go to for a car
  grab: 1.8,   // metres from its side to get hold of it
  fast: 8,     // m/s: too quick to grab
  wait: 4,     // seconds the driver waits for the others
  speed: 28,   // m/s at most
  keep: 120,   // metres: an empty car further off than this is gone
  out: 14,     // metres from someone who has stopped, to get out
  stuck: 12,   // seconds of getting nowhere before they give up on the car
  airborne: 8, // metres up: someone higher than this is flown after
};
// Where the seats are, as for the squad. The driver is first, on the right.
const SEATS = [{ side: -1 }, { side: 1, seat: 0.35 }, { side: 1, seat: -0.8 }, { side: -1, seat: -0.8 }];
const ROUND_THE_CORNER = 1.5; // metres past their own side they can still aim

// walls: map.walls. hat: the colour of theirs, for those leaning out.
export function createGangCars(scene, physics, map, hat) {
  const rides = []; // { car, crew: [member or null by seat], waiting, still, flipped, memory }
  let footprint = null;
  const aboard = (ride) => ride.crew.filter(Boolean);
  const usable = (ride) => !ride.stuck && !ride.car.flying && ride.car.condition.hp > 0 && ride.flipped < 1;
  const room = (ride) => usable(ride) && aboard(ride).length < SEATS.length;
  const speedOf = (f) => Math.hypot(f.vx, f.vz);

  function stow(member) {
    member.gunner?.remove();
    member.gunner = null;
  }

  function board(ride, member) {
    const seat = SEATS.findIndex((_, n) => !ride.crew[n]);
    if (!aboard(ride).length) ride.waiting = 0;
    ride.crew[seat] = member;
    member.ride = ride;
    member.actor.equip(null);
    member.actor.stow(true);
  }

  // Out on to the road, beside the door they sat by.
  function leave(member) {
    const { ride } = member;
    if (!ride) return;
    const seat = ride.crew.indexOf(member);
    const f = footprint(ride.car.body);
    const spot = beside(f, SEATS[seat].side, 0.9);
    const along = SEATS[seat].seat ?? 0.35;
    spot.x += f.hx * along;
    spot.z += f.hz * along;
    // Off the ground there is nowhere to stand: they fall from where they were.
    const height = Math.max(0, f.y - 1);
    if (height < 2) pushOut(spot, map.walls(spot, spot, 2));
    member.actor.altitude = height;
    stow(member);
    ride.crew[seat] = null;
    // Whoever is left moves over, so that there is a driver.
    if (seat === 0) {
      const next = ride.crew.findIndex(Boolean);
      if (next > 0) [ride.crew[0], ride.crew[next]] = [ride.crew[next], null];
      if (ride.crew[0]) stow(ride.crew[0]);
    }
    member.ride = null;
    Object.assign(member.actor, { x: spot.x, z: spot.z, moving: 0 });
    member.home = { x: spot.x, z: spot.z };
    member.actor.stow(false);
    if (height >= 2) {
      const v = ride.car.body.linvel();
      member.actor.knock(v.x, v.z);
    }
  }
  const empty = (ride) => aboard(ride).forEach(leave);

  function remove(ride) {
    for (const member of aboard(ride)) {
      stow(member);
      member.ride = null;
    }
    ride.car.dispose();
    rides.splice(rides.indexOf(ride), 1);
  }

  return {
    rides,
    cars: () => rides.map((ride) => ride.car),
    leave,
    empty,
    remove,
    clear() {
      while (rides.length) remove(rides[0]);
    },

    // Head for a car, and get in on reaching it. motor: { footprint,
    // candidates() -> [{ footprint, take() }] }. Returns false if there is none.
    mount(member, motor, boxes, dt) {
      footprint = motor.footprint;
      const { actor } = member;
      const gap = (f) => {
        const side = nearestOn(f, actor.x, actor.z);
        return Math.hypot(side.x - actor.x, side.z - actor.z);
      };
      // One of theirs with room comes before taking another.
      const theirs = rides.filter(room).map((ride) => ({ ride, footprint: footprint(ride.car.body) }));
      const near = (list) => list
        .filter((c) => !(c.footprint.y > 3) && Math.hypot(c.footprint.x - actor.x, c.footprint.z - actor.z) < RIDE.seek)
        .sort((a, b) => gap(a.footprint) - gap(b.footprint))[0];
      const goal = near(theirs) ?? near(motor.candidates());
      if (!goal) return false;
      if (gap(goal.footprint) <= RIDE.grab && speedOf(goal.footprint) <= RIDE.fast) {
        if (goal.ride) board(goal.ride, member);
        else {
          const { spot, colours, condition } = goal.take();
          const car = createGroundVehicle('car', scene, physics, spot, colours);
          if (condition) car.condition = condition;
          car.colours = colours; // to be handed on with it
          car.sync();
          const ride = { car, crew: SEATS.map(() => null), waiting: 0, still: 0, flipped: 0, memory: {} };
          rides.push(ride);
          board(ride, member);
        }
        return true;
      }
      const door = nearestOn(goal.footprint, actor.x, actor.z);
      actor.speed = 5;
      actor.walk(door, boxes.filter((f) => Math.hypot(f.x - goal.footprint.x, f.z - goal.footprint.z) > 0.5),
        dt, map.walls(actor, door));
      return true;
    },

    // Drive each, or get out of it. quarry: who they are after, or null.
    // coming: whether anyone on foot is still making for a car. targetsFrom(point)
    // gives [[distance, target]], nearest first. shoot(member, muzzle, target) fires.
    update(quarry, { motor, obstacles, coming, targetsFrom, inSight, shoot, range, player }, dt) {
      footprint = motor?.footprint ?? footprint;
      for (let n = rides.length - 1; n >= 0; n--) {
        const ride = rides[n];
        const { car } = ride;
        const f = footprint(car.body);
        const q = car.body.rotation();
        ride.flipped = 1 - 2 * (q.x * q.x + q.z * q.z) < 0.4 ? ride.flipped + dt : 0;
        if (f.y < -10 || (!aboard(ride).length && Math.hypot(f.x - player.x, f.z - player.z) > RIDE.keep)) {
          remove(ride);
          continue;
        }
        // On fire, or on its roof: it is no use to them, once it is down.
        if ((car.condition.hp <= 0 && f.y < 3) || ride.flipped > 3) empty(ride);
        const speed = f.vx * f.hx + f.vz * f.hz;
        const stop = () => car.drive({ throttle: 0, steer: 0, brake: true }, dt);
        for (const member of aboard(ride))
          Object.assign(member.actor, { x: f.x, z: f.z, yaw: Math.atan2(f.hx, f.hz), moving: 0 });
        if (!aboard(ride).length) {
          car.setFlying(false); // with nobody at the wheel it drops
          stop();
          continue;
        }
        const pose = { x: f.x, z: f.z, hx: f.hx, hz: f.hz, speed };
        const up = Boolean(quarry) && quarry.y > RIDE.airborne;
        // With nobody to chase, it comes down where it is.
        const aim = quarry ?? { x: f.x, y: 0, z: f.z, vx: 0, vz: 0 };
        if (airChase(car, f, pose, aim, Boolean(quarry), up, physics, map, dt)) {
          ride.still = 0;
          lean(ride, f);
          continue;
        }
        if (!quarry) {
          stop();
          if (Math.abs(speed) < 2) empty(ride);
          continue;
        }
        const away = Math.hypot(f.x - quarry.x, f.z - quarry.z);
        ride.waiting += dt;
        const waiting = ride.waiting < RIDE.wait && coming && aboard(ride).length < SEATS.length;
        ride.still = !waiting && Math.abs(speed) < 1 ? ride.still + dt : 0;
        const stopped = Math.hypot(quarry.vx, quarry.vz) < 2 && quarry.y < 4;
        const arrived = stopped && Math.abs(speed) < 1.5
          && (away < RIDE.out || (away < RIDE.far && ride.still > 2.5));
        // Someone on foot is got out for as soon as they are near.
        const onFoot = !quarry.footprint && quarry.y < 4 && away < RIDE.out + 6 && Math.abs(speed) < 6;
        // Wedged somewhere: given up on for good.
        ride.stuck ||= ride.still > RIDE.stuck;
        if (arrived || onFoot || ride.stuck) {
          stop();
          empty(ride);
          continue;
        }
        if (waiting) stop();
        else {
          car.tune.top = RIDE.speed;
          const others = obstacles.filter((o) => Math.hypot(o.x - f.x, o.z - f.z) > 1);
          car.drive(chase(pose, quarry, others, RIDE.speed, ride.memory, dt, map.roads), dt);
        }
        lean(ride, f);
      }

      // Those not at the wheel lean out of their own windows.
      function lean(ride, f) {
        const { car } = ride;
        for (let seat = 1; seat < SEATS.length; seat++) {
          const member = ride.crew[seat];
          if (!member) continue;
          const { side } = SEATS[seat];
          const from = { x: f.x + f.hz * side * 1.2, y: f.y + 0.9, z: f.z - f.hx * side * 1.2 };
          const across = (t) => ((t.x - f.x) * f.hz - (t.z - f.z) * f.hx) * side;
          const target = targetsFrom(from).find(([d, t]) => d <= range
            && across(t) > -ROUND_THE_CORNER && inSight(from, t, player.body))?.[1];
          if (!target) {
            stow(member);
            continue;
          }
          member.gunner ??= createGunner(car, { person: member.person, top: member.top, hat },
            SEATS[seat].seat, side);
          const muzzle = member.gunner.aim(target, member.gun);
          shoot(member, muzzle, target, car.body);
        }
      }
    },
  };
}
