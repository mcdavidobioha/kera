import { describe, expect, it } from 'vitest';
import { replayHeaders } from '../src/commands/replay.js';
import { ageFilter, statusFilter, targetFromArgument } from '../src/input.js';
import { terminalText } from '../src/output.js';

describe('CLI input and rendering', () => {
  it('maps port shorthand and rejects malformed ports and filters', () => {
    expect(targetFromArgument('3000')).toBe('http://127.0.0.1:3000');
    expect(targetFromArgument('https://localhost:3000')).toBe('https://localhost:3000');
    expect(() => targetFromArgument('65536')).toThrow('Target port');
    expect(statusFilter('5xx')).toEqual({ statusFamily: 5 });
    expect(statusFilter('502')).toEqual({ status: 502 });
    expect(() => statusFilter('5x')).toThrow('--status');
    expect(ageFilter('0')).toBe(0);
    expect(() => ageFilter('0.5')).toThrow('--older-than');
  });

  it('keeps repeated headers and colons in values and rejects control characters', () => {
    expect(replayHeaders(['X-Example: a:b', 'x-example: second'])).toEqual({
      'x-example': ['a:b', 'second'],
    });
    expect(() => replayHeaders(['missing-colon'])).toThrow('--header');
    expect(() => replayHeaders(['test: first\r\nsecond'])).toThrow('Invalid replay header');
  });

  it('renders request text without emitting untrusted control characters', () => {
    expect(terminalText('/path\x1b[2J\r\n')).toBe('/path?[2J??');
  });
});
