import { MAX_BODIES } from '../world.js';
import { traceShader } from './trace.wgsl.js';
import { filterShader, bloomShader, presentShader } from './display.wgsl.js';

const OBJECT_FLOATS = 24;
const FRAME_BYTES = 320;
const PIXEL_BYTES = 48;
const MAX_LIGHTS = 48;
const CAPACITY = MAX_BODIES + 2; // plus the cube and its core
const FILTER_ITERATIONS = 4; // must stay even so the result lands in buffer 0
const BLOOM_LEVELS = 5;
const BLOOM_FORMAT = 'rgba16float';

const SHAPE_ID = { sphere: 0, box: 1, cube: 1, torus: 2, octahedron: 3, icosahedron: 4 };
const GLASS = 0, CHROME = 1, BRUSHED = 2, WAX = 3, GLOW = 4;
const KIND_ID = { core: GLASS, glass: GLASS, chrome: CHROME, brushed: BRUSHED, wax: WAX, glow: GLOW };
const CORE_RADIANCE = 100;
const CORE_VISIBLE = 0.08;   // fraction of that shown when looked at
const MAX_PIXELS = 2.6e6;    // keeps buffers within WebGPU's default binding limit

// Turns the raster scene into the flat list the shader intersects. Colours are
// read from the three.js materials so both modes stay in step.
function describe(specs, meshes) {
  const list = specs.map((spec, i) => {
    const mesh = meshes[i], material = mesh.material;
    const kind = KIND_ID[spec.material];
    let size, bound;
    switch (spec.shape) {
      case 'cube': size = [spec.half, 0.08]; bound = spec.half * Math.sqrt(3); break;
      case 'sphere': size = [spec.r]; bound = spec.r; break;
      case 'box': size = [spec.half, 0.04]; bound = spec.half * Math.sqrt(3); break;
      case 'torus': size = [spec.r, spec.tube]; bound = spec.r + spec.tube; break;
      default: {
        bound = spec.r * 1.15;
        size = [bound * (spec.shape === 'octahedron' ? 0.57735 : 0.79465)];
      }
    }
    let color = material.color.toArray(), extra = 0;
    if (spec.shape === 'cube') color = [1, 1, 1];
    else if (kind === GLASS) { color = material.attenuationColor.toArray(); extra = material.attenuationDistance; }
    else if (kind === GLOW) {
      color = material.emissive.toArray().map((c) => c * material.emissiveIntensity);
      extra = 1;
    }
    return { mesh, shape: SHAPE_ID[spec.shape], kind, size, bound, color, extra };
  });

  // The glowing core rides along with the cube. It sits second in the list, so
  // adding or removing bodies never changes the ids of the others.
  const radius = specs[0].half * 0.42;
  const emissive = meshes[0].children[0].material.emissive.toArray();
  list.splice(1, 0, {
    mesh: meshes[0], shape: SHAPE_ID.sphere, kind: GLOW, size: [radius], bound: radius,
    color: emissive.map((c) => c * CORE_RADIANCE), extra: CORE_VISIBLE,
  });
  return list;
}

async function compile(device, label, code) {
  const module = device.createShaderModule({ label, code });
  const { messages } = await module.getCompilationInfo();
  const errors = messages.filter((m) => m.type === 'error');
  if (errors.length) {
    throw new Error(`${label} shader, line ${errors[0].lineNum}:${errors[0].linePos}: ${errors[0].message}`);
  }
  return module;
}

export async function createPathTracer(specs, meshes, onError) {
  if (!navigator.gpu) throw new Error('path tracing needs WebGPU');
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('no WebGPU adapter');
  const device = await adapter.requestDevice();
  device.addEventListener('uncapturederror', (e) => onError(e.error.message));
  device.lost.then((info) => onError(`GPU device lost: ${info.message}`));

  const canvas = document.createElement('canvas');
  // Sits over the raster canvas but lets pointer events through to it.
  canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;display:none';
  document.body.appendChild(canvas);
  const context = canvas.getContext('webgpu');
  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device, format, alphaMode: 'opaque' });

  const [traceModule, filterModule, bloomModule, presentModule] = await Promise.all([
    compile(device, 'trace', traceShader),
    compile(device, 'filter', filterShader),
    compile(device, 'bloom', bloomShader),
    compile(device, 'present', presentShader),
  ]);
  const compute = (module) => device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'main' } });
  const fullScreen = (module, entryPoint, target) => device.createRenderPipelineAsync({
    layout: 'auto',
    vertex: { module, entryPoint: 'vertexMain' },
    fragment: { module, entryPoint, targets: [target] },
  });
  const additive = { color: { srcFactor: 'one', dstFactor: 'one' }, alpha: { srcFactor: 'one', dstFactor: 'one' } };
  const [tracePipeline, filterPipeline, presentPipeline, brightPipeline, downPipeline, upPipeline] = await Promise.all([
    compute(traceModule),
    compute(filterModule),
    fullScreen(presentModule, 'fragmentMain', { format }),
    fullScreen(bloomModule, 'bright', { format: BLOOM_FORMAT }),
    fullScreen(bloomModule, 'down', { format: BLOOM_FORMAT }),
    fullScreen(bloomModule, 'up', { format: BLOOM_FORMAT, blend: additive }),
  ]);

  let objects, lights;

  const buffer = (size, usage) => device.createBuffer({ size, usage: usage | GPUBufferUsage.COPY_DST });
  const frameBuffer = buffer(FRAME_BYTES, GPUBufferUsage.UNIFORM);
  const objectBuffer = buffer(CAPACITY * OBJECT_FLOATS * 4, GPUBufferUsage.STORAGE);
  const levels = Array.from({ length: FILTER_ITERATIONS }, (_, i) => {
    const b = buffer(16, GPUBufferUsage.UNIFORM);
    device.queue.writeBuffer(b, 0, new Uint32Array([1 << i, i, 0, 0]));
    return b;
  });

  const frameData = new ArrayBuffer(FRAME_BYTES);
  const frameF = new Float32Array(frameData), frameU = new Uint32Array(frameData);
  const objectData = new ArrayBuffer(CAPACITY * OBJECT_FLOATS * 4);
  const objectF = new Float32Array(objectData), objectU = new Uint32Array(objectData);

  const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
  let textures = [], views = [];
  let width = 0, height = 0, scale = 0.6;
  let screen = [], groups = null;
  let frame = 0, reset = true, stillFrames = 0, parity = 0;
  let lastCamera = null;
  const lastPose = new Float32Array(CAPACITY * 7);
  let posed = 0; // how many entries of lastPose are meaningful
  let changed = false;

  function refresh() {
    objects = describe(specs, meshes);
    // The core comes first in the list, so it is light 0, which the shader favours.
    lights = objects.map((_, i) => i).filter((i) => objects[i].kind === GLOW).slice(0, MAX_LIGHTS);
    posed = Math.min(posed, objects.length);
    changed = true;
  }
  refresh();

  function allocate(w, h) {
    screen.forEach((b) => b.destroy());
    width = w; height = h;
    const pixels = [0, 1].map(() => buffer(w * h * PIXEL_BYTES, GPUBufferUsage.STORAGE));
    const filtered = [0, 1].map(() => buffer(w * h * 16, GPUBufferUsage.STORAGE));
    screen = [...pixels, ...filtered];

    textures.forEach((t) => t.destroy());
    textures = Array.from({ length: BLOOM_LEVELS }, (_, i) => device.createTexture({
      size: [Math.max(1, w >> (i + 1)), Math.max(1, h >> (i + 1))],
      format: BLOOM_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    }));
    views = textures.map((t) => t.createView());

    const group = (pipeline, buffers) => device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: buffers.map((b, binding) => ({ binding, resource: { buffer: b } })),
    });
    // For passes that mix buffers, textures and samplers at given bindings.
    const bind = (pipeline, resources) => device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: Object.entries(resources).map(([binding, resource]) => ({ binding: Number(binding), resource })),
    });
    const sampled = (pipeline, level) => bind(pipeline, { 3: views[level], 4: sampler });
    const down = views.slice(1).map((_, i) => sampled(downPipeline, i));
    const up = views.slice(1).map((_, i) => sampled(upPipeline, i + 1));

    // One set per history parity: `now` is written this frame, the other read.
    groups = [0, 1].map((now) => ({
      trace: group(tracePipeline, [frameBuffer, objectBuffer, pixels[1 - now], pixels[now], filtered[0]]),
      filter: levels.map((level, i) =>
        group(filterPipeline, [frameBuffer, objectBuffer, pixels[now], filtered[i % 2], filtered[1 - (i % 2)], level])),
      present: bind(presentPipeline, {
        0: { buffer: frameBuffer }, 1: { buffer: pixels[now] }, 2: { buffer: filtered[0] }, 3: views[0], 4: sampler,
      }),
      bright: group(brightPipeline, [frameBuffer, pixels[now], filtered[0]]),
      down,
      up,
    }));
    reset = true;
  }

  function resize() {
    const fit = Math.min(scale, Math.sqrt(MAX_PIXELS / (innerWidth * innerHeight)));
    const w = Math.max(1, Math.floor(innerWidth * fit)), h = Math.max(1, Math.floor(innerHeight * fit));
    if (canvas.width !== innerWidth || canvas.height !== innerHeight) {
      canvas.width = innerWidth;
      canvas.height = innerHeight;
    }
    if (w === width && h === height) return;
    allocate(w, h);
  }

  function writeObjects() {
    let moved = changed;
    changed = false;
    objects.forEach((o, i) => {
      const at = i * OBJECT_FLOATS;
      const p = o.mesh.position, q = o.mesh.quaternion;
      const pose = [p.x, p.y, p.z, q.x, q.y, q.z, q.w];
      const old = reset || i >= posed ? pose : Array.from(lastPose.subarray(i * 7, i * 7 + 7));
      if (pose.some((v, k) => Math.abs(v - old[k]) > 1e-5)) moved = true;
      lastPose.set(pose, i * 7);

      objectF.set([p.x, p.y, p.z, o.bound, q.x, q.y, q.z, q.w, old[0], old[1], old[2]], at);
      objectU[at + 11] = o.shape;
      objectF.set([old[3], old[4], old[5], old[6], o.size[0], o.size[1] ?? 0, 0], at + 12);
      objectU[at + 19] = o.kind;
      objectF.set([...o.color, o.extra], at + 20);
    });
    posed = objects.length;
    device.queue.writeBuffer(objectBuffer, 0, objectData, 0, objects.length * OBJECT_FLOATS * 4);
    return moved;
  }

  // Camera position and image-plane basis: [pos, right, up, forward].
  function cameraBasis(camera) {
    camera.updateMatrixWorld();
    const e = camera.matrixWorld.elements;
    const tan = Math.tan((camera.fov * Math.PI) / 360);
    const x = tan * camera.aspect;
    return [
      e[12], e[13], e[14],
      e[0] * x, e[1] * x, e[2] * x,
      e[4] * tan, e[5] * tan, e[6] * tan,
      -e[8], -e[9], -e[10],
    ];
  }

  return {
    refresh,
    get samples() { return stillFrames + 1; },
    get resolution() { return `${width}×${height}`; },

    setVisible(visible) {
      canvas.style.display = visible ? 'block' : 'none';
      reset = true;
    },

    adjustScale(factor) {
      scale = Math.min(1, Math.max(0.25, scale * factor));
    },

    render(camera, bloom) {
      resize();
      const moved = writeObjects();
      const view = cameraBasis(camera);
      const old = reset || !lastCamera ? view : lastCamera;
      const still = !reset && !moved && view.every((v, i) => Math.abs(v - old[i]) < 1e-5);
      stillFrames = still ? stillFrames + 1 : 0;
      lastCamera = view;

      for (let v = 0; v < 4; v++) {
        frameF.set(view.slice(v * 3, v * 3 + 3), v * 4);
        frameF.set(old.slice(v * 3, v * 3 + 3), (v + 4) * 4);
      }
      frameU[3] = frame++;
      frameU[7] = objects.length;
      frameU[11] = lights.length;
      frameU[15] = still ? 1 : 0;
      frameU[19] = width;
      frameU[23] = height;
      frameU[27] = reset ? 1 : 0;
      frameU[31] = bloom ? 1 : 0;
      frameU.set(lights, 32);
      device.queue.writeBuffer(frameBuffer, 0, frameData);
      reset = false;

      const set = groups[parity];
      parity = 1 - parity;
      const gx = Math.ceil(width / 8), gy = Math.ceil(height / 8);
      const encoder = device.createCommandEncoder();
      const work = encoder.beginComputePass();
      work.setPipeline(tracePipeline);
      work.setBindGroup(0, set.trace);
      work.dispatchWorkgroups(gx, gy);
      work.setPipeline(filterPipeline);
      for (const group of set.filter) {
        work.setBindGroup(0, group);
        work.dispatchWorkgroups(gx, gy);
      }
      work.end();

      const draw = (view, pipeline, group, loadOp = 'clear') => {
        const target = encoder.beginRenderPass({ colorAttachments: [{ view, loadOp, storeOp: 'store' }] });
        target.setPipeline(pipeline);
        target.setBindGroup(0, group);
        target.draw(3);
        target.end();
      };
      if (bloom) {
        draw(views[0], brightPipeline, set.bright);
        for (let i = 1; i < BLOOM_LEVELS; i++) draw(views[i], downPipeline, set.down[i - 1]);
        // 'load' keeps each level's own content under what is added to it.
        for (let i = BLOOM_LEVELS - 2; i >= 0; i--) draw(views[i], upPipeline, set.up[i], 'load');
      }
      draw(context.getCurrentTexture().createView(), presentPipeline, set.present);
      device.queue.submit([encoder.finish()]);
    },

    // Resolves when submitted frames finish, so the caller can avoid queueing more.
    idle: () => device.queue.onSubmittedWorkDone(),
  };
}
