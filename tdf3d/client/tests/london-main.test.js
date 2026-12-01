// Boots src/main.js as the browser would with a plain address: on the London map.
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

test('the game starts in London, with police, squad and the map credit', async () => {
  const page = new Map();
  const listeners = {};
  const canvas = element();
  let loop;
  const data = JSON.parse(await readFile(new URL('../public/london/map.json', import.meta.url)));
  Object.assign(globalThis, {
    Audio: class { paused = true; play() { return Promise.resolve(); } pause() {} addEventListener() {} },
    location: { search: '' },
    fetch: async (url) => ({ json: async () => (url.includes('london') ? data : []) }),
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
      pointerLockElement: canvas, // captured, so not paused
      exitPointerLock() {},
    },
    testRenderer: {
      domElement: canvas, setPixelRatio() {}, setSize() {}, render() {},
      setAnimationLoop: (fn) => { loop = fn; },
    },
  });
  const source = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  const copy = new URL('../src/main.london-under-test.js', import.meta.url);
  await writeFile(copy, source.replace(/new THREE\.WebGLRenderer\([^)]*\)/, 'globalThis.testRenderer'));
  try {
    await import(copy.href);
  } finally {
    await rm(copy);
  }
  let now = performance.now();
  const frames = (n) => { for (let i = 0; i < n; i++) loop(now += 1000 / 30); };
  const press = (code) => {
    for (const type of ['keydown', 'keyup']) for (const fn of listeners[type] ?? []) fn({ code, preventDefault() {} });
  };
  const hud = () => page.get('hud').textContent;
  frames(60);
  assert.match(hud(), /HP 100[\s\S]*car[\s\S]*London[\s\S]*Squad: [\s\S]*OpenStreetMap contributors/);
  press('KeyF');
  frames(30);
  assert.match(hud(), /on foot/);
  press('KeyG');
  frames(30);
});
