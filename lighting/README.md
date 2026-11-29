# Lighting: a lighting and physics toy

Things orbit a glowing glass cube. Grab anything and throw it.

No build step. Copy this folder anywhere a static server can reach it (GitHub Pages
included) and open `index.html` over HTTP. Opening the file directly from disk won't work.

    python3 -m http.server 8000   # then http://localhost:8000

## Layout

- `src/world.js`: scene description shared by renderer and physics
- `src/simulation.js`, `src/physics.worker.js`: Rapier (WASM) physics in a Web Worker
- `src/scene.js`: materials and lights
- `src/interaction.js`: picking, dragging, camera
- `src/pipeline.js`: screen-space GI and AO, reflections, temporal AA, bloom
- `src/tracer/`: WebGPU compute path tracer with temporal and spatial denoising (press T)
- `src/effects/`, `src/menu.js`: optional raster effects and GPU-compute dust, off by default (press M)
- `src/detect.js`: startup timing that picks 36 or 64 objects
- `src/main.js`: renderer and frame loop
- `lib/`: three.js 0.187.0 and Rapier 0.21.0 (compat build), with their licences

## Roadmap

1. Orbit physics, picking, throwing, camera (done)
2. Raster lighting: ambient occlusion, screen-space reflections and GI, temporal AA (done)
3. Compute-shader path tracer with denoising, switchable with the raster mode (done)
4. GPU particles, light shafts, polish (done)
