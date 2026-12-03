import assert from 'node:assert/strict';
import { test } from 'node:test';

import { formatTime12h } from './format-time.ts';

test('formats 24-hour times into 12-hour Spanish labels', () => {
  assert.equal(formatTime12h('06:00'), '6:00 a. m.');
  assert.equal(formatTime12h('16:45'), '4:45 p. m.');
  assert.equal(formatTime12h('17:35'), '5:35 p. m.');
  assert.equal(formatTime12h('00:00'), '12:00 a. m.');
  assert.equal(formatTime12h('12:00'), '12:00 p. m.');
});
