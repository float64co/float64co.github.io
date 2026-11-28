import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { createSky, lookAt, sunDirection } from '../src/sky.js';
import { createLighting } from '../src/lighting.js';
import { createTraffic } from '../src/traffic.js';
import { createGarage } from '../src/garage.js';
import { createVariables } from '../src/variables.js';
import { addWindows, shading } from '../src/windows.js';
import { gridMap } from '../src/maps/grid.js';

await RAPIER.init();

test('the sky changes gradually, with no jumps, even at 6', () => {
  const sum = (c) => [c.r, c.g, c.b];
  let before = null;
  for (let hour = 0; hour <= 24; hour += 1 / 60) {
    const look = lookAt(hour % 24);
    const now = [...sum(look.horizon), ...sum(look.zenith), look.ambient / 2, look.direct / 2];
    if (before) now.forEach((v, n) => assert.ok(Math.abs(v - before[n]) < 0.08, `jump at ${hour.toFixed(2)}`));
    before = now;
  }
  const evening = lookAt(17.4).horizon;
  assert.ok(evening.r > evening.b * 1.5, 'no warm evening');
  assert.ok(sunDirection(6.5).x > 0.5 && sunDirection(17.5).x < -0.5, 'the sun should cross east to west');
  assert.ok(sunDirection(12).y > sunDirection(7).y);
});

test('walls are shaded at the foot through the window shader', () => {
  const material = new THREE.MeshLambertMaterial();
  addWindows(material, { byLength: true });
  const { vertexShader, fragmentShader } = THREE.ShaderLib.lambert;
  const shader = { uniforms: {}, vertexShader, fragmentShader };
  material.onBeforeCompile(shader);
  assert.match(shader.fragmentShader, /uniform float ambientShade;/);
  assert.match(shader.fragmentShader, /diffuseColor\.rgb \*= 1\.0 - ambientShade/);
  assert.equal(shader.uniforms.ambientShade, shading.ambient);
});

test('shadows and glows are drawn, and each effect switches off', () => {
  const physics = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  physics.timestep = 1 / 60;
  physics.createCollider(RAPIER.ColliderDesc.cuboid(3000, 1, 3000).setTranslation(0, -1, 0));
  const scene = new THREE.Scene();
  const sky = createSky(scene);
  const map = gridMap();
  const traffic = createTraffic(scene, physics, 3, map);
  const garage = createGarage(scene, physics, map.start, 'car', (s) => traffic.clearNear(s));
  const renderer = {};
  const lighting = createLighting(renderer, sky, traffic);
  const variables = createVariables({ garage: { names: [] }, lighting });
  traffic.wanted.set(2);
  for (let i = 0; i < 300; i++) {
    garage.drive({ throttle: 0, steer: 0, strafe: 0, turn: 0, brake: true }, 1 / 60);
    traffic.update(garage, 1 / 60);
    physics.step();
  }
  const at = garage.current.body.translation();
  const camera = new THREE.PerspectiveCamera(65, 1, 1, 1600);
  const { blobs, glows } = traffic.effects;

  traffic.draw(at, true);
  sky.update(21, camera, 0);
  lighting.update(true);
  assert.equal(renderer.toneMapping, THREE.ACESFilmicToneMapping);
  assert.ok(sky.dome.visible);
  assert.ok(blobs.mesh.count > 100, `${blobs.mesh.count} shadows`);
  const atNight = glows.count;
  assert.ok(atNight > 200 && atNight < 8000, `${atNight} glows`);
  traffic.draw(at, false);
  assert.ok(glows.count < atNight / 4, 'lamps glowing by day');

  for (const name of ['var_tonemap', 'var_sky', 'var_shading', 'var_glow']) {
    assert.equal(variables[name].get(), 1, name);
    assert.ok(variables[name].set('0'));
    assert.equal(variables[name].get(), 0, name);
  }
  traffic.draw(at, true);
  sky.update(21, camera, 0);
  assert.equal(renderer.toneMapping, THREE.NoToneMapping);
  assert.ok(!sky.dome.visible);
  assert.equal(blobs.mesh.count, 0);
  assert.equal(glows.count, 0);
  assert.equal(shading.ambient.value, 0);
  for (const name of ['var_tonemap', 'var_sky', 'var_shading', 'var_glow']) variables[name].set('1');
});
