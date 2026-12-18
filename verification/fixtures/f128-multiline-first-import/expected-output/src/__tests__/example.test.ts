import { describe, expect, it } from 'vitest';
import {
  alpha,
  beta,
} from '../thing';

describe('multiline first import', () => {
  it('keeps the import intact', () => {
    expect(alpha + beta).toBe(3);
  });
});
