import { cpSync } from 'node:fs';
import { basename } from 'node:path';
import { defineConfig } from 'tsup';

const mcp = basename(process.cwd()) === 'mcp';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  target: 'node20',
  dts: mcp
    ? {
        compilerOptions: {
          rootDir: '../..',
          baseUrl: '.',
          paths: { '@kera-internal/core': ['../core/src/index.ts'] },
        },
      }
    : false,
  noExternal: ['@kera-internal/core'],
  sourcemap: true,
  clean: true,
  banner: {
    js: '#!/usr/bin/env node',
  },
  onSuccess() {
    cpSync('../../LICENSE', 'LICENSE');
    if (mcp) {
      for (const path of ['README.md', 'server.json', 'skills']) {
        cpSync(`../../${path}`, path, { recursive: true });
      }
    }
    return Promise.resolve();
  },
});
