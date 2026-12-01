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
      const icon = `kera-icon-${theme}.svg`;
      cpSync(`../../assets/logos/${icon}`, `dist/ui/${icon}`);
    }
    return Promise.resolve();
  },
});
