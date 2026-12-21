import { execFile, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { access, cp, mkdir, mkdtemp, readFile, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const run = promisify(execFile);

const HERE = dirname(fileURLToPath(import.meta.url));
const RUNNER = resolve(HERE, '../fixtures/run.js');
const APP = resolve(HERE, '../fixtures/app');
const ARTIFACT = resolve(APP, 'src/i18n-schema.d.ts');
const CATALOGUE = resolve(APP, 'src/lib/translations/home/en.json');
// What SvelteKit 3 generates for `vite dev`, which only a dev server writes
// whole.
const GENERATED_DEV = resolve(APP, '.svelte-kit/generated/dev');

const CONFIG = { root: APP, config: 'src/lib/i18n.js' };

// SvelteKit 2's own form: its options in `svelte.config.js`, `$lib` and
// `$app/environment`, all of which SvelteKit 3 removed.
const CLASSIC = resolve(HERE, '../fixtures/classic');
const KIT_MAJOR = Number(JSON.parse(readFileSync(createRequire(import.meta.url).resolve('@sveltejs/kit/package.json'), 'utf8')).version.split('.')[0]);

// A plain Vite app whose config states a `root` other than its own directory.
const ROOTED = resolve(HERE, '../fixtures/rooted');

const LINKED = resolve(HERE, '../fixtures/linked');
const MODULES = resolve(APP, 'node_modules');
const CATALOGUE_PACKAGE = resolve(HERE, '../fixtures/catalogue');
const DOCUMENTS_PACKAGE = resolve(HERE, '../fixtures/documents');

// The extractor the app's own parser ships, named the way an app names it.
const CURLY = { from: 'sveltekit-i18n' };

const invoke = (payload: Record<string, unknown>): string[] => [RUNNER, JSON.stringify(payload)];

/**
 * One build of the fixture app, in a process of its own.
 *
 * The plugin's work happens inside a nested pipeline of SvelteKit's own
 * plugins, which keep module-level state — two builds in one process would not
 * be independent, and the outer build is half of what is being asserted.
 */
const build = async (options: Record<string, unknown> = {}, env: Record<string, string> = {}): Promise<string> => {
  const { stdout, stderr } = await run(process.execPath, invoke({ mode: 'build', ...CONFIG, ...options }), { env: { ...process.env, ...env } });

  return `${stdout}\n${stderr}`;
};

const artifact = (): Promise<string> => readFile(ARTIFACT, 'utf8');

const missing = async (): Promise<boolean> => !await artifact().catch(() => '');

const settle = async (condition: () => Promise<boolean>): Promise<void> => {
  const deadline = Date.now() + 30_000;

  // The watcher offers nothing to await, so the state it changes is what gets
  // waited on — with a deadline, so a regression fails instead of hanging.
  while (Date.now() < deadline) {
    if (await condition()) return;

    await new Promise((settled) => setTimeout(settled, 25));
  }

  throw new Error('The dev server never regenerated.');
};

const serve = async (options: Record<string, unknown> = {}, env: Record<string, string> = {}) => {
  const child = spawn(process.execPath, invoke({ mode: 'serve', ...CONFIG, ...options }), { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env } });

  let output = '';

  child.stderr.on('data', (chunk: Buffer) => { output += chunk.toString(); });

  await new Promise<void>((ready, failed) => {
    child.stdout.on('data', (chunk: Buffer) => { if (chunk.toString().includes('ready')) ready(); });
    child.on('exit', (code) => failed(new Error(`The dev server exited with ${code}.`)));
  });

  return {
    output: () => output,
    close: () => new Promise<void>((closed) => {
      if (child.exitCode !== null) return closed();

      child.on('exit', () => closed());
      child.kill('SIGTERM');
    }),
  };
};

beforeEach(() => rm(ARTIFACT, { force: true }));
afterEach(() => rm(ARTIFACT, { force: true }));

describe('a production build', () => {
  it('writes the keys the app would hold, with the payloads its parser reports', async () => {
    await build({ extractParams: CURLY });

    const contents = await artifact();

    // A namespace key, a preprocessed array index, a key that is not an
    // identifier, and the static table — none of which a glob over the
    // catalogues could have produced.
    expect(contents).toContain("'home.title': never;");
    expect(contents).toContain("'home.bullets.0': never;");
    expect(contents).toContain("'home.odd key': never;");
    expect(contents).toContain("'lang.en': never;");
    expect(contents).toContain('count: number;');
    expect(contents).toContain('name: unknown;');
    expect(contents).toContain('gender?: unknown;');
  });

  it('finds nothing to report when the locales agree', async () => {
    const output = await build({ extractParams: CURLY });

    expect(output).not.toContain('[key-');
    expect(output).not.toContain('[locale-unchecked]');
    expect(output).not.toContain('[param-mismatch]');
    expect(output).not.toContain('[message-empty]');
  });

  it('reports what the catalogues hold that no type shows', async () => {
    const output = await build({ extractParams: CURLY, config: 'src/lib/catalogued.js' });

    expect(output).toContain("'src/lib/catalogued/en.json' states 1 key more than once, and only the last value of each is read: 'title'. [key-duplicate]");
    expect(output).toContain("1 message of 'cs' takes other parameters than in 'en', which the schema types: 'shop.cart': lacks 'count', adds 'pocet'. [param-mismatch]");
    expect(output).toContain("'en' holds 1 key whose message is empty, so it renders nothing and no fallback is read: 'shop.empty'. [message-empty]");
    expect(await artifact()).toContain('count: number;');
  });

  it('leaves the app\'s own output alone', async () => {
    // The collection runs a second SvelteKit pipeline inside the first. Reusing
    // the outer build's plugin instances instead overwrites the config they
    // share, the adapter never runs, and the build still exits zero.
    await rm(resolve(APP, 'build'), { recursive: true, force: true });
    const output = await build({ extractParams: CURLY });

    expect(await readFile(resolve(APP, 'build/index.js'), 'utf8')).toBeTruthy();
    expect(output).not.toContain('fetch was replaced');
  });

  it('derives only the reference locale', async () => {
    await build({ extractParams: CURLY, referenceLocale: 'cs' });

    expect(await artifact()).toContain('Reference locale: cs');
  });

  it('reads the app the way a production build would', async () => {
    // The collection runs inside a module runner, which always resolves as a
    // dev server. A config branching on `dev` would otherwise be typed from
    // the keys the app only has while developing.
    await build({ configExport: 'branching' });

    expect(await artifact()).toContain('/** in production */');
  });

  it('reads a config named by one of the app\'s subpath imports', async () => {
    // `#lib` is where SvelteKit 3 sends what `$lib` named.
    const output = await build({ config: '#lib/i18n.js' });

    expect(output).not.toContain('[config-unreadable]');
    expect(await artifact()).toContain("'home.title': any;");
  });

  describe('reads a config that imports the modules SvelteKit generates', () => {
    beforeEach(() => rm(GENERATED_DEV, { recursive: true, force: true }));
    afterEach(() => rm(GENERATED_DEV, { recursive: true, force: true }));

    it('with nothing a dev server left', async () => {
      const output = await build({ config: 'src/lib/generated.js' });

      expect(output).not.toContain('[config-unreadable]');
      expect(await artifact()).toContain("'generated.asset': any;");
    });

    it.skipIf(KIT_MAJOR < 3)('past what a dev server left', async () => {
      await mkdir(resolve(GENERATED_DEV, 'env'), { recursive: true });
      await writeFile(resolve(GENERATED_DEV, 'server.js'), "throw new Error('A dev server wrote this.');\n");
      await writeFile(resolve(GENERATED_DEV, 'env/config.js'), "throw new Error('A dev server wrote this.');\n");

      const output = await build({ config: 'src/lib/generated.js' });

      expect(output).not.toContain('[config-unreadable]');
      expect(await artifact()).toContain("'generated.asset': any;");
    });

    it.skipIf(KIT_MAJOR < 3)('and leaves the variables a dev server generated alone', async () => {
      const files = ['env/config.js', 'env/public/server.js', 'env/private/server.js'];

      await mkdir(resolve(GENERATED_DEV, 'env/public'), { recursive: true });
      await mkdir(resolve(GENERATED_DEV, 'env/private'), { recursive: true });
      await Promise.all(files.map((file) => writeFile(resolve(GENERATED_DEV, file), `// A dev server wrote ${file}.\n`)));

      const output = await build({ config: 'src/lib/env.js' }, { PUBLIC_DYNAMIC: 'read', PUBLIC_STATIC: 'inlined' });

      expect(output).not.toContain('[config-unreadable]');
      expect(await artifact()).toContain("'env.static-inlined': any;");

      for (const file of files) expect(await readFile(resolve(GENERATED_DEV, file), 'utf8')).toBe(`// A dev server wrote ${file}.\n`);
    });

    it.skipIf(KIT_MAJOR < 3)('with the plugin ahead of SvelteKit\'s, once the build wrote its variables', async () => {
      await rm(resolve(APP, '.svelte-kit/generated/build'), { recursive: true, force: true });

      const output = await build({ config: 'src/lib/env.js', inlineKit: true, typegenFirst: true }, { PUBLIC_STATIC: 'inlined' });

      expect(output).not.toContain('[config-unreadable]');
      expect(await artifact()).toContain("'env.static-inlined': any;");
    });

    it.skipIf(KIT_MAJOR < 3)('from the build\'s own `outDir`, when SvelteKit is passed inline', async () => {
      const outDir = resolve(APP, '.svelte-kit/elsewhere');

      await build({ config: 'src/lib/env.js' }, { PUBLIC_STATIC: 'inlined' });

      try {
        const output = await build({ config: 'src/lib/env.js', inlineKit: true, kitOutDir: '.svelte-kit/elsewhere' }, { PUBLIC_STATIC: 'elsewhere' });

        expect(output).not.toContain('[config-unreadable]');
        expect(await artifact()).toContain("'env.static-elsewhere': any;");
      } finally {
        await rm(outDir, { recursive: true, force: true });
      }
    });

    it.skipIf(KIT_MAJOR < 3)('with the app\'s own variables, dynamic and static', async () => {
      const output = await build({ config: 'src/lib/env.js' }, { PUBLIC_DYNAMIC: 'read', PUBLIC_STATIC: 'inlined' });

      expect(output).not.toContain('[config-unreadable]');

      const contents = await artifact();

      // Set by the server as it starts, which a build's modules wait for.
      expect(contents).toContain("'env.dynamic-undefined': any;");
      expect(contents).toContain("'env.static-inlined': any;");
    });
  });

  it('reads the config of a build that passes SvelteKit inline, and leaves the build\'s output alone', async () => {
    // No config file to load again: the nested config gets a SvelteKit of
    // its own, while the build's runs its adapter.
    await rm(resolve(APP, 'build'), { recursive: true, force: true });
    const output = await build({ inlineKit: true });

    expect(output).not.toContain('[config-unreadable]');
    expect(await artifact()).toContain("'home.title': any;");
    expect(await readFile(resolve(APP, 'build/index.js'), 'utf8')).toBeTruthy();
  });

  it.skipIf(KIT_MAJOR !== 2)('reads an app in SvelteKit 2\'s own form, from its config file and from a bare inline SvelteKit', async () => {
    const schema = resolve(CLASSIC, 'src/i18n-schema.d.ts');

    try {
      for (const options of [{}, { inlineKit: 'bare' }]) {
        await rm(schema, { force: true });
        await rm(resolve(CLASSIC, 'build'), { recursive: true, force: true });
        const output = await build({ root: CLASSIC, config: '$lib/i18n.js', ...options });

        expect(output).not.toContain('[config-unreadable]');

        const contents = await readFile(schema, 'utf8');

        expect(contents).toContain("'home.title': any;");
        expect(contents).toContain('/** in production */');
        // The adapter `svelte.config.js` names ran.
        expect(await readFile(resolve(CLASSIC, 'build/index.js'), 'utf8')).toBeTruthy();
      }
    } finally {
      await rm(schema, { force: true });
    }
  });

  it('reads a config module that builds its instance from sveltekit-i18n', async () => {
    const output = await build({ config: 'src/lib/instance.js' });

    expect(output).not.toContain('[config-unreadable]');
    expect(await artifact()).toContain("'home.title': any;");
  });

  it('reads a config whose core the app pre-bundles for its server', async () => {
    // Pre-bundled, the core's rune modules are compiled by the Svelte plugin
    // on the way into the bundle; loaded as they ship, they would not run.
    const output = await build({ config: 'src/lib/instance.js', vite: { ssr: { optimizeDeps: { include: ['sveltekit-i18n'] } } } });

    expect(output).not.toContain('[config-unreadable]');
    expect(await artifact()).toContain("'home.title': any;");
  });

  it('reads the core a pre-bundled sveltekit-i18n depends on', async () => {
    // A copy of another version at the app root, where a bundle in the cache
    // would resolve the core from.
    const stray = resolve(MODULES, '@sveltekit-i18n/base');

    await mkdir(stray, { recursive: true });
    await writeFile(resolve(stray, 'package.json'), JSON.stringify({ name: '@sveltekit-i18n/base', type: 'module', exports: { '.': './index.js', './utils': './utils.js' } }), 'utf8');
    await writeFile(resolve(stray, 'index.js'), 'export class I18n {}\n', 'utf8');
    await writeFile(resolve(stray, 'utils.js'), 'export {};\n', 'utf8');

    try {
      const output = await build({ config: 'src/lib/instance.js', vite: { ssr: { optimizeDeps: { include: ['sveltekit-i18n'] } } } });

      expect(output).not.toContain('[core-too-old]');
      expect(await artifact()).toContain("'home.title': any;");
    } finally {
      await rm(resolve(MODULES, '@sveltekit-i18n'), { recursive: true, force: true });
    }
  });

  it('reads the config in the mode the build runs in', async () => {
    await build({ configExport: 'moded', vite: { mode: 'staging' } });

    expect(await artifact()).toContain("'mode.staging': any;");
  });

  it('reads a module one of the app\'s own plugins serves', async () => {
    const output = await build({ configFile: 'vite.typegen.config.js', config: 'src/lib/served.js' }, { TYPEGEN_FIXTURE: 'served' });

    expect(output).not.toContain('[config-unreadable]');
    expect(await artifact()).toContain("'home.title': any;");
  });

  it('leaves the app\'s own compile warnings on', async () => {
    const output = await build();

    // Once for the server build, once for the client build.
    expect(output.match(/a11y_missing_attribute/g)).toHaveLength(2);
  });

  it('pre-bundles into a cache of its own when the app\'s cannot be written', async () => {
    const blocked = resolve(MODULES, '.vite/typegen');

    await rm(blocked, { recursive: true, force: true });
    await mkdir(dirname(blocked), { recursive: true });
    await writeFile(blocked, '', 'utf8');

    try {
      const output = await build({ config: 'src/lib/instance.js' });

      expect(output).not.toContain('[config-unreadable]');
      expect(await artifact()).toContain("'home.title': any;");
    } finally {
      await rm(blocked, { force: true });
    }
  });

  it('hands a route-scoped loader a route it could have run on', async () => {
    // An empty string is not a route any app visits: a loader that reads one
    // can throw, and one that derives keys from it derives the wrong ones.
    await build({ configExport: 'routed' });

    expect(await artifact()).toContain('/** /deep/page */');
  });

  it('leaves the payload unchecked when no extractor is named', async () => {
    await build();

    const contents = await artifact();

    expect(contents).toContain("'home.greeting': any;");
    expect(contents).not.toContain('name: unknown;');
  });

  it('generates nothing when it is turned off', async () => {
    await build({ enabled: false });

    expect(await missing()).toBe(true);
  });

  it('collects once per build of an app that carries it in its config file', async () => {
    // SvelteKit 2 loads the config file again for its client build, nested in
    // the server build, which builds a second instance of the plugin;
    // SvelteKit 3 builds both from one resolved config.
    const marks = resolve(await mkdtemp(resolve(tmpdir(), 'typegen-')), 'marks');

    try {
      await build({ configFile: 'vite.typegen.config.js', config: 'src/lib/counted.js' }, { TYPEGEN_COUNT: marks });

      expect(await readFile(marks, 'utf8')).toBe('x');
    } finally {
      await rm(dirname(marks), { recursive: true, force: true });
    }
  });

  it('rewrites nothing when the catalogues have not changed', async () => {
    // The artifact lands inside the tree the dev server watches, so an
    // unconditional write would announce a change and generate again.
    await build({ extractParams: CURLY });

    const { mtimeMs } = await stat(ARTIFACT);

    await build({ extractParams: CURLY });

    expect((await stat(ARTIFACT)).mtimeMs).toBe(mtimeMs);
  });
});

describe('a config in a linked workspace package', () => {
  // Two copies of one package, each naming itself: the app's own and the one
  // nested under the workspace package, which only `resolve.dedupe` passes
  // over.
  const copy = async (directory: string, name: string): Promise<void> => {
    await mkdir(directory, { recursive: true });
    await writeFile(resolve(directory, 'package.json'), JSON.stringify({ name: 'which-copy', type: 'module', exports: './index.js' }), 'utf8');
    await writeFile(resolve(directory, 'index.js'), `export default '${name}';\n`, 'utf8');
  };

  const cleanup = () => Promise.all([
    rm(resolve(MODULES, '@fixture'), { recursive: true, force: true }),
    rm(resolve(MODULES, 'which-copy'), { recursive: true, force: true }),
    rm(resolve(LINKED, 'node_modules'), { recursive: true, force: true }),
  ]);

  beforeAll(async () => {
    await cleanup();
    await mkdir(resolve(MODULES, '@fixture'), { recursive: true });
    // A junction links a directory on Windows without elevated rights.
    await symlink(LINKED, resolve(MODULES, '@fixture/i18n'), 'junction');
    await symlink(CATALOGUE_PACKAGE, resolve(MODULES, '@fixture/catalogue'), 'junction');
    await copy(resolve(MODULES, 'which-copy'), 'root');
    await copy(resolve(LINKED, 'node_modules/which-copy'), 'nested');
  });

  afterAll(cleanup);

  it('reads it through the app\'s pipeline, as the app\'s own build does', async () => {
    // Vite inlines a linked package for the app; were it externalized here,
    // the core it builds its instance from would run uncompiled.
    const output = await build({ config: 'src/lib/linked.js' });

    expect(output).not.toContain('[config-unreadable]');
    expect(await artifact()).toContain("'home.title': any;");
  });

  it('answers a change to it on a dev server', async () => {
    const source = resolve(LINKED, 'index.js');
    const original = await readFile(source, 'utf8');
    const server = await serve({ config: 'src/lib/linked.js' });

    try {
      await settle(async () => (await artifact().catch(() => '')).includes("'home.title': any;"));

      // A file outside the root is watched once the generation that reached
      // it says so, and chokidar starts a watch asynchronously: the edit is
      // repeated, a second apart, until one is heard.
      const edited = original.replace("{ title: 'Linked' }", "{ title: 'Linked', extra: 'More' }");
      let saved = 0;

      await settle(async () => {
        if (Date.now() - saved > 1_000) {
          saved = Date.now();
          await writeFile(source, edited, 'utf8');
        }

        return (await artifact()).includes("'home.extra': any;");
      });
    } finally {
      await writeFile(source, original, 'utf8');
      await server.close();
    }
  });

  it('resolves its dependencies the way the app does', async () => {
    await build({ config: 'src/lib/linked.js', vite: { resolve: { dedupe: ['which-copy'] } } });

    expect(await artifact()).toContain('Reference locale: root');
  });

  it('reports a CommonJS one the app\'s own server could not load either', async () => {
    const output = await build({ config: 'src/lib/catalogue.js' });

    expect(output).toContain('[config-unreadable]');
  });

  it('reads one the app pre-bundles for its server', async () => {
    const output = await build({ config: 'src/lib/linked.js', vite: { ssr: { optimizeDeps: { include: ['@fixture/i18n'] } } } });

    expect(output).not.toContain('[config-unreadable]');
    expect(await artifact()).toContain("'home.title': any;");
  });

  it('loads a CommonJS one the app pre-bundles for its server', async () => {
    const output = await build({ config: 'src/lib/catalogue.js', vite: { ssr: { optimizeDeps: { include: ['@fixture/catalogue'] } } } });

    expect(output).not.toContain('[config-unreadable]');
    expect(await artifact()).toContain("'home.title': any;");
  });
});

describe('a document detector from an installed extension', () => {
  // Copied rather than linked: an installed package lies in `node_modules`,
  // where only its `svelte` condition has the app's server compile it.
  const installed = resolve(MODULES, '@fixture/documents');

  beforeAll(async () => {
    await rm(installed, { recursive: true, force: true });
    await cp(DOCUMENTS_PACKAGE, installed, { recursive: true });
  });

  afterAll(() => rm(installed, { recursive: true, force: true }));

  it('loads a main entry that imports a Svelte component, and registers the documents it detects', async () => {
    const output = await build({ configExport: 'documented', extractParams: CURLY, documents: [{ from: '@fixture/documents' }] });
    const contents = await artifact();

    expect(output).not.toContain('[extractor-unreadable]');
    expect(output).not.toContain('[key-');
    expect(output).not.toContain('[format-mismatch]');
    expect(contents).toContain("'page.terms.0.children.1.text': {");
    expect(contents).toContain("interface TranslationDocuments {\n  'page.terms': {\n    site: unknown;\n  };\n}");
    expect(contents).toContain('    documents: TranslationDocuments;');
  });

  it('reads one entry stated alone as a list of it, and an entry naming no module as a detector it cannot read', async () => {
    const alone = await build({ configExport: 'documented', extractParams: CURLY, documents: { from: '@fixture/documents' } });

    expect(alone).not.toContain('[config-unreadable]');
    expect(await artifact()).toContain('    documents: TranslationDocuments;');

    const unnamed = await build({ configExport: 'documented', extractParams: CURLY, documents: [null] });

    expect(unnamed).not.toContain('[config-unreadable]');
    expect(unnamed).toContain("A 'documents' entry names no module in 'from'. Its documents are not registered. [extractor-unreadable]");
  });
});

describe('a build that cannot derive the keys', () => {
  const STALE = '// stale\ninterface TranslationSchema { stale: never }\n';

  it('reports a config it cannot read, and still deploys', async () => {
    const output = await build({ config: 'src/lib/nowhere.js' });

    expect(output).toContain('config-unreadable');
    // The placeholder, so a project whose first generation failed still
    // compiles — with plain `string` keys, which is base's documented degrade.
    expect(await artifact()).toContain('interface TranslationSchema {}');
  });

  it('reports why the app\'s server environment would not start', async () => {
    const output = await build({ configFile: 'vite.typegen.config.js' }, { TYPEGEN_FIXTURE: 'refuse' });

    expect(output).toContain('[config-unreadable]');
    expect(output).toContain('Refused while serving.');
  });

  it('finishes a build whose loader never settles', async () => {
    const output = await build({ configFile: 'vite.typegen.config.js', config: 'src/lib/never.js' }, { TYPEGEN_FIXTURE: 'never' });

    expect(output).toContain('[loader-threw]');
  });

  it('reports an artifact it cannot write as that', async () => {
    const blocked = resolve(APP, 'src/blocked.d.ts');

    await mkdir(blocked, { recursive: true });

    try {
      const output = await build({ outFile: 'src/blocked.d.ts' });

      expect(output).toContain("Could not write 'src/blocked.d.ts'.");
      expect(output).not.toContain('[config-unreadable]');
    } finally {
      await rm(blocked, { recursive: true, force: true });
    }
  });

  it('reports a config export that is not there, and names the ones that are', async () => {
    const output = await build({ configExport: 'nope' });

    expect(output).toContain('config-export-missing');
    expect(output).toContain("'config'");
  });

  it('reports a config that names no locale', async () => {
    const output = await build({ configExport: 'nameless' });

    expect(output).toContain('reference-locale-missing');
  });

  it('keeps the last good artifact when a loader throws', async () => {
    // The core swallows a throwing loader to keep a page rendering. A key set
    // quietly short of the real one would instead make the types lie, so the
    // previous artifact stands.
    await writeFile(ARTIFACT, STALE, 'utf8');

    const output = await build({ configExport: 'throwing', extractParams: CURLY });

    expect(output).toContain('loader-threw');
    expect(await artifact()).toBe(STALE);
  });

  it('compares the other locales, and writes the schema whatever they lack', async () => {
    const output = await build({ configExport: 'partial' });

    expect(output).toContain("'cs' lacks 6 keys the reference 'en' has: 'home.bullets.0', 'home.bullets.1', 'home.choice', 'home.count', 'home.greeting', 'home.odd key'. [key-missing]");
    expect(output).toContain("'cs' has 1 key 'en' lacks, so no type names them: 'home.extra'. [key-extra]");
    expect(await artifact()).toContain("'home.greeting': any;");
  });

  it('writes the schema when another locale\'s loader throws', async () => {
    const output = await build({ configExport: 'unchecked' });

    expect(output).toContain("The 'cs' > 'gone' loader threw, so 'cs' was not compared with 'en'. [locale-unchecked]");
    expect(await artifact()).toContain("'home.title': any;");
  });

  it('reads a loader that lists its locales through the app\'s core', async () => {
    const output = await build({ configExport: 'listed' });

    expect(output).not.toContain('[key-');
    expect(await artifact()).toContain("'home.title': any;");
    expect(await artifact()).toContain("'about.title': any;");
  });

  it('reads the tables where a custom sanitizeLocales files them', async () => {
    const output = await build({ configExport: 'sanitized' });

    expect(output).not.toContain('[no-keys]');
    expect(await artifact()).toContain('Reference locale: en-US');
    expect(await artifact()).toContain("'home.title': any;");
    expect(await artifact()).toContain("'lang.en': any;");
  });

  it('degrades to keys only when the extractor cannot be read', async () => {
    const output = await build({ extractParams: { from: 'sveltekit-i18n', name: 'notThere' } });

    expect(output).toContain('extractor-unreadable');
    expect(await artifact()).toContain("'home.greeting': any;");
  });
});

describe('the diagnostics option', () => {
  const PLURALS = { config: 'src/lib/plurals.js', extractSelectors: { from: '#lib/selectors.js' } };
  const GAP = "1 message of 'cs' states a plural without a branch for every category 'cs' has, so such a count renders through the selector's catch-all or the format's own fallback unless a branch states its exact number: 'shop.items' (count: few, many). [plural-missing]";

  // A build that fails rejects with what it printed.
  const failed = (options: Record<string, unknown>): Promise<string> => build(options).then(
    () => { throw new Error('The build did not fail.'); },
    ({ stdout, stderr }: { stdout: string; stderr: string }) => `${stdout}\n${stderr}`,
  );

  it('checks the plural branches through the selector extractor the app names, and only warns', async () => {
    const output = await build(PLURALS);

    expect(output).toContain(GAP);
    expect(output).not.toContain("of 'en' states a plural");
    expect(await artifact()).toContain("'shop.items': any;");
  });

  it('checks no plural branches without a selector extractor, and says nothing of it', async () => {
    const output = await build({ config: 'src/lib/plurals.js' });

    expect(output).not.toContain('[plural-missing]');
    expect(output).not.toContain('[extractor-unreadable]');
  });

  it('reports a selector extractor it cannot read', async () => {
    const output = await build({ config: 'src/lib/plurals.js', extractSelectors: { from: '#lib/selectors.js', name: 'nope' } });

    expect(output).toContain("'#lib/selectors.js' has no 'nope' export. Plural branches stay unchecked. [extractor-unreadable]");
  });

  it('fails the build on a check stated as an error, once the artifact is written', async () => {
    const output = await failed({ ...PLURALS, diagnostics: { checks: { 'plural-missing': 'error' } } });

    expect(output).toContain('An error in the translations:');
    expect(output).toContain(GAP);
    expect(await artifact()).toContain("'shop.items': any;");
  });

  it('fails the build on a warning under `strict`', async () => {
    const output = await failed({ ...PLURALS, diagnostics: { strict: true } });

    expect(output).toContain(GAP);
  });

  it('leaves out what `ignore` names, and a check that is off', async () => {
    const ignored = await build({ ...PLURALS, diagnostics: { strict: true, ignore: ['cs:shop.*'] } });
    const off = await build({ ...PLURALS, diagnostics: { strict: true, checks: { 'plural-missing': 'off' } } });

    expect(ignored).not.toContain('[plural-missing]');
    expect(off).not.toContain('[plural-missing]');
  });

  it('fails the build on keys it could not derive only under `strict`', async () => {
    const output = await failed({ configExport: 'throwing', diagnostics: { strict: true } });

    expect(output).toContain('[loader-threw]');
  });

  it('refuses an option it cannot read', async () => {
    const output = await failed({ diagnostics: { checks: { 'key-missing': 'fatal' } } });

    expect(output).toContain('[sveltekit-i18n-typegen]');
    expect(output).toContain("'key-missing'");
    expect(await missing()).toBe(true);
  });

  it('only logs an error under a dev server, and keeps serving', async () => {
    const server = await serve({ ...PLURALS, diagnostics: { strict: true } });

    try {
      await settle(async () => server.output().includes('[plural-missing]'));
      await settle(async () => (await artifact().catch(() => '')).includes("'shop.items': any;"));

      expect(server.output()).toContain(GAP);
      expect(server.output()).not.toContain('An error in the translations');
    } finally {
      await server.close();
    }
  });
});

const CLI = resolve(HERE, '../../dist/cli.js');

/**
 * The shipped command line over the fixture app, entered as its own scripts
 * enter it, with the plugin's options in its config file. A `late` reader
 * starts reading the stream it names after five seconds, or once the process has
 * exited, as a busy reader at the other end of a pipe does.
 */
const command = (args: string[], options: Record<string, unknown> = {}, env: Record<string, string> = {}, late?: 'stdout' | 'stderr', cwd: string = APP): Promise<{ code: number | null; output: string; stdout: string }> => {
  const { NODE_ENV: _, ...inherited } = process.env;
  const child = spawn(process.execPath, [CLI, ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'], env: { ...inherited, TYPEGEN_OPTIONS: JSON.stringify({ ...CONFIG, ...options }), ...env } });
  let output = '';
  let stdout = '';

  child.stdout.on('data', (chunk: Buffer) => {
    output += chunk.toString();
    stdout += chunk.toString();
  });
  child.stderr.on('data', (chunk: Buffer) => { output += chunk.toString(); });

  if (late) {
    child[late].pause();

    const resume = (): void => {
      clearTimeout(busy);
      child[late].resume();
    };
    const busy = setTimeout(resume, 5_000);

    child.on('exit', resume);
  }

  return new Promise((done) => { child.on('close', (code) => done({ code, output, stdout })); });
};

const TYPEGEN_CONFIG = ['--config', 'vite.typegen.config.js'];

describe('the command line', () => {
  it('generates the artifact without a build', async () => {
    const { code, output } = await command(['generate', ...TYPEGEN_CONFIG], { extractParams: CURLY });

    expect(output).toContain("'src/i18n-schema.d.ts' is written.");
    expect(code).toBe(0);

    const contents = await artifact();

    expect(contents).toContain("'home.title': never;");
    expect(contents).toContain('count: number;');
  });

  it('reads a config that imports the modules SvelteKit generates, with nothing a dev server left', async () => {
    await rm(GENERATED_DEV, { recursive: true, force: true });

    const { code, output } = await command(['generate', ...TYPEGEN_CONFIG], { config: 'src/lib/generated.js' });

    expect(output).not.toContain('[config-unreadable]');
    expect(code).toBe(0);
    expect(await artifact()).toContain("'generated.asset': any;");
  });

  it('serves the app from the root its Vite config states', async () => {
    const written = resolve(ROOTED, 'web/src/i18n-schema.d.ts');

    try {
      const { code, output } = await command(['generate'], {}, {}, undefined, ROOTED);

      expect(output).toContain("'src/i18n-schema.d.ts' is written.");
      expect(code).toBe(0);
      expect(await readFile(written, 'utf8')).toContain("'home.title': any;");
      expect(await command(['check'], {}, {}, undefined, ROOTED)).toMatchObject({ code: 0 });
    } finally {
      await rm(written, { force: true });
      await rm(resolve(ROOTED, 'src'), { recursive: true, force: true });
    }
  });

  it('checks a written artifact against the catalogues', async () => {
    expect(await command(['check', ...TYPEGEN_CONFIG])).toMatchObject({ code: 1, output: expect.stringContaining("'src/i18n-schema.d.ts' is missing") });

    await command(['generate', ...TYPEGEN_CONFIG]);
    const written = await artifact();

    expect(await command(['check', ...TYPEGEN_CONFIG])).toMatchObject({ code: 0, output: expect.stringContaining("'src/i18n-schema.d.ts' is up to date.") });

    // As a checkout with `core.autocrlf` leaves it.
    await writeFile(ARTIFACT, written.replace(/\n/g, '\r\n'));

    expect(await command(['check', ...TYPEGEN_CONFIG])).toMatchObject({ code: 0, output: expect.stringContaining("'src/i18n-schema.d.ts' is up to date.") });

    await writeFile(ARTIFACT, written.replace("'home.title'", "'home.renamed'"));

    expect(await command(['check', ...TYPEGEN_CONFIG])).toMatchObject({ code: 1, output: expect.stringContaining("'src/i18n-schema.d.ts' is stale") });
    // A check writes nothing.
    expect(await artifact()).toContain("'home.renamed'");
  });

  it('watches no file of the app, whatever a framework states of the watcher', async () => {
    const { code, output } = await command(['generate', ...TYPEGEN_CONFIG], {}, { TYPEGEN_FIXTURE: 'watcher' });

    expect(output).toContain('Watcher: ');
    expect(output).not.toContain('Watcher: FSWatcher.');
    expect(code).toBe(0);
  });

  it('reports a loader whose module never loads', async () => {
    const { code, stdout } = await command(['check', '--format', 'json', ...TYPEGEN_CONFIG], { config: 'src/lib/never.js' }, { TYPEGEN_FIXTURE: 'never' });

    expect(JSON.parse(stdout)).toMatchObject({ exitCode: 2, artifacts: [{ status: 'failed', diagnostics: [{ code: 'loader-threw' }, { code: 'no-keys' }] }] });
    expect(code).toBe(2);
  });

  it('fails a run that waits on what never settles', async () => {
    const { code, stdout } = await command(['check', '--format', 'json', ...TYPEGEN_CONFIG], {}, { TYPEGEN_FIXTURE: 'stuckStart' });

    expect(JSON.parse(stdout)).toMatchObject({ exitCode: 3, error: expect.stringContaining('never settles'), artifacts: [] });
    expect(code).toBe(3);
  });

  it('fails on an artifact it cannot read, which is not a missing one', async () => {
    await mkdir(ARTIFACT, { recursive: true });

    try {
      const { code, output } = await command(['check', ...TYPEGEN_CONFIG]);

      expect(output).toContain("error: Could not read 'src/i18n-schema.d.ts'.");
      expect(output).not.toContain('is missing');
      expect(code).toBe(2);
    } finally {
      await rm(ARTIFACT, { recursive: true, force: true });
    }
  });

  it('fails on a warning only under --strict, and writes the artifact either way', async () => {
    const options = { extractParams: CURLY, config: 'src/lib/catalogued.js' };
    const lenient = await command(['generate', ...TYPEGEN_CONFIG], options);

    expect(lenient.output).toContain('warning: 1 message of \'cs\' takes other parameters');
    expect(lenient.code).toBe(0);

    await rm(ARTIFACT);

    const strict = await command(['generate', '--strict', ...TYPEGEN_CONFIG], options);

    expect(strict.output).toContain('error: 1 message of \'cs\' takes other parameters');
    expect(strict.code).toBe(2);
    expect(await artifact()).toContain('count: number;');
  });

  it('fails on a check the plugin states as an error, and under the plugin\'s own `strict`', async () => {
    const options = { extractParams: CURLY, config: 'src/lib/catalogued.js' };
    const stated = await command(['generate', ...TYPEGEN_CONFIG], { ...options, diagnostics: { checks: { 'message-empty': 'error' } } });

    expect(stated.output).toContain("error: 'en' holds 1 key whose message is empty");
    expect(stated.output).toContain('warning: 1 message of \'cs\' takes other parameters');
    expect(stated.code).toBe(2);

    expect((await command(['check', ...TYPEGEN_CONFIG], { ...options, diagnostics: { strict: true } })).code).toBe(2);
    // The artifact is fresh, and the catalogues are what fails.
    expect((await command(['check', ...TYPEGEN_CONFIG], { ...options, diagnostics: { strict: true, ignore: ['shop.*'], checks: { 'key-duplicate': 'off' } } }))).toMatchObject({ code: 0 });
  });

  it('prints one JSON document, the same for the same catalogues', async () => {
    const options = { extractParams: CURLY, config: 'src/lib/catalogued.js', diagnostics: { checks: { 'message-empty': 'error' } } };
    const missed = await command(['check', '--format', 'json', ...TYPEGEN_CONFIG], options);

    expect(JSON.parse(missed.stdout)).toEqual({
      command: 'check',
      strict: false,
      exitCode: 2,
      artifacts: [{
        outFile: 'src/i18n-schema.d.ts',
        status: 'missing',
        strict: false,
        diagnostics: [
          {
            code: 'key-duplicate',
            severity: 'warning',
            message: "'src/lib/catalogued/en.json' states 1 key more than once, and only the last value of each is read: 'title'.",
            file: 'src/lib/catalogued/en.json',
            keys: ['title'],
          },
          {
            code: 'param-mismatch',
            severity: 'warning',
            message: "1 message of 'cs' takes other parameters than in 'en', which the schema types: 'shop.cart': lacks 'count', adds 'pocet'.",
            locale: 'cs',
            keys: ['shop.cart'],
          },
          {
            code: 'message-empty',
            severity: 'error',
            message: "'en' holds 1 key whose message is empty, so it renders nothing and no fallback is read: 'shop.empty'.",
            locale: 'en',
            keys: ['shop.empty'],
          },
        ],
      }],
    });
    expect(missed.code).toBe(2);
    expect(await missing()).toBe(true);

    const written = await command(['generate', '--format', 'json', ...TYPEGEN_CONFIG], options);
    const again = await command(['generate', '--format', 'json', '--strict', ...TYPEGEN_CONFIG], options);

    expect(JSON.parse(written.stdout)).toMatchObject({ command: 'generate', exitCode: 2, artifacts: [{ status: 'written' }] });
    expect(JSON.parse(again.stdout)).toMatchObject({ strict: true, artifacts: [{ status: 'up-to-date', strict: true, diagnostics: [{ severity: 'error' }, { severity: 'error' }, { severity: 'error' }] }] });
  });

  it('prints the whole JSON document through a pipe, however large', async () => {
    const { code, stdout } = await command(['check', '--format', 'json', ...TYPEGEN_CONFIG], { config: 'src/lib/sprawling.js' }, {}, 'stdout');

    expect(Buffer.byteLength(stdout)).toBeGreaterThan(512 * 1024);
    expect(JSON.parse(stdout)).toMatchObject({ exitCode: 1, artifacts: [{ status: 'missing', diagnostics: [{ code: 'key-missing', keys: expect.any(Array) }] }] });
    expect(JSON.parse(stdout).artifacts[0].diagnostics[0].keys).toHaveLength(49_999);
    expect(code).toBe(1);
  });

  it('prints the whole standard error through a pipe, however large', async () => {
    const { code, output } = await command(['check', ...TYPEGEN_CONFIG], { config: 'src/lib/noisy.js' }, {}, 'stderr');

    expect(output.match(/noise /g)).toHaveLength(50_000);
    expect(output).toContain("'src/i18n-schema.d.ts' is missing: run");
    expect(code).toBe(1);
  });

  it('prints one JSON document when the app throws as it drains', async () => {
    const { code, stdout } = await command(['check', '--format', 'json', ...TYPEGEN_CONFIG], { config: 'src/lib/drained.js' }, {}, 'stdout');

    expect(JSON.parse(stdout)).toMatchObject({ exitCode: 1, artifacts: [{ status: 'missing' }] });
    expect(code).toBe(1);
  });

  it('keeps what the app writes off the standard output under JSON', async () => {
    const json = await command(['generate', '--format', 'json', ...TYPEGEN_CONFIG], { config: 'src/lib/chatty.js' });

    expect(JSON.parse(json.stdout)).toMatchObject({ exitCode: 0, artifacts: [{ status: 'written' }] });
    expect(json.output).toContain('config evaluated');
    expect(json.output).toContain('written by the config');
    expect(json.output).toContain('loader ran');

    const text = await command(['generate', ...TYPEGEN_CONFIG], { config: 'src/lib/chatty.js' });

    expect(text.stdout).toContain('config evaluated');
    expect(text.code).toBe(0);
  });

  it('tells an unexpected failure from a stale artifact', async () => {
    const text = await command(['check', ...TYPEGEN_CONFIG], { config: 'src/lib/stray.js' });

    expect(text.output).toContain('error: The run failed unexpectedly.');
    expect(text.output).toContain('thrown by the app');
    expect(text.code).toBe(3);

    const json = await command(['check', '--format', 'json', ...TYPEGEN_CONFIG], { config: 'src/lib/stray.js' });

    expect(JSON.parse(json.stdout)).toMatchObject({
      exitCode: 3,
      error: expect.stringContaining('thrown by the app'),
      artifacts: [{ status: 'failed', error: expect.stringContaining('thrown by the app') }],
    });
    expect(json.code).toBe(3);
  });

  it('writes and prints nothing more once the run failed unexpectedly', async () => {
    const text = await command(['generate', ...TYPEGEN_CONFIG], { config: 'src/lib/straggling.js' }, {}, 'stderr');

    expect(text.output).toContain('error: The run failed unexpectedly.');
    expect(text.output).not.toContain('is written');
    expect(text.code).toBe(3);
    expect(await artifact()).toContain('interface TranslationSchema {}');
    expect(await artifact()).not.toContain('home.title');

    await rm(ARTIFACT, { force: true });

    const json = await command(['generate', '--format', 'json', ...TYPEGEN_CONFIG], { config: 'src/lib/straggling.js' }, {}, 'stderr');

    expect(JSON.parse(json.stdout)).toMatchObject({ exitCode: 3, artifacts: [{ status: 'failed', diagnostics: [] }] });
    expect(json.code).toBe(3);
    expect(await artifact()).not.toContain('home.title');
  });

  it('finishes a write under way once the run failed unexpectedly, and reports the first failure', async () => {
    const whole = /^interface TranslationSchema \{ old: never \}\n$|'home\.title': any;[^]*declare namespace SvelteKitI18n/;

    await writeFile(ARTIFACT, 'interface TranslationSchema { old: never }\n');

    const text = await command(['generate', ...TYPEGEN_CONFIG], { config: 'src/lib/racing.js' });

    expect(text.output).toContain('error: The run failed unexpectedly.');
    expect(text.output).not.toContain('is written');
    expect(text.code).toBe(3);
    expect(await artifact()).toMatch(whole);

    await writeFile(ARTIFACT, 'interface TranslationSchema { old: never }\n');

    const json = await command(['generate', '--format', 'json', ...TYPEGEN_CONFIG], { config: 'src/lib/racing.js' });
    const report = JSON.parse(json.stdout) as { error: string; artifacts: { status: string; error: string }[] };

    expect(report.error).toMatch(/thrown by the app, time 1$/m);
    expect(report.artifacts).toMatchObject([{ status: 'failed', error: report.error }]);
    expect(json.code).toBe(3);
    expect(await artifact()).toMatch(whole);
  });

  it('tells an unexpected failure as the app\'s dev server starts', async () => {
    const text = await command(['check', ...TYPEGEN_CONFIG], {}, { TYPEGEN_FIXTURE: 'strayStart' });

    expect(text.output).toContain('error: The run failed unexpectedly.');
    expect(text.output).toContain('Thrown while starting.');
    expect(text.code).toBe(3);

    const json = await command(['check', '--format', 'json', ...TYPEGEN_CONFIG], {}, { TYPEGEN_FIXTURE: 'strayStart' });

    expect(JSON.parse(json.stdout)).toMatchObject({ exitCode: 3, error: expect.stringContaining('Thrown while starting.'), artifacts: [] });
    expect(json.code).toBe(3);
  });

  it('tells in JSON why nothing was generated', async () => {
    const unreadable = await command(['generate', '--format', 'json', ...TYPEGEN_CONFIG], { config: 'src/lib/nowhere.js' });

    expect(JSON.parse(unreadable.stdout)).toMatchObject({ exitCode: 2, artifacts: [{ status: 'failed', diagnostics: [{ code: 'config-unreadable', severity: 'error', cause: expect.any(String) }] }] });

    const bare = await command(['check', '--format', 'json', '--config', 'vite.config.js']);

    expect(JSON.parse(bare.stdout)).toEqual({ command: 'check', strict: false, exitCode: 3, error: "The Vite config 'vite.config.js' holds no typegen plugin.", artifacts: [] });
    expect(bare.code).toBe(3);
  });

  it('fails on an error, and leaves the placeholder', async () => {
    const { code, output } = await command(['generate', ...TYPEGEN_CONFIG], { config: 'src/lib/nowhere.js' });

    expect(output).toContain('error: Could not read');
    expect(code).toBe(2);
    expect(await artifact()).toContain('interface TranslationSchema {}');
  });

  it('refuses a config without the plugin, and a command it does not know', async () => {
    expect(await command(['generate', '--config', 'vite.config.js'])).toMatchObject({ code: 3, output: expect.stringContaining("'vite.config.js' holds no typegen plugin.") });
    expect(await command(['build'])).toMatchObject({ code: 3, output: expect.stringContaining("Unknown command 'build'.") });
    expect(await command(['check', '--format', 'xml'])).toMatchObject({ code: 3, output: expect.stringContaining("Unknown format 'xml'.") });
    expect(await command(['generate', ...TYPEGEN_CONFIG], { diagnostics: { checks: { 'key-missing': 'fatal' } } })).toMatchObject({ code: 3, output: expect.stringContaining("Could not start the app's dev server.") });
    expect(await missing()).toBe(true);
  });
});

describe('a dev server', () => {
  it.skipIf(KIT_MAJOR < 3)('reads the generated files under the `outDir` SvelteKit is passed inline', async () => {
    const outDir = resolve(APP, '.svelte-kit/elsewhere');

    // No env modules at the default `outDir`, so only the ones under the inline one can serve.
    await rm(GENERATED_DEV, { recursive: true, force: true });

    const server = await serve({ config: 'src/lib/env.js', inlineKit: true, kitOutDir: '.svelte-kit/elsewhere' }, { PUBLIC_DYNAMIC: 'read', PUBLIC_STATIC: 'served' });

    try {
      await settle(async () => (await artifact().catch(() => '')).includes("'env.static-served': any;"));

      expect(await artifact()).toContain("'env.dynamic-read': any;");
      expect(server.output()).not.toContain('[config-unreadable]');
    } finally {
      await server.close();
      await Promise.all([outDir, GENERATED_DEV].map((dir) => rm(dir, { recursive: true, force: true })));
    }
  });

  it.skipIf(KIT_MAJOR < 3)('reads the generated files of the dev server it runs in', async () => {
    const server = await serve({ config: 'src/lib/env.js' }, { PUBLIC_DYNAMIC: 'read', PUBLIC_STATIC: 'served' });

    try {
      await settle(async () => (await artifact().catch(() => '')).includes("'env.static-served': any;"));

      expect(await artifact()).toContain("'env.dynamic-read': any;");
      expect(server.output()).not.toContain('[config-unreadable]');
    } finally {
      await server.close();
    }
  });

  it('leaves a server that fails to start to the framework that runs it', async () => {
    const { stdout } = await run(process.execPath, invoke({ mode: 'serve', ...CONFIG, neighbours: ['failing'] }));

    expect(stdout).toContain('caught: Failed to start.');
    expect(stdout).toContain('survived');
  });

  it('never starts the client\'s plugins of a server that failed to set up', async () => {
    const { stdout } = await run(process.execPath, invoke({ mode: 'serve', ...CONFIG, neighbours: ['counted', 'failingLate'] }));

    expect(stdout).toContain('caught: Failed to set up.');
    expect(stdout).not.toContain('client started');
  });

  it('starts the client\'s plugins of a bundled dev server once', async () => {
    const { stdout } = await run(process.execPath, invoke({ mode: 'serve', ...CONFIG, close: true, neighbours: ['counted'], vite: { experimental: { bundledDev: true } } }));

    expect(stdout.match(/client started/g)).toHaveLength(1);
  });

  it('lets the process end once the server is closed', async () => {
    // A generation that settles after the close would open the watcher again.
    const { stdout } = await run(process.execPath, invoke({ mode: 'serve', ...CONFIG, close: true }), { timeout: 60_000, killSignal: 'SIGKILL' });

    expect(stdout).toContain('closed');
  });

  it('lets the process end once a server that takes its time is closed', async () => {
    const { stdout } = await run(process.execPath, invoke({ mode: 'serve', ...CONFIG, close: true, neighbours: ['slowClose'] }), { timeout: 60_000, killSignal: 'SIGKILL' });

    expect(stdout).toContain('closed');
  });

  it('answers a change to a catalogue a generation read before it changed', async () => {
    const original = await readFile(CATALOGUE, 'utf8');
    const gate = resolve(await mkdtemp(resolve(tmpdir(), 'typegen-')), 'gate');
    const server = await serve({ configExport: 'gated' }, { TYPEGEN_GATE: gate });
    const exists = (path: string) => access(path).then(() => true, () => false);

    try {
      await settle(() => exists(`${gate}.read`));
      await writeFile(CATALOGUE, `${JSON.stringify({ ...JSON.parse(original), added: 'A new one' }, null, 2)}\n`, 'utf8');
      await writeFile(`${gate}.go`, '', 'utf8');
      await settle(async () => (await artifact().catch(() => '')).includes("'home.added': any;"));
    } finally {
      await writeFile(CATALOGUE, original, 'utf8');
      await server.close();
      await rm(dirname(gate), { recursive: true, force: true });
    }
  });

  it('answers a change to a catalogue after the server restarts', async () => {
    const original = await readFile(CATALOGUE, 'utf8');
    const server = await serve({ extractParams: CURLY, restart: true });

    try {
      await settle(async () => (await artifact().catch(() => '')).includes("'home.title': never;"));
      await writeFile(CATALOGUE, `${JSON.stringify({ ...JSON.parse(original), added: 'A new one' }, null, 2)}\n`, 'utf8');
      await settle(async () => (await artifact()).includes("'home.added': never;"));
    } finally {
      await writeFile(CATALOGUE, original, 'utf8');
      await server.close();
    }
  });

  it('answers a change to a catalogue a loader could not read', async () => {
    const original = await readFile(CATALOGUE, 'utf8');
    const server = await serve({ extractParams: CURLY });

    try {
      await settle(async () => (await artifact().catch(() => '')).includes("'home.title': never;"));
      await writeFile(CATALOGUE, '{', 'utf8');
      await settle(async () => server.output().includes('[loader-threw]'));
      await writeFile(CATALOGUE, `${JSON.stringify({ ...JSON.parse(original), added: 'A new one' }, null, 2)}\n`, 'utf8');
      await settle(async () => (await artifact()).includes("'home.added': never;"));
    } finally {
      await writeFile(CATALOGUE, original, 'utf8');
      await server.close();
    }
  });

  it('answers a change to a config it could not read', async () => {
    const config = resolve(APP, 'src/lib/unreadable.js');

    await writeFile(config, 'export const config = ;\n', 'utf8');

    const server = await serve({ config: 'src/lib/unreadable.js', extractParams: CURLY });

    try {
      await settle(async () => server.output().includes('[config-unreadable]'));
      await writeFile(config, "export { config } from './i18n.js';\n", 'utf8');
      await settle(async () => (await artifact().catch(() => '')).includes("'home.title': never;"));
    } finally {
      await server.close();
      await rm(config, { force: true });
    }
  });

  it('answers a catalogue a loader could not read from the start', async () => {
    const original = await readFile(CATALOGUE, 'utf8');
    let server: Awaited<ReturnType<typeof serve>> | undefined;

    try {
      await writeFile(CATALOGUE, '{', 'utf8');
      server = await serve({ extractParams: CURLY });
      await settle(async () => server!.output().includes('[loader-threw]'));
      await writeFile(CATALOGUE, original, 'utf8');
      await settle(async () => (await artifact().catch(() => '')).includes("'home.title': never;"));
    } finally {
      await writeFile(CATALOGUE, original, 'utf8');
      await server?.close();
    }
  });

  it('answers a catalogue that is removed and comes back', async () => {
    const original = await readFile(CATALOGUE, 'utf8');
    const server = await serve({ extractParams: CURLY });

    try {
      await settle(async () => (await artifact().catch(() => '')).includes("'home.title': never;"));
      await rm(CATALOGUE);
      await settle(async () => server.output().includes('[loader-threw]'));
      await writeFile(CATALOGUE, `${JSON.stringify({ ...JSON.parse(original), added: 'A new one' }, null, 2)}\n`, 'utf8');
      await settle(async () => (await artifact()).includes("'home.added': never;"));
    } finally {
      await writeFile(CATALOGUE, original, 'utf8');
      await server.close();
    }
  });

  it('answers a config that is not there yet once it is', async () => {
    const config = resolve(APP, 'src/lib/later.js');
    const server = await serve({ config: 'src/lib/later.js', extractParams: CURLY });

    try {
      await settle(async () => server.output().includes('[config-unreadable]'));
      await writeFile(config, "export { config } from './i18n.js';\n", 'utf8');
      await settle(async () => (await artifact().catch(() => '')).includes("'home.title': never;"));
    } finally {
      await server.close();
      await rm(config, { force: true });
    }
  });

  it('reports an artifact it cannot write, and keeps serving', async () => {
    const server = await serve({ outFile: 'package.json/i18n-schema.d.ts' });

    try {
      await settle(async () => server.output().includes("Could not write 'package.json/i18n-schema.d.ts'."));
    } finally {
      await server.close();
    }
  });

  it('generates on startup and answers a change to a catalogue', async () => {
    const original = await readFile(CATALOGUE, 'utf8');
    const server = await serve({ extractParams: CURLY });

    try {
      await settle(async () => (await artifact().catch(() => '')).includes("'home.title': never;"));

      await writeFile(CATALOGUE, `${JSON.stringify({ ...JSON.parse(original), added: 'A new one' }, null, 2)}\n`, 'utf8');
      await settle(async () => (await artifact()).includes("'home.added': never;"));
    } finally {
      await writeFile(CATALOGUE, original, 'utf8');
      await server.close();
    }
  });

  it.each([
    { listen: false },
    { listen: true },
    { listen: false, neighbours: ['slow'] },
  ])('leaves the app\'s own pre-bundling cache to the app (%o)', async (options) => {
    // A server clears the stale directories of the first cache it loads, once
    // per process. Collecting first would claim that for a cache of its own.
    const stale = resolve(MODULES, '.vite/deps_temp_stale');

    await mkdir(stale, { recursive: true });
    await utimes(stale, 0, 0);

    const server = await serve(options);

    try {
      await settle(async () => !await missing() && !await access(stale).then(() => true, () => false));
    } finally {
      await rm(stale, { recursive: true, force: true });
      await server.close();
    }
  });
});
