#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import type { Plugin } from 'vite';

import { closed } from './collect.js';
import { placeholder } from './emit.js';
import type { Graded } from './diagnostics.js';
import { explain, produce } from './generate.js';
import type { Report } from './generate.js';
import { COMMAND, NAME, started } from './plugin.js';
import type { Settings } from './plugin.js';
import { writeIfChanged } from './write.js';

const USAGE = `Usage: sveltekit-i18n-typegen <generate|check> [options]

Commands:
  generate             Writes the artifact of each typegen plugin the Vite config holds.
  check                Generates it in memory, writes no artifact, and fails when the written one differs.

Options:
  -c, --config <file>  The Vite config file. Defaults to the one Vite finds in the working directory.
  -m, --mode <mode>    The mode the config is resolved in. Defaults to development.
      --strict         Reads every warning as an error, as the plugin's \`diagnostics.strict\` does.
      --format <text|json>
                       How the result is printed. Defaults to text.
  -h, --help           Shows this help.

Exit codes: 0 done, 1 an artifact is stale or missing (check), 2 a diagnostic is an error or an
artifact could not be read or written, 3 a usage error, no plugin, an app that does not start or a run that
failed unexpectedly. The highest wins.`;

const STALE = 1;
const ERROR = 2;
const USAGE_ERROR = 3;

const misused = (message: string): never => {
  console.error(`${message}\n\n${USAGE}`);
  process.exit(USAGE_ERROR);
};

const parsed = (() => {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        config: { type: 'string', short: 'c' },
        mode: { type: 'string', short: 'm' },
        strict: { type: 'boolean', default: false },
        format: { type: 'string', default: 'text' },
        help: { type: 'boolean', short: 'h', default: false },
      },
    });
  } catch (error) {
    return misused((error as Error).message);
  }
})();

if (parsed.values.help) {
  console.log(USAGE);
  process.exit(0);
}

const [command, ...rest] = parsed.positionals;

if (command !== 'generate' && command !== 'check') misused(command ? `Unknown command '${command}'.` : 'No command given.');
if (rest.length) misused(`Unexpected argument '${rest[0]}'.`);

const { strict, config: configFile, mode, format } = parsed.values;

if (format !== 'text' && format !== 'json') misused(`Unknown format '${format}'.`);

const json = format === 'json';

// Under `json` the document is the one thing printed to the standard output,
// so what the app prints there while it runs goes to the standard error.
const print = process.stdout.write.bind(process.stdout);

if (json) process.stdout.write = process.stderr.write.bind(process.stderr);

type Status = 'written' | 'up-to-date' | 'stale' | 'missing' | 'failed' | 'skipped';

/** One plugin's artifact, as `--format json` prints it. */
type Artifact = {
  /** As the plugin's `outFile` states it. */
  outFile: string;
  status: Status;
  /** Whether warnings were read as errors, by `--strict` or by the plugin. */
  strict: boolean;
  /** In report order, a cause as its name and message. */
  diagnostics: (Omit<Graded, 'cause'> & { cause?: string })[];
  /** Why the artifact could not be read or written, or what failed the run meanwhile. */
  error?: string;
};

const artifacts: Artifact[] = [];
let finished = false;
// A write under way, which the exit waits for: cut short, it would leave the
// artifact empty.
let writing: Promise<unknown> | undefined;

// Printed once, and the only thing on the standard output under `json`.
const finish = (failure?: string): Promise<never> => {
  if (finished) return new Promise(() => {});

  finished = true;

  const exitCode = failure !== undefined ? USAGE_ERROR : Math.max(0, ...artifacts.map(({ status, diagnostics, error }) => (
    error !== undefined || diagnostics.some(({ severity }) => severity === 'error') ? ERROR : status === 'stale' || status === 'missing' ? STALE : 0
  )));

  if (!json && failure !== undefined) console.error(`error: ${failure}`);

  // A loader past its deadline, or a plugin of the app, can hold the process
  // open once the work is done, so it exits once both outputs have drained: a
  // pipe takes only part of a write at once. Should the app throw meanwhile,
  // and the process end on its own, it ends with the same code.
  process.exitCode = exitCode;

  const report = json ? `${JSON.stringify({ command, strict, exitCode, ...failure !== undefined && { error: failure }, artifacts }, null, 2)}\n` : '';

  void Promise.resolve(writing).then(() => print(report, () => {
    process.stderr.write('', () => process.exit(exitCode));
  }));

  return new Promise(() => {});
};

// The artifact being generated, which a run that fails unexpectedly fails.
let generating: Artifact | undefined;

// What throws past the arguments is no stale artifact.
const fail = (failure: string): void => {
  if (generating && !finished) Object.assign(generating, { status: 'failed', error: failure });

  void finish(failure);
};

process.on('uncaughtException', (cause) => fail(`The run failed unexpectedly.\n${explain(cause, !json)}`));

// Nothing is left to wait on, and the run has not finished: a plugin or a
// module of the app awaits what never settles.
process.on('beforeExit', () => fail('The run could not finish: the app waits on a promise that never settles.'));

const { createServer } = await import('vite');

// The app is served as `vite dev` serves it, behind a framework's server, so
// a framework that writes the modules its config imports as its dev server
// starts (SvelteKit 3's server options and env modules) has written them:
// there is no other dev server to have done it. Nothing listens and nothing
// is watched, and the plugin leaves the generation to the command line.
(globalThis as Record<symbol, unknown>)[COMMAND] = true;

const server = await createServer({
  ...configFile && { configFile: resolve(configFile) },
  ...mode && { mode },
  logLevel: 'warn',
  server: { middlewareMode: true, ws: false },
  // Stated once every `config` hook ran: Vite merges what a framework states of
  // the watcher (SvelteKit's ignored paths) over a `null` of the inline config.
  plugins: [{ name: `${NAME}:unwatched`, enforce: 'post', configResolved: ({ server: options }) => { options.watch = null; } }],
}).catch((cause: unknown) => finish(`Could not start the app's dev server.\n${explain(cause, !json)}`));

const resolved = server.config;

const close = (): Promise<void> => closed(server.close());

const instances = resolved.plugins
  .filter((plugin): plugin is Plugin<{ options: Settings }> => plugin.name === NAME && !!(plugin.api as { options?: Settings } | undefined)?.options)
  .map(({ api }) => api!.options);

if (!instances.length) {
  await close();
  await finish(`The Vite config${resolved.configFile ? ` '${relative(process.cwd(), resolved.configFile)}'` : ''} holds no typegen plugin.`);
}

if (!await started(server)) {
  await close();
  await finish('The app\'s dev server did not start.');
}

// The diagnostics go to the standard error as they are found, and under
// `json` into the one document instead.
const log: Report = (severity, message, cause, traced = true) => {
  if (!json && !finished) console.error(`${severity}: ${message}${cause === undefined ? '' : `\n${explain(cause, traced)}`}`);
};

const say = (message: string): void => {
  if (!json && !finished) console.log(message);
};

const warn = (message: string): void => {
  if (!json && !finished) console.error(message);
};

for (const settings of instances) {
  if (finished) break;

  const artifact: Artifact = { outFile: settings.outFile, status: 'skipped', strict: strict || settings.diagnostics?.strict === true, diagnostics: [] };

  artifacts.push(artifact);
  generating = undefined;

  if (!settings.enabled) {
    say(`'${settings.outFile}' is skipped: its plugin is not enabled.`);

    continue;
  }

  generating = artifact;

  const outFile = isAbsolute(settings.outFile) ? settings.outFile : resolve(resolved.root, settings.outFile);

  // Once the run failed, nothing more is written, and a write under way
  // completes: the artifact it reports as failed holds what it held or what
  // was being written.
  const write = async (contents: string): Promise<boolean> => {
    if (finished) return false;

    try {
      const written = writeIfChanged(outFile, contents);

      writing = written.catch(() => {});
      await written;

      return !finished;
    } catch (cause) {
      if (finished) return false;

      artifact.status = 'failed';
      artifact.error = `Could not write '${settings.outFile}'.\n${explain(cause, false)}`;
      log('error', `Could not write '${settings.outFile}'.`, cause);

      return false;
    }
  };

  // Written first, as the plugin writes it, so a project still compiles
  // after a generation that failed.
  let before: string | undefined;

  try {
    before = await readFile(outFile, 'utf8');
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') {
      if (finished) break;

      artifact.status = 'failed';
      artifact.error = `Could not read '${settings.outFile}'.\n${explain(cause, false)}`;
      log('error', `Could not read '${settings.outFile}'.`, cause);

      continue;
    }
  }

  if (command === 'generate' && before === undefined && !await write(placeholder())) continue;
  if (finished) break;

  const { contents, diagnostics } = await produce({ ...settings, diagnostics: { ...settings.diagnostics, strict: artifact.strict } }, resolved, log);

  if (finished) break;

  artifact.diagnostics = diagnostics.map(({ cause, ...diagnostic }) => ({ ...diagnostic, ...cause !== undefined && { cause: explain(cause, false) } }));

  // The keys could not be derived, so whatever is written stands.
  if (contents === undefined) {
    artifact.status = 'failed';

    continue;
  }

  if (command === 'generate') {
    if (!await write(contents)) continue;

    artifact.status = contents === before ? 'up-to-date' : 'written';
    say(`'${settings.outFile}' is ${contents === before ? 'up to date' : 'written'}.`);
  } else if (contents === before?.replace(/\r\n/g, '\n')) {
    // A checkout that turns line endings into CRLF holds the same artifact.
    artifact.status = 'up-to-date';
    say(`'${settings.outFile}' is up to date.`);
  } else {
    artifact.status = before === undefined ? 'missing' : 'stale';
    warn(`'${settings.outFile}' is ${artifact.status}: run \`sveltekit-i18n-typegen generate\`.`);
  }
}

generating = undefined;

await close();

await finish();
