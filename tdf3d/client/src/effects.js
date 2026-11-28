// Two cheap tricks for light: soft dark patches under cars and people, so that
// they sit on the ground, and a glow around anything that shines.
import * as THREE from 'three';

// A round patch, solid in the middle and fading to nothing at the edge.
function roundel(size = 32) {
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2) / (size / 2);
      const v = Math.round(255 * Math.min(1, Math.max(0, (1 - d) * 1.8)));
      data.set([v, v, v, 255], (y * size + x) * 4);
    }
  const texture = new THREE.DataTexture(data, size, size);
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

export function createBlobs(scene, most = 3000) {
  const mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({
      color: 0x000000, alphaMap: roundel(), transparent: true, opacity: 0.5, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -8, polygonOffsetUnits: -32,
    }), most);
  mesh.frustumCulled = false;
  mesh.count = 0;
  scene.add(mesh);
  const matrix = new THREE.Matrix4();
  const position = new THREE.Vector3();
  const rotation = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  let count = 0;
  return {
    mesh,
    begin() { count = 0; },
    // width and length in metres; (hx, hz): which way the length runs.
    add(x, y, z, width, length, hx = 0, hz = 1) {
      if (count >= most) return;
      rotation.setFromAxisAngle(up, Math.atan2(hx, hz));
      mesh.setMatrixAt(count++, matrix.compose(position.set(x, y, z), rotation, scale.set(width, 1, length)));
    },
    end() {
      mesh.count = count;
      mesh.instanceMatrix.needsUpdate = true;
    },
  };
}

const VERTEX = `
  attribute vec3 tint;
  attribute vec3 facing;
  attribute float size;
  uniform float halfHeight;
  uniform float fogNear;
  uniform float fogFar;
  varying vec3 vTint;
  void main() {
    vec3 toCamera = normalize(cameraPosition - position);
    // A headlamp is only seen from in front of it.
    float shows = dot(facing, facing) > 0.5 ? smoothstep(0.0, 0.5, dot(facing, toCamera)) : 1.0;
    // Drawn a little nearer than the lamp, so that the lamp itself doesn't hide it.
    vec4 view = viewMatrix * vec4(position + toCamera * 0.45, 1.0);
    gl_Position = projectionMatrix * view;
    shows *= 1.0 - smoothstep(fogNear, fogFar, -view.z);
    gl_PointSize = shows > 0.0 ? clamp(size * projectionMatrix[1][1] * halfHeight / max(-view.z, 0.1), 2.0, 256.0) : 0.0;
    vTint = tint * shows;
  }
`;
const FRAGMENT = `
  varying vec3 vTint;
  void main() {
    float d = length(gl_PointCoord - 0.5) * 2.0;
    float glow = max(0.0, 1.0 - d);
    gl_FragColor = vec4(vTint * glow * glow, 1.0);
    #include <colorspace_fragment>
  }
`;

export function createGlows(scene, most = 8000) {
  const geometry = new THREE.BufferGeometry();
  const attribute = (name, width) => {
    const a = new THREE.BufferAttribute(new Float32Array(most * width), width);
    a.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute(name, a);
    return a;
  };
  const position = attribute('position', 3);
  const tint = attribute('tint', 3);
  const facing = attribute('facing', 3);
  const size = attribute('size', 1);
  const uniforms = { halfHeight: { value: 400 }, fogNear: { value: 500 }, fogFar: { value: 1600 } };
  const points = new THREE.Points(geometry, new THREE.ShaderMaterial({
    uniforms, vertexShader: VERTEX, fragmentShader: FRAGMENT,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  }));
  points.frustumCulled = false;
  const buffer = new THREE.Vector2();
  points.onBeforeRender = (renderer) => {
    uniforms.halfHeight.value = renderer.getDrawingBufferSize(buffer).y / 2;
    uniforms.fogNear.value = scene.fog?.near ?? 1e5;
    uniforms.fogFar.value = scene.fog?.far ?? 2e5;
  };
  geometry.setDrawRange(0, 0);
  scene.add(points);
  const colour = new THREE.Color();
  let count = 0;
  return {
    points,
    get count() { return count; },
    begin() { count = 0; },
    // size: metres across. (fx, fz): the way it shines, or neither for all round.
    add(x, y, z, hex, metres, strength = 1, fx = 0, fz = 0) {
      if (count >= most) return;
      colour.set(hex);
      position.setXYZ(count, x, y, z);
      tint.setXYZ(count, colour.r * strength, colour.g * strength, colour.b * strength);
      facing.setXYZ(count, fx, 0, fz);
      size.setX(count++, metres);
    },
    end() {
      geometry.setDrawRange(0, count);
      for (const a of [position, tint, facing, size]) {
        a.clearUpdateRanges();
        a.addUpdateRange(0, count * a.itemSize);
        a.needsUpdate = true;
      }
    },
  };
}
