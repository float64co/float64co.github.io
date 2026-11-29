// Declarations shared by the trace, filter and present shaders.
export const common = /* wgsl */ `
struct Frame {
  camPos: vec3f, frame: u32,
  camR: vec3f, objectCount: u32,
  camU: vec3f, lightCount: u32,
  camF: vec3f, still: u32,
  prevPos: vec3f, width: u32,
  prevR: vec3f, height: u32,
  prevU: vec3f, reset: u32,
  prevF: vec3f, bloom: u32,
  lights: array<vec4u, 12>,
}

struct Object {
  pos: vec3f, bound: f32,
  quat: vec4f,
  prevPos: vec3f, shape: u32,
  prevQuat: vec4f,
  size: vec3f, kind: u32,
  color: vec3f, extra: f32,
}

struct Pixel {
  color: vec3f, history: f32,
  normal: vec3f, depth: f32,
  albedo: vec3f, id: f32,
}

const GLASS = 0u;
const CHROME = 1u;
const BRUSHED = 2u;
const WAX = 3u;
const GLOW = 4u;

fn luma(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
`;
