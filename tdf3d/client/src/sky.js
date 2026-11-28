// Sky colour, sunlight or moonlight, and the moon itself.
import * as THREE from 'three';
import { NIGHT_FROM, NIGHT_TO, isNight } from './clock.js';

const SPACE = new THREE.Color(0x02030a);
const LOOKS = {
  day: { sky: 0xaebfcc, above: 0xf2f4f8, below: 0x4a545e, ambient: 2, light: 0xfff4e0, direct: 1.3 },
  night: { sky: 0x0b1026, above: 0x8090c0, below: 0x202030, ambient: 0.5, light: 0xaabbff, direct: 0.3 },
};
const SUN = new THREE.Vector3(1, 2, 0.5).normalize();

// The graded sky: how it looks at times of day, blended in between. Lamps and
// windows still go on and off sharply at 6, when the sky reaches its night look.
const NIGHT = { zenith: 0x050a1c, horizon: 0x131b36, above: 0x8090c0, below: 0x202030, ambient: 0.6, light: 0xaabbff, direct: 0.35, glow: 0x000000 };
const LOW = { zenith: 0x3d4f86, horizon: 0xe88a5c, above: 0xc9a0b0, below: 0x3a3038, ambient: 1.1, light: 0xff8a45, direct: 1.0, glow: 0xff7a30 };
const GOLDEN = { zenith: 0x6f95cc, horizon: 0xf0c493, above: 0xf3ddc8, below: 0x504a4a, ambient: 1.7, light: 0xffc27a, direct: 1.8, glow: 0xffb060 };
const DAY = { zenith: 0x5e93d6, horizon: 0xc2d3e2, above: 0xe4ecff, below: 0x55585c, ambient: 1.9, light: 0xfff2dc, direct: 1.9, glow: 0xfff0d0 };
const HOURS = [[6, NIGHT], [6.35, LOW], [7.1, GOLDEN], [8.5, DAY], [15.5, DAY], [16.9, GOLDEN], [17.65, LOW], [18, NIGHT]];

// The look at an hour, written into `out` as colours and numbers.
export function lookAt(hour, out = {}) {
  let from = NIGHT;
  let to = NIGHT;
  let t = 0;
  if (!isNight(hour)) {
    const n = HOURS.findIndex(([h]) => h > hour);
    [from, to] = [HOURS[n - 1][1], HOURS[n][1]];
    t = (hour - HOURS[n - 1][0]) / (HOURS[n][0] - HOURS[n - 1][0]);
  }
  for (const key of ['zenith', 'horizon', 'above', 'below', 'light', 'glow'])
    (out[key] ??= new THREE.Color()).set(from[key]).lerp(scratch.set(to[key]), t);
  for (const key of ['ambient', 'direct']) out[key] = from[key] + (to[key] - from[key]) * t;
  return out;
}
const scratch = new THREE.Color();

// By day the sun crosses from east to west by way of the south.
export function sunDirection(hour, out = new THREE.Vector3()) {
  const through = Math.max(0, Math.min(1, (hour - 6) / 12));
  const elevation = 0.1 + 0.85 * Math.sin(through * Math.PI);
  const bearing = through * Math.PI;
  return out.set(Math.cos(bearing) * Math.cos(elevation), Math.sin(elevation), Math.sin(bearing) * Math.cos(elevation));
}

// A dome behind everything: deeper overhead, hazy at the horizon, with the sun.
function createDome() {
  const uniforms = {
    zenith: { value: new THREE.Color() }, horizon: { value: new THREE.Color() },
    glow: { value: new THREE.Color() }, sun: { value: new THREE.Vector3(0, 1, 0) },
  };
  const dome = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), new THREE.ShaderMaterial({
    uniforms,
    vertexShader: `
      varying vec3 vWay;
      void main() {
        vWay = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      uniform vec3 zenith;
      uniform vec3 horizon;
      uniform vec3 glow;
      uniform vec3 sun;
      varying vec3 vWay;
      void main() {
        vec3 way = normalize(vWay);
        vec3 colour = mix(horizon, zenith, pow(clamp(way.y, 0.0, 1.0), 0.55));
        float facing = max(dot(way, sun), 0.0);
        colour += glow * (pow(facing, 900.0) * 4.0 + pow(facing, 12.0) * 0.22);
        gl_FragColor = vec4(colour, 1.0);
        #include <colorspace_fragment>
      }`,
    side: THREE.BackSide, depthTest: false, depthWrite: false,
  }));
  dome.renderOrder = -1000;
  dome.frustumCulled = false;
  return { dome, uniforms };
}

// Where the moon is: it rises in the east at 6pm and sets in the west at 6am,
// staying high enough to be seen between buildings at either end.
export function moonDirection(hour, out = new THREE.Vector3()) {
  const length = (NIGHT_TO + 24 - NIGHT_FROM) % 24;
  const through = ((hour - NIGHT_FROM + 24) % 24) / length; // 0 to 1 over the night
  const elevation = 0.15 + 0.35 * Math.sin(Math.min(1, through) * Math.PI); // radians
  const bearing = Math.min(1, through) * Math.PI;
  return out.set(
    Math.cos(bearing) * Math.cos(elevation), Math.sin(elevation), Math.sin(bearing) * Math.cos(elevation),
  );
}

function createMoon() {
  const flat = (color) => new THREE.MeshBasicMaterial({ color, fog: false });
  const moon = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), flat(0xe8ecf5));
  // A few darker seas, so that it reads as the moon rather than a lamp.
  for (const [x, y, size] of [[-0.35, 0.3, 0.3], [0.25, -0.15, 0.22], [0.05, 0.5, 0.15], [-0.1, -0.45, 0.18]]) {
    const sea = new THREE.Mesh(new THREE.CircleGeometry(size, 16), flat(0xb9c0d0));
    sea.position.set(x, y, Math.sqrt(1 - x * x - y * y) + 0.02);
    sea.lookAt(sea.position.x * 2, sea.position.y * 2, sea.position.z * 2);
    moon.add(sea);
  }
  return moon;
}



export function createSky(scene) {
  scene.background = new THREE.Color();
  scene.fog = new THREE.Fog(0);
  const ambient = new THREE.HemisphereLight();
  const direct = new THREE.DirectionalLight();
  const moon = createMoon();
  const { dome, uniforms } = createDome();
  scene.add(dome, ambient, direct, moon);
  const toMoon = new THREE.Vector3();
  const graded = {};

  return {
    moon,
    dome,
    direct,
    // false: the flat sky and fixed sun of before.
    graded: true,
    // height: metres above the ground, where the sky fades towards space.
    // Call after the camera has moved and its far plane is set.
    update(hour, camera, height) {
      const night = isNight(hour);
      const space = THREE.MathUtils.smoothstep(height, 800, 4000);
      dome.visible = this.graded;
      if (this.graded) {
        const look = lookAt(hour, graded);
        // The haze, and what lies beyond the dome, match the horizon.
        scene.background.copy(look.horizon).lerp(SPACE, space);
        uniforms.horizon.value.copy(scene.background);
        uniforms.zenith.value.copy(look.zenith).lerp(SPACE, space);
        uniforms.glow.value.copy(look.glow);
        sunDirection(hour, uniforms.sun.value);
        dome.position.copy(camera.position);
        dome.scale.setScalar(camera.far * 0.5);
        ambient.color.copy(look.above);
        ambient.groundColor.copy(look.below);
        ambient.intensity = look.ambient;
        direct.color.copy(look.light);
        direct.intensity = look.direct;
        direct.position.copy(night ? moonDirection(hour, toMoon) : uniforms.sun.value);
      } else {
        const look = night ? LOOKS.night : LOOKS.day;
        scene.background.set(look.sky).lerp(SPACE, space);
        ambient.color.set(look.above);
        ambient.groundColor.set(look.below);
        ambient.intensity = look.ambient;
        direct.color.set(look.light);
        direct.intensity = look.direct;
        direct.position.copy(night ? moonDirection(hour, toMoon) : SUN);
      }
      scene.fog.color.copy(scene.background);

      // The moon is infinitely far away: it keeps its place relative to the camera.
      moon.visible = night;
      if (!night) return;
      const distance = camera.far * 0.9;
      moon.position.copy(camera.position).addScaledVector(moonDirection(hour, toMoon), distance);
      moon.scale.setScalar(distance * 0.025);
      moon.lookAt(camera.position);
    },
  };
}
