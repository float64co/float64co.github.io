import * as THREE from 'three/webgpu';
import {
  Fn, Loop, float, vec3, uniform, uniformArray, length, dot, max, exp, smoothstep,
  positionWorld, normalWorld, materialColor,
} from 'three/tsl';

const MAX_SPHERES = 24;

// Not light transport: each glass object is treated as a ball lens that paints a
// bright spot and ring onto whatever sits behind it, as seen from the core.
export function createCaustics() {
  const spheres = uniformArray(Array.from({ length: MAX_SPHERES }, () => new THREE.Vector4()), 'vec4');
  const tints = uniformArray(Array.from({ length: MAX_SPHERES }, () => new THREE.Vector3()), 'vec3');
  const count = uniform(0, 'int');
  const source = uniform(new THREE.Vector3());

  const pattern = Fn(() => {
    const toPoint = positionWorld.sub(source);
    const distance = length(toPoint);
    const ray = toPoint.div(distance);
    const sum = vec3(0).toVar();
    Loop(count, ({ i }) => {
      const sphere = spheres.element(i);
      const radius = sphere.w;
      const relative = sphere.xyz.sub(source);
      const along = dot(relative, ray);
      const offset = length(relative.sub(ray.mul(along))).div(radius);
      const behind = distance.sub(along);
      const focal = radius.mul(3);
      const spot = max(offset.mul(1.8).oneMinus(), 0).pow(2).mul(2);
      const ring = exp(offset.sub(0.75).mul(9).pow(2).negate()).mul(0.5);
      const depth = exp(behind.sub(focal).div(focal).pow(2).negate());
      // Only beyond the lens itself, and only on the far side from the core.
      const valid = smoothstep(radius, radius.mul(1.4), behind).mul(along.greaterThan(0).select(float(1), float(0)));
      sum.addAssign(tints.element(i).mul(spot.add(ring).mul(depth).mul(valid)));
    });
    const facing = max(dot(normalWorld, ray.negate()), 0);
    return sum.mul(facing).mul(float(40).div(distance.mul(distance).add(1)));
  });

  const position = new THREE.Vector3();
  return {
    // Added to a receiving material's emissive.
    node: () => pattern().mul(materialColor.rgb),

    // `glass` lists { mesh, radius, color }.
    update(corePosition, glass) {
      source.value.copy(corePosition);
      count.value = Math.min(glass.length, MAX_SPHERES);
      for (let i = 0; i < count.value; i++) {
        const { mesh, radius, color } = glass[i];
        position.copy(mesh.position);
        spheres.array[i].set(position.x, position.y, position.z, radius);
        // The core's warm colour filtered through the glass.
        tints.array[i].set(color.r, color.g * 0.43, color.b * 0.13);
      }
    },
  };
}
