import test from 'node:test';
import assert from 'node:assert/strict';
import { createFitter } from '../src/fit-text.js';

// A stand-in element: `length` characters, each 0.6 of the font size wide, in `room` pixels.
function line(length, room) {
  const element = {
    style: { fontSize: '' }, length, room,
    get clientWidth() { return this.room; },
    get scrollWidth() { return Math.max(this.room, Math.round(this.length * 0.6 * parseFloat(this.style.fontSize))); },
    get textWidth() { return this.length * 0.6 * parseFloat(this.style.fontSize); },
  };
  return element;
}

test('long names shrink to fit and short ones stay full size', () => {
  const element = line(20, 500);
  const fitter = createFitter(element, 24);
  fitter.fit('short');
  assert.equal(element.style.fontSize, '24px');
  element.length = 90;
  fitter.fit('long');
  assert.ok(parseFloat(element.style.fontSize) < 12);
  assert.ok(element.textWidth <= 500, `${element.textWidth} px in 500`);
  assert.ok(element.textWidth > 450, 'shrunk more than it needed');
  // Back to full size for the next one.
  element.length = 10;
  fitter.fit('next');
  assert.equal(element.style.fontSize, '24px');
});

test('it waits until the text is showing', () => {
  const element = line(90, 0);
  const fitter = createFitter(element, 24);
  fitter.fit('a');
  element.room = 500;
  fitter.fit('a');
  assert.ok(element.textWidth <= 500);
});
