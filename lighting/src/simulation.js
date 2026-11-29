import RAPIER from '../lib/rapier/rapier.mjs';
import { GM, createBodies } from './world.js';

export const STEP = 1 / 120;

const MAX_SPEED = 18;
const CUBE_TETHER = 0.1; // against damping of 2, it drifts home over about 20 s
const SOFT_BOUND = 13;   // beyond this radius, things are herded back

function colliders(spec) {
  const { ColliderDesc } = RAPIER;
  switch (spec.shape) {
    case 'cube': return [ColliderDesc.roundCuboid(spec.half - 0.08, spec.half - 0.08, spec.half - 0.08, 0.08)];
    case 'sphere': return [ColliderDesc.ball(spec.r)];
    case 'box': return [ColliderDesc.roundCuboid(spec.half - 0.04, spec.half - 0.04, spec.half - 0.04, 0.04)];
    case 'torus': {
      // A ring of capsules, so smaller things can pass through the hole.
      const n = 12;
      const halfSeg = spec.r * Math.sin(Math.PI / n);
      const ring = spec.r * Math.cos(Math.PI / n);
      return Array.from({ length: n }, (_, i) => {
        const a = ((i + 0.5) / n) * Math.PI * 2;
        // Capsules lie along Y; rotate about Z to follow the tangent (torus is in XY).
        return ColliderDesc.capsule(halfSeg, spec.tube)
          .setTranslation(Math.cos(a) * ring, Math.sin(a) * ring, 0)
          .setRotation({ x: 0, y: 0, z: Math.sin(a / 2), w: Math.cos(a / 2) });
      });
    }
    default: return [ColliderDesc.convexHull(new Float32Array(spec.vertices))];
  }
}

export async function createSimulation() {
  await RAPIER.init();
  let world, bodies, grab = null;
  const sim = { assist: true };

  sim.reset = (count) => {
    world?.free();
    grab = null;
    world = new RAPIER.World({ x: 0, y: 0, z: 0 });
    world.timestep = STEP;
    bodies = [];
    createBodies(count).forEach(sim.add);
  };

  sim.add = (spec) => {
    const isCube = spec.shape === 'cube';
    const desc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(...spec.pos)
      .setLinvel(...spec.vel)
      .setAngvel(spec.spin ? { x: spec.spin[0], y: spec.spin[1], z: spec.spin[2] } : { x: 0.05, y: 0.12, z: 0 })
      .setCcdEnabled(!isCube)
      .setCanSleep(false);
    // The cube is heavy and damped: it settles where you leave it.
    if (isCube) desc.setLinearDamping(2).setAngularDamping(0.2);
    const body = world.createRigidBody(desc);
    for (const c of colliders(spec)) {
      world.createCollider(c.setDensity(isCube ? 12 : 1).setRestitution(0.6).setFriction(0.4), body);
    }
    bodies.push(body);
  };

  // Removes the newest body; the cube (index 0) always stays.
  sim.remove = () => {
    if (bodies.length <= 1) return;
    if (grab?.index === bodies.length - 1) sim.release();
    world.removeRigidBody(bodies.pop());
  };

  function applyForces() {
    const cube = bodies[0];
    const centre = cube.translation();
    for (let i = 0; i < bodies.length; i++) {
      const body = bodies[i];
      const v = body.linvel();
      let vx = v.x, vy = v.y, vz = v.z;
      const held = grab?.index === i;

      if (i === 0 && !held) {
        // A very gentle tether, so collisions can't walk the cube off screen.
        const p = body.translation();
        const k = CUBE_TETHER * STEP;
        vx -= p.x * k; vy -= p.y * k; vz -= p.z * k;
      }

      if (i > 0 && !held) {
        const p = body.translation();
        const dx = centre.x - p.x, dy = centre.y - p.y, dz = centre.z - p.z;
        const dist = Math.max(Math.hypot(dx, dy, dz), 1e-3);
        const ux = dx / dist, uy = dy / dist, uz = dz / dist;
        const g = GM / Math.max(dist, 1.8) ** 2;
        vx += ux * g * STEP; vy += uy * g * STEP; vz += uz * g * STEP;

        if (sim.assist) {
          // Gently steer toward a circular orbit in the body's current plane,
          // so collisions don't eventually pile everything onto the cube.
          const radial = vx * ux + vy * uy + vz * uz;
          let tx = vx - radial * ux, ty = vy - radial * uy, tz = vz - radial * uz;
          let t = Math.hypot(tx, ty, tz);
          if (t < 0.05) { tx = -uz; ty = 0; tz = ux; t = Math.hypot(tx, tz) || 1; }
          const k = 0.15 * STEP;
          const want = Math.sqrt(GM / Math.max(dist, 3));
          vx += ((tx / t) * want - (vx - radial * ux)) * k - radial * ux * k;
          vy += ((ty / t) * want - (vy - radial * uy)) * k - radial * uy * k;
          vz += ((tz / t) * want - (vz - radial * uz)) * k - radial * uz * k;
        }

        const out = dist - SOFT_BOUND;
        if (out > 0) {
          const pull = out * 2 * STEP;
          const drag = 1 - 0.8 * STEP;
          vx = vx * drag + ux * pull; vy = vy * drag + uy * pull; vz = vz * drag + uz * pull;
        }
      }

      const speed = Math.hypot(vx, vy, vz);
      if (speed > MAX_SPEED) { const s = MAX_SPEED / speed; vx *= s; vy *= s; vz *= s; }
      body.setLinvel({ x: vx, y: vy, z: vz }, true);
    }
  }

  // The grabbed body hangs from an invisible kinematic handle by a ball joint,
  // so it swings naturally and keeps its momentum when released.
  sim.grab = (index, point) => {
    sim.release();
    const body = bodies[index];
    if (!body) return; // removed since it was picked
    const p = body.translation(), q = body.rotation();
    const local = rotate({ x: point[0] - p.x, y: point[1] - p.y, z: point[2] - p.z },
      { x: -q.x, y: -q.y, z: -q.z, w: q.w });
    const handle = world.createRigidBody(
      RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(...point));
    const joint = world.createImpulseJoint(
      RAPIER.JointData.spherical({ x: 0, y: 0, z: 0 }, local), handle, body, true);
    const damping = { linear: body.linearDamping(), angular: body.angularDamping() };
    body.setLinearDamping(1);
    body.setAngularDamping(4);
    grab = { index, handle, joint, damping, target: point, current: [...point] };
  };

  sim.drag = (point) => { if (grab) grab.target = point; };

  sim.release = () => {
    if (!grab) return;
    const body = bodies[grab.index];
    world.removeImpulseJoint(grab.joint, true);
    world.removeRigidBody(grab.handle);
    body.setLinearDamping(grab.damping.linear);
    body.setAngularDamping(grab.damping.angular);
    grab = null;
  };

  sim.step = () => {
    applyForces();
    if (grab) {
      // Ease toward the pointer so a fast flick can't blow up the solver.
      const { current, target } = grab;
      const d = target.map((t, i) => (t - current[i]) * 0.2);
      const len = Math.hypot(...d);
      const scale = Math.min(1, (MAX_SPEED * STEP) / (len || 1));
      for (let i = 0; i < 3; i++) current[i] += d[i] * scale;
      grab.handle.setNextKinematicTranslation({ x: current[0], y: current[1], z: current[2] });
    }
    world.step();
  };

  // Packed [px, py, pz, qx, qy, qz, qw] per body.
  sim.snapshot = () => {
    const out = new Float32Array(bodies.length * 7);
    bodies.forEach((body, i) => {
      const p = body.translation(), q = body.rotation();
      out.set([p.x, p.y, p.z, q.x, q.y, q.z, q.w], i * 7);
    });
    return out;
  };

  sim.reset();
  return sim;
}

function rotate(v, q) {
  const tx = 2 * (q.y * v.z - q.z * v.y);
  const ty = 2 * (q.z * v.x - q.x * v.z);
  const tz = 2 * (q.x * v.y - q.y * v.x);
  return {
    x: v.x + q.w * tx + q.y * tz - q.z * ty,
    y: v.y + q.w * ty + q.z * tx - q.x * tz,
    z: v.z + q.w * tz + q.x * ty - q.y * tx,
  };
}
