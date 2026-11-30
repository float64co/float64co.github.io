import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { Destruction, MATERIALS } from './destruction.js';
import { buildLevel } from './level.js';
import { Player } from './player.js';
import { Weapons, WEAPONS } from './weapons.js';
import { Viewmodel } from './viewmodels.js';
import { Effects } from './effects.js';
import { Audio } from './audio.js';

const STEP = 1 / 60;
const MAX_INSTANCES = 6000;
const $ = (id) => document.getElementById(id);

await RAPIER.init();

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
renderer.shadowMap.enabled = true;
renderer.autoClear = false;
document.body.prepend(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x9fc3e0);
scene.fog = new THREE.Fog(0x9fc3e0, 45, 110);
const camera = new THREE.PerspectiveCamera(80, 1, 0.05, 200);

scene.add(new THREE.HemisphereLight(0xdfeeff, 0x6b5d4a, 1.4));
const sun = new THREE.DirectionalLight(0xfff1d6, 2.2);
sun.position.set(18, 30, 14);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -25, right: 25, top: 25, bottom: -25, far: 80 });
sun.shadow.normalBias = 0.03;
scene.add(sun);

const ground = new THREE.Mesh(new THREE.PlaneGeometry(200, 200), new THREE.MeshStandardMaterial({ color: 0x5d6b4c, roughness: 1 }));
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
scene.add(ground);

// Every chunk is one instance of a unit box: a single draw call for the whole level.
const chunkMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ roughness: 0.85 }), MAX_INSTANCES);
chunkMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
chunkMesh.castShadow = chunkMesh.receiveShadow = true;
chunkMesh.frustumCulled = false;
scene.add(chunkMesh);

const effects = new Effects(scene);
const audio = new Audio();
const viewmodel = new Viewmodel();

let world, destruction, player, weapons;

function reset() {
  weapons?.reset();
  world?.free();
  world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  world.timestep = STEP;
  world.createCollider(RAPIER.ColliderDesc.cuboid(100, 1, 100).setTranslation(0, -1, 0));
  destruction = new Destruction(world);
  buildLevel(destruction);
  destruction.onShatter = (at, chunk) => effects.dust(at, 4, MATERIALS[chunk.material].color, 0.5, 1.5);
  const keys = player?.keys;
  player = new Player(world, camera);
  if (keys) player.keys = keys;
  weapons = new Weapons({ scene, world, destruction, player, camera, effects, audio, viewmodel });
  world.step();
}

const matrix = new THREE.Matrix4(), position = new THREE.Vector3(), scale = new THREE.Vector3();
const quaternion = new THREE.Quaternion(), color = new THREE.Color();

function syncChunks() {
  let i = 0;
  for (const chunk of destruction.chunks) {
    if (i >= MAX_INSTANCES) break;
    destruction.pose(chunk, position, quaternion);
    scale.copy(chunk.half).multiplyScalar(2).subScalar(0.008);
    chunkMesh.setMatrixAt(i, matrix.compose(position, quaternion, scale));
    const def = MATERIALS[chunk.material];
    const shade = 0.55 + 0.45 * (chunk.hp / def.hp);
    const variation = 0.92 + 0.08 * Math.abs(Math.sin(chunk.half.x * 91 + chunk.localPos.x * 13 + chunk.pos.x * 7 + chunk.pos.y * 17 + chunk.pos.z * 29));
    chunkMesh.setColorAt(i, color.set(def.color).multiplyScalar(shade * variation));
    i++;
  }
  chunkMesh.count = i;
  chunkMesh.instanceMatrix.needsUpdate = true;
  if (chunkMesh.instanceColor) chunkMesh.instanceColor.needsUpdate = true;
}

function resize() {
  renderer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  viewmodel.resize(camera.aspect);
}
addEventListener('resize', resize);

// Input
let firing = false;
const locked = () => document.pointerLockElement === renderer.domElement;
$('menu').addEventListener('click', () => {
  audio.start();
  renderer.domElement.requestPointerLock();
});
document.addEventListener('pointerlockchange', () => {
  $('menu').hidden = locked();
  if (!locked()) { firing = false; player.keys.clear(); }
});
addEventListener('mousemove', (e) => { if (locked()) player.look(e.movementX, e.movementY); });
addEventListener('mousedown', (e) => {
  if (!locked()) return;
  if (e.button === 0) { firing = true; weapons.fire(); }
  if (e.button === 2) weapons.alt();
});
addEventListener('mouseup', (e) => { if (e.button === 0) firing = false; });
addEventListener('contextmenu', (e) => e.preventDefault());
addEventListener('wheel', (e) => {
  if (locked()) weapons.select((weapons.index + Math.sign(e.deltaY) + WEAPONS.length) % WEAPONS.length);
});
addEventListener('keydown', (e) => {
  if (!locked()) return;
  if (e.code === 'Space') e.preventDefault();
  player.keys.add(e.code);
  if (e.repeat) return;
  if (e.code.startsWith('Digit')) weapons.select(Number(e.code.slice(5)) - 1);
  if (e.code === 'KeyR') weapons.reload();
  if (e.code === 'KeyF') weapons.detonate();
  if (e.code === 'KeyT') reset();
});
addEventListener('keyup', (e) => player.keys.delete(e.code));

let hudText = '';
function updateHud(fps) {
  const w = weapons.current;
  const ammo = w.id === 'c4' ? `${weapons.charges.length} PLACED` : weapons.reloading > 0 ? 'RELOADING' : `${weapons.ammo[weapons.index]} / ${w.mag}`;
  const hint = w.id === 'c4' ? 'LMB throw · RMB / F detonate' : 'LMB fire · R reload';
  const stats = `${fps.toFixed(0)} fps · ${destruction.chunks.size} chunks · ${destruction.clusters.size} bodies`;
  const text = `${weapons.index}|${ammo}|${stats}`;
  if (text === hudText) return;
  hudText = text;
  $('weapon').textContent = w.name;
  $('ammo').textContent = ammo;
  $('hint').textContent = hint;
  $('stats').textContent = stats;
  [...$('slots').children].forEach((el, i) => el.classList.toggle('active', i === weapons.index));
  $('crosshair').className = w.id;
}

function tick(dt) {
  if (firing && weapons.current.id === 'shotgun') weapons.fire();
  player.step(dt);
  weapons.step(dt);
  world.step();
  destruction.update(dt);
}

let last = performance.now(), accumulator = 0, fps = 60;
function frame(now) {
  const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
  last = now;
  fps += ((dt > 0 ? 1 / dt : fps) - fps) * 0.05;
  const running = locked() || window.__autorun;
  if (running) {
    accumulator += dt;
    // Cap catch-up so a slow frame can't spiral.
    for (let n = 0; accumulator >= STEP && n < 4; n++, accumulator -= STEP) tick(STEP);
    accumulator = Math.min(accumulator, STEP);
    effects.update(dt, renderer.domElement.height);
    const v = player.velocity;
    viewmodel.update(dt, player.grounded && Math.hypot(v.x, v.z) > 1, weapons.reloading > 0);
  }
  player.updateCamera(accumulator / STEP, running ? effects.trauma : 0);
  syncChunks();
  updateHud(fps);
  renderer.clear();
  renderer.render(scene, camera);
  renderer.clearDepth();
  renderer.render(viewmodel.scene, viewmodel.camera);
}

reset();
resize();
viewmodel.update(1, false, false);
renderer.setAnimationLoop(frame);
// Handle for debugging from the console.
window.__game = { get player() { return player; }, get weapons() { return weapons; }, get destruction() { return destruction; }, reset };
