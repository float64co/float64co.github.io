// Draws people on foot: faces, robots, walking legs and arms, and ragdolls for
// those on the ground. One instanced mesh per part, shared by everyone.
import * as THREE from 'three';
import { headGeometry, headMaterial, personOf, variantOf, VARIANTS } from './head.js';
import { isRobot, robotGeometries, robotMaterial } from './robot.js';
import { TORSO, HEAD, LEG, ARM, FOREARM, THIGH, elbowBend, kneeBend } from './people.js';

const FACES = 40; // metres: nearer than this, people get detailed heads

// people: the most there can be at once.
export function createCrowd(scene, people) {
  function instances(geometry, count, mat = new THREE.MeshLambertMaterial()) {
    const mesh = new THREE.InstancedMesh(geometry, mat, count);
    mesh.frustumCulled = false; // instances move; a cached bounding sphere would be wrong
    mesh.count = 0;
    scene.add(mesh);
    return mesh;
  }
  const box = (w, h, d, y = 0) => new THREE.BoxGeometry(w, h, d).translate(0, y, 0);
  const dark = new THREE.MeshLambertMaterial({ color: 0x151515 });
  const matrix = new THREE.Matrix4();
  const position = new THREE.Vector3();
  const rotation = new THREE.Quaternion();
  const swing = new THREE.Quaternion();
  const elbow = new THREE.Quaternion();
  const drop = new THREE.Vector3();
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
  const bare = new THREE.MeshLambertMaterial(); // tinted with each person's skin
  const torsos = instances(box(TORSO.w, TORSO.h, TORSO.d), people);
  // Faces only up close: there can be thousands of people.
  // One mesh for each sort of person, near and far.
  const facing = headMaterial();
  const crowd = (detail) => Array.from({ length: VARIANTS },
    (_, v) => instances(headGeometry({ ...personOf(v), detail }), people, facing));
  const heads = crowd(true);
  const farHeads = crowd(false);
  const placed = { near: new Array(VARIANTS), far: new Array(VARIANTS) }; // this frame
  function putHead(focus, id, x, y, z, q) {
    const v = variantOf(id);
    if (Math.hypot(x - focus.x, z - focus.z) < FACES) put(heads[v], placed.near[v]++, x, y, z, q);
    else put(farHeads[v], placed.far[v]++, x, y, z, q);
  }
  const skinColour = new THREE.Color();
  const skinOf = (id) => skinColour.set(personOf(variantOf(id)).skin);
  // Limbs are modelled hanging from their joint, so they swing about it.
  const thighs = instances(box(LEG.w, THIGH, LEG.w, -THIGH / 2), people * 2, dark);
  const shins = instances(box(LEG.w * 0.9, THIGH, LEG.w * 0.9, -THIGH / 2), people * 2, dark);
  const arms = instances(box(ARM.w, ARM.h, ARM.w, -ARM.h / 2), people * 2);
  const forearms = instances(box(FOREARM.w, FOREARM.h, FOREARM.w, -FOREARM.h / 2), people * 2, bare);
  // The robots among them have parts of their own, in near and far versions.
  const metal = robotMaterial();
  const glow = new THREE.MeshBasicMaterial({ vertexColors: true }); // lit up at night too
  const machine = (detail) => {
    const shapes = robotGeometries({ detail });
    return {
      torsos: instances(shapes.torso, people, metal),
      heads: instances(shapes.head, people, metal),
      eyes: instances(shapes.eyes, people, glow),
      thighs: instances(shapes.thigh, people * 2, metal),
      shins: instances(shapes.shin, people * 2, metal),
      arms: instances(shapes.arm, people * 2, metal),
      forearms: instances(shapes.forearm, people * 2, metal),
    };
  };
  const robots = machine(true);
  const farRobots = machine(false);
  const humans = { torsos, thighs, shins, arms, forearms };
  const kinds = [humans, robots, farRobots];
  // Which set of parts someone at (x, z) is made from.
  const bodyFor = (focus, id, x, z) => {
    if (!isRobot(id)) return humans;
    return Math.hypot(x - focus.x, z - focus.z) < FACES ? robots : farRobots;
  };
  return {
    bodies: { humans, robots, farRobots },
    // focus: the player. standing: [{ id, x, z, hx, hz, shade, walking, stride }].
    // ragdolls: Map of { ped } -> ragdoll.
    draw(focus, standing, ragdolls) {
      placed.near.fill(0);
      placed.far.fill(0);
      for (const kind of kinds) kind.count = 0; // placed so far this frame
      standing.forEach((ped) => {
        const body = bodyFor(focus, ped.id, ped.x, ped.z);
        const robot = body !== humans;
        const n = body.count++;
        rotation.setFromAxisAngle(up, Math.atan2(ped.hx, ped.hz));
        put(body.torsos, n, ped.x, TORSO.y, ped.z, rotation);
        if (robot) for (const mesh of [body.heads, body.eyes]) put(mesh, n, ped.x, HEAD.y, ped.z, rotation);
        else {
          putHead(focus, ped.id, ped.x, HEAD.y, ped.z, rotation);
          skinOf(ped.id);
          colour.setHSL(ped.shade, 0.6, 0.45);
          torsos.setColorAt(n, colour);
          for (const k of [0, 1]) {
            forearms.setColorAt(n * 2 + k, skinColour);
            arms.setColorAt(n * 2 + k, colour);
          }
        }
        const angle = ped.walking ? Math.sin(ped.stride) * 0.5 : 0;
        for (const [k, sign] of [[0, -1], [1, 1]]) {
          // The thigh from the hip, then the shin from wherever the knee is.
          swing.setFromAxisAngle(side, angle * sign).premultiply(rotation);
          const hip = sign * LEG.x;
          put(body.thighs, n * 2 + k, ped.x + ped.hz * hip, LEG.y, ped.z - ped.hx * hip, swing);
          drop.set(0, -THIGH, 0).applyQuaternion(swing);
          swing.multiply(elbow.setFromAxisAngle(side, kneeBend(ped.stride, sign, ped.walking ? 1 : 0)));
          put(body.shins, n * 2 + k, ped.x + ped.hz * hip + drop.x, LEG.y + drop.y,
            ped.z - ped.hx * hip + drop.z, swing);
          // Arms swing opposite to the leg on the same side.
          swing.setFromAxisAngle(side, -angle * sign).premultiply(rotation);
          const shoulder = sign * ARM.x;
          put(body.arms, n * 2 + k, ped.x + ped.hz * shoulder, ARM.y, ped.z - ped.hx * shoulder, swing);
          // `swing` still holds the upper arm's rotation.
          drop.set(0, -ARM.h, 0).applyQuaternion(swing);
          const across = sign * ARM.x;
          swing.multiply(elbow.setFromAxisAngle(side, elbowBend(angle * -sign)));
          put(body.forearms, n * 2 + k, ped.x + ped.hz * across + drop.x, ARM.y + drop.y,
            ped.z - ped.hx * across + drop.z, swing);
        }
      });

      for (const [entry, doll] of ragdolls) {
        const lies = doll.torso.translation();
        const body = bodyFor(focus, entry.ped.id, lies.x, lies.z);
        const robot = body !== humans;
        const n = body.count++;
        const copy = (mesh, index, from) => {
          const p = from.translation();
          put(mesh, index, p.x, p.y, p.z, swing.copy(from.rotation()));
        };
        copy(body.torsos, n, doll.torso);
        const at = doll.head.translation();
        swing.copy(doll.head.rotation());
        if (robot) for (const mesh of [body.heads, body.eyes]) put(mesh, n, at.x, at.y, at.z, swing);
        else {
          putHead(focus, entry.ped.id, at.x, at.y, at.z, swing);
          skinOf(entry.ped.id);
          colour.setHSL(entry.ped.shade, 0.6, 0.45);
          torsos.setColorAt(n, colour);
          for (const k of [0, 1]) {
            forearms.setColorAt(n * 2 + k, skinColour);
            arms.setColorAt(n * 2 + k, colour);
          }
        }
        for (const k of [0, 1]) {
          copy(body.thighs, n * 2 + k, doll.legs[k]);
          copy(body.shins, n * 2 + k, doll.shins[k]);
          copy(body.arms, n * 2 + k, doll.arms[k]);
          copy(body.forearms, n * 2 + k, doll.forearms[k]);
        }
      }
      for (const body of kinds) {
        const { count } = body;
        finish(body.torsos, count);
        finish(body.thighs, count * 2);
        finish(body.shins, count * 2);
        finish(body.arms, count * 2);
        finish(body.forearms, count * 2);
        if (body === humans) continue;
        finish(body.heads, count);
        finish(body.eyes, count);
      }
      heads.forEach((mesh, v) => finish(mesh, placed.near[v]));
      farHeads.forEach((mesh, v) => finish(mesh, placed.far[v]));
    },
  };
}
