// The wanted stars: the police's, and the gang's in black under them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { starsOf, MAX_LEVEL } from '../src/wanted.js';

test('stars are filled for each level and empty for the rest', () => {
  assert.equal(starsOf(0), '');
  assert.equal(starsOf(1), '★☆☆☆☆');
  assert.equal(starsOf(MAX_LEVEL), '★★★★★');
  assert.equal(starsOf(3).length, MAX_LEVEL);
});

test('the gang stars sit under the police stars in black, and take their place when there are none', () => {
  const page = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  // One block, the police's first and the gang's after it, so that with nothing in
  // the first the second is where it would be.
  assert.match(page, /<div id="stars"><div id="wanted"><\/div><div id="gang-wanted"><\/div><\/div>/);
  assert.match(page, /#gang-wanted \{[^}]*color: #000/);
  assert.doesNotMatch(page, /#wanted \{[^}]*position: fixed/, 'the police stars are fixed on their own');
  assert.match(page, /#fps:not\(\[hidden\]\) ~ #stars/);
});
