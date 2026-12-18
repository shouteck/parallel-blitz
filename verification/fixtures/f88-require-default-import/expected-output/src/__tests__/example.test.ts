import { expect, test } from 'vitest';
import { thing } from '../thing';
import safeRegex from 'safe-regex';

const path = require('path');

test('uses package and builtin requires', () => {
  expect(safeRegex(thing)).toBe(true);
  expect(path.join('a', 'b')).toBe('a/b');
});
