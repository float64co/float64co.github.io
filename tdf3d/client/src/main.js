import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { SEED } from './city.js';
import { gridMap } from './maps/grid.js';
import { createGarage } from './garage.js';
import { createConsole } from './console.js';
import { createCommands } from './commands.js';
import { createVariables } from './variables.js';
import { createFps } from './fps.js';
import { createRubble } from './rubble.js';
import { createPerf } from './perf.js';
import { createPerfChart } from './perf-chart.js';
import { createTraffic } from './traffic.js';
import { createCamera } from './camera.js';
import { createCombat } from './combat.js';
import { createIntro } from './intro.js';
import { carjack } from './carjack.js';
import { createRadio } from './radio.js';
import { createFitter } from './fit-text.js';
import { createEnding } from './ending.js';
import { MAX_LEVEL, starsOf } from './wanted.js';
import { createClock } from './clock.js';
import { createSky } from './sky.js';
import { createLighting } from './lighting.js';
import { createHeadlights } from './headlights.js';
import { PLAYER_HP } from './weapons.js';

const STEP = 1 / 60;
const USUAL_MUSIC = 0.6; // volume M brings music up to from silence
const hud = document.getElementById('hud');
const wantedStars = document.getElementById('wanted');
const gangStars = document.getElementById('gang-wanted');
const ammoCount = document.getElementById('ammo');
const hpCount = document.getElementById('hp');
const radioPanel = document.getElementById('radio');
const radioStation = document.getElementById('radio-station');
const radioTrack = document.getElementById('radio-track');
// A long track name is drawn smaller, so that all of it shows.
const trackFitter = createFitter(radioTrack, 24); // as in index.html

await RAPIER.init();
// Real London, or (with ?map=square) the square made-up city.
let map;
if (new URLSearchParams(globalThis.location?.search).get('map') === 'square') {
  map = gridMap();
} else {
  const [{ londonMap }, reply] = await Promise.all([import('./maps/london.js'), fetch('london/map.json')]);
  map = londonMap(await reply.json());
}
const physics = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
physics.timestep = STEP;

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
document.body.append(renderer.domElement);

const scene = new THREE.Scene();
const sky = createSky(scene);
const headlights = createHeadlights(scene);
const clock = createClock();

const camera = new THREE.PerspectiveCamera(65, innerWidth / innerHeight, 1);
let drawDistance;
const view = {
  get: () => drawDistance,
  set(metres) {
    drawDistance = metres;
  },
};
view.set(1600);
addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

const world = map.build(scene, physics);
const traffic = createTraffic(scene, physics, SEED, map);
const lighting = createLighting(renderer, sky, traffic);
traffic.squad.enabled = true; // var_squad=0 sends them home
traffic.gang.enabled = true;  // var_gang=0 clears them off
traffic.police.settings.immunity = true; // police go only for the gang; var_police_immunity=0 brings them for you too
const rubble = createRubble(scene, physics, world.buildings, world.chunkMaterial);
traffic.attach(rubble);
const garage = createGarage(scene, physics, map.start, 'car',
  (spot) => traffic.clearNear(spot), map.roadSpot);

const fps = createFps(document.getElementById('fps'));
// No sound where there is nothing to play it with.
const radio = createRadio(globalThis.Audio ? new Audio()
  : { paused: true, play() {}, pause() {}, addEventListener() {} });
// Music starts off; the pause menu's slider (or var_volume) turns it up.
radio.volume = 0;
radio.on = false;
fetch('music/tracks.json').then((reply) => reply.json()).then((list) => radio.load(list)).catch(() => {});
const perf = createPerf(document.getElementById('perf'), renderer, undefined,
  createPerfChart(document.getElementById('perf-chart')));
// How sharp to draw: 1 is the usual, lower is quicker for the graphics card.
const USUAL = Math.min(devicePixelRatio, 2);
let sharpness = 1;
const resolution = {
  get: () => sharpness,
  set(value) {
    sharpness = value;
    renderer.setPixelRatio(USUAL * value);
    renderer.setSize(innerWidth, innerHeight);
  },
};
const keys = new Set();
const chase = createCamera(camera, physics);
const combat = createCombat(scene, camera, physics, traffic);
const crosshair = document.getElementById('crosshair');
const player = { hp: PLAYER_HP };
const walking = () => (garage.current.name === 'on foot' ? garage.current : null);
let scrolled = 0;
let notice = '';
let noticeUntil = 0;
const ending = createEnding({
  words: document.getElementById('verdict'), screen: renderer.domElement, garage, traffic, player, site: map.site,
});
// Click the game to capture the pointer, Esc to let it go. It stays captured
// from foot to vehicle and back. Only the console borrows it.
const canvas = renderer.domElement;
// Browsers refuse for a moment after Esc; another click will do it.
const captureMouse = () => canvas.requestPointerLock()?.catch(() => {});
let borrowed = false; // the console took the pointer and should give it back
// Without the mouse the game is paused, behind a menu. The console is the
// exception: opened during play, the world carries on behind it.
const menu = document.getElementById('menu');
// The map's data must be credited, and the info box is usually hidden.
document.getElementById('credit').textContent = map.credit ?? '';
const paused = () => document.pointerLockElement !== canvas && !(borrowed && devConsole.isOpen());
// The music slider in the pause menu: nothing is off, anything else plays in vehicles.
const musicSlider = document.getElementById('music-volume');
const musicLevel = document.getElementById('music-level');
const showMusic = () => {
  const percent = Math.round(radio.on ? radio.volume * 100 : 0);
  if (Number(musicSlider.value) !== percent) musicSlider.value = percent;
  musicSlider.style.setProperty?.('--fill', `${percent}%`);
  musicLevel.textContent = percent ? `${percent}%` : 'off';
};
musicSlider.addEventListener('input', () => {
  radio.volume = Number(musicSlider.value) / 100;
  radio.on = radio.volume > 0;
  showMusic();
});
// Not a click on the game: it must not take the mouse.
document.getElementById('menu-music').addEventListener('click', (e) => e.stopPropagation());
const devConsole = createConsole(
  createCommands({ garage, half: map.half }), createVariables({ garage, view, fps, traffic, clock, perf, resolution, radio, lighting, rubble }), (open) => {
  keys.clear();
  if (open) {
    borrowed = Boolean(document.pointerLockElement);
    if (borrowed) document.exitPointerLock();
  } else if (borrowed) captureMouse();
  });
for (const target of [canvas, menu]) {
  target.addEventListener('click', () => {
    if (!devConsole.isOpen() && !document.pointerLockElement) captureMouse();
  });
}
// Scroll to change weapon, on foot. Trackpads send bursts, so limit the rate.
addEventListener('wheel', (e) => {
  if (paused() || devConsole.isOpen() || !walking() || !e.deltaY) return;
  if (performance.now() - scrolled < 150) return;
  scrolled = performance.now();
  combat.arsenal.cycle(e.deltaY);
  trigger = false; // a new weapon needs a new pull
});
// Left click fires once the mouse is captured; automatic weapons keep firing
// for as long as it is held.
let trigger = false;
const release = () => { trigger = false; };
addEventListener('mouseup', (e) => { if (e.button === 0) release(); });
addEventListener('blur', release);
// On the document: that is where the browser sends it.
document.addEventListener('pointerlockchange', () => {
  release();
  if (document.pointerLockElement !== canvas) keys.clear();
});
// Not while looking over your shoulder: shots go where you were facing.
const canShoot = () => document.pointerLockElement === canvas && walking() && !walking().down
  && !keys.has('KeyC') && !ending.active && !devConsole.isOpen();
// With a gun out this fires it; bare handed it throws a punch.
function shoot() {
  const hit = combat.arsenal.weapon.magazine ? combat.fire(walking()) : combat.punch(walking());
  if (hit?.hp === undefined) return;
  notice = hit.hp ? `Target HP ${hit.hp}` : 'Target down';
  noticeUntil = performance.now() + 2000;
}
canvas.addEventListener('mousedown', (e) => {
  if (e.button === 2 && canShoot() && combat.arsenal.weapon.launches === 'charge') combat.detonate();
  if (e.button !== 0 || !canShoot()) return;
  trigger = true;
  shoot();
});
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
addEventListener('mousemove', (e) => {
  if (document.pointerLockElement !== canvas) return;
  // On foot it turns you; in a vehicle it swings the view round.
  if (garage.current.look) garage.current.look(e.movementX, e.movementY);
  else chase.orbit(e.movementX, e.movementY);
});
addEventListener('keydown', (e) => {
  if (paused() || devConsole.isOpen() || e.code === 'Backquote') return;
  keys.add(e.code);
  if (e.code === 'KeyR' && !e.repeat && walking() && !walking().down && !ending.active) combat.arsenal.reload();
  if (e.code === 'KeyV' && !e.repeat) chase.toggle(garage.current);
  // Any car can take to the air, and drop out of it again.
  if (e.code === 'KeyG' && !e.repeat && !ending.active) {
    const car = garage.current;
    car.setFlying?.(!car.flying);
  }
  if (e.code === 'KeyN' && !e.repeat && !walking()) radio.next();
  if (e.code === 'KeyB' && !e.repeat && !walking()) radio.nextStation();
  if (e.code === 'KeyM' && !e.repeat) {
    // From silence, M brings the music up to a usual level.
    if (radio.on) radio.on = false;
    else {
      if (!radio.volume) radio.volume = USUAL_MUSIC;
      radio.on = true;
    }
  }
  if (e.code === 'KeyF' && !e.repeat && !garage.current.down && !ending.active) {
    notice = carjack(garage, traffic) ? '' : garage.toggle() ?? '';
    noticeUntil = performance.now() + 2000;
  }
  if (e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
});
addEventListener('keyup', (e) => keys.delete(e.code));
addEventListener('blur', () => keys.clear());
const held = (...codes) => (codes.some((c) => keys.has(c)) ? 1 : 0);

let last = performance.now();
let pending = 0;
const intro = createIntro();
let warmed = false; // the first frame of the game is drawn behind the intro

let rawLast = performance.now();
renderer.setAnimationLoop((now) => {
  fps.frame(now);
  perf.frame();
  let frame = Math.min((now - last) / 1000, 0.1);
  last = now;
  const sincePrevious = now - rawLast;
  rawLast = now;
  if (intro && !intro.done) {
    intro.frame(frame);
    // Until the game can be seen through it, leave the machine to the intro.
    if (warmed && !intro.revealing) return;
    warmed = true;
    frame = 0; // the world waits until the intro is over
  }
  const stopped = paused();
  clock.hold(stopped); // no sunset while paused
  // What was on the screen stays for as long as the game was stopped.
  if (stopped) noticeUntil += sincePrevious;
  // Not over the intro, or over the console.
  if (!menu.hidden) showMusic();
  menu.hidden = !stopped || devConsole.isOpen() || Boolean(intro && !intro.done);
  if (stopped) {
    frame = 0;
    pending = 0;
  }
  pending += frame;
  // Fixed timestep: driving behaves the same at any frame rate.
  while (pending >= STEP) {
    perf.time('vehicle', () => garage.drive(ending.active ? { throttle: 0, strafe: 0, turn: 0, steer: 0, brake: true } : {
      throttle: held('KeyW', 'ArrowUp') - held('KeyS', 'ArrowDown'),
      steer: held('KeyA', 'ArrowLeft') - held('KeyD', 'ArrowRight'),
      // On foot, A/D step sideways and the arrows turn.
      strafe: held('KeyA') - held('KeyD'),
      turn: held('ArrowLeft') - held('ArrowRight'),
      thirdPerson: !chase.firstPerson,
      brake: keys.has('Space'),
      handbrake: keys.has('Space'),
      descend: held('ShiftLeft', 'ShiftRight') === 1,
      run: held('ShiftLeft', 'ShiftRight') === 1,
      suit: traffic.suit.on,
    }, STEP));
    perf.time('walls', () => world.update([garage.current, ...garage.parked.values(),
      ...traffic.wrecks.map((w) => w.car), ...traffic.police.cars(), ...traffic.gang.cars()].map((v) => v.body.translation())));
    perf.time('destruction', () => rubble.update(garage.current.body.translation()));
    perf.time('traffic+police', () => traffic.update(garage, STEP));
    ending.step(STEP, { damage: traffic.takeDamage(), busted: traffic.takeBusted() });
    if (ending.active) trigger = false;
    // Once nobody is after you, you recover.
    if (!traffic.wanted.level && !traffic.gang.roused && !ending.active) player.hp = Math.min(PLAYER_HP, player.hp + 5 * STEP);
    combat.step(garage, STEP);
    perf.time('physics', () => physics.step());
    perf.time('destruction', () => rubble.step(STEP));
    pending -= STEP;
  }
  const vehicle = garage.current;
  garage.sync();
  const { position, quaternion } = vehicle.mesh;
  if (position.y < -10) garage.reset();

  combat.arsenal.bottomless = traffic.suit.on;
  const armed = Boolean(combat.arsenal.weapon.magazine);
  combat.update(frame, walking(), chase.firstPerson);
  chase.update(vehicle, frame, armed, held('KeyC') === 1);
  if (!stopped) combat.ordnance.shake(camera);
  if (!canShoot()) trigger = false;
  else if (trigger && combat.arsenal.weapon.auto) shoot();
  crosshair.hidden = !(walking() && armed) || keys.has('KeyC');

  // Higher up: see further, and the sky darkens towards space.
  const height = Math.max(0, position.y);
  scene.fog.far = view.get() + height * 1.5;
  scene.fog.near = scene.fog.far * 0.35;
  camera.far = scene.fog.far * 1.05;
  camera.updateProjectionMatrix();

  const hour = clock.hour();
  const night = clock.night();
  sky.update(hour, camera, height);
  lighting.update(night);
  world.setNight(night);
  headlights.update(vehicle, night);
  rubble.draw();
  perf.time('prepare drawing', () => traffic.draw(position, night, frame));
  perf.render(() => renderer.render(scene, camera));
  const altitude = height > 3 ? `   alt ${Math.round(height)} m` : '';
  const { weapon, ammo, reloading } = combat.arsenal;
  const { bottomless } = combat.arsenal;
  // C4 does not run out: what matters is how much of it is lying about.
  const placed = weapon.launches === 'charge' ? `${combat.ordnance.charges.length} placed` : null;
  const carried = !walking() ? '' : placed ? `   ${weapon.name} ${placed}` : weapon.magazine
    ? `   ${weapon.name} ${bottomless ? '∞' : reloading ? 'reloading' : `${ammo}/${weapon.magazine}`}`
    : '   unarmed';
  const { condition } = vehicle;
  const carState = !condition ? '' : condition.burnt ? ' BURNT OUT' : condition.hp <= 0 ? ' ON FIRE, get out!'
    : ` ${Math.ceil(condition.hp)}%`;
  // With police immunity the stars mean nothing, so they are not shown.
  const shown = traffic.police.settings.immunity ? { level: 0, evading: null } : traffic.wanted;
  const { level, evading } = shown;
  hpCount.hidden = false;
  hpCount.textContent = Math.ceil(player.hp);
  // Rounds left in the magazine, out of how many it holds.
  ammoCount.hidden = !(walking() && weapon.magazine && !walking().down && !ending.active);
  ammoCount.textContent = ammoCount.hidden ? '' : placed ?? (bottomless ? '∞' : `${ammo} / ${weapon.magazine}`);
  ammoCount.style.opacity = reloading ? 0.45 : 1; // dimmed while reloading
  // Heard from any vehicle that is not a burnt out shell, once the intro is over.
  radio.update(!stopped && !walking() && !vehicle.condition?.burnt && !(intro && !intro.done));
  const { title } = radio;
  radioPanel.hidden = !title;
  radioStation.textContent = title ? radio.station : '';
  radioTrack.textContent = title ? `♪ ${title}` : '';
  if (title) trackFitter.fit(`${innerWidth} ${title}`);
  wantedStars.textContent = starsOf(level);
  // The gang's, in black, under those (or where they would be, if there are none to show).
  gangStars.textContent = starsOf(traffic.gang.wanted.level);
  const status = !level ? ''
    : traffic.police.arrest ? `\nbeing arrested ${Math.round(traffic.police.arrest * 100)}%`
    : traffic.police.pulling ? `\nbeing pulled out ${Math.round(traffic.police.pulling * 100)}%`
      : evading === null ? '' : `\nlosing them ${Math.ceil(evading)}s`;
  hud.hidden = !perf.isOn();
  hud.textContent = `${clock.label()}   HP ${Math.ceil(player.hp)}${traffic.suit.on ? '   VAPOUR SUIT' : ''}${carried}\n${vehicle.name}${carState}   ${Math.round(Math.abs(vehicle.speed()) * 2.236936)} mph${altitude}   ${map.label}\n`
    + `${vehicle.help}\nF get in/out${vehicle.name === 'on foot' ? ' · V view · hold C look back · scroll weapon · click fire/punch · right click detonate C4 · R reload' : ' · mouse look around · hold C look back · N next track · B station · M radio'} · \` console (var_vehicle=<name>)`
    + (traffic.squad.enabled ? `\nSquad${traffic.squad.suits ? ' (suited)' : ''}: ${traffic.squad.members.map((m) =>
      `${m.name} ${m.hp > 0 ? Math.ceil(m.hp) : 'down'}${m.reloading > 0 ? ' reloading' : ''}`).join(' · ')}` : '')
    + (traffic.gang.wanted.level ? `\nGang wanted ${'★'.repeat(traffic.gang.wanted.level)}` : '')
    + status + (now < noticeUntil && notice ? `\n${notice}` : '') + (map.credit ? `\n${map.credit}` : '');
});
