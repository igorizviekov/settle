// Bundles the three entrypoints (API, worker, migrate) into dist/.
// npm dependencies stay external and are installed in the runtime image;
// the workspace package @settle/shared is TypeScript source, so it is bundled in.
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
const external = Object.keys(pkg.dependencies ?? {}).filter((name) => !name.startsWith('@settle/'));

await build({
  entryPoints: ['src/server.ts', 'src/worker.ts', 'src/migrate.ts'],
  outdir: 'dist',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  sourcemap: true,
  external,
  banner: {
    // Some CommonJS dependencies call require(); give ESM bundles a require.
    js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
  },
  logLevel: 'info',
});
