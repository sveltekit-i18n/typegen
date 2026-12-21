import type { ResolvedConfig } from 'vite';

import { collect } from './collect.js';
import type { Collected, CollectInput } from './collect.js';
import { emit } from './emit.js';
import type { Collection, Diagnostic } from './types.js';

// The codes that mean the key set cannot be trusted. Only the two extractor
// codes degrade — a payload stays unchecked, which is the keys-only mode this
// package ships anyway. An empty key set is not a degradation: it reads as an
// app with no translations, and writing it would erase a working schema.
export const ERRORS = new Set<Diagnostic.Code>([
  'config-unreadable',
  'config-export-missing',
  'core-too-old',
  'reference-locale-missing',
  'loader-threw',
  'no-keys',
]);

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

const report = (collection: Collection, log: Report): boolean => {
  const failed = collection.diagnostics.some(({ code }) => ERRORS.has(code));

  collection.diagnostics.forEach(({ code, message, cause }) => {
    log(ERRORS.has(code) ? 'error' : 'warning', `${message} [${code}]`, cause, code !== 'loader-skipped');
  });

  return !failed;
};

/** What a generation reached of the app, and whether it failed. */
export type Reached = { dependencies: string[]; failed: boolean };

/**
 * What one generation produced: the artifact, unless an error keeps the
 * previous one, and what it reached, unless it never got as far as the app.
 * Nothing at all once `live` says the generation is no longer wanted.
 */
export type Produced = { contents?: string; reached?: Reached };

/**
 * Collects the keys and emits the artifact, reporting every diagnostic. The
 * plugin and the command line both generate through it, so a check reads
 * exactly what a build writes.
 */
export const produce = async (options: CollectInput['options'], resolved: ResolvedConfig, log: Report, live = (): boolean => true): Promise<Produced> => {
  let collected: Collected;

  try {
    collected = await collect({ options, resolved });
  } catch (cause) {
    if (live()) log('error', `Could not read '${options.config}'. [config-unreadable]`, cause);

    return {};
  }

  if (!live()) return {};

  // A generation that failed answers to everything it loaded: a catalogue
  // a loader could not transform is not among what it evaluated.
  if ('cause' in collected) {
    log('error', `Could not read '${options.config}'. [config-unreadable]`, collected.cause);

    return { reached: { dependencies: collected.reached, failed: true } };
  }

  // A key set short of the real one is worse than none: the types would
  // claim a key exists, or hide one that does, and the runtime would
  // disagree. On an error the previous artifact stands.
  if (!report(collected.collection, log)) return { reached: { dependencies: collected.reached, failed: true } };

  const { entries, referenceLocale, skipped, documents } = collected.collection;

  return {
    contents: emit(entries, referenceLocale, skipped, documents).contents,
    reached: { dependencies: collected.dependencies, failed: false },
  };
};
