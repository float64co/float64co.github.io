// Lit windows for the buildings at night, worked out in the shader from each
// point's position in the world, so every building gets them at the same size.

// Shared by every building: darker towards the ground (ambient: 1 or 0), and
// how brightly lit windows shine.
export const shading = { ambient: { value: 1 }, windows: { value: 1.6 } };

export const AMBIENT_FRAGMENT = `
  if (abs(vWindowNormal.y) < 0.5) {
    diffuseColor.rgb *= 1.0 - ambientShade * 0.45 * (1.0 - smoothstep(0.0, 7.0, vWindowPoint.y));
  }
`;

export const WINDOW_VERTEX = `
  vec4 windowPoint = vec4(transformed, 1.0);
  #ifdef USE_INSTANCING
    windowPoint = instanceMatrix * windowPoint;
  #endif
  vWindowPoint = (modelMatrix * windowPoint).xyz;
  vWindowNormal = objectNormal; // the buildings are boxes square to the axes
`;

// By day: dark panes in white frames, as on a London terrace.
export const SASH_FRAGMENT = `
  if (abs(vWindowNormal.y) < 0.5 && vWindowPoint.y > 0.6) {
    bool sideways = abs(vWindowNormal.x) > 0.5;
    float along = sideways ? vWindowPoint.z : vWindowPoint.x;
    vec2 grid = vec2(along / 2.6, vWindowPoint.y / 3.2);
    vec2 within = fract(grid);
    float frame = step(0.16, within.x) * step(within.x, 0.84) * step(0.2, within.y) * step(within.y, 0.8);
    float pane = step(0.2, within.x) * step(within.x, 0.8) * step(0.25, within.y) * step(within.y, 0.75);
    float bar = 1.0 - step(abs(within.y - 0.5), 0.015) - step(abs(within.x - 0.5), 0.012);
    vec3 sash = mix(diffuseColor.rgb, vec3(0.82), frame);
    sash = mix(sash, vec3(0.06, 0.09, 0.13), pane * clamp(bar, 0.0, 1.0));
    // Far away, use the average so that they don't shimmer.
    float spread = max(fwidth(grid.x), fwidth(grid.y));
    diffuseColor.rgb = mix(sash, diffuseColor.rgb * 0.8, smoothstep(0.25, 0.8, spread));
  }
`;

export const WINDOW_FRAGMENT = `
  if (windowsLit > 0.5 && abs(vWindowNormal.y) < 0.5) {
    bool sideways = abs(vWindowNormal.x) > 0.5;
    float along = sideways ? vWindowPoint.z : vWindowPoint.x;
    vec2 grid = vec2(along / 2.6, vWindowPoint.y / 3.2);
    vec2 cell = floor(grid);
    vec2 within = fract(grid);
    // Which face this is, so that no two sides of a building match.
    float face = floor((sideways ? vWindowPoint.x : vWindowPoint.z) * 2.0);
    float chance = fract(sin(dot(cell + vec2(face * 0.37, face * 0.11), vec2(12.9898, 78.233))) * 43758.5453);
    float pane = step(0.2, within.x) * step(within.x, 0.8) * step(0.25, within.y) * step(within.y, 0.75);
    float lit = pane * step(0.6, chance);
    // Far away, windows are smaller than pixels: use their average to stop shimmering.
    float spread = max(fwidth(grid.x), fwidth(grid.y));
    lit = mix(lit, 0.12, smoothstep(0.35, 0.9, spread));
    vec3 warm = mix(vec3(1.0, 0.72, 0.35), vec3(0.75, 0.85, 1.0), step(0.92, chance));
    totalEmissiveRadiance += warm * lit * 0.9 * windowGlow;
  }
`;

// Add the windows to a MeshLambertMaterial. Returns a switch for them.
// byLength: for walls at any angle, which say how far along them each vertex is
// in an `along` attribute.
export function addWindows(material, { byLength = false } = {}) {
  const windowsLit = { value: 0 };
  const declare = 'varying vec3 vWindowPoint;\nvarying vec3 vWindowNormal;\n';
  const adapt = (code) => (byLength
    ? code.replaceAll('sideways ? vWindowPoint.z : vWindowPoint.x', 'vAlong') : code);
  material.onBeforeCompile = (shader) => {
    shader.uniforms.windowsLit = windowsLit;
    shader.uniforms.ambientShade = shading.ambient;
    shader.uniforms.windowGlow = shading.windows;
    const extra = byLength ? 'varying float vAlong;\n' : '';
    shader.vertexShader = declare + extra + (byLength ? 'attribute float along;\n' : '') + shader.vertexShader
      .replace('#include <project_vertex>',
        `#include <project_vertex>\n${WINDOW_VERTEX}${byLength ? '  vAlong = along;\n' : ''}`);
    shader.fragmentShader = `uniform float windowsLit;\nuniform float ambientShade;\nuniform float windowGlow;\n${declare}${extra}` + shader.fragmentShader
      .replace('#include <color_fragment>', `#include <color_fragment>\n${adapt(SASH_FRAGMENT)}${AMBIENT_FRAGMENT}`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n${adapt(WINDOW_FRAGMENT)}`);
  };
  // So that three.js does not reuse one kind of shader for the other.
  material.customProgramCacheKey = () => `windows ${byLength}`;
  return (on) => { windowsLit.value = on ? 1 : 0; };
}
