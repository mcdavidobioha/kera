import { cpSync } from 'node:fs';
import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  target: 'node20',
  dts: {
    compilerOptions: {
      rootDir: '../..',
      baseUrl: '.',
      paths: { '@kera-internal/core': ['../core/src/index.ts'] },
    },
  },
  noExternal: ['@kera-internal/core'],
  sourcemap: true,
  clean: true,
  banner: {
    js: '#!/usr/bin/env node',
  },
  onSuccess() {
    cpSync('../../LICENSE', 'LICENSE');
    for (const path of ['README.md', 'server.json', 'skills']) {
      cpSync(`../../${path}`, path, { recursive: true });
    }
    return Promise.resolve();
  },
});
