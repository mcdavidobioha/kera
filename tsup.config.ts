import { cpSync } from 'node:fs';
import { basename } from 'node:path';
import { defineConfig } from 'tsup';

const mcp = basename(process.cwd()) === 'mcp';

export default defineConfig({
  entry: mcp ? ['src/index.ts', 'src/cli.ts'] : ['src/index.ts'],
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
  noExternal: ['@kera-internal/core', '@kera-internal/dashboard'],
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
    } else {
      cpSync('../dashboard/ui', 'dist/ui', { recursive: true });
      cpSync('../../assets/logos/kera-icon-dark.svg', 'dist/ui/kera-icon.svg');
    }
    return Promise.resolve();
  },
});
