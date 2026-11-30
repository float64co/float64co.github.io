import RAPIER from '@dimforge/rapier3d-compat';
import { Vector3 } from 'three';
import { GROUP_PLAYER } from './destruction.js';

const EYE = 0.7; // above capsule centre

export class Player {
  constructor(world, camera) {
    this.world = world;
    this.camera = camera;
    this.body = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased());
    this.collider = world.createCollider(
      RAPIER.ColliderDesc.capsule(0.55, 0.3).setCollisionGroups(GROUP_PLAYER), this.body);
    this.controller = world.createCharacterController(0.02);
    this.controller.enableAutostep(0.35, 0.15, true);
    this.controller.enableSnapToGround(0.3);
    this.controller.setApplyImpulsesToDynamicBodies(true);
    this.controller.setCharacterMass(3);
    this.velocity = new Vector3();
    this.previous = new Vector3();
    this.current = new Vector3();
    this.yaw = 0;
    this.pitch = 0;
    this.grounded = false;
    this.keys = new Set();
    this.respawn();
  }

  respawn() {
    const spawn = { x: 3, y: 0.9, z: 15 };
    this.body.setTranslation(spawn, true);
    this.body.setNextKinematicTranslation(spawn);
    this.velocity.set(0, 0, 0);
    this.previous.copy(spawn);
    this.current.copy(spawn);
    this.yaw = 0.15;
    this.pitch = 0.05;
  }

  look(dx, dy) {
    this.yaw -= dx * 0.0022;
    this.pitch = Math.max(-1.55, Math.min(1.55, this.pitch - dy * 0.0022));
  }

  /** Fixed-step movement; call before world.step(). */
  step(dt) {
    const k = this.keys;
    const f = (k.has('KeyW') ? 1 : 0) - (k.has('KeyS') ? 1 : 0);
    const r = (k.has('KeyD') ? 1 : 0) - (k.has('KeyA') ? 1 : 0);
    const speed = k.has('ShiftLeft') ? 8 : 5;
    const wish = new Vector3(r, 0, -f);
    if (wish.lengthSq()) wish.normalize().multiplyScalar(speed);
    wish.applyAxisAngle(new Vector3(0, 1, 0), this.yaw);

    const blend = Math.min(1, (this.grounded ? 14 : 2) * dt);
    this.velocity.x += (wish.x - this.velocity.x) * blend;
    this.velocity.z += (wish.z - this.velocity.z) * blend;
    this.velocity.y -= 18 * dt;
    if (this.grounded && k.has('Space')) this.velocity.y = 6.5;

    this.controller.computeColliderMovement(
      this.collider, this.velocity.clone().multiplyScalar(dt), undefined, GROUP_PLAYER);
    const move = this.controller.computedMovement();
    this.grounded = this.controller.computedGrounded();
    if (this.grounded && this.velocity.y < 0) this.velocity.y = 0;
    if (this.velocity.y > 0 && move.y < this.velocity.y * dt * 0.5) this.velocity.y = 0;

    this.previous.copy(this.current);
    this.current.add(move);
    this.body.setNextKinematicTranslation(this.current);
    if (this.current.y < -15) this.respawn();
  }

  updateCamera(alpha, shake) {
    this.camera.position.lerpVectors(this.previous, this.current, alpha);
    this.camera.position.y += EYE;
    this.camera.rotation.set(
      this.pitch + (Math.random() - 0.5) * shake,
      this.yaw + (Math.random() - 0.5) * shake,
      (Math.random() - 0.5) * shake, 'YXZ');
    this.camera.updateMatrixWorld();
  }

  knockback(point, radius, strength) {
    const dir = this.current.clone().sub(point);
    const d = dir.length();
    if (d > radius) return;
    dir.normalize().multiplyScalar(strength * (1 - d / radius));
    this.velocity.add(dir);
    this.grounded = false;
  }
}
