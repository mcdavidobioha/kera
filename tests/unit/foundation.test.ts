import { describe, expect, it } from 'vitest';
import { getFoundationStatus, KERA_VERSION } from '../../src/index.js';

describe('Kera Milestone 0 Foundation', () => {
  it('exports baseline package metadata', () => {
    const status = getFoundationStatus();
    expect(status.name).toBe('Kera');
    expect(status.version).toBe(KERA_VERSION);
    expect(status.phase).toBe(1);
  });
});
