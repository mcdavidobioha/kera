import { describe, expect, it } from 'vitest';
import packageMetadata from '../../packages/mcp/package.json' with { type: 'json' };
import { getFoundationStatus, KERA_VERSION } from '../../packages/mcp/src/index.js';

describe('Kera Milestone 0 Foundation', () => {
  it('exports baseline package metadata', () => {
    const status = getFoundationStatus();
    expect(status.name).toBe('Kera');
    expect(status.version).toBe(KERA_VERSION);
    expect(KERA_VERSION).toBe(packageMetadata.version);
    expect(status.phase).toBe(1);
  });
});
