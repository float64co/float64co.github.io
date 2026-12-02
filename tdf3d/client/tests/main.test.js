// Boots src/main.js with a stand-in page and renderer, and runs some frames.
// Other tests never load main.js, so mistakes there would go unnoticed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, rm } from 'node:fs/promises';

function element() {
  const listeners = {};
  const children = new Map();
  return {
    listeners, hidden: true, textContent: '', value: '', scrollTop: 0, scrollHeight: 0, style: {},
    addEventListener: (type, fn) => (listeners[type] ??= []).push(fn),
    querySelector(selector) {
      if (!children.has(selector)) children.set(selector, element());
      return children.get(selector);
    },
    append() {}, replaceChildren() {}, focus() {}, blur() {}, scrollIntoView() {},
    requestPointerLock() {},
  };
}

test('the game starts, runs frames and handles getting out, switching and firing', async () => {
  const page = new Map();
  const listeners = {};
  const canvas = element();
  let loop;
  Object.assign(globalThis, {
    location: { search: '?map=square' }, // London has its own test
    Audio: class {
      paused = true;
      constructor() { globalThis.lastAudio = this; }
    play() { this.paused = false; return Promise.resolve(); }
      pause() { this.paused = true; }
      addEventListener() {}
    },
    fetch: async () => ({ json: async () => ['dnb/Night City.mp3'] }),
    innerWidth: 800, innerHeight: 600, devicePixelRatio: 1,
    addEventListener: (type, fn) => (listeners[type] ??= []).push(fn),
    document: {
      getElementById(id) {
        if (!page.has(id)) page.set(id, element());
        return page.get(id);
      },
      createElement: element,
      body: { append() {} },
      addEventListener() {},
      pointerLockElement: null,
      exitPointerLock() { this.releases = (this.releases ?? 0) + 1; },
    },
    testRenderer: {
      domElement: canvas, setPixelRatio() {}, setSize() {}, render() {},
      setAnimationLoop: (fn) => { loop = fn; },
    },
  });

  // The only change: there is no WebGL here.
  const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  const stubbed = source.replace(/new THREE\.WebGLRenderer\([^)]*\)/, 'globalThis.testRenderer');
  assert.notEqual(stubbed, source);
  const copy = new URL('../src/main.under-test.js', import.meta.url);
  await writeFile(copy, stubbed);
  try {
    await import(copy.href);
  } finally {
    await rm(copy);
  }

  let now = performance.now();
  const frames = (n) => { for (let i = 0; i < n; i++) loop(now += 1000 / 30); };
  const send = (target, type, event = {}) => {
    for (const fn of target[type] ?? []) fn({ preventDefault() {}, ...event });
  };
  const hud = () => page.get('hud').textContent;

  // Until the mouse is captured it is paused behind the menu, and silent.
  frames(10);
  const menu = () => page.get('menu');
  assert.ok(!menu().hidden);
  assert.ok(page.get('radio').hidden);
  send(listeners, 'keydown', { code: 'KeyF' });
  frames(10);
  assert.match(hud(), /car/, 'got out while paused');
  let asked = 0;
  canvas.requestPointerLock = () => { asked++; };
  send(menu().listeners, 'click');
  assert.equal(asked, 1, 'clicking the menu did not capture');
  document.pointerLockElement = canvas;
  frames(60);
  assert.ok(menu().hidden);
  assert.match(hud(), /HP 100[\s\S]*car/);
  // The music is off to begin with, and the pause menu's slider turns it on.
  assert.ok(page.get('radio').hidden, 'music playing with the slider at nothing');
  frames(1);
  assert.equal(Number(page.get('music-volume').value), 0);
  assert.equal(page.get('music-level').textContent, 'off');
  assert.ok(page.get('hud').hidden, 'the info box needs var_perf=1');
  assert.ok(!page.get('hp').hidden);
  assert.equal(String(page.get('hp').textContent), '100');
  // Raising it starts the music for vehicles, and the slider says how loud.
  const slider = page.get('music-volume');
  slider.value = 40;
  send(slider.listeners, 'input');
  frames(2);
  assert.ok(!page.get('radio').hidden, 'the slider did not start the music');
  assert.equal(page.get('music-level').textContent, '40%');
  assert.equal(globalThis.lastAudio?.volume ?? 0.4, 0.4);
  // Clicking the slider is not a click on the game.
  let taken = 0;
  canvas.requestPointerLock = () => { taken++; };
  document.pointerLockElement = null;
  send(page.get('menu-music').listeners, 'click', { stopPropagation() { taken = -100; } });
  assert.equal(taken, -100, 'the click was let through to the menu');
  document.pointerLockElement = canvas;
  assert.equal(page.get('radio-station').textContent, 'Amen FM');
  assert.equal(page.get('radio-track').textContent, '♪ Night City');
  assert.doesNotMatch(hud(), /Night City|Amen FM/);
  send(listeners, 'keydown', { code: 'KeyF' });
  send(listeners, 'keyup', { code: 'KeyF' });
  frames(10);
  assert.match(hud(), /unarmed[\s\S]*on foot/);
  // The radio has its own place, and is not heard on foot.
  assert.ok(page.get('radio').hidden);
  // Unarmed, and in a car, there is no count.
  assert.ok(page.get('ammo').hidden);
  // Getting back into the car keeps hold of the mouse.
  document.pointerLockElement = canvas;
  for (const getting of [/car/, /on foot/]) {
    send(listeners, 'keyup', { code: 'KeyF' });
    send(listeners, 'keydown', { code: 'KeyF' });
    frames(10);
    assert.match(hud(), getting);
  }
  send(listeners, 'keyup', { code: 'KeyF' });
  assert.equal(document.releases ?? 0, 0);

  // In a car, a click captures it too, and the console only borrows it.
  send(listeners, 'keydown', { code: 'KeyF' });
  send(listeners, 'keyup', { code: 'KeyF' });
  frames(10);
  assert.match(hud(), /car/);
  let requests = 0;
  canvas.requestPointerLock = () => { requests++; };
  document.pointerLockElement = null;
  send(canvas.listeners, 'click');
  assert.equal(requests, 1, 'clicking in a car did not capture');
  document.pointerLockElement = canvas;
  const backquote = () => send(listeners, 'keydown', { code: 'Backquote' });
  backquote();
  assert.equal(document.releases, 1, 'the console needs the pointer');
  document.pointerLockElement = null;
  frames(1);
  assert.ok(menu().hidden, 'the menu covered the console');
  backquote();
  assert.equal(requests, 2, 'not given back');
  frames(1);
  assert.ok(!menu().hidden, 'no menu when the browser has not given it back');
  document.pointerLockElement = canvas;
  send(listeners, 'keydown', { code: 'KeyF' });
  send(listeners, 'keyup', { code: 'KeyF' });
  frames(10);
  assert.match(hud(), /on foot/);
  send(listeners, 'wheel', { deltaY: 100 });
  frames(10);
  assert.match(hud(), /Glock 17 17\/17/);
  const ammo = () => page.get('ammo');
  assert.equal(ammo().textContent, '17 / 17');
  assert.ok(!ammo().hidden);
  document.pointerLockElement = canvas;
  send(canvas.listeners, 'mousedown', { button: 0 });
  send(listeners, 'keydown', { code: 'KeyW' });
  send(listeners, 'keydown', { code: 'KeyV' });
  frames(10);
  assert.match(hud(), /Glock 17 16\/17/);
  assert.equal(ammo().textContent, '16 / 17');
  send(listeners, 'keydown', { code: 'KeyR' });
  send(listeners, 'keyup', { code: 'KeyR' });
  frames(2);
  assert.match(hud(), /Glock 17 reloading[\s\S]*on foot/);
  frames(60);
  assert.equal(ammo().textContent, '17 / 17');
  send(canvas.listeners, 'mousedown', { button: 0 });
  send(listeners, 'mouseup', { button: 0 });
  frames(2);
  // Firing earns a star, shown on its own rather than in the HUD. Police go only
  // for the gang to begin with, so it is not shown until they are asked to come.
  assert.equal(page.get('wanted').textContent, '', 'stars shown with police immunity, which is on to begin with');
  const consoleInput = page.get('console').querySelector('input');
  consoleInput.value = 'var_police_immunity=0';
  send(consoleInput.listeners, 'keydown', { code: 'Enter' });
  frames(2);
  assert.equal(page.get('wanted').textContent, '★☆☆☆☆');
  assert.doesNotMatch(hud(), /★/);

  // Holding the button: the Glock stays at one shot, the BRN-180 keeps going.
  frames(30);
  assert.match(hud(), /Glock 17 16\/17/);
  send(listeners, 'mouseup', { button: 0 });
  await new Promise((resolve) => setTimeout(resolve, 200));
  send(listeners, 'wheel', { deltaY: 100 });
  frames(10);
  assert.match(hud(), /BRN-180 30\/30/);
  send(canvas.listeners, 'mousedown', { button: 0 });
  frames(29); // with the first shot, one second at 10 rounds a second
  const left = Number(/BRN-180 (\d+)\/30/.exec(hud())[1]);
  assert.ok(left >= 19 && left <= 21, `${left} left after a second`);
  assert.equal(ammo().textContent, `${left} / 30`);
  send(listeners, 'mouseup', { button: 0 });
  frames(1);
  const after = hud().match(/BRN-180 \d+/)[0];
  frames(30);
  assert.ok(hud().includes(after), 'still firing after release');
});

test('police immunity is on to begin with, and hides the wanted stars', async () => {
  const page = new Map();
  const listeners = {};
  const canvas = element();
  let loop;
  Object.assign(globalThis, {
    location: { search: '?map=square' },
    Audio: class { paused = true; play() { return Promise.resolve(); } pause() {} addEventListener() {} },
    fetch: async () => ({ json: async () => [] }),
    innerWidth: 800, innerHeight: 600, devicePixelRatio: 1,
    addEventListener: (type, fn) => (listeners[type] ??= []).push(fn),
    document: {
      getElementById(id) {
        if (!page.has(id)) page.set(id, element());
        return page.get(id);
      },
      createElement: element,
      body: { append() {} },
      addEventListener() {},
      pointerLockElement: canvas,
      exitPointerLock() {},
    },
    testRenderer: {
      domElement: canvas, setPixelRatio() {}, setSize() {}, render() {},
      setAnimationLoop: (fn) => { loop = fn; },
    },
  });
  const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  const copy = new URL('../src/main.immunity-under-test.js', import.meta.url);
  await writeFile(copy, source.replace(/new THREE\.WebGLRenderer\([^)]*\)/, 'globalThis.testRenderer'));
  try {
    await import(copy.href);
  } finally {
    await rm(copy);
  }
  let now = performance.now();
  const frames = (n) => { for (let i = 0; i < n; i++) loop(now += 1000 / 30); };
  const send = (target, type, event = {}) => { for (const fn of target[type] ?? []) fn({ preventDefault() {}, ...event }); };
  frames(30);
  // Out of the car, with a gun, firing: a star.
  send(listeners, 'keydown', { code: 'KeyF' });
  send(listeners, 'keyup', { code: 'KeyF' });
  frames(10);
  send(listeners, 'wheel', { deltaY: 100 });
  frames(10);
  send(canvas.listeners, 'mousedown', { button: 0 });
  frames(5);
  const stars = () => page.get('wanted').textContent;
  // Police immunity is on to begin with, so the star earned is not shown.
  assert.equal(stars(), '', `stars shown: "${stars()}"`);
  // Through the console, as a player would: shown once the police are to come for you, hidden again with immunity.
  const type = (line) => {
    const input = page.get('console').querySelector('input');
    input.value = line;
    send(input.listeners, 'keydown', { code: 'Enter' });
  };
  type('var_police_immunity=0');
  frames(2);
  assert.ok(stars().startsWith('★'), 'stars did not appear');
  type('var_police_immunity=1');
  frames(2);
  assert.equal(stars(), '', 'stars shown with police immunity');
});
