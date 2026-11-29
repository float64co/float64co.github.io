import * as THREE from 'three/webgpu';
import { createBodies, randomBody, MAX_BODIES } from './world.js';
import { createScene } from './scene.js';
import { createPipeline } from './pipeline.js';
import { createInteraction } from './interaction.js';
import { createPathTracer } from './tracer/tracer.js';
import { createDetector, MANY } from './detect.js';
import { createMenu } from './menu.js';
import { defaultSettings } from './effects/list.js';
import { createParticles } from './effects/particles.js';

const status = document.getElementById('status');
const fail = (message) => { status.textContent = `Error: ${message}`; };

async function main() {
  const renderer = new THREE.WebGPURenderer({ antialias: false });
  await renderer.init(); // falls back to WebGL 2 when WebGPU is unavailable
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1));
  renderer.setSize(innerWidth, innerHeight);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.shadowMap.enabled = true;
  document.body.appendChild(renderer.domElement);

  const camera = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 0.1, 400);
  camera.position.set(0, 10.5, 22.5);

  // Start with the larger scene, which is the one the startup check times.
  const specs = createBodies(MANY);
  const world = createScene(renderer, specs);
  const { scene, meshes, add, remove } = world;

  const isWebGPU = renderer.backend.isWebGPUBackend;
  const flags = { gi: isWebGPU, ssr: isWebGPU, taa: isWebGPU, bloom: true };
  const toggles = { Digit1: 'gi', Digit2: 'ssr', Digit3: 'taa', Digit4: 'bloom' };
  const labels = { gi: 'GI+AO', ssr: 'reflections', taa: 'TAA', bloom: 'bloom' };
  const settings = defaultSettings();
  const particles = createParticles(renderer);
  let controls = null;
  const buildPipeline = () => createPipeline(renderer, scene, camera, flags, settings, {
    light: world.coreLight,
    particles,
    focusTarget: () => controls?.heldMesh() ?? meshes[0],
  });
  let pipeline = buildPipeline();
  const rebuildPipeline = () => {
    pipeline.dispose();
    pipeline = buildPipeline();
  };

  const worker = new Worker(new URL('./physics.worker.js', import.meta.url), { type: 'module' });
  const send = (msg) => worker.postMessage(msg);

  // Interpolate between the two newest physics states.
  let previous = null, current = null;
  worker.onmessage = ({ data }) => {
    if (data.type === 'error') return fail(data.message);
    const now = performance.now();
    previous = current ?? { state: data.state, time: now - 16 };
    current = { state: data.state, time: now };
  };
  worker.onerror = (e) => fail(e.message || 'physics worker failed to load');

  controls = createInteraction(renderer.domElement, camera, meshes, send);

  // The path tracer is created on first use, so its failures can't break raster mode.
  let tracer = null, loading = false, tracing = false, busy = false, traced = 0, tracerError = '';
  const onTracerError = (message) => {
    tracerError = message;
    console.error(message);
    tracing = false;
    tracer?.setVisible(false);
  };

  async function toggleTracer() {
    if (loading) return;
    if (!tracer) {
      loading = true;
      try {
        tracer = await createPathTracer(specs, meshes, onTracerError);
      } catch (err) {
        return onTracerError(err.message);
      } finally {
        loading = false;
      }
    }
    tracing = !tracing;
    if (tracing) tracerError = '';
    tracer.setVisible(tracing);
  }

  let paused = false, assist = true;

  function addBody() {
    if (meshes.length > MAX_BODIES) return;
    const spec = randomBody(meshes[0].position.toArray(), meshes.map((m) => m.position.toArray()));
    add(spec);
    send({ type: 'add', spec });
    tracer?.refresh();
  }

  function removeBody() {
    remove();
    send({ type: 'remove' });
    tracer?.refresh();
  }

  // The worker rebuilds the starting scene; bring the meshes back to match.
  let startCount = null; // unknown until the startup check finishes
  function reset() {
    while (meshes.length > 1) remove();
    createBodies(startCount).slice(1).forEach(add);
    send({ type: 'reset', count: startCount });
    current = null; // drop states from before the reset
    tracer?.refresh();
  }

  const menu = createMenu(settings, isWebGPU, (key, on) => {
    settings[key] = on;
    world.apply(settings);
    rebuildPipeline();
    tracer?.refresh();
  });

  addEventListener('keydown', (e) => {
    if (e.repeat || e.ctrlKey || e.metaKey || startCount === null) return;
    if (e.code === 'Space') { e.preventDefault(); send({ type: 'pause', value: (paused = !paused) }); }
    if (e.code === 'KeyO') send({ type: 'assist', value: (assist = !assist) });
    if (e.code === 'KeyR') reset();
    if (e.code === 'KeyM') menu.flip();
    if (e.code === 'KeyH') document.body.classList.toggle('bare');
    if (e.code === 'Equal' || e.code === 'NumpadAdd') addBody();
    if (e.code === 'Minus' || e.code === 'NumpadSubtract') removeBody();
    if (e.code === 'KeyT') toggleTracer();
    if (e.code === 'BracketLeft') tracer?.adjustScale(1 / 1.2);
    if (e.code === 'BracketRight') tracer?.adjustScale(1.2);
    const effect = toggles[e.code];
    if (effect && (isWebGPU || effect === 'bloom')) {
      flags[effect] = !flags[effect];
      rebuildPipeline();
    }
  });

  addEventListener('resize', () => {
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(innerWidth, innerHeight);
  });

  const qa = new THREE.Quaternion(), qb = new THREE.Quaternion();
  const backend = isWebGPU ? 'WebGPU' : 'WebGL 2 fallback';
  let frames = 0, since = performance.now(), last = since;

  // The scene stays hidden while the startup check runs.
  const detect = createDetector(isWebGPU ? renderer.backend.device : null);
  renderer.domElement.style.visibility = 'hidden';
  status.textContent = 'Checking performance…';

  renderer.setAnimationLoop(() => {
    const now = performance.now();
    const elapsed = (now - last) / 1000;
    last = now;
    if (startCount === null) {
      startCount = detect(() => pipeline.render());
      if (startCount === null) return;
      reset();
      menu.enable();
      renderer.domElement.style.visibility = 'visible';
      since = now;
      frames = 0;
    }
    if (current) {
      const span = Math.max(current.time - previous.time, 1);
      const t = Math.min((now - current.time) / span, 1);
      const a = previous.state, b = current.state;
      meshes.forEach((mesh, i) => {
        const o = i * 7;
        // Just after adding a body, the physics states don't include it yet.
        if (o >= a.length || o >= b.length) return;
        mesh.position.set(
          a[o] + (b[o] - a[o]) * t,
          a[o + 1] + (b[o + 1] - a[o + 1]) * t,
          a[o + 2] + (b[o + 2] - a[o + 2]) * t);
        mesh.quaternion.slerpQuaternions(qa.fromArray(a, o + 3), qb.fromArray(b, o + 3), t);
      });
    }
    controls.update();
    if (!tracing) {
      world.update();
      if (settings.particles) particles.step(paused ? 0 : elapsed, meshes, specs);
      pipeline.render();
      frames++;
    } else if (!busy) {
      // Never queue a second traced frame behind an unfinished one.
      busy = true;
      tracer.render(camera, flags.bloom);
      tracer.idle().finally(() => { busy = false; traced++; });
    }

    if (now - since > 500) {
      const notes = [paused && 'paused', !assist && 'orbit assist off'].filter(Boolean);
      const fps = Math.round(((tracing ? traced : frames) * 1000) / (now - since));
      const mode = tracing ? 'path tracer' : loading ? 'compiling path tracer…' : 'raster';
      const detail = tracing
        ? `${tracer.resolution} ([ ] to change) · ${tracer.samples} still frames · 4 bloom ${flags.bloom ? 'on' : 'off'}`
        : Object.entries(labels).map(([key, label], i) => `${i + 1} ${label} ${flags[key] ? 'on' : 'off'}`).join(' · ');
      status.textContent = [`${backend} · ${mode} · ${fps} fps · ${meshes.length - 1} objects`, ...notes].join(' · ')
        + `\n${detail}` + (tracerError ? `\nPath tracer error: ${tracerError}` : '');
      frames = 0;
      traced = 0;
      since = now;
    }
  });
}

main().catch((err) => { console.error(err); fail(err.message); });
