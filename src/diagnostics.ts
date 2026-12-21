import type { Diagnostic, Options } from './types.js';

// Every code, in the order a report lists them. The first six mean the key set
// cannot be trusted. Only the two extractor codes among the rest degrade — a
// payload stays unchecked, which is the keys-only mode this package ships
// anyway. An empty key set is not a degradation: it reads as an app with no
// translations, and writing it would erase a working schema.
const CODES = [
  'config-unreadable',
  'config-export-missing',
  'core-too-old',
  'reference-locale-missing',
  'loader-threw',
  'no-keys',
  'extractor-unreadable',
  'extractor-threw',
  'documents-skipped',
  'locale-unserved',
  'loader-skipped',
  'locale-unchecked',
  'format-mismatch',
  'key-missing',
  'key-extra',
  'key-conflict',
  'key-collision',
  'key-duplicate',
  'message-empty',
  'param-mismatch',
  'plural-missing',
] as const satisfies readonly Diagnostic.Code[];

const FATAL_COUNT = 6;

export const FATAL: ReadonlySet<Diagnostic.Code> = new Set(CODES.slice(0, FATAL_COUNT));

const LEVELS: readonly unknown[] = ['off', 'warn', 'error'] satisfies Diagnostic.Level[];

const ORDER = new Map<string, number>(CODES.map((code, index) => [code, index]));

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * What a `diagnostics` option states that cannot be read, as a config states
 * it, which no type checks in JavaScript: a gate that read a mistyped level as
 * a warning would pass what it was set up to stop.
 */
export const misstated = (options: unknown): string | undefined => {
  if (options === undefined) return undefined;
  if (!isObject(options)) return '`diagnostics` is no object.';

  const { checks, ignore, strict, ...rest } = options;
  const [unknown] = Object.keys(rest);

  if (unknown !== undefined) return `\`diagnostics\` holds '${unknown}', which is none of 'checks', 'ignore' and 'strict'.`;

  if (checks !== undefined) {
    if (!isObject(checks)) return '`diagnostics.checks` is no object.';

    for (const code of Object.keys(checks)) {
      if (!ORDER.has(code)) return `\`diagnostics.checks\` names '${code}', which is no diagnostic code.`;
      if (FATAL.has(code as Diagnostic.Code)) return `\`diagnostics.checks\` names '${code}', which is always an error: the key set cannot be trusted.`;
      if (checks[code] !== undefined && !LEVELS.includes(checks[code])) return `\`diagnostics.checks['${code}']\` is none of 'off', 'warn' and 'error'.`;
    }
  }

  if (ignore !== undefined && !(Array.isArray(ignore) && ignore.every((pattern) => typeof pattern === 'string'))) return '`diagnostics.ignore` is no list of patterns.';
  if (strict !== undefined && typeof strict !== 'boolean') return '`diagnostics.strict` is no boolean.';

  return undefined;
};

/** The level of each check, `'warn'` unless the options state another. */
export const levelOf = (options?: Options.Diagnostics) => (code: Diagnostic.Code): Diagnostic.Level => {
  const checks: Record<string, unknown> = options?.checks ?? {};
  const stated = Object.hasOwn(checks, code) ? checks[code] : undefined;

  return LEVELS.includes(stated) ? stated as Diagnostic.Level : 'warn';
};

// `*` stands for any run of characters. Matched part by part, leftmost first,
// so a pattern of many stars stays linear in the text.
const glob = (pattern: string): (text: string) => boolean => {
  const parts = pattern.split('*');

  if (parts.length === 1) return (text) => text === pattern;

  const first = parts[0];
  const last = parts[parts.length - 1];
  const middle = parts.slice(1, -1).filter(Boolean);

  return (text) => {
    const end = text.length - last.length;

    if (end < first.length || !text.startsWith(first) || !text.endsWith(last)) return false;

    let from = first.length;

    for (const part of middle) {
      const at = text.indexOf(part, from);

      if (at === -1 || at + part.length > end) return false;

      from = at + part.length;
    }

    return true;
  };
};

/**
 * Whether the `ignore` patterns leave a key of a locale out: `[<locale>:]<key>`,
 * the text before the first colon being the locale.
 */
export const ignoring = (patterns: readonly string[] = []): (locale: string, key: string) => boolean => {
  const compiled = patterns.filter((pattern) => typeof pattern === 'string').map((pattern) => {
    const colon = pattern.indexOf(':');

    return { locale: colon === -1 ? undefined : glob(pattern.slice(0, colon)), key: glob(pattern.slice(colon + 1)) };
  });

  if (!compiled.length) return () => false;

  return (locale, key) => compiled.some((pattern) => (pattern.locale?.(locale) ?? true) && pattern.key(key));
};

export type Graded = Diagnostic.T & { severity: Diagnostic.Severity };

const compare = (one: string, other: string): number => (one < other ? -1 : one > other ? 1 : 0);

/**
 * Each diagnostic with its severity, the checks that are off left out, in an
 * order that depends on nothing but what was found: what concerns no locale
 * first, then locale by locale, each in the order of the codes.
 */
export const grade = (diagnostics: readonly Diagnostic.T[], options?: Options.Diagnostics): Graded[] => {
  const level = levelOf(options);

  return diagnostics
    .flatMap((diagnostic): Graded[] => {
      if (FATAL.has(diagnostic.code)) return [{ ...diagnostic, severity: 'error' }];

      const stated = level(diagnostic.code);

      if (stated === 'off') return [];

      return [{ ...diagnostic, severity: stated === 'error' || options?.strict === true ? 'error' : 'warning' }];
    })
    .sort((one, other) => (
      compare(one.locale ?? '', other.locale ?? '')
      || (ORDER.get(one.code) ?? CODES.length) - (ORDER.get(other.code) ?? CODES.length)
      || compare(one.message, other.message)
    ));
};
