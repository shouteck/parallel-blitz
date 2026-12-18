import { thing } from '../thing';
const safeRegex = require('safe-regex');
const path = require('path');

test('uses package and builtin requires', () => {
  expect(safeRegex(thing)).toBe(true);
  expect(path.join('a', 'b')).toBe('a/b');
});
