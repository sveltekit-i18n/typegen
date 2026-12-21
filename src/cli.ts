#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import type { Plugin } from 'vite';

import { placeholder } from './emit.js';
import { explain, produce } from './generate.js';
import type { Report } from './generate.js';
import { COMMAND, NAME, started } from './plugin.js';
import type { Settings } from './plugin.js';
import { writeIfChanged } from './write.js';

const USAGE = `Usage: sveltekit-i18n-typegen <generate|check> [options]

Commands:
  generate             Writes the artifact of each typegen plugin the Vite config holds.
  check                Generates it in memory and fails when the written one differs.

Options:
  -c, --config <file>  The Vite config file. Defaults to the one Vite finds in the working directory.
  -m, --mode <mode>    The mode the config is resolved in. Defaults to development.
      --strict         Fails on a warning as on an error.
  -h, --help           Shows this help.

Exit codes: 0 done, 1 an error, a stale artifact or, under --strict, a warning, 2 a usage error or no plugin.`;

const fail = (message: string): never => {
  console.error(`${message}\n\n${USAGE}`);
  process.exit(2);
};

const parsed = (() => {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        config: { type: 'string', short: 'c' },
        mode: { type: 'string', short: 'm' },
        strict: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
    });
  } catch (error) {
    return fail((error as Error).message);
  }
})();

if (parsed.values.help) {
  console.log(USAGE);
  process.exit(0);
}

const [command, ...rest] = parsed.positionals;

if (command !== 'generate' && command !== 'check') fail(command ? `Unknown command '${command}'.` : 'No command given.');
if (rest.length) fail(`Unexpected argument '${rest[0]}'.`);

const { strict, config: configFile, mode } = parsed.values;

const { createServer } = await import('vite');

// The app is served as `vite dev` serves it, behind a framework's server, so
// a framework that writes the modules its config imports as its dev server
// starts (SvelteKit 3's server options and env modules) has written them:
// there is no other dev server to have done it. Nothing listens and nothing
// is watched, and the plugin leaves the generation to the command line.
(globalThis as Record<symbol, unknown>)[COMMAND] = true;

const server = await createServer({
  root: process.cwd(),
  ...configFile && { configFile: resolve(configFile) },
  ...mode && { mode },
  logLevel: 'warn',
  server: { middlewareMode: true, watch: null, ws: false },
}).catch((cause: unknown) => fail(`Could not start the app's dev server.\n${explain(cause, true)}`));

const resolved = server.config;

// A request still open, a loader past its deadline among them, can hold the
// close forever.
const close = (): Promise<unknown> => Promise.race([
  server.close().catch(() => {}),
  new Promise((closed) => { setTimeout(closed, 5_000).unref(); }),
]);

const instances = resolved.plugins
  .filter((plugin): plugin is Plugin<{ options: Settings }> => plugin.name === NAME && !!(plugin.api as { options?: Settings } | undefined)?.options)
  .map(({ api }) => api!.options);

if (!instances.length) {
  await close();
  fail(`The Vite config${resolved.configFile ? ` '${relative(process.cwd(), resolved.configFile)}'` : ''} holds no typegen plugin.`);
}

let failed = !await started(server);

if (failed) console.error('error: The app\'s dev server did not start.');

const log: Report = (severity, message, cause, traced = true) => {
  if (severity === 'error' || strict) failed = true;

  console.error(`${severity}: ${message}${cause === undefined ? '' : `\n${explain(cause, traced)}`}`);
};

for (const settings of failed ? [] : instances) {
  if (!settings.enabled) {
    console.log(`'${settings.outFile}' is skipped: its plugin is not enabled.`);

    continue;
  }

  const outFile = isAbsolute(settings.outFile) ? settings.outFile : resolve(resolved.root, settings.outFile);

  if (command === 'generate') {
    const write = async (contents: string): Promise<boolean> => {
      try {
        await writeIfChanged(outFile, contents);

        return true;
      } catch (cause) {
        log('error', `Could not write '${settings.outFile}'.`, cause);

        return false;
      }
    };

    // Written first, as the plugin writes it, so a project still compiles
    // after a generation that failed.
    const current = await readFile(outFile, 'utf8').catch(() => undefined);

    if (current === undefined && !await write(placeholder())) continue;

    const { contents } = await produce(settings, resolved, log);

    if (contents !== undefined && await write(contents)) console.log(`'${settings.outFile}' is ${contents === current ? 'up to date' : 'written'}.`);
  } else {
    const { contents } = await produce(settings, resolved, log);

    if (contents === undefined) continue;

    const current = await readFile(outFile, 'utf8').catch(() => undefined);

    if (current === contents) {
      console.log(`'${settings.outFile}' is up to date.`);
    } else {
      failed = true;
      console.error(`'${settings.outFile}' is ${current === undefined ? 'missing' : 'stale'}: run \`sveltekit-i18n-typegen generate\`.`);
    }
  }
}

await close();

// A loader past its deadline, or a plugin of the app, can hold the process
// open once the work is done.
process.exit(failed ? 1 : 0);
