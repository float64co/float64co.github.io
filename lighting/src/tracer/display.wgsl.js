import { common } from './common.wgsl.js';

// Edge-aware "à-trous" blur. Run with growing step sizes.
export const filterShader = common + /* wgsl */ `
@group(0) @binding(0) var<uniform> U: Frame;
@group(0) @binding(1) var<storage, read> objects: array<Object>;
@group(0) @binding(2) var<storage, read> pixels: array<Pixel>;
@group(0) @binding(3) var<storage, read> source: array<vec4f>;
@group(0) @binding(4) var<storage, read_write> destination: array<vec4f>;
@group(0) @binding(5) var<uniform> level: vec4u; // x: step, y: iteration

// How many iterations each surface gets. Sharp materials must stay sharp.
fn iterations(id: i32) -> u32 {
  if (id < 0) { return 0u; }
  let kind = objects[id].kind;
  if (kind == WAX) { return 4u; }
  if (kind == BRUSHED) { return 2u; }
  if (kind == GLASS) { return 1u; }
  return 0u;
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= U.width || gid.y >= U.height) { return; }
  let index = gid.y * U.width + gid.x;
  let centre = pixels[index];
  let value = source[index];
  let id = i32(centre.id);
  if (level.y >= iterations(id)) {
    destination[index] = value;
    return;
  }

  let centreLuma = luma(value.rgb);
  // Tolerate less difference as samples accumulate, so a still image sharpens.
  let tolerance = (centreLuma + 0.15) * 6.0 / sqrt(max(value.w, 1.0));
  var sum = value.rgb;
  var total = 1.0;
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      if (x == 0 && y == 0) { continue; }
      let q = vec2i(gid.xy) + vec2i(x, y) * i32(level.x);
      if (q.x < 0 || q.y < 0 || q.x >= i32(U.width) || q.y >= i32(U.height)) { continue; }
      let j = u32(q.y) * U.width + u32(q.x);
      let other = pixels[j];
      if (i32(other.id) != id) { continue; }
      let c = source[j].rgb;
      var w = select(0.25, 0.5, x == 0 || y == 0);
      w *= pow(max(dot(centre.normal, other.normal), 0.0), 32.0);
      w *= exp(-abs(centre.depth - other.depth) / (0.03 * f32(level.x) + 0.02));
      w *= exp(-abs(luma(c) - centreLuma) / tolerance);
      sum += c * w;
      total += w;
    }
  }
  destination[index] = vec4f(sum / total, value.w);
}
`;

// A full-screen triangle and access to the denoised HDR image.
const screen = /* wgsl */ `
@group(0) @binding(0) var<uniform> U: Frame;
@group(0) @binding(1) var<storage, read> pixels: array<Pixel>;
@group(0) @binding(2) var<storage, read> filtered: array<vec4f>;

struct VertexOut { @builtin(position) position: vec4f, @location(0) uv: vec2f }

@vertex
fn vertexMain(@builtin(vertex_index) i: u32) -> VertexOut {
  let uv = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return VertexOut(vec4f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 0.0, 1.0), uv);
}

fn fetch(q: vec2i) -> vec3f {
  let size = vec2i(i32(U.width), i32(U.height));
  let c = clamp(q, vec2i(0), size - vec2i(1));
  let i = u32(c.y) * U.width + u32(c.x);
  return filtered[i].rgb * pixels[i].albedo;
}
`;

// Bloom as a blur pyramid: keep the bright parts at half size, shrink them
// repeatedly, then add each level back into the one above.
export const bloomShader = common + screen + /* wgsl */ `
@group(0) @binding(3) var source: texture_2d<f32>;
@group(0) @binding(4) var smoothing: sampler;

@fragment
fn bright(v: VertexOut) -> @location(0) vec4f {
  let base = vec2i(v.uv * vec2f(f32(U.width), f32(U.height)) - 0.5);
  let c = 0.25 * (fetch(base) + fetch(base + vec2i(1, 0)) + fetch(base + vec2i(0, 1)) + fetch(base + vec2i(1, 1)));
  // The ceiling stops a few very hot pixels from flaring.
  return vec4f(min(c, vec3f(8.0)) * smoothstep(0.9, 1.5, luma(c)), 1.0);
}

fn tap(uv: vec2f) -> vec3f {
  return textureSampleLevel(source, smoothing, uv, 0.0).rgb;
}

fn around(uv: vec2f, reach: f32) -> vec3f {
  let d = reach / vec2f(textureDimensions(source));
  return 0.25 * (tap(uv + vec2f(-d.x, -d.y)) + tap(uv + vec2f(d.x, -d.y)) +
                 tap(uv + vec2f(-d.x, d.y)) + tap(uv + vec2f(d.x, d.y)));
}

@fragment
fn down(v: VertexOut) -> @location(0) vec4f {
  return vec4f(around(v.uv, 1.0), 1.0);
}

@fragment
fn up(v: VertexOut) -> @location(0) vec4f {
  return vec4f(around(v.uv, 0.75), 1.0);
}
`;

// Upscale to the canvas, add bloom and tone map.
export const presentShader = common + screen + /* wgsl */ `
@group(0) @binding(3) var glow: texture_2d<f32>;
@group(0) @binding(4) var glowSampler: sampler;

const BLOOM_STRENGTH = 0.15;

// ACES filmic approximation (Narkowicz).
fn aces(x: vec3f) -> vec3f {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), vec3f(0.0), vec3f(1.0));
}

@fragment
fn fragmentMain(v: VertexOut) -> @location(0) vec4f {
  let at = v.uv * vec2f(f32(U.width), f32(U.height)) - 0.5;
  let base = vec2i(floor(at));
  let f = fract(at);
  // Tone map before blending, so bright edges stay anti-aliased.
  // Bloom is added in linear light, before tone mapping.
  let halo = textureSampleLevel(glow, glowSampler, v.uv, 0.0).rgb * (BLOOM_STRENGTH * f32(U.bloom));
  let top = mix(aces(fetch(base) + halo), aces(fetch(base + vec2i(1, 0)) + halo), f.x);
  let bottom = mix(aces(fetch(base + vec2i(0, 1)) + halo), aces(fetch(base + vec2i(1, 1)) + halo), f.x);
  let shaded = mix(top, bottom, f.y);
  return vec4f(pow(shaded, vec3f(1.0 / 2.2)), 1.0);
}
`;
