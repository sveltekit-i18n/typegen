import type { ResolvedConfig } from 'vite';

import { collect } from './collect.js';
import type { Collected, CollectInput } from './collect.js';
import { FATAL, grade } from './diagnostics.js';
import type { Graded } from './diagnostics.js';
import { emit } from './emit.js';
import type { Diagnostic } from './types.js';

// A throw carries whatever was thrown, which need not be an `Error` and need
// not stringify to anything useful. A skipped loader is expected to throw, for
// the route params it was not handed, so its stack is left out.
export const explain = (cause: unknown, traced: boolean): string => {
  if (cause instanceof Error) return (traced ? cause.stack : undefined) ?? `${cause.name}: ${cause.message}`;

  try {
    return JSON.stringify(cause) ?? Object.prototype.toString.call(cause);
  } catch {
    return Object.prototype.toString.call(cause);
  }
};

export type Report = (severity: Diagnostic.Severity, message: string, cause?: unknown, traced?: boolean) => void;

// What fails a build or a command: a check at `error`, and under `strict` a
// generation that could not be trusted too, which otherwise only keeps the
// previous artifact.
const fails = ({ code, severity }: Graded, strict: boolean): boolean => severity === 'error' && (strict || !FATAL.has(code));

/** What a generation reached of the app, and whether it failed. */
export type Reached = { dependencies: string[]; failed: boolean };

/**
 * What one generation produced: the artifact, unless a fatal code keeps the
 * previous one, what it reached, unless it never got as far as the app, and
 * what it reported, in report order, with the entries that fail a build
 * among them. Nothing at all once `live` says the generation is no longer
 * wanted.
 */
export type Produced = { contents?: string; reached?: Reached; diagnostics: Graded[]; failing: Graded[] };

/**
 * Collects the keys and emits the artifact, reporting every diagnostic. The
 * plugin and the command line both generate through it, so a check reads
 * exactly what a build writes.
 */
export const produce = async (options: CollectInput['options'], resolved: ResolvedConfig, log: Report, live = (): boolean => true): Promise<Produced> => {
  const strict = options.diagnostics?.strict === true;

  const reported = (graded: Graded[]): Pick<Produced, 'diagnostics' | 'failing'> => {
    graded.forEach(({ code, severity, message, cause }) => {
      log(severity, `${message} [${code}]`, cause, code !== 'loader-skipped');
    });

    return { diagnostics: graded, failing: graded.filter((entry) => fails(entry, strict)) };
  };

  const unreadable = (cause: unknown): Pick<Produced, 'diagnostics' | 'failing'> => reported([{
    code: 'config-unreadable',
    severity: 'error',
    message: `Could not read '${options.config}'.`,
    cause,
  }]);

  let collected: Collected;

  try {
    collected = await collect({ options, resolved });
  } catch (cause) {
    return live() ? unreadable(cause) : { diagnostics: [], failing: [] };
  }

  if (!live()) return { diagnostics: [], failing: [] };

  // A generation that failed answers to everything it loaded: a catalogue
  // a loader could not transform is not among what it evaluated.
  if ('cause' in collected) return { ...unreadable(collected.cause), reached: { dependencies: collected.reached, failed: true } };

  const report = reported(grade(collected.collection.diagnostics, options.diagnostics));

  // A key set short of the real one is worse than none: the types would
  // claim a key exists, or hide one that does, and the runtime would
  // disagree. On such an error the previous artifact stands; a check at
  // `error` leaves the key set as it is, and the artifact is written.
  if (report.diagnostics.some(({ code }) => FATAL.has(code))) return { ...report, reached: { dependencies: collected.reached, failed: true } };

  const { entries, referenceLocale, skipped, documents } = collected.collection;

  return {
    ...report,
    contents: emit(entries, referenceLocale, skipped, documents).contents,
    reached: { dependencies: collected.dependencies, failed: false },
  };
};
