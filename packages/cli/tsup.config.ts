import { cpSync } from 'node:fs';
import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  target: 'node20',
  clean: true,
  sourcemap: true,
  banner: { js: '#!/usr/bin/env node' },
  noExternal: ['@kera-internal/core', '@kera-internal/dashboard'],
  external: ['kera-mcp'],
  onSuccess() {
    cpSync('../../LICENSE', 'LICENSE');
    cpSync('../dashboard/ui', 'dist/ui', { recursive: true });
    for (const theme of ['dark', 'light']) {
      for (const file of [`kera-icon-${theme}.svg`, `kera-logo-${theme}.svg`]) {
        cpSync(`../../assets/logos/${file}`, `dist/ui/${file}`);
      }
    }
    return Promise.resolve();
  },
});
