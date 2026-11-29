import * as THREE from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

export function createInteraction(canvas, camera, meshes, send) {
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  const plane = new THREE.Plane();
  const normal = new THREE.Vector3();
  const point = new THREE.Vector3();
  let dragging = null; // pointerId of the active drag
  let held = null;     // the mesh being dragged

  function aim(e) {
    const rect = canvas.getBoundingClientRect();
    pointer.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(pointer, camera);
  }

  const pick = () => raycaster.intersectObjects(meshes, false)[0];

  function sendTarget() {
    if (raycaster.ray.intersectPlane(plane, point)) send({ type: 'drag', point: point.toArray() });
  }

  // These listeners are registered before OrbitControls adds its own, so
  // disabling the controls here stops the camera moving during an object drag.
  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || dragging !== null) return;
    aim(e);
    const hit = pick();
    if (!hit) return;
    dragging = e.pointerId;
    held = hit.object;
    controls.enabled = false;
    canvas.setPointerCapture(e.pointerId);
    plane.setFromNormalAndCoplanarPoint(camera.getWorldDirection(normal), hit.point);
    send({ type: 'grab', index: hit.object.userData.index, point: hit.point.toArray() });
    canvas.style.cursor = 'grabbing';
  });

  canvas.addEventListener('pointermove', (e) => {
    if (dragging === null) {
      aim(e);
      canvas.style.cursor = pick() ? 'grab' : 'default';
    } else if (e.pointerId === dragging) {
      aim(e);
      sendTarget();
    }
  });

  function release(e) {
    if (e.pointerId !== dragging) return;
    dragging = null;
    held = null;
    controls.enabled = true;
    send({ type: 'release' });
    canvas.style.cursor = 'default';
  }
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
  canvas.addEventListener('lostpointercapture', release);

  canvas.addEventListener('wheel', (e) => {
    if (dragging === null) return;
    e.preventDefault();
    // Slide the drag plane toward or away from the camera.
    plane.constant += Math.sign(e.deltaY) * 0.6;
    aim(e);
    sendTarget();
  }, { passive: false });

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.enablePan = false;
  controls.minDistance = 4;
  controls.maxDistance = 45;
  controls.heldMesh = () => held;
  return controls;
}
