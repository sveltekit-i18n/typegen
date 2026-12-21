import type { Options } from './types.js';

// `undefined` has no JSON form, which is exactly the spelling an omitted
// option needs in the generated source.
const literal = (value: unknown): string => JSON.stringify(value) ?? 'undefined';

export type CollectorInput = {
  /** The app's config module, as an id the app's own graph resolves. */
  config: string;
  configExport: string;
  /** Where this package's own `derive` sits on disk, as a `file:` URL. */
  derive: string;
  /** The id the core the config runs on is served under. */
  core: string;
  extractParams?: Options.ExtractParams;
  extractSelectors?: Options.ExtractSelectors;
  diagnostics?: Options.Diagnostics;
  documents?: readonly Options.Documents[];
  referenceLocale?: string;
  checkLocales?: boolean;
};

const EXTRACTOR_NAME = 'extractParamsFactory';
const SELECTORS_NAME = 'extractSelectorsFactory';
const DETECTOR_NAME = 'documentsFactory';

/**
 * An extractor, of the parameters or of the selectors, built the way the app
 * builds its parser.
 *
 * It is imported dynamically so that a specifier that does not resolve, or a
 * module that does not carry the export, degrades to keys-only, or to plural
 * branches nobody checks, rather than taking the whole collection down with
 * it.
 */
const extractor = (options: Options.ExtractParams | Options.ExtractSelectors | undefined, variable: string, failure: string, defaultName: string): string[] => {
  if (!options) return [`const ${variable} = null;`, `const ${failure} = null;`];

  const { from, name = defaultName } = options;

  return [
    `let ${variable} = null;`,
    `let ${failure} = null;`,
    '',
    'try {',
    `  const factory = (await import(${literal(from)}))[${literal(name)}];`,
    '',
    "  if (typeof factory !== 'function') {",
    `    ${failure} = { message: ${literal(`'${from}' has no '${name}' export.`)} };`,
    '  } else {',
    `    ${variable} = factory(${literal(options.options)});`,
    '',
    `    if (typeof ${variable} !== 'function') {`,
    `      ${variable} = null;`,
    `      ${failure} = { message: ${literal(`The '${name}' of '${from}' built no extractor.`)} };`,
    '    }',
    '  }',
    '} catch (cause) {',
    `  ${failure} = { message: ${literal(`'${from}' could not be read.`)}, cause };`,
    '}',
  ];
};

/**
 * The document detectors, each built as the extractor is and degrading the
 * same way: one that cannot be read registers none of its documents, and the
 * rest are still asked.
 */
const detectors = (options: readonly Options.Documents[] = []): string[] => [
  'const documents = [];',
  'const documentsFailures = [];',
  // Read as a config states it, which no type checks: one entry stated alone
  // is read as a list of it, and an entry naming no module as a detector that
  // cannot be read.
  ...[options].flat().flatMap((entry: unknown) => {
    const { from, name = DETECTOR_NAME, options: built } = (typeof entry === 'object' && entry !== null ? entry : {}) as Partial<Options.Documents>;

    return typeof from !== 'string' ? [
      '',
      `documentsFailures.push({ message: ${literal("A 'documents' entry names no module in 'from'.")} });`,
    ] : [
      '',
      'try {',
      `  const detectorModule = await import(${literal(from)});`,
      `  const factory = detectorModule[${literal(name)}];`,
      `  const detect = typeof factory === 'function' ? factory(${literal(built)}) : undefined;`,
      '',
      "  if (typeof detect === 'function') {",
      `    documents.push({ from: ${literal(from)}, detect });`,
      '  } else {',
      `    documentsFailures.push({ message: ${literal(`'${from}' has no '${name}' export that builds a document detector.`)} });`,
      '  }',
      '} catch (cause) {',
      `  documentsFailures.push({ message: ${literal(`'${from}' could not be read.`)}, cause });`,
      '}',
    ];
  }),
];

/**
 * The module the collection runs as.
 *
 * The environment it runs in is closed the moment the import returns, so a
 * loader invoked afterwards throws. Everything therefore happens at the top level,
 * under `await`, and only the finished result is read off the exports.
 *
 * The core is the copy the config runs on, and the extractor and the document
 * detectors are imported by bare specifier, so the APP's copies answer — the key set has to be the one
 * the app's own versions produce.
 * `derive` is imported by `file:` URL instead: it is this package's code, it
 * carries no runes and no bare imports of its own, so the runner hands it
 * straight to the host runtime.
 */
export const collectorSource = ({ config, configExport, derive, core, extractParams, extractSelectors, diagnostics, documents, referenceLocale, checkLocales }: CollectorInput): string => [
  `import * as configModule from ${literal(config)};`,
  `import { derive } from ${literal(derive)};`,
  '',
  // Imported once the config has evaluated, so the core it names is the one
  // the config's own imports reached.
  `const { I18n, utils: coreUtils, location: coreLocation } = await import(${literal(core)});`,
  ...extractor(extractParams, 'extract', 'extractorFailure', EXTRACTOR_NAME),
  ...extractor(extractSelectors, 'extractSelectors', 'selectorsFailure', SELECTORS_NAME),
  ...detectors(documents),
  '',
  `const config = configModule[${literal(configExport)}];`,
  '',
  // Only `preprocess` and `log` reach the probe: a parser would render
  // messages this never renders, and a loader trigger would start a load this
  // drives by hand. `log` sets the core's logger, which reports what reading
  // the loaders finds, as the app's own config would. The probe sanitizes no
  // locale: `derive` hands it every table under the locale the core files it
  // under, and a second pass is not a no-op for every `sanitizeLocales`.
  'const probe = new I18n({ preprocess: config?.preprocess, sanitizeLocales: false, log: config?.log });',
  // What a missing key is read in is the core's to say, from the config's
  // own `fallbackLocale`, which nothing loads here: this instance has no
  // loader.
  'const { fallbackLocales } = new I18n({ fallbackLocale: config?.fallbackLocale, sanitizeLocales: config?.sanitizeLocales, log: config?.log });',
  '',
  'export const collection = await derive({',
  '  probe,',
  '  config,',
  `  configExport: ${literal(configExport)},`,
  '  configExports: Object.keys(configModule),',
  '  sanitizeLocales: coreUtils.sanitizeLocales,',
  '  resolveLoaders: coreUtils.resolveLoaders,',
  '  matchLocale: coreUtils.matchLocale,',
  '  fallbackLocales,',
  '  coreLocation,',
  `  checkLocales: ${literal(checkLocales)},`,
  '  extract,',
  '  extractorFailure,',
  '  extractSelectors,',
  '  selectorsFailure,',
  `  diagnostics: ${literal(diagnostics)},`,
  '  documents,',
  '  documentsFailures,',
  `  referenceLocale: ${literal(referenceLocale)},`,
  '});',
  '',
].join('\n');
