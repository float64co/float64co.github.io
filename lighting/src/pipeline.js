import * as THREE from 'three/webgpu';
import {
  pass, mrt, output, velocity, diffuseColor, metalness, roughness, normalView,
  packNormalToRGB, unpackRGBToNormal, sample, convertToTexture, uniform, vec3, vec4, float,
} from 'three/tsl';
import { ssgi } from 'three/addons/tsl/display/SSGINode.js';
import { ssr } from 'three/addons/tsl/display/SSRNode.js';
import { traa } from 'three/addons/tsl/display/TRAANode.js';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import {
  lightShafts, contactShadows, applyMotionBlur, depthOfField, lensFlare, autoExposure,
} from './effects/post.js';

// Builds a fresh post-processing graph for the given effect toggles. Rebuilding
// from scratch means no effect state (jitter, history) leaks between settings.
// `flags` are the number-key effects, `settings` the menu ones.
export function createPipeline(renderer, scene, camera, flags, settings, { light, focusTarget, particles }) {
  const pipeline = new THREE.RenderPipeline(renderer);
  const scenePass = pass(scene, camera, { samples: 0 });
  const owned = [scenePass];
  const own = (node) => (owned.push(node), node);
  let color;
  let exposure = null;

  if (renderer.backend.isWebGPUBackend) {
    // Four attachments is the most that fits WebGPU's default limit, so
    // metalness and roughness travel in the alpha channels.
    // Objects with no diffuse surface set userData.bounce to 0.
    const bounce = uniform(1).onObjectUpdate(({ object }) => object.userData.bounce ?? 1);
    scenePass.setMRT(mrt({
      output,
      albedo: vec4(diffuseColor.rgb, metalness).mul(bounce),
      normal: vec4(packNormalToRGB(normalView), roughness),
      velocity,
    }));
    scenePass.getTexture('albedo').type = THREE.UnsignedByteType;
    scenePass.getTexture('normal').type = THREE.UnsignedByteType;

    const beauty = scenePass.getTextureNode('output');
    const depth = scenePass.getTextureNode('depth');
    const albedo = scenePass.getTextureNode('albedo');
    const normalRough = scenePass.getTextureNode('normal');
    const motion = scenePass.getTextureNode('velocity');
    const normal = sample((uv) => unpackRGBToNormal(normalRough.sample(uv).rgb));

    let rgb = beauty.rgb;

    if (flags.gi) {
      const gi = own(ssgi(beauty, depth, normal, camera));
      gi.sliceCount.value = 2;
      gi.stepCount.value = 8;
      gi.useScreenSpaceSampling.value = false; // radius in world units
      gi.radius.value = 4;
      gi.thickness.value = 0.5;
      gi.giIntensity.value = 8;
      gi.aoIntensity.value = 1.2;
      gi.useTemporalFiltering = flags.taa;
      const surface = depth.r.lessThan(1).select(float(1), float(0));
      const diffuse = albedo.rgb.mul(albedo.a.oneMinus());
      rgb = rgb.mul(gi.getAONode().r).add(diffuse.mul(gi.getGINode().rgb).mul(surface));
    }

    if (flags.ssr) {
      const reflections = own(ssr(beauty, depth, normal, {
        metalnessNode: albedo.a,
        roughnessNode: normalRough.a,
        camera,
      }));
      reflections.maxDistance.value = 6;
      reflections.thickness.value = 0.3;
      // Only metals reflect here, so their base colour tints the result.
      rgb = rgb.add(reflections.rgb.mul(albedo.rgb));
    }

    if (settings.contact) {
      // Leave emitters and glass alone.
      const solid = albedo.r.add(albedo.g).add(albedo.b).greaterThan(0.01);
      rgb = rgb.mul(solid.select(contactShadows(depth, camera, light), float(1)));
    }
    if (settings.shafts) rgb = rgb.add(lightShafts(own, depth, camera, light));

    color = convertToTexture(vec4(rgb, 1));
    if (flags.taa) color = own(traa(color, depth, motion, camera));
    // After temporal AA, which would smear particles for lack of motion vectors.
    if (settings.particles) {
      const layer = particles.createLayer(scenePass.getTexture('depth'));
      const dust = own(pass(layer.scene, camera, { samples: 0 }));
      owned.push(layer);
      color = convertToTexture(vec4(color.rgb.add(dust.getTextureNode().rgb), 1));
    }
    if (settings.motionBlur) color = convertToTexture(applyMotionBlur(color, motion));
    if (settings.dof) color = convertToTexture(depthOfField(own, color, scenePass.getViewZNode(), camera, focusTarget));
    if (settings.exposure) exposure = own(autoExposure(renderer, scenePass.getTexture('output')));
  } else {
    color = scenePass.getTextureNode('output');
  }

  let result = vec4(vec3(color.rgb), 1);
  if (flags.bloom) result = result.add(own(bloom(color, 0.6, 0.5, 0.9)));
  if (settings.flare && renderer.backend.isWebGPUBackend) {
    result = result.add(vec4(lensFlare(own, color), 0));
  }
  if (exposure) result = vec4(result.rgb.mul(exposure.scale), 1);
  pipeline.outputNode = result;

  return {
    render() {
      pipeline.render();
      exposure?.measure();
    },
    dispose() {
      owned.forEach((node) => node.dispose());
      pipeline.dispose();
    },
  };
}
