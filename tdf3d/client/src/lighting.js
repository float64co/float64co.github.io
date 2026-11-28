// The lighting effects, each of which can be switched off from the console.
import * as THREE from 'three';
import { shading } from './windows.js';

const EXPOSURE = { day: 1.05, night: 1.3 };

export function createLighting(renderer, sky, traffic) {
  let toneMapping = true;
  const apply = () => {
    renderer.toneMapping = toneMapping ? THREE.ACESFilmicToneMapping : THREE.NoToneMapping;
  };
  apply();
  return {
    get tonemap() { return toneMapping; },
    set tonemap(on) {
      toneMapping = on;
      apply();
    },
    get sky() { return sky.graded; },
    set sky(on) { sky.graded = on; },
    get shading() { return shading.ambient.value > 0; },
    set shading(on) {
      shading.ambient.value = on ? 1 : 0;
      traffic.effects.shading = on;
    },
    get glow() { return traffic.effects.glow; },
    set glow(on) {
      traffic.effects.glow = on;
      shading.windows.value = on ? 1.6 : 1;
    },
    // Call once per frame.
    update(night) {
      renderer.toneMappingExposure = night ? EXPOSURE.night : EXPOSURE.day;
    },
  };
}
