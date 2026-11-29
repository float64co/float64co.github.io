import * as THREE from 'three/webgpu';
import {
  Fn, float, vec3, uniform, mix, smoothstep, normalWorldGeometry, materialEmissive,
  mx_noise_float, mx_fractal_noise_float,
} from 'three/tsl';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { defaultSettings } from './effects/list.js';
import { createCaustics } from './effects/caustics.js';
import { softShadowFilter, SHADOW_NEAR, SHADOW_FAR, SHADOW_BIAS } from './effects/soft-shadow.js';

const CORE_COLOR = 0xffb066;
const GLOW_LIGHTS = 24; // a fixed pool, so adding objects doesn't recompile shaders

function geometry(spec) {
  switch (spec.shape) {
    case 'sphere': return new THREE.SphereGeometry(spec.r, 48, 32);
    case 'box': return new RoundedBoxGeometry(spec.half * 2, spec.half * 2, spec.half * 2, 3, 0.04);
    case 'torus': return new THREE.TorusGeometry(spec.r, spec.tube, 24, 64);
    case 'icosahedron': return new THREE.IcosahedronGeometry(spec.r * 1.15, 0);
    case 'octahedron': return new THREE.OctahedronGeometry(spec.r * 1.15, 0);
  }
}

function material(spec, settings) {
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
    case 'chrome': return new Physical({
      color: 0xf2f2f2, metalness: 1, roughness: 0.04,
      ...(settings.iridescence && {
        iridescence: 1, iridescenceIOR: 1.8,
        // With no thickness map, the film is uniformly the maximum.
        iridescenceThicknessMaximum: 250 + spec.hue * 350,
      }),
    });
    case 'brushed': return new Physical({ color, metalness: 1, roughness: 0.38, anisotropy: 0.8 });
    case 'wax': {
      const params = {
        color, roughness: 0.5, clearcoat: 0.4, clearcoatRoughness: 0.2,
        sheen: 0.5, sheenColor: color, emissive: color, emissiveIntensity: 0.04,
      };
      if (!settings.sss) return new Physical(params);
      const wax = new THREE.MeshSSSNodeMaterial(params);
      wax.thicknessColorNode = uniform(color.clone());
      wax.thicknessDistortionNode = float(0.2);
      wax.thicknessAmbientNode = float(0.1);
      wax.thicknessAttenuationNode = float(0.8);
      wax.thicknessPowerNode = float(2);
      wax.thicknessScaleNode = float(6);
      return wax;
    }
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
  core.userData.bounce = 0;

  shell.add(core);
  return shell;
}

// The core's light. It follows the cube but lives at the scene root, which the
// light shafts require.
function createCoreLight(soft) {
  const light = new THREE.PointLight(CORE_COLOR, 90, 0, 2);
  light.castShadow = true;
  light.shadow.mapSize.set(1024, 1024);
  light.shadow.camera.near = SHADOW_NEAR;
  light.shadow.camera.far = SHADOW_FAR;
  light.shadow.bias = SHADOW_BIAS;
  light.shadow.normalBias = 0.03;
  light.shadow.radius = 4;
  if (soft) light.shadow.filterNode = softShadowFilter;
  return light;
}

function createSun(shadows) {
  const sun = new THREE.DirectionalLight(0x8fb0ff, 0.8);
  sun.position.set(-8, 10, 6);
  sun.castShadow = shadows;
  if (shadows) {
    sun.shadow.mapSize.set(2048, 2048);
    const view = sun.shadow.camera;
    view.left = view.bottom = -14;
    view.right = view.top = 14;
    view.near = 1;
    view.far = 40;
    sun.shadow.bias = -0.001;
    sun.shadow.normalBias = 0.03;
  }
  return sun;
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

export function createScene(renderer, specs) {
  const scene = new THREE.Scene();
  scene.backgroundNode = sky();
  const isWebGPU = renderer.backend.isWebGPUBackend;
  const settings = defaultSettings();

  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.3;
  pmrem.dispose();

  let coreLight = createCoreLight(false);
  let sun = createSun(false);
  scene.add(coreLight, sun);

  const glowLights = Array.from({ length: GLOW_LIGHTS }, () => new THREE.PointLight(0xffffff, 0, 6, 2));
  const caustics = createCaustics();
  let probe = null; // created on first use

  // `specs` and `meshes` stay index-aligned and are updated in place, so picking
  // and the path tracer always see the current set.
  const meshes = [];

  const isMetal = (spec) => spec.material === 'chrome' || spec.material === 'brushed';

  // Gives a mesh the material the current settings call for.
  function dress(mesh, spec) {
    const next = material(spec, settings);
    if (settings.caustics && spec.material !== 'glass' && spec.material !== 'glow') {
      next.emissiveNode = materialEmissive.add(caustics.node());
    }
    if (settings.probe && isMetal(spec)) {
      // While the probe renders, metals use a copy that doesn't sample it.
      mesh.userData.plain = next.clone();
      next.envMap = probe.target.texture;
    }
    mesh.material = next;
    // Wax shadowing its own far side would cancel the light scattered through it.
    mesh.receiveShadow = !(settings.sss && spec.material === 'wax');
  }

  function undress(mesh) {
    mesh.material?.dispose();
    mesh.userData.plain?.dispose();
    delete mesh.userData.plain;
  }

  function build(spec) {
    let mesh;
    if (spec.shape === 'cube') {
      mesh = createCube(spec);
      mesh.userData.bounce = 0;
    } else {
      mesh = new THREE.Mesh(geometry(spec));
      dress(mesh, spec);
      // Glass and emitters would cast wrong-looking solid shadows.
      mesh.castShadow = spec.material !== 'glass' && spec.material !== 'glow';
      // Glass and emitters have no diffuse surface to receive bounced light.
      mesh.userData.bounce = mesh.castShadow ? 1 : 0;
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
    undress(mesh);
  }

  function apply(next) {
    const changed = (key) => settings[key] !== next[key];
    const newCore = changed('softShadows'), newSun = changed('sunShadows');
    const newGlow = changed('glowLights');
    const newMaterials = ['probe', 'caustics', 'sss', 'iridescence'].some(changed);
    Object.assign(settings, next);

    // Replacing a light is the reliable way to get its shadow shader rebuilt.
    if (newCore) {
      scene.remove(coreLight);
      coreLight.dispose();
      coreLight = createCoreLight(settings.softShadows && isWebGPU);
      coreLight.position.copy(meshes[0].position);
      scene.add(coreLight);
    }
    if (newSun) {
      scene.remove(sun);
      sun.dispose();
      sun = createSun(settings.sunShadows);
      scene.add(sun);
    }
    if (newGlow) glowLights.forEach((light) => (settings.glowLights ? scene.add(light) : scene.remove(light)));
    if (settings.probe && !probe) {
      const target = new THREE.CubeRenderTarget(128, { type: THREE.HalfFloatType });
      probe = { target, camera: new THREE.CubeCamera(0.1, 100, target) };
    }
    if (newMaterials) {
      meshes.slice(1).forEach((mesh, i) => {
        undress(mesh);
        dress(mesh, specs[i + 1]);
      });
    }
  }

  function updateProbe() {
    const swapped = meshes.filter((mesh) => mesh.userData.plain);
    const live = swapped.map((mesh) => mesh.material);
    swapped.forEach((mesh) => { mesh.material = mesh.userData.plain; });
    // Hide the glass shell, which surrounds the probe, but keep the core.
    meshes[0].material.visible = false;

    probe.camera.position.copy(meshes[0].position);
    probe.camera.update(renderer, scene);
    probe.target.texture.needsPMREMUpdate = true;

    meshes[0].material.visible = true;
    swapped.forEach((mesh, i) => { mesh.material = live[i]; });
  }

  // Per frame, before the raster render.
  function update() {
    coreLight.position.copy(meshes[0].position);

    if (settings.glowLights) {
      let used = 0;
      for (let i = 1; i < meshes.length && used < GLOW_LIGHTS; i++) {
        if (specs[i].material !== 'glow') continue;
        const light = glowLights[used++];
        light.position.copy(meshes[i].position);
        light.color.copy(meshes[i].material.emissive);
        light.intensity = 25 * specs[i].r;
      }
      for (; used < GLOW_LIGHTS; used++) glowLights[used].intensity = 0;
    }

    if (settings.caustics) {
      const glass = [];
      meshes.forEach((mesh, i) => {
        if (specs[i].material === 'glass') glass.push({ mesh, radius: specs[i].r, color: mesh.material.attenuationColor });
      });
      caustics.update(coreLight.position, glass);
    }

    if (settings.probe) updateProbe();
  }

  return {
    scene, meshes, add, remove, apply, update,
    get coreLight() { return coreLight; },
  };
}
