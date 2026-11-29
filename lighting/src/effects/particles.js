import * as THREE from 'three/webgpu';
import {
  Fn, If, Loop, float, vec3, vec4, uniform, uniformArray, instancedArray, instanceIndex, hash,
  length, sin, cos, sqrt, max, smoothstep, uv, screenUV, texture, positionView,
  cameraNear, cameraFar, perspectiveDepthToViewZ,
} from 'three/tsl';
import { GM, MAX_BODIES } from '../world.js';

const COUNT = 60000;

// Dust that orbits the cube and is stirred by passing objects, simulated
// entirely in compute shaders.
export function createParticles(renderer) {
  const positions = instancedArray(COUNT, 'vec3');
  const velocities = instancedArray(COUNT, 'vec3');
  const centre = uniform(new THREE.Vector3());
  const delta = uniform(0);
  const round = uniform(0);
  const bodies = uniformArray(Array.from({ length: MAX_BODIES }, () => new THREE.Vector4()), 'vec4');
  const bodyCount = uniform(0, 'int');

  // Puts one particle on a circular orbit in a thick disc.
  const spawn = (position, velocity, seed) => {
    const radius = hash(seed).mul(6.5).add(2.8);
    const angle = hash(seed.add(1)).mul(6.2831853);
    const height = hash(seed.add(2)).sub(0.5).mul(hash(seed.add(3))).mul(radius).mul(0.6);
    position.assign(centre.add(vec3(cos(angle).mul(radius), height, sin(angle).mul(radius))));
    velocity.assign(vec3(sin(angle).negate(), 0, cos(angle)).mul(sqrt(float(GM).div(radius))));
  };

  const initialise = Fn(() => {
    spawn(positions.element(instanceIndex), velocities.element(instanceIndex), instanceIndex.mul(4));
  })().compute(COUNT);

  const advance = Fn(() => {
    const position = positions.element(instanceIndex);
    const velocity = velocities.element(instanceIndex);
    const toCentre = centre.sub(position);
    const distance = length(toCentre).toVar();
    const gravity = float(GM).div(max(distance, 1.8).pow(2));
    velocity.addAssign(toCentre.div(distance).mul(gravity).mul(delta));

    Loop(bodyCount, ({ i }) => {
      const body = bodies.element(i);
      const away = position.sub(body.xyz);
      const gap = length(away).toVar();
      const reach = body.w.add(0.3);
      If(gap.lessThan(reach).and(gap.greaterThan(0.001)), () => {
        velocity.addAssign(away.div(gap).mul(reach.sub(gap)).mul(40).mul(delta));
      });
    });

    position.addAssign(velocity.mul(delta));

    // Replace anything swallowed by the cube or flung away.
    If(distance.lessThan(1.8).or(distance.greaterThan(14)), () => {
      spawn(position, velocity, instanceIndex.mul(4).add(round.mul(7919)));
    });
  })().compute(COUNT);

  let started = false, rounds = 0;

  return {
    // `meshes` and `specs` are index-aligned, cube first.
    step(seconds, meshes, specs) {
      centre.value.copy(meshes[0].position);
      if (!started) {
        renderer.compute(initialise);
        started = true;
      }
      if (seconds <= 0) return;
      const count = Math.min(meshes.length - 1, MAX_BODIES);
      for (let i = 0; i < count; i++) {
        const p = meshes[i + 1].position;
        bodies.array[i].set(p.x, p.y, p.z, specs[i + 1].r);
      }
      bodyCount.value = count;
      delta.value = Math.min(seconds, 1 / 30);
      round.value = ++rounds % 1000;
      renderer.compute(advance);
    },

    // A separate scene drawn over the main one. It hides particles behind
    // surfaces by comparing against the main pass's depth.
    createLayer(sceneDepth) {
      const at = positions.toAttribute();
      const material = new THREE.SpriteNodeMaterial({
        transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending,
      });
      material.positionNode = at;
      material.scaleNode = float(0.035);

      // Lit by the core, with a faint cool fill so distant dust still reads.
      const offset = at.sub(centre);
      const falloff = float(7).div(offset.dot(offset).add(1));
      material.colorNode = vec3(1, 0.5, 0.18).mul(falloff).add(vec3(0.03, 0.045, 0.09));

      const surface = perspectiveDepthToViewZ(texture(sceneDepth, screenUV).r, cameraNear, cameraFar);
      const visible = smoothstep(0, 0.25, positionView.z.sub(surface));
      material.opacityNode = smoothstep(0.1, 0.5, length(uv().sub(0.5))).oneMinus().mul(visible).mul(0.7);

      const sprite = new THREE.Sprite(material);
      sprite.count = COUNT;
      sprite.frustumCulled = false;
      const scene = new THREE.Scene();
      scene.add(sprite);
      return { scene, dispose: () => material.dispose() };
    },
  };
}
