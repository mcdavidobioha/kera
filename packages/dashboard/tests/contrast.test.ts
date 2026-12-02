import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('../ui/style.css', import.meta.url), 'utf8');

function tokens(selector: string): Map<string, string> {
  const escaped = selector.replace(/[[\]'.]/g, '\\$&');
  const block = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? '';
  return new Map(
    [...block.matchAll(/--([a-z-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)].map(([, name, value]) => [
      name ?? '',
      value ?? '',
    ]),
  );
}

function luminance(hex: string): number {
  const [red = 0, green = 0, blue = 0] = [1, 3, 5].map((offset) => {
    const channel = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrast(foreground: string, background: string): number {
  const [light, dark] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05);
}

const textPairs = [
  ['text', 'bg'],
  ['text', 'card'],
  ['muted', 'bg'],
  ['muted', 'card'],
  ['muted', 'sunk'],
  ['mint-text', 'mint-soft'],
  ['btn-text', 'btn-bg'],
  ['fail-text', 'fail-bg'],
  ['fail-code', 'fail-bg'],
  ['warn-text', 'warn-bg'],
  ['ok-text', 'ok-bg'],
  ['fail-text', 'card'],
  ['selected', 'card'],
] as const;

describe.each([
  ['light', ':root'],
  ['dark', ":root[data-theme='dark']"],
])('%s theme contrast', (_theme, selector) => {
  const palette = tokens(selector);

  it.each(textPairs)('%s on %s is at least 4.5:1', (foreground, background) => {
    const fg = palette.get(foreground);
    const bg = palette.get(background);
    expect(fg, `--${foreground} is defined`).toBeDefined();
    expect(bg, `--${background} is defined`).toBeDefined();
    expect(contrast(fg ?? '', bg ?? '')).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps secondary button borders at least 3:1 against cards', () => {
    expect(
      contrast(palette.get('line-strong') ?? '', palette.get('card') ?? ''),
    ).toBeGreaterThanOrEqual(3);
  });
});
