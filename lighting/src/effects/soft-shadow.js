import {
  Fn, If, Loop, float, vec3, abs, max, cos, sin, sqrt, cross, normalize, clamp,
  cubeTexture, interleavedGradientNoise, screenCoordinate,
} from 'three/tsl';

// Percentage-closer soft shadows for the core's cube shadow map: the further an
// occluder is from the surface it shades, the wider the penumbra.
export const LIGHT_SIZE = 0.6;
export const SHADOW_NEAR = 0.2;
export const SHADOW_FAR = 30;
export const SHADOW_BIAS = -0.002;

const SEARCH = 12;
const SAMPLES = 16;

export const softShadowFilter = Fn(({ depthTexture, bd3D, distance }) => {
  const side = abs(bd3D).x.greaterThan(abs(bd3D).z).select(vec3(0, 1, 0), vec3(1, 0, 0));
  const tangent = normalize(cross(bd3D, side)).toConst();
  const bitangent = cross(bd3D, tangent).toConst();
  const spin = interleavedGradientNoise(screenCoordinate.xy).mul(6.2831853).toConst();

  const direction = (i, count, radius) => {
    const r = sqrt(float(i).add(0.5).div(count)).mul(radius);
    const a = float(i).mul(2.3999632).add(spin);
    return bd3D.add(tangent.mul(cos(a).mul(r))).add(bitangent.mul(sin(a).mul(r)));
  };

  // 1 if nothing lies nearer the light than `fraction` of the way to the surface.
  const open = (dir, fraction) => {
    const a = abs(dir);
    const axial = max(a.x, a.y, a.z).mul(distance).mul(fraction);
    const range = SHADOW_FAR - SHADOW_NEAR;
    const depth = float(SHADOW_FAR / range + SHADOW_BIAS)
      .sub(float(SHADOW_NEAR * SHADOW_FAR / range).div(axial));
    return cubeTexture(depthTexture, dir).compare(depth).r;
  };

  // Blocker search. Comparing at several depths estimates how far along the
  // occluders are without reading raw depth from a comparison texture.
  const blocked = float(0).toVar();
  const weighted = float(0).toVar();
  const searchRadius = clamp(float(LIGHT_SIZE).div(distance), 0.02, 0.3).toConst();
  Loop(SEARCH, ({ i }) => {
    const dir = direction(i, SEARCH, searchRadius).toConst();
    const all = open(dir, 0.95).oneMinus().toConst();
    const nearer = open(dir, 0.75).oneMinus()
      .add(open(dir, 0.5).oneMinus())
      .add(open(dir, 0.25).oneMinus());
    blocked.addAssign(all);
    weighted.addAssign(all.mul(0.85).sub(nearer.mul(0.25)));
  });

  const result = float(1).toVar();
  If(blocked.greaterThan(0.01), () => {
    const fraction = clamp(weighted.div(blocked), 0.15, 0.95);
    const penumbra = fraction.oneMinus().div(fraction).mul(LIGHT_SIZE).div(distance);
    const radius = clamp(penumbra, 0.004, 0.25).toConst();
    const lit = float(0).toVar();
    Loop(SAMPLES, ({ i }) => {
      lit.addAssign(open(direction(i, SAMPLES, radius), 1));
    });
    result.assign(lit.div(SAMPLES));
  });
  return result;
});
