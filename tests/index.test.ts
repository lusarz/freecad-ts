import { describe, expect, it } from 'vitest';
import { FREECAD_TS_VERSION } from '../src/index.js';

describe('scaffold sanity check', () => {
  it('exposes a version placeholder', () => {
    expect(FREECAD_TS_VERSION).toBe('0.0.1');
  });
});
