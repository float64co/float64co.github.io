import * as THREE from 'three/webgpu';
import {
  Fn, If, Loop, float, int, vec2, vec3, vec4, uv, uniform, texture, length, min, max, luminance,
  getViewPosition, getScreenPosition, interleavedGradientNoise, screenCoordinate, convertToTexture,
} from 'three/tsl';
import { godrays } from 'three/addons/tsl/display/GodraysNode.js';
import { gaussianBlur } from 'three/addons/tsl/display/GaussianBlurNode.js';
import { dof } from 'three/addons/tsl/display/DepthOfFieldNode.js';
import { motionBlur } from 'three/addons/tsl/display/MotionBlur.js';
import { lensflare } from 'three/addons/tsl/display/LensflareNode.js';

// Beams through a dust haze, shadowed by whatever orbits the core.
export function lightShafts(own, depth, camera, light) {
  const rays = own(godrays(depth, camera, light));
  rays.raymarchSteps.value = 48;
  rays.density.value = 2.5;
  rays.maxDensity.value = 0.6;
  rays.distanceAttenuation.value = 2;
  const soft = own(gaussianBlur(rays.getTextureNode(), 1, 3));
  return soft.r.mul(uniform(light.color)).mul(0.6);
}

// Short screen-space rays toward the core catch the fine shadows where things
// nearly touch, which the shadow map is too coarse for. Returns a multiplier.
export function contactShadows(depth, camera, light) {
  const lightView = new THREE.Vector3();
  const source = uniform(new THREE.Vector3())
    .onFrameUpdate(() => lightView.copy(light.position).applyMatrix4(camera.matrixWorldInverse));
  const projection = uniform(camera.projectionMatrix);
  const inverse = uniform(camera.projectionMatrixInverse);
  const STEPS = 16;

  return Fn(() => {
    const d = depth.sample(uv()).r.toConst();
    const point = getViewPosition(uv(), d, inverse).toConst();
    const toLight = source.sub(point);
    const distance = length(toLight);
    const direction = toLight.div(distance).toConst();
    const reach = min(float(0.7), distance.mul(0.5)).toConst();
    const jitter = interleavedGradientNoise(screenCoordinate).toConst();
    const shade = float(1).toVar();

    // Skip the sky and the glass cube around the light.
    If(d.lessThan(1).and(distance.greaterThan(2)), () => {
      Loop(STEPS, ({ i }) => {
        const t = float(i).add(jitter).add(0.5).div(STEPS).mul(reach);
        const along = point.add(direction.mul(t)).toConst();
        const at = getScreenPosition(along, projection).toConst();
        If(at.x.greaterThan(0).and(at.x.lessThan(1)).and(at.y.greaterThan(0)).and(at.y.lessThan(1)), () => {
          const surface = getViewPosition(at, depth.sample(at).r, inverse);
          // View-space z is negative, so a nearer surface has a larger z.
          const gap = surface.z.sub(along.z);
          If(gap.greaterThan(0.03).and(gap.lessThan(0.35)), () => { shade.assign(0.45); });
        });
      });
    });
    return shade;
  })();
}

export function applyMotionBlur(color, motion) {
  // Velocity is in clip space; texture coordinates are half that with y flipped.
  return motionBlur(convertToTexture(color), motion.rg.mul(vec2(0.5, -0.5)).mul(0.8), int(12));
}

// Focus follows `target()`, the held object or else the cube.
export function depthOfField(own, color, viewZ, camera, target) {
  const view = new THREE.Vector3();
  let focus = null;
  const distance = uniform(1).onFrameUpdate(() => {
    const wanted = -view.copy(target().position).applyMatrix4(camera.matrixWorldInverse).z;
    focus = focus === null ? wanted : focus + (wanted - focus) * 0.12;
    return focus;
  });
  return own(dof(color, viewZ, distance, float(6), float(2.5)));
}

export function lensFlare(own, color) {
  const ghosts = own(lensflare(color, {
    threshold: float(1.2),
    ghostTint: vec3(0.5, 0.7, 1),
    ghostSamples: float(5),
    ghostSpacing: float(0.28),
    ghostAttenuationFactor: float(20),
  }));
  return own(gaussianBlur(ghosts.getTextureNode(), 1, 6)).rgb.mul(0.6);
}

// Eye adaptation. The average brightness of the frame is blended into a 1×1
// target a little at a time, and the image is scaled against it.
export function autoExposure(renderer, sceneTexture) {
  const target = new THREE.RenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
  const blend = uniform(1); // the first frame replaces whatever is there
  const material = new THREE.NodeMaterial();
  const GRID = 12;
  material.fragmentNode = Fn(() => {
    const sum = float(0).toVar();
    Loop(GRID * GRID, ({ i }) => {
      const x = float(i.mod(GRID)).add(0.5).div(GRID);
      const y = float(i.div(GRID)).add(0.5).div(GRID);
      sum.addAssign(min(luminance(texture(sceneTexture, vec2(x, y)).rgb), 4));
    });
    return vec4(vec3(sum.div(GRID * GRID)), blend);
  })();
  material.transparent = true;
  material.depthTest = false;
  material.depthWrite = false;
  const quad = new THREE.QuadMesh(material);

  const adapted = texture(target.texture, vec2(0.5)).r;
  return {
    scale: float(0.1).div(max(adapted, 0.001)).clamp(0.5, 2.2),

    // Call after the scene has been drawn; the result applies next frame.
    measure() {
      const clear = renderer.autoClear;
      renderer.autoClear = false;
      renderer.setRenderTarget(target);
      quad.render(renderer);
      renderer.setRenderTarget(null);
      renderer.autoClear = clear;
      blend.value = 0.04;
    },

    dispose() {
      target.dispose();
      material.dispose();
    },
  };
}
