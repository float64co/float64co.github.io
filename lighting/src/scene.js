import * as THREE from 'three/webgpu';
import { Fn, mrt, vec4, vec3, mix, smoothstep, normalWorldGeometry, mx_noise_float, mx_fractal_noise_float } from 'three/tsl';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const CORE_COLOR = 0xffb066;

function geometry(spec) {
  switch (spec.shape) {
    case 'sphere': return new THREE.SphereGeometry(spec.r, 48, 32);
    case 'box': return new RoundedBoxGeometry(spec.half * 2, spec.half * 2, spec.half * 2, 3, 0.04);
    case 'torus': return new THREE.TorusGeometry(spec.r, spec.tube, 24, 64);
    case 'icosahedron': return new THREE.IcosahedronGeometry(spec.r * 1.15, 0);
    case 'octahedron': return new THREE.OctahedronGeometry(spec.r * 1.15, 0);
  }
}

function material(spec) {
  // Magenta and pink hues become a deep, saturated red.
  const red = spec.hue >= 0.8 || spec.hue < 0.02;
  const color = red ? new THREE.Color().setHSL(0, 0.95, 0.45) : new THREE.Color().setHSL(spec.hue, 0.7, 0.55);
  const Physical = THREE.MeshPhysicalNodeMaterial;
  switch (spec.material) {
    case 'glass': return new Physical({
      color: 0xffffff, roughness: 0.03, transmission: 1, ior: 1.5, thickness: spec.r * 1.6,
      attenuationColor: color,
      // Pale red reads as pink, so red glass absorbs more strongly.
      attenuationDistance: spec.r * (red ? 0.8 : 2), dispersion: 3,
    });
    case 'chrome': return new Physical({ color: 0xf2f2f2, metalness: 1, roughness: 0.04 });
    case 'brushed': return new Physical({ color, metalness: 1, roughness: 0.38, anisotropy: 0.8 });
    case 'wax': return new Physical({
      color, roughness: 0.5, clearcoat: 0.4, clearcoatRoughness: 0.2,
      sheen: 0.5, sheenColor: color, emissive: color, emissiveIntensity: 0.04,
    });
    case 'glow': return new Physical({ color: 0x000000, roughness: 0.6, emissive: color, emissiveIntensity: 3 });
  }
}

function createCube(spec) {
  const size = spec.half * 2;
  const shell = new THREE.Mesh(
    new RoundedBoxGeometry(size, size, size, 5, 0.08),
    new THREE.MeshPhysicalNodeMaterial({
      color: 0xffffff, roughness: 0.02, transmission: 1, ior: 1.45, thickness: 0.9, dispersion: 4,
    }));

  const core = new THREE.Mesh(
    new THREE.IcosahedronGeometry(spec.half * 0.42, 1),
    new THREE.MeshStandardNodeMaterial({ color: 0x000000, emissive: CORE_COLOR, emissiveIntensity: 6, flatShading: true }));

  const light = new THREE.PointLight(CORE_COLOR, 90, 0, 2);
  light.castShadow = true;
  light.shadow.mapSize.set(1024, 1024);
  light.shadow.camera.near = 0.2;
  light.shadow.camera.far = 30;
  light.shadow.bias = -0.002;
  light.shadow.normalBias = 0.03;
  light.shadow.radius = 4;

  shell.add(core, light);
  return shell;
}

// Faint nebula and small stars, so camera motion reads against the dark. Keep stars
// above a pixel: temporal anti-aliasing erases anything smaller.
const sky = Fn(() => {
  const dir = normalWorldGeometry.normalize();
  const cloud = smoothstep(0, 1.2, mx_fractal_noise_float(dir.mul(2.2), 4));
  const tint = mix(vec3(0.012, 0.02, 0.05), vec3(0.05, 0.018, 0.04), mx_noise_float(dir.mul(1.3)).add(0.5));
  const stars = smoothstep(0.8, 0.95, mx_noise_float(dir.mul(170))).mul(1.1);
  return vec3(0.0015, 0.002, 0.004).add(tint.mul(cloud)).add(stars);
});

// Glass and emitters have no diffuse surface to receive bounced light. Only
// valid while the scene pass renders to multiple targets (WebGPU).
function excludeFromBounce(mesh) {
  mesh.material.mrtNode = mrt({ albedo: vec4(0, 0, 0, 0) });
}

export function createScene(renderer, specs) {
  const scene = new THREE.Scene();
  scene.backgroundNode = sky();
  const isWebGPU = renderer.backend.isWebGPUBackend;

  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.3;
  pmrem.dispose();

  const sun = new THREE.DirectionalLight(0x8fb0ff, 0.8);
  sun.position.set(-8, 10, 6);
  scene.add(sun);

  // `specs` and `meshes` stay index-aligned and are updated in place, so picking
  // and the path tracer always see the current set.
  const meshes = [];

  function build(spec) {
    let mesh;
    if (spec.shape === 'cube') {
      mesh = createCube(spec);
    } else {
      mesh = new THREE.Mesh(geometry(spec), material(spec));
      // Glass and emitters would cast wrong-looking solid shadows.
      mesh.castShadow = spec.material !== 'glass' && spec.material !== 'glow';
      mesh.receiveShadow = true;
    }
    if (isWebGPU) {
      if (spec.shape === 'cube') [mesh, mesh.children[0]].forEach(excludeFromBounce);
      else if (spec.material === 'glass' || spec.material === 'glow') excludeFromBounce(mesh);
    }
    mesh.userData.index = meshes.length;
    mesh.position.fromArray(spec.pos);
    scene.add(mesh);
    meshes.push(mesh);
  }
  specs.forEach(build);

  const add = (spec) => { specs.push(spec); build(spec); };

  function remove() {
    if (meshes.length <= 1) return;
    specs.pop();
    const mesh = meshes.pop();
    scene.remove(mesh);
    mesh.geometry.dispose();
    mesh.material.dispose();
  }

  return { scene, meshes, add, remove };
}
