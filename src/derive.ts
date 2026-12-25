import type { Extension, Parser } from '@sveltekit-i18n/base';

import { FATAL, ignoring, levelOf } from './diagnostics.js';
import type { Collection, Diagnostic, Entry, Options, Skipped } from './types.js';

type LoaderProps = { locale: string; namespace: unknown; route: string; params: Record<string, string> };

type Descriptor = { namespace?: unknown; key?: unknown; locale?: string; routes?: unknown; loader?: (props: LoaderProps) => unknown };

/** One locale and one namespace, the shape the core's `resolveLoaders` hands back. */
type Loader = { namespace: unknown; locale: string; routes?: unknown; loader?: Descriptor['loader'] };

/** A locale, or the map of locales per locale a 3.5 core takes in its place. */
type Selection = string | { readonly [locale: string]: string | readonly string[] };

type Config = {
  loaders?: readonly unknown[];
  translations?: Record<string, unknown>;
  defaultLocale?: Selection;
  initLocale?: string;
  fallbackLocale?: Selection;
  preprocess?: unknown;
  log?: unknown;
  sanitizeLocales?: boolean | ((locale: string) => string);
};

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

// The extractor is the app's parser, so its output is read at this boundary:
// `emit` takes a name and a condition as the contract spells them.
const isParamSpec = (spec: unknown): spec is Parser.ParamSpec => (
  isObject(spec)
  && typeof spec.name === 'string'
  && (spec.when === undefined || (Array.isArray(spec.when) && spec.when.every((one) => (
    isObject(one) && typeof one.param === 'string' && typeof one.branch === 'string'
  ))))
);

/**
 * One selector over a parameter, as base's `Parser.Selector` spells it. Typed
 * here, since the cores this package runs beside from 3.0 on do not all name
 * it, and read at the boundary as the parameters are.
 */
type Selector = { param: string; kind: string; branches: readonly string[]; fallback?: string };

/** The parser's selector extractor, base's `Parser.ExtractSelectors`. */
export type ExtractSelectors = ((message: any, context?: { key: string; locale: string }) => unknown) & { kinds?: unknown };

const isSelector = (selector: unknown): selector is Selector => (
  isObject(selector)
  && typeof selector.param === 'string'
  && typeof selector.kind === 'string'
  && Array.isArray(selector.branches) && selector.branches.every((branch) => typeof branch === 'string')
  && (selector.fallback === undefined || typeof selector.fallback === 'string')
);

// The selector kinds whose branches a locale's plural rules decide, and the
// rules of each. A `select` has no set of branches to be complete against.
const PLURAL_TYPES: Record<string, Intl.PluralRuleType | undefined> = Object.assign(Object.create(null), { plural: 'cardinal', ordinal: 'ordinal' });

const CATEGORIES = ['zero', 'one', 'two', 'few', 'many', 'other'];

// The plural categories a locale has, in CLDR's order; none for a locale
// `Intl` has no rules of its own for, which it would answer with another's.
const categoriesOf = (locale: string, type: Intl.PluralRuleType): readonly string[] | undefined => {
  try {
    if (!Intl.PluralRules.supportedLocalesOf(locale).length) return undefined;

    const categories: readonly string[] = new Intl.PluralRules(locale, { type }).resolvedOptions().pluralCategories;

    return CATEGORIES.filter((category) => categories.includes(category));
  } catch {
    return undefined;
  }
};

/**
 * The categories no branch of a selector covers: a category is covered by a
 * branch of its name, and `other` also by a catch-all that is no category of
 * the locale. An exact-number branch covers none.
 */
const uncovered = ({ branches, fallback }: Selector, categories: readonly string[]): string[] => (
  categories.filter((category) => !branches.includes(category) && !(category === 'other' && fallback !== undefined && !categories.includes(fallback)))
);

/** A document detector, and the module it was read from, for a diagnostic to name. */
export type Detector = { from: string; detect: Extension.Documents };

export type ResolveLoaders = (loaders: readonly any[] | undefined, sanitizeLocales?: any) => readonly Loader[];

export type Probe = {
  addTranslations: (translations: any) => void;
  translations: Record<string, Record<string, unknown>>;
};

export type DeriveInput = {
  /**
   * Built by the caller from the APP's own copy of the core, carrying the
   * config's `preprocess` — the key set has to be the one the app's version
   * produces, not this package's — and sanitizing no locale.
   */
  probe: Probe;
  /** What the config module carried, which may be nothing at all. */
  config?: Config;
  /** The name it was looked for under, so a diagnostic can name it. */
  configExport?: string;
  /** What the module does export, so a near miss can be named too. */
  configExports?: readonly string[];
  /** The core's own `sanitizeLocales`, from the app's copy of it. */
  sanitizeLocales: (...locales: unknown[]) => string[];
  /**
   * The core's own `resolveLoaders`, from the app's copy of it. A 3.0 core has
   * none, and its loaders are read here instead.
   */
  resolveLoaders?: ResolveLoaders;
  /**
   * The core's own `matchLocale`, from the app's copy of it, which settles a
   * stated locale on one the config serves. A 3.0 core has none.
   */
  matchLocale?: (requested: string, available: readonly string[]) => string | undefined;
  /**
   * The `fallbackLocales` of an instance the app's copy of the core built
   * from the config's `fallbackLocale` and `sanitizeLocales`: the locales a
   * key missing from a locale is read in. A core before 3.5 has none, and
   * takes a `fallbackLocale` that is a locale alone, which is read here.
   */
  fallbackLocales?: (locale: string) => readonly string[];
  /** Where the core the config runs on was found, for a diagnostic to name. */
  coreLocation?: string | null;
  /** Whether the other locales are loaded and compared with the reference. Defaults to `true`. */
  checkLocales?: boolean;
  extract: Parser.ExtractParams | null;
  /** Why there is no extractor although one was asked for. */
  extractorFailure?: { message: string; cause?: unknown } | null;
  /** The parser's selector extractor, where one was asked for and read. */
  extractSelectors?: ExtractSelectors | null;
  /** Why there is no selector extractor although one was asked for. */
  selectorsFailure?: { message: string; cause?: unknown } | null;
  /** The level of each check, and the keys none reports. */
  diagnostics?: Options.Diagnostics;
  /** The document detectors that were read, in the order they were asked for. */
  documents?: readonly Detector[];
  /** Why a detector asked for could not be read. */
  documentsFailures?: readonly { message: string; cause?: unknown }[];
  referenceLocale?: string;
  /** How long one loader may take. Defaults to thirty seconds. */
  deadline?: number;
};

/**
 * The normalization `config.sanitizeLocales` asks for, mirroring the core's own
 * three branches: a custom transform, no normalization at all, or the default.
 * A custom one is consumer code, so a throw or an empty answer degrades to the
 * locale as authored rather than losing it.
 */
const sanitizerFor = ({ sanitizeLocales: custom }: Config, fallback: (...locales: unknown[]) => string[]) => (
  (locale: string): string => {
    if (typeof custom === 'function') {
      try {
        return `${custom(locale) || locale}`;
      } catch {
        return locale;
      }
    }

    // The core's default parameter covers only `undefined`; any other falsy
    // value turns normalization off, in a JavaScript config too.
    if (custom !== undefined && !custom) return locale;

    const [sanitized = locale] = fallback(locale);

    return sanitized;
  }
);

// How `preprocess: 'full'` joins a key to its parent's.
const join = (prefix: string, key: string): string => (prefix ? `${prefix}.${key}` : key);

const isPlain = (value: unknown): boolean => !!value && typeof value === 'object' && !Array.isArray(value);

// Whether two values a merge keeps one of whole hold the same: a list
// delivered twice is two objects. Walked without recursion, since a catalogue
// is consumer data.
const same = (one: unknown, other: unknown): boolean => {
  const stack: [unknown, unknown][] = [[one, other]];

  while (stack.length) {
    const [left, right] = stack.pop()!;

    if (Object.is(left, right)) continue;
    if (!left || !right || typeof left !== 'object' || typeof right !== 'object' || Array.isArray(left) !== Array.isArray(right)) return false;

    const keys = Object.keys(left);

    if (keys.length !== Object.keys(right).length) return false;

    for (const key of keys) {
      if (!Object.hasOwn(right, key)) return false;

      stack.push([(left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]]);
    }
  }

  return true;
};

// Mirrors the merge `serialize` performs when two loaders share a namespace:
// plain objects merge branch by branch, anything else is a leaf and the
// incoming value wins. Reproduced rather than imported because the core keeps
// it internal, and a batch assembled any other way would run `preprocess` a
// different number of times than the app runs it.
// `replaced` is told of each place where the incoming value replaced another
// one there, under the key the dot notation gives it, as the core's own merge
// tells `serialize` of a conflict between two loaders.
const merge = (target: unknown, source: unknown, path = '', replaced?: (path: string) => void): unknown => {
  if (!isPlain(target) || !isPlain(source)) {
    if (replaced && !same(target, source)) replaced(path);

    return source;
  }

  // Written in place, as rebuilding per key is quadratic, into a null-prototype
  // copy spread once on the way out, so a '__proto__' key stays an own key.
  const output: Record<string, unknown> = Object.assign(Object.create(null), target);

  Object.keys(source as object).forEach((key) => {
    output[key] = Object.hasOwn(output, key) ? merge(output[key], (source as any)[key], join(path, key), replaced) : (source as any)[key];
  });

  return { ...output };
};

// What a 3.0 core loads, which has no `resolveLoaders` to ask: one locale and
// the namespace under `key`, its only name there — a descriptor without one
// lands under 'undefined'. Loader properties are consumer code and an accessor
// may throw, so each descriptor is materialized on its own.
const readLoaders = (input: readonly unknown[] = [], sanitize: (locale: string) => string): Loader[] => (
  input.flatMap((descriptor) => {
    try {
      const { key, locale, routes, loader } = descriptor as Descriptor;

      return locale ? [{ namespace: key, locale: sanitize(locale), routes, loader }] : [];
    } catch {
      return [];
    }
  })
);

// A descriptor only a 3.1 core reads: a 3.0 one files a `namespace` under
// 'undefined' and an array of locales under no locale it serves, so the types
// would name keys the app does not have.
const spelledFor31 = (descriptor: unknown): boolean => {
  try {
    const { namespace, locale } = descriptor as Descriptor & { locale?: unknown };

    return namespace !== undefined || Array.isArray(locale);
  } catch {
    return false;
  }
};

/**
 * The route a loader is called with.
 *
 * The empty string is not a route any app visits: a loader that reads it can
 * throw, and one that derives keys from it derives the wrong ones. Its own
 * first route is the closest thing to where the app would have run it, and a
 * pattern has no string to offer, so the root stands in.
 */
const routeFor = ({ routes }: Loader): string => {
  const [first] = Array.isArray(routes) ? routes as unknown[] : [];

  return typeof first === 'string' ? first : '/';
};

// Whether a route can yield params: a pattern with a named group, as the core
// reads it — its own check is not published.
const namesGroups = (input: unknown): boolean => {
  if (!(input instanceof RegExp)) return false;

  try {
    const groups = new RegExp(`(?:${input.source})|`, input.flags.replace(/[gy]/g, '')).exec('')?.groups;

    return !!groups && Object.keys(groups).length > 0;
  } catch {
    return false;
  }
};

const capturesParams = ({ routes }: Loader): boolean => Array.isArray(routes) && routes.some(namesGroups);

// What SvelteKit throws when a remote function runs outside a request.
const REQUEST_STORE = 'Could not get the request store.';

const needsRequest = (cause: unknown): boolean => {
  try {
    const { message } = cause as { message?: unknown };

    return typeof message === 'string' && message.startsWith(REQUEST_STORE);
  } catch {
    return false;
  }
};

/**
 * How a namespace whose loader cannot run here is typed, or `undefined` when
 * its failure has to fail the generation.
 *
 * Only a throw that shows the missing context qualifies: a remote function
 * outside a request, or a loader whose routes capture params it was not given.
 * Anything else — a network that blinked, a deadline — would otherwise replace
 * a narrow schema with an open one. The key shape is known for the core's own
 * strategies only: a custom `preprocess` could file the data anywhere.
 */
const skipOf = (descriptor: Loader, cause: unknown, preprocess: unknown, params: boolean): Skipped | undefined => {
  const { namespace } = descriptor;

  if (typeof namespace !== 'string') return undefined;
  if (!needsRequest(cause) && !(params && capturesParams(descriptor))) return undefined;
  if (preprocess === 'none') return { namespace, whole: true };
  // Preprocessed, an empty namespace files its keys unprefixed, so there is no
  // prefix to open.
  if (!namespace) return undefined;
  if (preprocess === undefined || preprocess === 'full' || preprocess === 'preserveArrays') return { namespace, whole: false };

  return undefined;
};

const under = ({ namespace, whole }: Skipped) => (key: string): boolean => key === namespace || (!whole && key.startsWith(`${namespace}.`));

const DEADLINE = 30_000;

/**
 * A loader is consumer code reaching the network, and the collection runs under
 * a top-level await — one that never settles hangs the build with nothing to
 * read and nothing to report. A deadline turns that into an ordinary
 * diagnostic.
 */
const withDeadline = async <T>(work: Promise<T>, after: number): Promise<T> => {
  let settled = (): void => {};

  const deadline = new Promise<never>((_, reject) => {
    const timer = setTimeout(() => reject(new Error(`It did not settle within ${after}ms.`)), after);

    settled = () => clearTimeout(timer);
  });

  try {
    return await Promise.race([work, deadline]);
  } finally {
    settled();
  }
};

const FOR_ALL = '*';

// The locales a `defaultLocale` or a `fallbackLocale` names for every locale:
// the one it is, or those its map lists under `'*'`.
const namedForAll = (stated: unknown): string[] => {
  if (typeof stated === 'string') return [stated];

  if (!isObject(stated) || Array.isArray(stated) || !Object.hasOwn(stated, FOR_ALL)) return [];

  return [stated[FOR_ALL]].flat().filter((locale): locale is string => typeof locale === 'string');
};

// Whether a `defaultLocale` names a locale at all, under any key: the core
// then selects by it alone.
const statesLocale = (stated: unknown): boolean => (
  typeof stated === 'string'
    ? Boolean(stated)
    : isObject(stated) && !Array.isArray(stated) && Object.entries(stated).some(([key, locales]) => key && [locales].flat().some((locale) => locale && typeof locale === 'string'))
);

/**
 * The locale whose catalogue defines the key set. A config's own starting point
 * is the best guess at the catalogue its author keeps complete. `/kit` reads it
 * as a candidate it matches to a served locale (`en-US` serves `en`), and so
 * does this; a `referenceLocale` asked for is only sanitized. A config that
 * states `defaultLocale` is read as spelled, as the core and `/kit` read it:
 * the first stated locale it serves, else the first locale the config names.
 * `unserved` names the stated locale matched when none is served as stated,
 * which an instance built without `/kit` does not match.
 */
const pickReference = (
  config: Config,
  loaders: readonly Loader[],
  sanitize: (locale: string) => string,
  requested?: string,
  match?: DeriveInput['matchLocale'],
): { reference?: string; unserved?: string } => {
  if (requested) return { reference: sanitize(requested) };

  const defaults = namedForAll(config.defaultLocale).filter(Boolean).map(sanitize);
  const stated = [...defaults, ...[...namedForAll(config.initLocale), ...namedForAll(config.fallbackLocale)].filter(Boolean).map(sanitize)];
  const served = [...new Set([...loaders.map(({ locale }) => locale), ...Object.keys(config.translations ?? {}).map(sanitize)])];
  const spelled = stated.find((locale) => served.includes(locale));

  const selects = statesLocale(config.defaultLocale);

  if (selects && spelled) return { reference: spelled };

  if (!selects && stated.length) {
    const matched = stated.map((locale) => [locale, served.includes(locale) ? locale : match?.(locale, served)] as const).find(([, locale]) => locale !== undefined);

    if (!matched) return { reference: stated[0] };

    const [candidate, reference] = matched;

    return spelled ? { reference } : { reference, unserved: candidate };
  }

  const fromTranslations = Object.keys(config.translations ?? {})[0];

  if (fromTranslations) return { reference: sanitize(fromTranslations) };

  return { reference: loaders[0]?.locale };
};

// Files each seeded locale under its sanitized name, merging the namespaces of
// two that meet there, as the core files a config's static table.
const sanitizeKeys = (translations: Record<string, unknown>, sanitize: (locale: string) => string): Record<string, unknown> => (
  Object.keys(translations).reduce<Record<string, unknown>>((acc, locale) => {
    const sanitized = sanitize(locale);

    return { ...acc, [sanitized]: { ...acc[sanitized] as object, ...translations[locale] as object } };
  }, {})
);

// A namespace may be a Symbol, which a template literal refuses to interpolate.
const loaderName = ({ locale, namespace }: Loader): string => `'${locale}' > '${String(namespace)}'`;

const LISTED = 10;

const listKeys = (keys: readonly string[]): string => {
  const named = keys.slice(0, LISTED).map((key) => `'${key}'`).join(', ');

  return keys.length > LISTED ? `${named} and ${keys.length - LISTED} more` : named;
};

const plural = (count: number): string => `${count} ${count === 1 ? 'key' : 'keys'}`;

// Every key the dotted keys lie under. A prefix already held holds its own,
// so a key thousands of segments deep below another is sliced once, not once
// per segment.
const prefixesOf = (keys: Iterable<string>): Set<string> => {
  const prefixes = new Set<string>();

  for (const key of keys) {
    for (let index = key.lastIndexOf('.'); index !== -1; index = index ? key.lastIndexOf('.', index - 1) : -1) {
      const prefix = key.slice(0, index);

      if (prefixes.has(prefix)) break;

      prefixes.add(prefix);
    }
  }

  return prefixes;
};

type Found = { detector: Detector; value: unknown; leaves: readonly string[] };

/**
 * Every key a document files a value under, its text and what it holds beside
 * it. Walked without recursion, since a catalogue is consumer data.
 */
const keysOfDocuments = (found: ReadonlyMap<string, Found>): string[] => {
  const keys: string[] = [];
  const stack: [unknown, string][] = [...found].map(([key, { value }]) => [value, key]);

  while (stack.length) {
    const [value, key] = stack.pop()!;

    if (isObject(value)) Object.keys(value).forEach((child) => stack.push([value[child], join(key, child)]));
    else keys.push(key);
  }

  return keys;
};

const kinds = ({ kind }: Parser.ParamSpec): readonly Parser.ParamKind[] => (kind === undefined ? ['unknown'] : [kind].flat());

/**
 * One parameter per name across a document's leaves: required where any leaf
 * requires it, of every kind a leaf takes it as. A condition and the values
 * named belong to one message, so a name several leaves share keeps neither.
 */
const mergeParams = (specs: readonly Parser.ParamSpec[]): Parser.ParamSpec[] => {
  const byName = new Map<string, Parser.ParamSpec[]>();

  specs.forEach((spec) => {
    const named = byName.get(spec.name);

    if (named) named.push(spec);
    else byName.set(spec.name, [spec]);
  });

  return [...byName.values()].map((named) => {
    if (named.length === 1) return named[0];

    const all = [...new Set(named.flatMap(kinds))];
    const kind = all.includes('unknown') ? undefined : all.length === 1 ? all[0] : all;

    return {
      name: named[0].name,
      ...kind !== undefined && { kind },
      ...named.every(({ optional }) => optional) && { optional: true },
    };
  });
};

// Two places join to one key only through a key that holds a dot or is
// empty, which the join drops: looked for first, without building a key.
const joinsAmbiguously = (raw: unknown, preserveArrays: boolean): boolean => {
  const stack: unknown[] = [raw];

  while (stack.length) {
    const value = stack.pop();

    if (!isObject(value) || (preserveArrays && Array.isArray(value))) continue;

    for (const key of Object.keys(value)) {
      if (key === '' || key.includes('.')) return true;

      stack.push(value[key]);
    }
  }

  return false;
};

/**
 * The keys `preprocess` files two places of one table under: `'full'` and
 * `'preserveArrays'` join each key to its parent's, so `"a.b"` beside
 * `{ "a": { "b" } }` is one key, and one of the two values is lost. Walked
 * without recursion, since a catalogue is consumer data.
 */
const joinedTwice = (raw: unknown, preserveArrays: boolean): string[] => {
  if (!joinsAmbiguously(raw, preserveArrays)) return [];

  const seen = new Set<string>();
  const twice = new Set<string>();
  const stack: [unknown, string][] = [[raw, '']];

  while (stack.length) {
    const [value, key] = stack.pop()!;

    if (isObject(value) && !(preserveArrays && Array.isArray(value))) {
      Object.keys(value).forEach((child) => stack.push([value[child], join(key, child)]));

      continue;
    }

    if (seen.has(key)) twice.add(key);
    else seen.add(key);
  }

  return [...twice].sort();
};

// What a parameter narrows to, its kinds joined: `''` for none, as a kind the
// table lacks reads as `'unknown'`, which narrows nothing.
const NARROWING = new Set<string>(['string', 'number', 'boolean', 'date', 'function']);

// The kinds a parameter is narrowed to, none once one of them takes anything,
// as the schema's union of them does.
const narrowed = ({ kind }: Parser.ParamSpec): string => {
  const kinds = typeof kind === 'string' ? [kind] : kind ?? [];

  return kinds.every((one) => NARROWING.has(one)) ? [...new Set(kinds)].sort().join(' | ') : '';
};

// Each name a message takes, and what it narrows to, a name stated twice read
// as the schema reads it.
const narrowingOf = (specs: readonly Parser.ParamSpec[]): Map<string, string> => (
  new Map((specs.length > 1 ? mergeParams(specs) : specs).map((spec) => [spec.name, narrowed(spec)]))
);

// Whether two messages take the same names, each of the same kind, in the same
// order, as most translations do: nothing differs then, and nothing has to be narrowed.
const alike = (own: readonly Parser.ParamSpec[], theirs: readonly Parser.ParamSpec[]): boolean => (
  own.length === theirs.length && own.every(({ name, kind }, index) => name === theirs[index].name && kind === theirs[index].kind)
);

// Whether every kind `was` joins is one of those `is` joins.
const covers = (is: string, was: string): boolean => is === was || was.split(' | ').every((kind) => is.split(' | ').includes(kind));

const quoted = (names: readonly string[]): string => names.map((name) => `'${name}'`).join(', ');

/**
 * How the parameters a locale's message takes differ from the reference's:
 * a name one of them lacks, or one both narrow whose kinds here leave out one
 * the reference's takes, which a call the schema accepts may pass. `undefined`
 * when neither holds.
 */
const paramsDiffer = (own: ReadonlyMap<string, string>, theirs: readonly Parser.ParamSpec[], reference: string, locale: string): string | undefined => {
  if (!own.size && !theirs.length) return undefined;

  const other = narrowingOf(theirs);
  const lacks: string[] = [];
  const retyped: string[] = [];

  own.forEach((was, name) => {
    const is = other.get(name);

    if (is === undefined) lacks.push(name);
    else if (was && is && !covers(is, was)) retyped.push(`'${name}' is ${was} in '${reference}' and ${is} in '${locale}'`);
  });

  const adds = other.size > own.size - lacks.length ? [...other.keys()].filter((name) => !own.has(name)) : [];
  const parts = [
    ...lacks.length ? [`lacks ${quoted(lacks)}`] : [],
    ...adds.length ? [`adds ${quoted(adds)}`] : [],
    ...retyped,
  ];

  return parts.length ? parts.join(', ') : undefined;
};

/** Whether a key is one of the given keys, or lies under one, as a document's leaves lie under its own. */
const insideOf = (...tables: readonly { has(key: string): boolean }[]): (key: string) => boolean => {
  // Each key is read up to the nearest one already answered, so a chain of
  // keys is walked once.
  const answered = new Map<string, boolean>();

  return (key) => {
    const unanswered: string[] = [];
    let inside = false;

    for (let one: string | undefined = key; one !== undefined;) {
      if (tables.some((table) => table.has(one!))) {
        inside = true;
        break;
      }

      const known = answered.get(one);

      if (known !== undefined) {
        inside = known;
        break;
      }

      unanswered.push(one);

      const index = one.lastIndexOf('.');

      one = index === -1 ? undefined : one.slice(0, index);
    }

    unanswered.forEach((one) => answered.set(one, inside));

    return inside;
  };
};

/**
 * Runs the config's loaders and reads back the keys the core would hold.
 *
 * Route scoping is bypassed deliberately: a route-scoped loader contributes
 * keys the app reaches on SOME route, and the schema has to describe all of
 * them. A loader that throws is reported rather than skipped — the core
 * swallows one to keep a page rendering, but a key set silently short of the
 * real one would make the types lie.
 *
 * The other locales' loaders run alongside the reference's, so the key sets
 * can be compared. What they find is only reported: the schema follows the
 * reference alone.
 */
export const derive = async ({
  probe,
  config,
  configExport = 'config',
  configExports,
  sanitizeLocales,
  resolveLoaders,
  matchLocale,
  fallbackLocales,
  coreLocation,
  checkLocales = true,
  extract,
  extractorFailure,
  extractSelectors,
  selectorsFailure,
  diagnostics: reporting,
  documents: detectors = [],
  documentsFailures = [],
  referenceLocale,
  deadline = DEADLINE,
}: DeriveInput): Promise<Collection> => {
  if (!config || typeof config !== 'object') {
    return {
      entries: [],
      referenceLocale: referenceLocale ?? '',
      diagnostics: [{
        code: 'config-export-missing',
        message: `The config module exports no '${configExport}'.${configExports?.length ? ` It exports ${configExports.map((name) => `'${name}'`).join(', ')}.` : ''}`,
      }],
    };
  }

  // The extractor degrades to keys-only rather than failing the collection: a
  // payload nobody checks costs less than a key set nobody has.
  const missingExtractor: Diagnostic.T[] = [
    ...(extractorFailure ? [{ code: 'extractor-unreadable' as const, message: `${extractorFailure.message} Payloads stay unchecked.`, cause: extractorFailure.cause }] : []),
    ...(selectorsFailure ? [{ code: 'extractor-unreadable' as const, message: `${selectorsFailure.message} Plural branches stay unchecked.`, ...selectorsFailure.cause !== undefined && { cause: selectorsFailure.cause } }] : []),
    ...documentsFailures.map(({ message, cause }) => ({ code: 'extractor-unreadable' as const, message: `${message} Its documents are not registered.`, ...cause !== undefined && { cause } })),
  ];

  const tooNew = resolveLoaders ? 0 : (config.loaders ?? []).filter(spelledFor31).length;

  if (tooNew) {
    return {
      entries: [],
      referenceLocale: referenceLocale ?? '',
      diagnostics: [...missingExtractor, {
        code: 'core-too-old',
        message: `${tooNew === 1 ? 'A loader names' : `${tooNew} loaders name`} a \`namespace\` or an array of locales, which the core${coreLocation ? ` at ${coreLocation}` : ''} does not read: it is 3.0, and the app runs on it. Install sveltekit-i18n or @sveltekit-i18n/base 3.1.`,
      }],
    };
  }

  const level = levelOf(reporting);
  const on = (code: Diagnostic.Check): boolean => level(code) !== 'off';
  const ignored = ignoring(reporting?.ignore);
  const kept = (locale: string, keys: readonly string[]): string[] => keys.filter((key) => !ignored(locale, key));

  const sanitize = sanitizerFor(config, sanitizeLocales);
  const loaders = resolveLoaders ? resolveLoaders(config.loaders, config.sanitizeLocales) : readLoaders(config.loaders, sanitize);
  const { reference, unserved } = pickReference(config, loaders, sanitize, referenceLocale, matchLocale);

  if (!reference) {
    return {
      entries: [],
      referenceLocale: referenceLocale ?? '',
      diagnostics: [...missingExtractor, { code: 'reference-locale-missing', message: 'The config names no locale to derive keys from.' }],
    };
  }

  // The core's constructor applies a config's static table in one call of its
  // own, before any load, under the locales sanitized once.
  const seeds = config.translations ? sanitizeKeys(config.translations, sanitize) : undefined;

  if (seeds) probe.addTranslations(seeds);

  const callable = loaders.filter(({ loader }) => typeof loader === 'function');

  // A locale only seeded is not compared: a seed is often the same table in
  // every locale (the names of the languages), not a catalogue of its own.
  const locales = [reference, ...(checkLocales ? callable.map(({ locale }) => locale).filter((locale) => locale !== reference) : [])]
    .filter((locale, index, all) => all.indexOf(locale) === index);

  type Loaded = { descriptor: Loader; data?: unknown; failure?: { cause: unknown; skip?: Skipped } };

  // Every locale at once, so the whole collection waits one deadline at most.
  const loaded = await Promise.all(callable.filter(({ locale }) => locales.includes(locale)).map(async (descriptor): Promise<Loaded> => {
    const { locale, namespace } = descriptor;

    try {
      return { descriptor, data: await withDeadline(Promise.resolve(descriptor.loader!({ locale, namespace, route: routeFor(descriptor), params: {} })), deadline) };
    } catch (cause) {
      // Params come from a 3.1 core only: a 3.0 one never hands a loader any.
      return { descriptor, failure: { cause, skip: skipOf(descriptor, cause, config.preprocess, !!resolveLoaders) } };
    }
  }));

  const failedIn = (locale: string) => loaded.filter(({ descriptor, failure }) => failure && !failure.skip && descriptor.locale === locale);

  const failures = failedIn(reference).map(({ descriptor, failure }): Diagnostic.T => ({
    code: 'loader-threw',
    locale: reference,
    message: `The ${loaderName(descriptor)} loader threw, so its keys are missing.`,
    cause: failure!.cause,
  }));

  // One warning per namespace, in whichever locales it was skipped.
  const skippedLoads = loaded.filter(({ failure }) => failure?.skip);
  const skippedNames = skippedLoads.map(({ failure }) => failure!.skip!.namespace).filter((name, index, all) => all.indexOf(name) === index);
  const skipped = skippedNames.map((name) => skippedLoads.find(({ failure }) => failure!.skip!.namespace === name)!.failure!.skip!);
  const referenceSkipped = skipped.filter(({ namespace }) => skippedLoads.some(({ descriptor, failure }) => descriptor.locale === reference && failure!.skip!.namespace === namespace));

  const skips = skipped.map((skip): Diagnostic.T => {
    const of = skippedLoads.filter(({ failure }) => failure!.skip!.namespace === skip.namespace);
    const locales = [...new Set(of.map(({ descriptor }) => descriptor.locale))].map((locale) => `'${locale}'`).join(', ');
    // SvelteKit's own message calls itself an internal error, which a remote
    // function outside a request is not.
    const other = of.find(({ failure }) => !needsRequest(failure!.cause));
    const remote = !other;
    const cause = other?.failure!.cause;
    const outcome = referenceSkipped.includes(skip)
      ? `any key under '${skip.namespace}' is accepted and its payload is not checked`
      : `'${skip.namespace}' was not compared`;

    return {
      code: 'loader-skipped',
      message: remote
        ? `The '${skip.namespace}' loader calls a SvelteKit remote function, which runs only inside a request (${locales}), so ${outcome}.`
        : `The '${skip.namespace}' loader cannot run outside the app (${locales}), so ${outcome}.`,
      ...!remote && { cause },
    };
  });

  const isSkipped = (key: string): boolean => skipped.some((skip) => under(skip)(key));

  // One batch per locale, one `addTranslations` each, as a single visit to
  // every route would have produced. `preprocess` runs once per locale per
  // call, so a custom one that only looks at the leaf it is given sees exactly
  // what the app gives it; one whose output depends on the siblings in the
  // batch is grouping dependent, and no grouping reproduces every route an app
  // can take. A batch is written in place, as rebuilding it per loader is
  // quadratic, into a null-prototype object spread once on the way out, so a
  // namespace named '__proto__' stays an own key.
  // Two loaders of a namespace that deliver one place: the last one's value
  // is kept, as in the core, which tells of it only where both land in one
  // load.
  const overlaps = new Map<string, string[]>();

  const batchOf = (locale: string): Record<string, unknown> => {
    const replaced: string[] = [];

    overlaps.set(locale, replaced);

    return {
      ...loaded.reduce<Record<string, unknown>>((acc, { descriptor, data }) => {
        if (!data || descriptor.locale !== locale) return acc;

        // Keyed as the core keys it, which spells an absent 3.0 `key` 'undefined'.
        const name = descriptor.namespace as string;

        acc[name] = Object.hasOwn(acc, name) ? merge(acc[name], data, String(name), (path) => replaced.push(path)) : data;

        return acc;
      }, Object.create(null)),
    };
  };

  const batches = new Map<string, Record<string, unknown>>();

  const apply = (locale: string): void => {
    const batch = batchOf(locale);

    batches.set(locale, batch);

    if (Object.keys(batch).length) probe.addTranslations({ [locale]: batch });
  };

  apply(reference);

  // Another locale's catalogue is only compared: one the app's `preprocess`
  // cannot take costs that comparison, not the schema.
  const unapplied = new Map<string, unknown>();

  locales.filter((locale) => locale !== reference).forEach((locale) => {
    try {
      apply(locale);
    } catch (cause) {
      unapplied.set(locale, cause);
    }
  });

  const table = probe.translations[reference] ?? {};

  // One message the extractor cannot read costs its own payload, not the whole
  // artifact: the key still narrows, its payload stays unchecked.
  const readOne = (key: string): { entry: Entry; thrown?: Diagnostic.T } => {
    const value = table[key];

    if (!extract) return { entry: { key, value, params: null } };

    const unread = (message: string, cause?: unknown) => ({
      entry: { key, value, params: null },
      thrown: { code: 'extractor-threw' as const, locale: reference, keys: [key], message, cause },
    });

    try {
      const params: unknown[] = [...extract(value as any, { key, locale: reference })];

      if (!params.every(isParamSpec)) return unread(`The extractor returned no parameter list for '${key}'.`);

      return { entry: { key, value, params } };
    } catch (cause) {
      return unread(`The extractor threw on '${key}'.`, cause);
    }
  };

  const read = Object.keys(table).map(readOne);
  const entries = read.map(({ entry }) => entry);
  const thrown = read.flatMap(({ entry, thrown: one }) => (one && !ignored(reference, entry.key) ? [one] : []));

  // A document is read off the values the loaders deliver, before
  // `preprocess`, and its leaves are keys only `'full'` files where it says.
  const readable = config.preprocess === undefined || config.preprocess === 'full';
  const asked = readable ? detectors : [];
  const unreadDocuments: Diagnostic.T[] = detectors.length && !readable ? [{
    code: 'documents-skipped',
    message: "Documents are read only under `preprocess: 'full'`, and the config states another, so none is registered. Their leaves stay keys.",
  }] : [];

  // What a detector failed on, per detector: the contract answers `null` for
  // a value that is no document, so anything else but a list of strings is
  // reported, once for all the values of a locale.
  type Failures = Map<Detector, { keys: string[]; threw?: { cause: unknown } }>;

  const ask = (value: object, key: string, locale: string, failures: Failures): Found | undefined => {
    for (const detector of asked) {
      let leaves: unknown;
      let threw: { cause: unknown } | undefined;

      try {
        leaves = detector.detect(value, { key, locale });
      } catch (cause) {
        threw = { cause };
      }

      if (!threw && leaves === null) continue;

      if (!threw && Array.isArray(leaves) && leaves.every((leaf) => typeof leaf === 'string')) return { detector, value, leaves };
      if (ignored(locale, key)) continue;

      const failed = failures.get(detector) ?? { keys: [] };

      failed.keys.push(key);
      failed.threw ??= threw;
      failures.set(detector, failed);
    }

    return undefined;
  };

  type Detection = { found: Map<string, Found>; failed: Diagnostic.T[] };

  // Each node under a key is asked, the seeds merged under the batch as the
  // core lays them, and a document is not looked into. Walked without
  // recursion, since a catalogue is consumer data.
  const detect = (locale: string, batch = batches.get(locale)): Detection => {
    const found = new Map<string, Found>();

    if (!asked.length) return { found, failed: [] };

    const failures: Failures = new Map();

    const raw = merge(seeds?.[locale] ?? {}, batch ?? {});
    const stack: [unknown, string][] = isObject(raw) ? Object.keys(raw).reverse().map((key) => [raw[key], key]) : [];

    while (stack.length) {
      const [value, key] = stack.pop()!;

      if (!isObject(value)) continue;

      const document = ask(value, key, locale, failures);

      if (document) {
        found.set(key, document);

        continue;
      }

      const children = Object.keys(value);

      for (let index = children.length - 1; index >= 0; index -= 1) stack.push([value[children[index]], join(key, children[index])]);
    }

    const where = locale === reference ? '' : ` in '${locale}'`;
    const failed = [...failures].map(([detector, { keys: unsorted, threw }]): Diagnostic.T => {
      const keys = [...unsorted].sort();

      return {
        code: 'extractor-threw',
        locale,
        keys,
        message: `The '${detector.from}' document detector threw on, or returned neither null nor a list of leaves for, ${keys.length === 1 ? '1 value' : `${keys.length} values`}${where}, so ${keys.length === 1 ? 'it is no document' : 'they are no documents'}: ${listKeys(keys)}.`,
        ...threw && { cause: threw.cause },
      };
    });

    return { found, failed };
  };

  const detections = new Map<string, Detection>();

  const detectIn = (locale: string): Detection => {
    if (!detections.has(locale)) detections.set(locale, detect(locale));

    return detections.get(locale)!;
  };

  // What a locale shows: of a catalogue that could not be applied, only the
  // seeds.
  const shownDetections = new Map<string, Detection>();

  const shownIn = (locale: string): Detection => {
    if (!unapplied.has(locale)) return detectIn(locale);
    if (!shownDetections.has(locale)) shownDetections.set(locale, detect(locale, {}));

    return shownDetections.get(locale)!;
  };

  const held = (keys: { has: (key: string) => boolean }, under: Set<string>, values: Record<string, unknown>, key: string): string => {
    if (keys.has(key)) return typeof values[key] === 'string' ? 'a string' : 'a value';

    return under.has(key) ? 'an object' : 'nothing';
  };

  const documentOf = ({ detector }: Found): string => `a document of '${detector.from}'`;

  const { found: detected, failed: detectorThrew } = detectIn(reference);

  // A key that is a string as well keeps its own type: in both interfaces it
  // would take two payloads at once.
  const conflicts = [...detected].filter(([key]) => Object.hasOwn(table, key) && !ignored(reference, key)).map(([key, found]): Diagnostic.T => ({
    code: 'format-mismatch',
    locale: reference,
    keys: [key],
    message: `'${key}' is ${documentOf(found)} and ${held({ has: (one) => Object.hasOwn(table, one) }, new Set(), table, key)} in '${reference}': the string key is typed, and the document is not registered.`,
  }));

  const overlapping = [...overlaps].flatMap(([locale, paths]): Diagnostic.T[] => {
    const keys = kept(locale, [...new Set(paths)].sort());

    return keys.length ? [{
      code: 'key-conflict',
      locale,
      keys,
      message: `More than one loader of '${locale}' delivers ${plural(keys.length)}, and only one value of each is kept: ${listKeys(keys)}.`,
    }] : [];
  });

  const joins = config.preprocess === undefined || config.preprocess === 'full' || config.preprocess === 'preserveArrays';
  const collisions = joins && on('key-collision') ? [...batches].flatMap(([locale, batch]): Diagnostic.T[] => {
    const keys = kept(locale, joinedTwice(seeds?.[locale] ? merge(seeds[locale], batch) : batch, config.preprocess === 'preserveArrays'));

    return keys.length ? [{
      code: 'key-collision',
      locale,
      keys,
      message: `'${locale}' spells ${plural(keys.length)} twice, as a dotted key and as nested objects, and only one value of each is kept: ${listKeys(keys)}.`,
    }] : [];
  }) : [];

  // An editor stores an empty text beside an inline element, so an empty leaf
  // of a document is no message left out.
  const emptyIn = (values: Record<string, unknown>, keys: readonly string[], locale: string, held: ReadonlyMap<string, Found>): Diagnostic.T[] => {
    const inDocument = held.size ? insideOf(held) : () => false;
    const empty = keys.filter((key) => values[key] === '' && !ignored(locale, key) && !inDocument(key)).sort();

    return empty.length ? [{
      code: 'message-empty',
      locale,
      keys: empty,
      message: `'${locale}' holds ${plural(empty.length)} whose message is empty, so ${empty.length === 1 ? 'it renders' : 'they render'} nothing and no fallback is read: ${listKeys(empty)}.`,
    }] : [];
  };

  // The kinds the parser can report, of those a locale's plural rules decide:
  // a message of this parser holds no other.
  const selects = typeof extractSelectors === 'function' && on('plural-missing')
    ? Object.keys(PLURAL_TYPES).filter((kind) => !Array.isArray(extractSelectors.kinds) || extractSelectors.kinds.includes(kind))
    : [];

  /**
   * The plural and ordinal selectors of a locale's own messages that lack a
   * branch for a category the locale has: such a count renders through the
   * selector's catch-all, or the format's fallback. Each locale is read by
   * its own rules, the reference among them, and nothing is compared.
   */
  const pluralsIn = (locale: string, values: Record<string, unknown>, keys: readonly string[]): Diagnostic.T[] => {
    if (!selects.length) return [];

    const rules = new Map<string, readonly string[] | undefined>();
    const categories = (kind: string): readonly string[] | undefined => {
      if (!rules.has(kind)) rules.set(kind, categoriesOf(locale, PLURAL_TYPES[kind]!));

      return rules.get(kind);
    };

    const lacking = new Map<string, Set<string>>();
    const unreadable: string[] = [];
    let unreadableCause: { cause: unknown } | undefined;
    let unruled = false;

    keys.forEach((key) => {
      if (ignored(locale, key)) return;

      let selectors: unknown[];

      try {
        selectors = [...extractSelectors!(values[key], { key, locale }) as Iterable<unknown>];
      } catch (cause) {
        unreadable.push(key);
        unreadableCause ??= { cause };

        return;
      }

      if (!selectors.every(isSelector)) {
        unreadable.push(key);

        return;
      }

      selectors.forEach((selector) => {
        if (!selects.includes(selector.kind)) return;

        const has = categories(selector.kind);

        if (!has) {
          unruled = true;

          return;
        }

        const lacks = uncovered(selector, has);

        if (!lacks.length) return;

        const stated = lacking.get(key) ?? new Set();

        stated.add(`${selector.param}${selector.kind === 'ordinal' ? ', ordinal' : ''}: ${lacks.join(', ')}`);
        lacking.set(key, stated);
      });
    });

    const found = [...lacking.keys()].sort();

    return [
      ...(unruled ? [{
        code: 'locale-unchecked' as const,
        locale,
        message: `\`Intl.PluralRules\` has no rules for '${locale}', so the plural branches of its messages were not checked.`,
      }] : []),
      ...(found.length ? [{
        code: 'plural-missing' as const,
        locale,
        keys: found,
        message: `${found.length === 1 ? '1 message' : `${found.length} messages`} of '${locale}' ${found.length === 1 ? 'states' : 'state'} a plural without a branch for every category '${locale}' has, so such a count renders through the selector's catch-all or the format's own fallback unless a branch states its exact number: ${found.slice(0, LISTED).map((key) => `'${key}' (${[...lacking.get(key)!].join('; ')})`).join(', ')}${found.length > LISTED ? ` and ${found.length - LISTED} more` : ''}.`,
      }] : []),
      ...(unreadable.length ? [{
        code: 'extractor-threw' as const,
        locale,
        keys: unreadable.sort(),
        message: `The selector extractor threw on, or returned no selector list for, ${plural(unreadable.length)} in '${locale}', so their plural branches were not checked: ${listKeys(unreadable)}.`,
        ...unreadableCause,
      }] : []),
    ];
  };

  // Under a namespace skipped in the reference the schema takes any key, so a
  // document's payload there would never be checked.
  const registered = new Map([...detected].filter(([key]) => !Object.hasOwn(table, key) && !referenceSkipped.some((skip) => under(skip)(key))));
  const byKey = registered.size ? new Map(entries.map((one) => [one.key, one])) : undefined;

  const documents = [...registered].map(([key, { value, leaves }]): Entry => {
    const read = leaves.map((leaf) => byKey!.get(join(key, leaf)));

    // A leaf that is no key has no payload to merge: the document's is unknown.
    return { key, value, params: !extract || read.some((one) => !one || one.params === null) ? null : mergeParams(read.flatMap((one) => one!.params!)) };
  });

  // A reference short of its own keys would report every other locale's as
  // extra.
  const comparable = !failures.length && (entries.length > 0 || referenceSkipped.length > 0);
  // A namespace skipped in any locale is left out on both sides.
  const referenceKeys = new Set(Object.keys(table).filter((key) => !isSkipped(key)));
  const stated = typeof config.fallbackLocale === 'string' ? [sanitize(config.fallbackLocale)] : [];
  const fallbacksOf = (locale: string): readonly string[] => (
    fallbackLocales ? fallbackLocales(locale) : stated.filter((fallback) => fallback !== locale)
  );
  let referenceUnder: Set<string> | undefined;
  const underReference = (): Set<string> => (referenceUnder ??= prefixesOf(referenceKeys));

  // What each of the reference's messages narrows to, read once for every
  // locale it is compared with.
  const narrowings = new Map<string, ReadonlyMap<string, string>>();
  const narrowingIn = (key: string, params: readonly Parser.ParamSpec[]): ReadonlyMap<string, string> => {
    let narrowing = narrowings.get(key);

    if (!narrowing) narrowings.set(key, narrowing = narrowingOf(params));

    return narrowing;
  };

  const compare = (locale: string): Diagnostic.T[] => {
    if (unapplied.has(locale)) {
      return [{
        code: 'locale-unchecked',
        locale,
        message: `The '${locale}' catalogue could not be applied, so '${locale}' was not compared with '${reference}'.`,
        cause: unapplied.get(locale),
      }];
    }

    const [failed] = failedIn(locale);

    if (failed) {
      return [{
        code: 'locale-unchecked',
        locale,
        message: `The ${loaderName(failed.descriptor)} loader threw, so '${locale}' was not compared with '${reference}'.`,
        cause: failed.failure!.cause,
      }];
    }

    const values = probe.translations[locale] ?? {};
    const all = Object.keys(values).filter((key) => !isSkipped(key));
    const own = new Set(all);
    const { found: theirs, failed: unread } = detectIn(locale);

    // A document is compared as one key: its leaves differ by its content.
    // One held as anything else on the other side is a mismatch instead.
    const ownUnder = registered.size || theirs.size ? prefixesOf(all) : new Set<string>();
    const mismatches: Diagnostic.T[] = [];
    const lacking: string[] = [];
    const adding: string[] = [];

    const mismatch = (key: string, ours: string, other: string): void => {
      if (!ignored(locale, key)) mismatches.push({ code: 'format-mismatch', locale, keys: [key], message: `'${key}' is ${ours} in '${reference}' and ${other} in '${locale}'.` });
    };

    // A namespace skipped in any locale is left out on both sides, its
    // documents too.
    registered.forEach((found, key) => {
      if (isSkipped(key)) return;

      const other = theirs.get(key);

      if (other) {
        if (other.detector !== found.detector) mismatch(key, documentOf(found), documentOf(other));
      } else if (own.has(key) || ownUnder.has(key)) {
        mismatch(key, documentOf(found), held(own, ownUnder, values, key));
      } else {
        lacking.push(key);
      }
    });

    theirs.forEach((found, key) => {
      // A document beside a string of its key, as the reference holds it.
      if (registered.has(key) || isSkipped(key) || (detected.has(key) && own.has(key))) return;

      if (referenceKeys.has(key) || underReference().has(key)) mismatch(key, held(referenceKeys, underReference(), table, key), documentOf(found));
      else adding.push(key);
    });

    const inDocument = insideOf(registered, theirs);
    const compared = registered.size || theirs.size;
    const keys = compared ? all.filter((key) => !inDocument(key)) : all;
    const ours = compared ? [...referenceKeys].filter((key) => !inDocument(key)) : [...referenceKeys];
    const missing = kept(locale, [...ours.filter((key) => !own.has(key)), ...lacking].sort());
    const extra = kept(locale, [...keys.filter((key) => !referenceKeys.has(key)), ...adding].sort());
    const fallbacks = fallbacksOf(locale);
    const tables = fallbacks.map((fallback) => probe.translations[fallback] ?? {});
    const documentsMissing = new Set(lacking);
    // A document is no key of a table, which holds its leaves. It renders from
    // the first fallback holding a string under its key or a document there,
    // as the extension looks: the string first, then the document, which
    // renders where it is of the same format; a document of another ends the
    // search too.
    const documentRendered = (key: string): boolean => {
      for (const [index, fallback] of fallbacks.entries()) {
        if (typeof tables[index][key] === 'string') return false;

        const found = shownIn(fallback).found.get(key);

        if (found) return found.detector === registered.get(key)!.detector;
      }

      return false;
    };
    // A message is read as the reference's is, only where the reference's
    // payload was read: a name one side lacks is a call one locale rejects.
    // What a document holds is left out, as a translation splits it its own
    // way, and so is a message empty in either locale, which takes nothing.
    const differing: string[] = [];
    const differingKeys: string[] = [];
    const unreadable: string[] = [];
    let unreadableCause: { cause: unknown } | undefined;

    if (extract && on('param-mismatch')) {
      const inDocuments = new Set([registered, theirs].flatMap(keysOfDocuments));

      entries.forEach(({ key, params }) => {
        if (params === null || !own.has(key) || table[key] === '' || values[key] === '' || ignored(locale, key) || inDocuments.has(key)) return;

        try {
          const theirParams: unknown[] = [...extract(values[key] as any, { key, locale })];

          if (!theirParams.every(isParamSpec)) {
            unreadable.push(key);

            return;
          }

          const differs = alike(params, theirParams) ? undefined : paramsDiffer(narrowingIn(key, params), theirParams, reference, locale);

          if (differs) {
            differing.push(`'${key}': ${differs}`);
            differingKeys.push(key);
          }
        } catch (cause) {
          unreadable.push(key);
          unreadableCause ??= { cause };
        }
      });
    }

    const covered = missing.filter((key) => (documentsMissing.has(key) ? documentRendered(key) : tables.some((fallbackTable) => Object.hasOwn(fallbackTable, key)))).length;
    const rendered = covered === 0 ? '' : ` ${covered === missing.length ? 'They' : `${covered} of them`} render from ${fallbacks.map((fallback) => `'${fallback}'`).join(' or ')}.`;

    return [
      ...unread,
      ...mismatches,
      ...(missing.length ? [{
        code: 'key-missing' as const,
        locale,
        keys: missing,
        message: `'${locale}' lacks ${plural(missing.length)} the reference '${reference}' has: ${listKeys(missing)}.${rendered}`,
      }] : []),
      ...(extra.length ? [{
        code: 'key-extra' as const,
        locale,
        keys: extra,
        message: `'${locale}' has ${plural(extra.length)} '${reference}' lacks, so no type names them: ${listKeys(extra)}.`,
      }] : []),
      ...emptyIn(values, all, locale, theirs),
      ...(differing.length ? [{
        code: 'param-mismatch' as const,
        locale,
        keys: differingKeys.sort(),
        message: `${differing.length === 1 ? '1 message' : `${differing.length} messages`} of '${locale}' take${differing.length === 1 ? 's' : ''} other parameters than in '${reference}', which the schema types: ${differing.sort().slice(0, LISTED).join('; ')}${differing.length > LISTED ? `; and ${differing.length - LISTED} more` : ''}.`,
      }] : []),
      ...(unreadable.length ? [{
        code: 'extractor-threw' as const,
        locale,
        keys: unreadable.sort(),
        message: `The extractor threw on, or returned no parameter list for, ${plural(unreadable.length)} in '${locale}', so their parameters were not compared: ${listKeys(unreadable)}.`,
        ...unreadableCause,
      }] : []),
      ...pluralsIn(locale, values, all),
    ];
  };

  const compared = comparable ? locales.filter((locale) => locale !== reference).flatMap(compare) : [];

  return {
    entries,
    ...documents.length && { documents },
    skipped: referenceSkipped,
    referenceLocale: reference,
    diagnostics: [
      ...missingExtractor,
      ...unreadDocuments,
      ...(unserved === undefined ? [] : [{
        code: 'locale-unserved' as const,
        message: `The config serves no '${unserved}': the schema follows '${reference}', which /kit negotiates '${unserved}' to. An instance built without /kit starts on no locale.`,
      }]),
      ...failures,
      ...skips,
      ...thrown,
      ...detectorThrew,
      ...conflicts,
      ...overlapping,
      ...collisions,
      ...emptyIn(table, Object.keys(table), reference, detected),
      ...pluralsIn(reference, table, Object.keys(table)),
      ...(entries.length || referenceSkipped.length ? [] : [{
        code: 'no-keys' as const,
        locale: reference,
        message: `No translations were found for '${reference}'. The config names ${Object.keys(probe.translations).map((locale) => `'${locale}'`).join(', ') || 'no locale at all'}.`,
      }]),
      ...compared,
    ].filter(({ code }) => FATAL.has(code) || on(code as Diagnostic.Check)),
  };
};
