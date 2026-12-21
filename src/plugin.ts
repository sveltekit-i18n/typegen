import { access } from 'node:fs/promises';
import { isAbsolute, resolve as resolvePath, sep } from 'node:path';

import type { Plugin, ResolvedConfig, ViteDevServer } from 'vite';

import { collect } from './collect.js';
import type { Collected } from './collect.js';
import { FATAL, grade, misstated } from './diagnostics.js';
import { emit, placeholder } from './emit.js';
import type { Collection, Diagnostic, Options } from './types.js';
import { writeIfChanged } from './write.js';

const NAME = 'sveltekit-i18n-typegen';

const DEFAULT_OUT_FILE = 'src/i18n-schema.d.ts';

const absolute = (root: string, path: string): string => (isAbsolute(path) ? path : resolvePath(root, path));

// Module ids are `/`-separated whatever the platform, while the watcher reports
// the paths the platform spells. One form has to win before they are compared.
const posix = (path: string): string => path.split(sep).join('/');

const exists = (path: string): Promise<boolean> => access(path).then(() => true, () => false);

// A throw carries whatever was thrown, which need not be an `Error` and need
// not stringify to anything useful. A skipped loader is expected to throw, for
// the route params it was not handed, so its stack is left out.
const explain = (cause: unknown, traced: boolean): string => {
  if (cause instanceof Error) return (traced ? cause.stack : undefined) ?? `${cause.name}: ${cause.message}`;

  try {
    return JSON.stringify(cause) ?? Object.prototype.toString.call(cause);
  } catch {
    return Object.prototype.toString.call(cause);
  }
};

// One build resolves its config once and starts an environment per target, so
// `buildStart` arrives more than once for the same work. Keyed by the config
// object rather than by a flag, so a second build in the same process — a
// programmatic one — generates again; a watcher's next round keeps the config
// and clears its entry instead.
const generated = new WeakSet<ResolvedConfig>();

// The artifacts a build is generating. SvelteKit 2 builds its client inside
// the server build, from the config file loaded again, so a second instance of
// the plugin starts while the first one's build is still open. Held on the global
// because loading the config file again can load this module again too.
const REGISTRY = Symbol.for('sveltekit-i18n-typegen:building');

const building = ((globalThis as Record<symbol, unknown>)[REGISTRY] ??= new Set<string>()) as Set<string>;

// Called from this plugin's own `buildStart` for the client, so the start is
// Vite's and under way; once this call has returned it can be joined. Vite loads its
// optimizers the moment it is over, and reports a start that failed itself; a
// bundled dev server starts the client through its bundler and has loaded them
// already.
const started = async (server: ViteDevServer): Promise<boolean> => {
  await Promise.resolve();

  if (!server.config.experimental.bundledDev) {
    try {
      await server.environments.client?.pluginContainer.buildStart();
    } catch {
      return false;
    }
  }

  await new Promise((next) => { setTimeout(next, 0); });

  return true;
};

type Generated = { dependencies: string[]; failed: boolean };

type Report = (severity: Diagnostic.Severity, message: string, cause?: unknown, traced?: boolean) => void;

// What fails a build: a check at `error`, and under `strict` a generation
// that could not be trusted too, which otherwise only keeps the previous
// artifact.
const fails = (code: Diagnostic.Code, severity: Diagnostic.Severity, strict: boolean): boolean => severity === 'error' && (strict || !FATAL.has(code));

const UNREADABLE = 'config-unreadable';

/** Whether the key set can be trusted, and the messages that fail a build. */
const report = (collection: Collection, log: Report, options?: Options.Diagnostics): { trusted: boolean; failing: string[] } => {
  const graded = grade(collection.diagnostics, options);

  graded.forEach(({ code, severity, message, cause }) => {
    log(severity, `${message} [${code}]`, cause, code !== 'loader-skipped');
  });

  return {
    trusted: !graded.some(({ code }) => FATAL.has(code)),
    failing: graded.filter(({ code, severity }) => fails(code, severity, options?.strict === true)).map(({ code, message }) => `${message} [${code}]`),
  };
};

/**
 * Generates the `TranslationSchema` type from the app's own translation files.
 *
 * The key set cannot be read off the catalogues: loaders are functions, a
 * `namespace` prefixes its data at runtime and `preprocess` reshapes what
 * lands. So the config is EVALUATED, inside the app's own Vite pipeline, and
 * the keys are read back off the core the app itself would build.
 */
export const typegen = (options: Options.T): Plugin => {
  const invalid = misstated((options as { diagnostics?: unknown } | undefined)?.diagnostics);

  if (invalid) throw new TypeError(`[${NAME}] ${invalid}`);

  const settings = {
    configExport: 'config',
    outFile: DEFAULT_OUT_FILE,
    enabled: true,
    ...options,
  };

  let resolved: ResolvedConfig;
  let outFile: string;
  let claimed = false;
  // Set by a dev server, for its client's start.
  let start: (() => void) | undefined;

  // Released once the claiming build is over, so the next one generates again.
  const release = (): void => {
    if (!claimed) return;

    building.delete(outFile);
    claimed = false;
  };

  const write = async (contents: string, log: Report): Promise<boolean> => {
    try {
      await writeIfChanged(outFile, contents);

      return true;
    } catch (cause) {
      log('error', `Could not write '${settings.outFile}'.`, cause);

      return false;
    }
  };

  // `live` answers whether the server it runs for still serves: one that
  // restarted has a successor writing the same file. `reached` hears what the
  // generation reached and whether it failed, unless it never got as far as
  // the app, and hears it before the artifact is written: whoever watches
  // those files has them watched by the time the artifact tells a change.
  // Resolves to the messages that fail a build, which a dev server only logs.
  const generate = async (log: Report, live = (): boolean => true, reached?: (generated: Generated) => void): Promise<string[]> => {
    const unreadable = (cause: unknown): string[] => {
      const message = `Could not read '${settings.config}'. [${UNREADABLE}]`;

      log('error', message, cause);

      return fails(UNREADABLE, 'error', settings.diagnostics?.strict === true) ? [message] : [];
    };

    // Written before anything else. An empty interface degrades to plain
    // `string` keys, so a project compiles both before the first generation
    // and after a failed one; without it a cold clone cannot even typecheck.
    if (!await exists(outFile) && !(live() && await write(placeholder(), log))) return [];

    let collected: Collected;

    try {
      collected = await collect({ options: settings, resolved });
    } catch (cause) {
      return live() ? unreadable(cause) : [];
    }

    if (!live()) return [];

    // A generation that failed answers to everything it loaded: a catalogue
    // a loader could not transform is not among what it evaluated.
    if ('cause' in collected) {
      const failing = unreadable(collected.cause);

      reached?.({ dependencies: collected.reached, failed: true });

      return failing;
    }

    // A key set short of the real one is worse than none: the types would
    // claim a key exists, or hide one that does, and the runtime would
    // disagree. On such an error the previous artifact stands; a check at
    // `error` leaves the key set as it is, and the artifact is written.
    const { trusted, failing } = report(collected.collection, log, settings.diagnostics);

    if (!trusted) {
      reached?.({ dependencies: collected.reached, failed: true });

      return failing;
    }

    const { entries, referenceLocale, skipped, documents } = collected.collection;

    reached?.({ dependencies: collected.dependencies, failed: false });
    await write(emit(entries, referenceLocale, skipped, documents).contents, log);

    return failing;
  };

  return {
    name: NAME,

    configResolved(config) {
      resolved = config;
      outFile = absolute(config.root, settings.outFile);
    },

    // After the other plugins' own: SvelteKit 3 writes a build's env modules,
    // which the collection reads, as its plugins start.
    buildStart: {
      order: 'post',
      async handler() {
        if (resolved.command === 'serve' && this.environment?.name === 'client') start?.();

        if (!settings.enabled || resolved.command !== 'build' || generated.has(resolved) || building.has(outFile)) return;

        generated.add(resolved);
        building.add(outFile);
        claimed = true;

        // A generation that could not run is reported, never thrown. The
        // artifact is types: a build that cannot be typed still deploys, and
        // the placeholder keeps the project compiling. Making a deploy hinge
        // on a loader that blinked would be the worse trade, unless the app
        // asks for it: a check it grades an error fails the build, and under
        // `strict` everything reported does.
        const failing = await generate((_severity, message, cause, traced = true) => {
          this.warn(cause === undefined ? message : `${message}\n${explain(cause, traced)}`);
        });

        if (failing.length) this.error(`${failing.length === 1 ? 'An error' : `${failing.length} errors`} in the translations:\n${failing.join('\n')}`);
      },
    },

    buildEnd(error) {
      if (error) release();
    },

    // Ahead of the other plugins' `closeBundle`: one that throws, an adapter
    // failing, stops the ones after it.
    closeBundle: { order: 'pre', handler: release },

    // The watcher's next change starts the next round, on the same config; a
    // round that failed while writing its bundle never closed it.
    watchChange() {
      generated.delete(resolved);
      release();
    },

    closeWatcher: release,

    configureServer(server) {
      if (!settings.enabled) return;

      const log: Report = (severity, message, cause, traced = true) => {
        const level = severity === 'error' ? 'error' : 'warn';

        server.config.logger[level](`[${NAME}] ${message}`);

        if (cause !== undefined) server.config.logger[level](explain(cause, traced));
      };

      const generatedId = posix(outFile);
      // Answered whatever the last generation reached: one that could not
      // find it reached nothing of it.
      const configId = posix(absolute(resolved.root, settings.config));

      // What a regeneration answers to besides the config: every catalogue
      // the loaders actually reached, the other locales' included, a linked
      // workspace package's outside the root too. The artifact itself is left
      // out — it lands inside the tree the server watches — and so is a
      // specifier that never resolved to a file.
      const watched = new Set<string>();
      const answers = (id: string): boolean => id === configId || watched.has(id);

      // What changed while a generation was queued or running, which may have
      // read it before the change — a file it reaches for the first time
      // included, which no watch set names yet.
      const touched = new Set<string>();
      let queued = 0;

      const changed = (path: string): void => {
        const id = posix(path);

        if (answers(id)) void regenerate();
        else if (queued) touched.add(id);
      };

      // A watcher drops its listeners the moment it starts to close, and
      // adding to a closed one opens it again, with the process. Each server
      // has a watcher of its own, so this answers for this server alone.
      const serving = (): boolean => server.watcher.listeners('change').includes(changed);

      // Only a generation that did not fail narrows the set: one that failed
      // may never have reached the file whose next change fixes it.
      const remember = ({ dependencies, failed }: Generated): void => {
        if (!serving()) return;

        if (!failed) watched.clear();

        dependencies
          .filter((id) => isAbsolute(id) && id !== generatedId)
          .forEach((id) => watched.add(id));

        server.watcher.add([...watched]);

        const missed = [...touched].some(answers);

        touched.clear();

        if (missed) void regenerate();
      };

      // Saving a whole editor session changes several files at once, and each
      // generation runs a Vite pipeline of its own. Chaining them is what keeps
      // the last write the last one to have been derived; a change that lands
      // before the queued generation starts is one it reads, so it queues no
      // other.
      let pending = Promise.resolve();
      let waiting = false;

      const regenerate = (): Promise<void> => {
        if (waiting) return pending;

        waiting = true;
        queued += 1;
        pending = pending.then(async () => {
          waiting = false;

          try {
            if (serving()) await generate(log, serving, remember);
          } finally {
            queued -= 1;
          }
        });

        return pending;
      };

      // A file a failed generation could not find, or one a branch switch
      // removes, comes back as an addition.
      server.watcher.on('change', changed);
      server.watcher.on('add', changed);
      server.watcher.on('unlink', changed);

      // Once the server has started its own pre-bundling: the first cache a
      // process loads is the one whose stale directories Vite clears. It does
      // that the moment the client's plugins have started, which Vite does on
      // `listen()`, or once it is created behind a framework's server.
      start = () => {
        start = undefined;
        void started(server).then((ready) => (ready ? regenerate() : undefined));
      };
    },
  };
};
