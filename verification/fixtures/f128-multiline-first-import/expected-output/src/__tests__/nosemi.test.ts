import { describe, expect, it } from 'vitest';
import {
  add,
  sub,
} from './math'
import { other } from './other'

describe('math', () => {
  it('adds', () => {
    expect(add(1, 2)).toBe(3);
  })
})
