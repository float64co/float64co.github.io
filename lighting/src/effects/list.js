// The optional raster effects, in menu order. All start switched off.
// `webgpu` marks those that need the WebGPU post-processing path.
export const EFFECTS = [
  { group: 'Lighting', items: [
    { key: 'shafts', label: 'Light shafts', webgpu: true },
    { key: 'glowLights', label: 'Light from glowing objects' },
    { key: 'probe', label: 'Live reflection probe' },
    { key: 'caustics', label: 'Fake caustics' },
  ] },
  { group: 'Shadows and surfaces', items: [
    { key: 'contact', label: 'Contact shadows', webgpu: true },
    { key: 'softShadows', label: 'Softer shadows', webgpu: true },
    { key: 'sunShadows', label: 'Sun shadows' },
    { key: 'sss', label: 'Subsurface scattering (wax)' },
    { key: 'iridescence', label: 'Iridescence (chrome)' },
  ] },
  { group: 'Particles', items: [
    { key: 'particles', label: 'Orbiting dust', webgpu: true },
  ] },
  { group: 'Camera', items: [
    { key: 'dof', label: 'Depth of field', webgpu: true },
    { key: 'motionBlur', label: 'Motion blur', webgpu: true },
    { key: 'flare', label: 'Lens flare', webgpu: true },
    { key: 'exposure', label: 'Auto exposure', webgpu: true },
  ] },
];

export const defaultSettings = () =>
  Object.fromEntries(EFFECTS.flatMap((g) => g.items.map((item) => [item.key, false])));
