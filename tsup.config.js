import { defineConfig } from 'tsup';

export default defineConfig(
  /** @type {() => import('tsup').Options} */
  (options) => ({
    clean: true,
    dts: true,
    format: ['esm'],
    // `derive` is a second entry because the collector imports it by path:
    // it runs inside the app's module graph, where this package is not
    // resolvable by name, so it needs a file that is actually there.
    // `cli` is the `bin`, which runs the same generation outside a build.
    entry: ['src/index.ts', 'src/derive.ts', 'src/cli.ts'],
    minify: !options.watch,
    sourcemap: options.watch,
    splitting: true,
  }),
);
