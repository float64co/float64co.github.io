import { common } from './common.wgsl.js';

// Path tracing plus temporal reprojection, one sample per pixel per frame.
export const traceShader = common + /* wgsl */ `
@group(0) @binding(0) var<uniform> U: Frame;
@group(0) @binding(1) var<storage, read> objects: array<Object>;
@group(0) @binding(2) var<storage, read> previous: array<Pixel>;
@group(0) @binding(3) var<storage, read_write> current: array<Pixel>;
@group(0) @binding(4) var<storage, read_write> filterInput: array<vec4f>;

const PI = 3.14159265;
const FAR = 1e5;
const EPS = 1e-3;
const OFFSET = 3e-3;
const BOUNCES = 7;

const SPHERE = 0u;
const BOX = 1u;
const TORUS = 2u;
const OCTAHEDRON = 3u;

const SUN_DIR = vec3f(-0.5657, 0.7071, 0.4243);
const SUN_LIGHT = vec3f(0.22, 0.35, 0.8);

struct Hit { t: f32, n: vec3f, id: i32 }
struct Local { t: f32, n: vec3f }

// ---------- random ----------
var<private> seed: u32;

fn rand() -> f32 {
  seed = seed * 747796405u + 2891336453u;
  let w = ((seed >> ((seed >> 28u) + 4u)) ^ seed) * 277803737u;
  return f32((w >> 22u) ^ w) * (1.0 / 4294967296.0);
}

fn randomUnit() -> vec3f {
  let z = 1.0 - 2.0 * rand();
  let a = 2.0 * PI * rand();
  let r = sqrt(max(0.0, 1.0 - z * z));
  return vec3f(r * cos(a), r * sin(a), z);
}

fn coneSample(axis: vec3f, cosMax: f32) -> vec3f {
  let z = 1.0 - rand() * (1.0 - cosMax);
  let a = 2.0 * PI * rand();
  let r = sqrt(max(0.0, 1.0 - z * z));
  let helper = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(axis.x) > 0.9);
  let t = normalize(cross(axis, helper));
  let b = cross(axis, t);
  return normalize(t * (r * cos(a)) + b * (r * sin(a)) + axis * z);
}

// ---------- geometry ----------
fn rotate(q: vec4f, v: vec3f) -> vec3f {
  return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v);
}

fn unrotate(q: vec4f, v: vec3f) -> vec3f {
  return rotate(vec4f(-q.xyz, q.w), v);
}

fn miss() -> Local { return Local(FAR, vec3f(0.0, 1.0, 0.0)); }

fn consider(best: ptr<function, Local>, t: f32, n: vec3f) {
  if (t > EPS && t < (*best).t) { *best = Local(t, n); }
}

fn hitSphere(ro: vec3f, rd: vec3f, r: f32) -> Local {
  var best = miss();
  let b = dot(ro, rd);
  let h = b * b - dot(ro, ro) + r * r;
  if (h < 0.0) { return best; }
  let s = sqrt(h);
  consider(&best, -b - s, (ro + rd * (-b - s)) / r);
  consider(&best, -b + s, (ro + rd * (-b + s)) / r);
  return best;
}

// Convex solids as intersections of symmetric slabs.
struct Slabs { near: f32, far: f32, nNear: vec3f, nFar: vec3f }

fn clip(s: ptr<function, Slabs>, ro: vec3f, rd: vec3f, n: vec3f, d: f32) {
  var denom = dot(n, rd);
  if (abs(denom) < 1e-6) { denom = 1e-6; }
  let dist = dot(n, ro);
  let side = sign(denom);
  let t0 = (-side * d - dist) / denom;
  let t1 = (side * d - dist) / denom;
  if (t0 > (*s).near) { (*s).near = t0; (*s).nNear = -side * n; }
  if (t1 < (*s).far) { (*s).far = t1; (*s).nFar = side * n; }
}

fn resolveSlabs(s: Slabs) -> Local {
  var best = miss();
  if (s.near > s.far) { return best; }
  consider(&best, s.near, s.nNear);
  consider(&best, s.far, s.nFar);
  return best;
}

fn hitBox(ro: vec3f, rd: vec3f, half: f32, corner: f32) -> Local {
  var s = Slabs(-FAR, FAR, vec3f(0.0), vec3f(0.0));
  clip(&s, ro, rd, vec3f(1.0, 0.0, 0.0), half);
  clip(&s, ro, rd, vec3f(0.0, 1.0, 0.0), half);
  clip(&s, ro, rd, vec3f(0.0, 0.0, 1.0), half);
  var result = resolveSlabs(s);
  if (result.t < FAR) {
    // Bend the normals near edges so the box reads as rounded.
    let p = ro + rd * result.t;
    let inner = vec3f(half - corner);
    let bent = p - clamp(p, -inner, inner);
    if (dot(bent, bent) > 1e-8) { result.n = normalize(bent); }
  }
  return result;
}

fn hitOctahedron(ro: vec3f, rd: vec3f, d: f32) -> Local {
  var s = Slabs(-FAR, FAR, vec3f(0.0), vec3f(0.0));
  let k = 0.57735027;
  clip(&s, ro, rd, vec3f(k, k, k), d);
  clip(&s, ro, rd, vec3f(-k, k, k), d);
  clip(&s, ro, rd, vec3f(k, -k, k), d);
  clip(&s, ro, rd, vec3f(k, k, -k), d);
  return resolveSlabs(s);
}

fn hitIcosahedron(ro: vec3f, rd: vec3f, d: f32) -> Local {
  var s = Slabs(-FAR, FAR, vec3f(0.0), vec3f(0.0));
  let k = 0.57735027; // 1 / sqrt(3)
  let a = 0.93417236; // phi / sqrt(3)
  let b = 0.35682209; // 1 / (phi * sqrt(3))
  clip(&s, ro, rd, vec3f(0.0, a, b), d);
  clip(&s, ro, rd, vec3f(0.0, a, -b), d);
  clip(&s, ro, rd, vec3f(b, 0.0, a), d);
  clip(&s, ro, rd, vec3f(-b, 0.0, a), d);
  clip(&s, ro, rd, vec3f(a, b, 0.0), d);
  clip(&s, ro, rd, vec3f(a, -b, 0.0), d);
  clip(&s, ro, rd, vec3f(k, k, k), d);
  clip(&s, ro, rd, vec3f(-k, k, k), d);
  clip(&s, ro, rd, vec3f(k, -k, k), d);
  clip(&s, ro, rd, vec3f(k, k, -k), d);
  return resolveSlabs(s);
}

fn torusDistance(p: vec3f, major: f32, tube: f32) -> f32 {
  return length(vec2f(length(p.xy) - major, p.z)) - tube;
}

// Sphere traced: solving the quartic in 32-bit floats is unreliable.
fn hitTorus(ro: vec3f, rd: vec3f, major: f32, tube: f32) -> Local {
  let outer = major + tube;
  let b = dot(ro, rd);
  let h = b * b - dot(ro, ro) + outer * outer;
  if (h < 0.0) { return miss(); }
  let end = -b + sqrt(h);
  var t = max(-b - sqrt(h), EPS);
  let side = select(-1.0, 1.0, torusDistance(ro + rd * t, major, tube) >= 0.0);
  for (var i = 0; i < 64; i++) {
    if (t > end) { break; }
    let p = ro + rd * t;
    let d = side * torusDistance(p, major, tube);
    if (d < 5e-4) {
      let ring = vec3f(normalize(p.xy) * major, 0.0);
      return Local(t, normalize(p - ring));
    }
    t += d;
  }
  return miss();
}

fn hitObject(o: Object, ro: vec3f, rd: vec3f) -> Local {
  switch (o.shape) {
    case 0u: { return hitSphere(ro, rd, o.size.x); }
    case 1u: { return hitBox(ro, rd, o.size.x, o.size.y); }
    case 2u: { return hitTorus(ro, rd, o.size.x, o.size.y); }
    case 3u: { return hitOctahedron(ro, rd, o.size.x); }
    default: { return hitIcosahedron(ro, rd, o.size.x); }
  }
}

fn intersect(ro: vec3f, rd: vec3f) -> Hit {
  var best = Hit(FAR, vec3f(0.0), -1);
  for (var i = 0u; i < U.objectCount; i++) {
    // Cheap bounding-sphere rejection before copying the whole object.
    let oc = ro - objects[i].pos;
    let radius = objects[i].bound;
    let b = dot(oc, rd);
    let c = dot(oc, oc) - radius * radius;
    if (c > 0.0 && b > 0.0) { continue; }
    let h = b * b - c;
    if (h < 0.0 || -b - sqrt(h) > best.t) { continue; }

    let o = objects[i];
    let local = hitObject(o, unrotate(o.quat, oc), unrotate(o.quat, rd));
    if (local.t < best.t) { best = Hit(local.t, rotate(o.quat, local.n), i32(i)); }
  }
  return best;
}

// ---------- lighting ----------
fn hash3(p: vec3f) -> f32 {
  return fract(sin(dot(p, vec3f(127.1, 311.7, 74.7))) * 43758.5453);
}

fn noise(p: vec3f) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let w = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(hash3(i), hash3(i + vec3f(1.0, 0.0, 0.0)), w.x),
        mix(hash3(i + vec3f(0.0, 1.0, 0.0)), hash3(i + vec3f(1.0, 1.0, 0.0)), w.x), w.y),
    mix(mix(hash3(i + vec3f(0.0, 0.0, 1.0)), hash3(i + vec3f(1.0, 0.0, 1.0)), w.x),
        mix(hash3(i + vec3f(0.0, 1.0, 1.0)), hash3(i + vec3f(1.0, 1.0, 1.0)), w.x), w.y), w.z);
}

// The camera sees a dim nebula; reflections also see soft studio panels, which
// stand in for the room environment the raster mode uses.
fn sky(dir: vec3f, direct: bool) -> vec3f {
  let cloud = smoothstep(0.35, 0.9, 0.65 * noise(dir * 2.5) + 0.35 * noise(dir * 6.0));
  let tint = mix(vec3f(0.012, 0.02, 0.05), vec3f(0.05, 0.018, 0.04), noise(dir * 1.3 + vec3f(7.0)));
  var c = vec3f(0.0015, 0.002, 0.004) + tint * cloud;
  c += vec3f(1.1) * smoothstep(0.965, 0.995, noise(dir * 260.0));
  if (!direct) {
    c += vec3f(0.9, 0.95, 1.1) * smoothstep(0.86, 0.97, dot(dir, vec3f(0.0, 1.0, 0.0)));
    c += vec3f(0.35, 0.25, 0.2) * smoothstep(0.88, 0.98, dot(dir, vec3f(0.8944, 0.0, -0.4472)));
    c += vec3f(0.15, 0.22, 0.4) * smoothstep(0.9, 0.98, dot(dir, vec3f(-0.7071, -0.3, 0.6403)));
  }
  return c;
}

// Light surviving a straight shadow ray. Glass tints it without bending it,
// which keeps noise low but means there are no caustics.
fn visibility(origin: vec3f, dir: vec3f, light: i32) -> vec3f {
  var ro = origin;
  var through = vec3f(1.0);
  for (var i = 0; i < 6; i++) {
    let hit = intersect(ro, dir);
    if (hit.id < 0) { return select(vec3f(0.0), through, light < 0); }
    if (hit.id == light) { return through; }
    let o = objects[hit.id];
    if (o.kind != GLASS) { return vec3f(0.0); }
    through *= sqrt(max(o.color, vec3f(0.05))) * 0.96;
    ro += dir * (hit.t + OFFSET);
  }
  return vec3f(0.0);
}

// Irradiance / pi at a diffuse point: the sun plus one randomly chosen emitter.
fn directLight(p: vec3f, n: vec3f) -> vec3f {
  var sum = vec3f(0.0);
  let sunDir = coneSample(SUN_DIR, 0.9995);
  let sunCos = dot(n, sunDir);
  if (sunCos > 0.0) { sum += SUN_LIGHT / PI * sunCos * visibility(p, sunDir, -1); }

  // Half the samples go to the core (light 0), which carries most of the light.
  var pick = 0u;
  var chance = 1.0;
  if (U.lightCount > 1u) {
    chance = 0.5;
    if (rand() < 0.5) {
      pick = 1u + min(u32(rand() * f32(U.lightCount - 1u)), U.lightCount - 2u);
      chance = 0.5 / f32(U.lightCount - 1u);
    }
  }
  let index = U.lights[pick / 4u][pick % 4u];
  let emitter = objects[index];
  let toward = emitter.pos - p;
  let dist = length(toward);
  if (dist <= emitter.bound * 1.01) { return sum; }
  // Sample the cone around the bounding sphere; this suits any shape.
  let sine = emitter.bound / dist;
  let cosMax = sqrt(max(0.0, 1.0 - sine * sine));
  let dir = coneSample(toward / dist, cosMax);
  let cosine = dot(n, dir);
  if (cosine <= 0.0) { return sum; }
  let solidAngle = 2.0 * PI * (1.0 - cosMax);
  let seen = visibility(p, dir, i32(index));
  return sum + emitter.color * seen * (cosine * solidAngle / (PI * chance));
}

fn fresnel(cosine: f32, f0: vec3f) -> vec3f {
  return f0 + (vec3f(1.0) - f0) * pow(clamp(1.0 - cosine, 0.0, 1.0), 5.0);
}

struct Path { radiance: vec3f, normal: vec3f, depth: f32, albedo: vec3f, id: i32, point: vec3f }

fn trace(origin: vec3f, direction: vec3f) -> Path {
  var ro = origin;
  var rd = direction;
  var through = vec3f(1.0);
  var bounced = false; // true after a diffuse bounce
  var out = Path(vec3f(0.0), vec3f(0.0), FAR, vec3f(1.0), -1, origin + direction * 500.0);

  for (var bounce = 0; bounce < BOUNCES; bounce++) {
    let hit = intersect(ro, rd);
    if (hit.id < 0) {
      out.radiance += through * sky(rd, bounce == 0);
      break;
    }
    let o = objects[hit.id];
    let p = ro + rd * hit.t;
    let entering = dot(rd, hit.n) < 0.0;
    let n = select(-hit.n, hit.n, entering);

    if (bounce == 0) {
      out.normal = n;
      out.depth = hit.t;
      out.id = hit.id;
      out.point = p;
      if (o.kind == WAX) { out.albedo = max(o.color, vec3f(0.05)); }
    }

    // Beer-Lambert absorption over the distance just travelled inside glass.
    if (o.kind == GLASS && !entering && o.extra > 0.0) {
      through *= pow(max(o.color, vec3f(0.05)), vec3f(hit.t / o.extra));
    }

    if (o.kind == GLOW) {
      // After a diffuse bounce, emitters were already counted by directLight.
      // extra dims the core as seen, without dimming the light it casts.
      if (!bounced) { out.radiance += through * o.color * o.extra; }
      break;
    }

    if (o.kind == GLASS) {
      let eta = select(1.5, 1.0 / 1.5, entering);
      let cosine = min(dot(-rd, n), 1.0);
      let refracted = refract(rd, n, eta);
      let internal = dot(refracted, refracted) < 0.5;
      // Schlick must use the angle on the less dense side.
      let outside = select(abs(dot(refracted, n)), cosine, entering);
      if (internal || rand() < fresnel(outside, vec3f(0.04)).x) {
        rd = reflect(rd, n);
        ro = p + n * OFFSET;
      } else {
        rd = normalize(refracted);
        ro = p - n * OFFSET;
      }
    } else if (o.kind == CHROME || o.kind == BRUSHED) {
      let roughness = select(0.02, 0.28, o.kind == BRUSHED);
      let tint = select(vec3f(0.9), o.color, o.kind == BRUSHED);
      through *= fresnel(dot(-rd, n), tint);
      rd = normalize(reflect(rd, n) + randomUnit() * roughness);
      if (dot(rd, n) <= 0.0) { break; }
      ro = p + n * OFFSET;
    } else { // wax: a clear coat over a diffuse body with a faint inner glow
      out.radiance += through * o.color * 0.04;
      let coat = fresnel(dot(-rd, n), vec3f(0.04)).x;
      ro = p + n * OFFSET;
      if (rand() < coat) {
        rd = normalize(reflect(rd, n) + randomUnit() * 0.12);
        if (dot(rd, n) <= 0.0) { break; }
      } else {
        through *= o.color;
        out.radiance += through * directLight(ro, n);
        rd = normalize(n + randomUnit() * 0.999);
        bounced = true;
      }
    }

    if (bounce > 2) {
      let survive = clamp(max(through.x, max(through.y, through.z)), 0.05, 0.95);
      if (rand() > survive) { break; }
      through /= survive;
    }
  }
  return out;
}

// ---------- temporal reprojection ----------
fn historyLimit(id: i32) -> f32 {
  if (id < 0) { return 8.0; }
  let kind = objects[id].kind;
  if (kind == WAX) { return 32.0; }
  if (kind == BRUSHED) { return 20.0; }
  return 8.0; // sharp reflections and refractions ghost if kept longer
}

// Where this surface point was on screen last frame, following its object.
fn reproject(path: Path, pixel: vec2f, jitter: vec2f) -> vec4f {
  var old = path.point;
  if (path.id >= 0) {
    let o = objects[path.id];
    old = rotate(o.prevQuat, unrotate(o.quat, path.point - o.pos)) + o.prevPos;
  }
  let d = old - U.prevPos;
  let z = dot(d, U.prevF);
  if (z <= 0.0) { return vec4f(0.0); }
  let ndc = vec2f(dot(d, U.prevR) / dot(U.prevR, U.prevR), dot(d, U.prevU) / dot(U.prevU, U.prevU)) / z;
  let size = vec2f(f32(U.width), f32(U.height));
  let at = vec2f(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5) * size;
  return vec4f(at - jitter + vec2f(0.5), length(d), 1.0);
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= U.width || gid.y >= U.height) { return; }
  let index = gid.y * U.width + gid.x;
  seed = index * 9277u + U.frame * 26699u;
  rand();

  let size = vec2f(f32(U.width), f32(U.height));
  let pixel = vec2f(gid.xy);
  let jitter = vec2f(rand(), rand());
  let ndc = (pixel + jitter) / size * 2.0 - 1.0;
  let dir = normalize(U.camF + U.camR * ndc.x - U.camU * ndc.y);
  let path = trace(U.camPos, dir);

  // Filter lighting without surface colour, and clamp fireflies.
  var color = path.radiance / path.albedo;
  color *= min(1.0, 25.0 / max(luma(color), 1e-4));

  var accumulated = vec3f(0.0);
  var albedo = vec3f(0.0);
  var count = 0.0;
  if (U.reset == 0u) {
    if (U.still == 1u) {
      // Nothing moved: accumulate indefinitely, which also anti-aliases.
      accumulated = previous[index].color;
      albedo = previous[index].albedo;
      count = previous[index].history;
    } else {
      let r = reproject(path, pixel, jitter);
      if (r.w > 0.0) {
        let corner = floor(r.xy - 0.5);
        let f = r.xy - 0.5 - corner;
        var total = 0.0;
        for (var y = 0; y < 2; y++) {
          for (var x = 0; x < 2; x++) {
            let q = vec2i(corner) + vec2i(x, y);
            if (q.x < 0 || q.y < 0 || q.x >= i32(U.width) || q.y >= i32(U.height)) { continue; }
            let old = previous[u32(q.y) * U.width + u32(q.x)];
            if (i32(old.id) != path.id) { continue; }
            if (path.id >= 0 && abs(old.depth - r.z) > 0.08 * r.z + 0.05) { continue; }
            let w = select(1.0 - f.x, f.x, x == 1) * select(1.0 - f.y, f.y, y == 1) + 1e-3;
            accumulated += old.color * w;
            albedo += old.albedo * w;
            count += old.history * w;
            total += w;
          }
        }
        if (total > 0.0) {
          accumulated /= total;
          albedo /= total;
          count = min(count / total, historyLimit(path.id) - 1.0);
        }
      }
    }
  }
  count += 1.0;
  let blended = mix(accumulated, color, 1.0 / count);

  // Average the surface colour too, or anti-aliased edges would flicker.
  albedo = mix(albedo, path.albedo, 1.0 / count);

  current[index] = Pixel(blended, count, path.normal, path.depth, albedo, f32(path.id));
  filterInput[index] = vec4f(blended, count);
}
`;
