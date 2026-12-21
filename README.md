[![npm version](https://badge.fury.io/js/@sveltekit-i18n%2Ftypegen.svg)](https://badge.fury.io/js/@sveltekit-i18n%2Ftypegen) ![](https://github.com/sveltekit-i18n/typegen/workflows/Tests/badge.svg)

# @sveltekit-i18n/typegen

Fills [`config.schema`](https://github.com/sveltekit-i18n/base#schema) for you. A Vite plugin that reads your app's own translations and writes the `TranslationSchema` type that [sveltekit-i18n](https://github.com/sveltekit-i18n/lib) and [`@sveltekit-i18n/base`](https://github.com/sveltekit-i18n/base) use to type `t` and `l` — keys autocomplete, an unknown key is a type error, and each message's payload is checked against what its own text asks for.

It runs on `vite build` and regenerates while `vite dev` is running, so there is no step to remember. It also checks the catalogues against each other, each check at the level you [state](#diagnostics), and a [command](#command-line) does the same without a build, for CI.

## How it derives the keys

**By running your config, not by globbing your files.** `config.preprocess` decides the shape of the keys that reach `translations`, a `namespace` prefixes its data at load time, and a loader is ordinary JavaScript — one that imports a template literal names no file anything static could read. So the plugin evaluates the config module in your app's own server environment, the one `vite dev` renders pages with (`$app/*`, `$env`, `#lib` or `$lib`, every alias, your plugins, `--mode` and your `ssr` options apply), calls the loaders, and reads the keys back off the core your app would have built. A config that `vite dev` can run, the plugin can read, with nothing to configure.

Payloads come from the other half: the parser's build-time `extractParams`, which reports what a given message text accepts.

## Requirements

`sveltekit-i18n` or `@sveltekit-i18n/base` 3.0 or newer (3.0 names a loader's namespace `key`; `namespace`, and a loader that lists several locales or namespaces, need 3.1), Vite 8, and Node 22.12+, the floor Vite 8 sets. The keys are read off the copy of the core your config runs on: the one `sveltekit-i18n` brings when the config imports that, the one it imports otherwise. SvelteKit is optional, 2.53 or newer (the first SvelteKit 2 to accept Vite 8) or 3 — its plugins are picked up when the app has them, which is what makes `$app/*`, `$env` and, on SvelteKit 2, `$lib` resolve.

## Installation

```bash
npm install -D @sveltekit-i18n/typegen
```

## Quick start

### 1. Export the config, not only the instance

```javascript
// src/lib/i18n.js
import I18n from 'sveltekit-i18n';

export const config = {
  initLocale: 'en',
  loaders: [
    { locale: 'en', namespace: 'home', routes: ['/'], loader: async () => (await import('./en/home.json')).default },
    { locale: 'cs', namespace: 'home', routes: ['/'], loader: async () => (await import('./cs/home.json')).default },
  ],
};

export default new I18n(config);
```

### 2. Add the plugin

```javascript
// vite.config.js
import { sveltekit } from '@sveltejs/kit/vite';
import { typegen } from '@sveltekit-i18n/typegen';

export default {
  plugins: [
    sveltekit(),
    typegen({
      config: 'src/lib/i18n.js',
      extractParams: { from: 'sveltekit-i18n' },
    }),
  ],
};
```

### 3. Nothing to wire on a 3.1 core

The generated file registers the schema with the core, so on `sveltekit-i18n` or `@sveltekit-i18n/base` 3.1 every instance whose config states no `schema` is typed by it — `new I18n(config)` and the instance `defineI18n` from `/kit` hands out alike, in TypeScript and in JavaScript the compiler checks.

A 3.0 core ignores the registration. There, point the schema slot at the generated type. `TranslationSchema` is a global — the generated file declares it and imports nothing, so nothing has to import it either.

```typescript
const i18n = new I18n({ ...config, schema: {} as TranslationSchema });
```

In a JavaScript app, the same cast is a JSDoc one:

```javascript
const i18n = new I18n({ ...config, schema: /** @type {TranslationSchema} */ ({}) });
```

On a core that reads the registration the slot still wins when a config states it: an instance with a catalogue of its own states its own schema, and `schema: {}` opts an instance out, back to plain `string` keys.

The registration covers the whole program, so only the app registers. A library never ships one: a second registration of another schema is a type error (TS2717) when declaration files are checked, and is silently ignored under the `skipLibCheck: true` SvelteKit sets. The same holds for two generated files in one program (two apps under one `tsconfig`): their schemas merge and the first file's `tree` wins, its levels its own: the typed-access extension reads them only where their key set is the merged schema's, and groups the keys itself otherwise.

> **Upgrading** the core from 3.0 to 3.1: the registration the generated file already carries starts to apply, so it types every instance that states no `schema`, a second instance or a test's included. Give such an instance its own schema, or `schema: {}`.

### 4. Ignore the output

```gitignore
src/i18n-schema.d.ts
```

It is reproducible from your translation files, so there is no need to commit it, and doing so buys merge conflicts. A fresh clone has no schema until the first `vite dev` or `vite build`; until then `t()` takes plain strings, exactly as an app with no schema does. The cast a 3.0 core needs names the type itself, so there a type check fails until the file exists: run `sveltekit-i18n-typegen generate` (see [Command line](#command-line)) or a build before `svelte-check` in CI. An editor already open when the file first appears may keep showing plain strings (`TranslationSchema` as `any`) until you restart its Svelte and TypeScript language servers.

## Options

### `config` (required)

The module holding the config object, relative to the Vite root. A subpath import or an alias works too (`#lib/i18n.js`, or `$lib/i18n.js` on SvelteKit 2).

### `configExport`

The export carrying the config. Defaults to `config`.

### `extractParams`

Where to find the parser's build-time extractor. Without it the keys still narrow and the payload slot stays unchecked — a strictly additive upgrade, so adding it later never invalidates code that compiled without it.

```javascript
// sveltekit-i18n re-exports the curly extractor, so the package name is enough
typegen({ config: 'src/lib/i18n.js', extractParams: { from: 'sveltekit-i18n' } })

// base + a parser of your own: name the parser, and the options you built it with
typegen({
  config: 'src/lib/i18n.js',
  extractParams: { from: '@sveltekit-i18n/parser-icu', options: { ignoreTag: true } },
})
```

`options` are the parser's own, and they are not optional in practice: a custom modifier, a changed delimiter or a disabled tag syntax changes which parameters a message has, so an extractor built with different options reports a different — wrong — set. A built parser object carries no way to recover them, which is why they are stated here. They reach the extractor as JSON, so only data survives: an option that is a function, such as a custom modifier, never arrives, and whatever it changes goes unreported.

`name` overrides the export the factory is read from (`extractParamsFactory`).

### `extractSelectors`

Where to find the parser's selector extractor, the optional [selector extraction](https://github.com/sveltekit-i18n/base/blob/master/docs/README.md#message-selector-extraction) of the core's parser contract. With it, each locale's messages are checked for the plural branches that locale needs (`plural-missing` below); without it, nothing is checked and nothing is said. It is read the way `extractParams` is, and takes the same `options`. It is shipped by `sveltekit-i18n` from 3.8, `@sveltekit-i18n/parser-curly` from 3.4, `@sveltekit-i18n/parser-icu` and `@sveltekit-i18n/parser-mf2` from 3.2 and `@sveltekit-i18n/parser-fluent` from 3.1; `@sveltekit-i18n/parser-i18next` ships none.

```javascript
// sveltekit-i18n re-exports the curly extractor of both kinds
typegen({
  config: 'src/lib/i18n.js',
  extractParams: { from: 'sveltekit-i18n' },
  extractSelectors: { from: 'sveltekit-i18n' },
})

// base + a parser of your own
typegen({
  config: 'src/lib/i18n.js',
  extractParams: { from: '@sveltekit-i18n/parser-icu' },
  extractSelectors: { from: '@sveltekit-i18n/parser-icu' },
})
```

A message is checked only where it states a `plural` or an `ordinal` selector, in the reference and in every other locale (unless [`checkLocales`](#checklocales) is off), against the categories `Intl.PluralRules` gives that locale (`one`, `few`, `many` and `other` in Czech). A category is covered by a branch of its name; `other` also by the selector's catch-all, when the format has one that is no category of the locale (MessageFormat 2's `*`). A branch for an exact number covers no category, so a message with a branch for exactly 1 (`=1` in ICU, `1` in Curly) and no `one` is reported, though the count 1 renders from that branch; a `select` is not checked. The schema does not change.

CLDR, which `Intl.PluralRules` reads, gives French, Spanish, Italian, Portuguese and Catalan, among others, a `many` category, which a million falls in, so a message there with only `one` and `other` branches is a `plural-missing`. In Czech, Slovak and Lithuanian `many` is the category of fractions alone, and a message without it is reported too, even where its count is always whole. Where that is meant, turn the check off, or leave those locales' keys out of every check:

```javascript
typegen({
  config: 'src/lib/i18n.js',
  extractSelectors: { from: '@sveltekit-i18n/parser-icu' },
  diagnostics: {
    checks: { 'plural-missing': 'off' },
    // or, for those locales and their regional tags only, and for every other check too:
    // ignore: ['fr:*', 'fr-*:*', 'es:*', 'es-*:*', 'it:*', 'it-*:*', 'pt:*', 'pt-*:*', 'ca:*', 'ca-*:*'],
  },
})
```

`name` overrides the export the factory is read from (`extractSelectorsFactory`). The option names a parser, so no parser is assumed: one that ships no such export is reported once, as `extractor-unreadable`.

### `documents`

Where to find the document detectors of the extensions that render structured values, such as a rich-text tree, rather than strings. An extension ships its detector as `documentsFactory` from its main entry; each entry is read the way `extractParams` is, in your app's own graph.

```javascript
typegen({
  config: 'src/lib/i18n.js',
  extractParams: { from: 'sveltekit-i18n' },
  // a placeholder: name the extension your app renders documents with
  documents: [{ from: 'my-rich-text-extension' }],
})
```

Each object or list in a catalogue is shown to every detector, with its key, the seeds of `config.translations` included; the first that recognises it makes that key a document, and nothing inside it is looked at again. A document is registered in a second interface, `TranslationDocuments`, with the merged payload of its text leaves (`never` when none takes a parameter, `any` without `extractParams` or when a leaf is no key of the schema), as `documents` in the same registration, for the extension to type its own component with. A document under a namespace the reference locale could not read, whose keys the schema leaves open, is not registered. `t` does not change: every string inside a document stays a key of the schema, with its own payload, a structural one such as a node's `type` as much as a text leaf, and a document's own key is no key of `t`. The other locales compare a document as one key: a document another locale lacks is one `key-missing`, its leaves are not compared, and a key that is a document in one place and something else in another is a `format-mismatch`.

The extension has to be a dependency of your app, as an installed package is: a main entry that imports a Svelte component is compiled by your app's server only for a package listed in its `package.json`. `options` are the factory's own and reach it as JSON; `name` overrides the export the factory is read from (`documentsFactory`).

A file without a document is written byte for byte as it is without `documents`.

### `referenceLocale`

The locale whose catalogue defines the key set. Defaults to the config's `defaultLocale`, then its `initLocale`, then its `fallbackLocale`, where a map of either names the locales it lists under `'*'`. A config that states `defaultLocale` is read as spelled, as the core reads it: the first of them the config serves. Without one, on a 3.1 core it is the first of them that settles on a locale the config serves, as `/kit` settles it (`en-US` takes `en`), and on a 3.0 core the first stated, only sanitized. Then comes the first locale the config names. A `referenceLocale` you set is only sanitized, never matched to a served locale. One catalogue is the source of truth; the others are not unioned in, but compared with it (see [`checkLocales`](#checklocales)).

### `outFile`

Where to write, relative to the Vite root. Defaults to `src/i18n-schema.d.ts`. It has to sit under `src/` — that is the only place a SvelteKit app's TypeScript program picks a `.d.ts` up without the app being edited (SvelteKit 2's generated `tsconfig.json` includes it, and SvelteKit 3's recommended one does), and `.svelte-kit` is wiped by `svelte-kit sync`.

### `checkLocales`

Whether the other locales' loaders run too, so their keys can be compared with the reference locale's. Defaults to `true`. What the comparison finds is reported as `key-missing`, `key-extra`, `format-mismatch` or `param-mismatch` below, and a locale that could not be compared as `locale-unchecked`; the messages of each locale are also checked on their own (`key-conflict`, `key-collision`, `message-empty`, `plural-missing`). Each is a warning unless [`diagnostics`](#diagnostics) states another level, and the schema is written all the same. With `false`, every one of these checks reads the reference locale alone.

Turn it off when each locale costs a request of its own (a remote loader is then called once per build instead of once per locale), or when a locale is kept partial on purpose behind `fallbackLocale`. Only the reference locale's catalogues are then watched in `vite dev`.

### `diagnostics`

How each check is reported: `'off'`, `'warn'` (the default of every check) or `'error'`.

```javascript
typegen({
  config: 'src/lib/i18n.js',
  diagnostics: {
    checks: {
      'key-missing': 'error', // a locale short of a key fails the build
      'message-empty': 'off', // empty messages are meant
    },
    ignore: ['cs:legal.*', '*.draft'],
    strict: false,
  },
})
```

- **`checks`** states a level per code. Every code of the [table below](#diagnostics-1) but the six that mean the keys could not be derived (`config-unreadable`, `config-export-missing`, `core-too-old`, `reference-locale-missing`, `loader-threw`, `no-keys`) is a check; those six are always errors. A check that is `'off'` is not reported, and where it costs work of its own (`param-mismatch`, `key-collision`, `key-duplicate`, `plural-missing`), that work is not done.
- **`ignore`** lists the keys no check reports, each as `[<locale>:]<key>`. `*` stands for any run of characters, dots included, in either part; a pattern without a colon names the key in every locale. The text before the first colon is the locale, so a key that holds a colon is written with a locale part (`*:time:short`). The locale is spelled as the diagnostics name it, and it is the locale the finding is about: `cs:shop.*` covers a key `cs` lacks. `key-duplicate`, which names a file rather than a locale, is not covered.
- **`strict`** reports every warning as an error.

An error fails `vite build`, once the schema is written, and the [command line](#command-line); a warning never does. A generation that could not derive the keys keeps the previous schema and lets the build finish, as before, unless `strict` is set; the command line fails on it either way. `vite dev` only logs, whatever the level. An option the plugin cannot read (an unknown member, code or level) throws as the plugin is created.

### `enabled`

Turns generation off without removing the plugin. Defaults to `true`.

## What it writes

```typescript
// Generated by @sveltekit-i18n/typegen. Do not edit, and do not commit.
// Reference locale: en

interface TranslationSchema {
  /** First */
  'home.bullets.0': never;
  /** {{gender; male: He; female: She; default: They}} left */
  'home.choice': {
    gender?: unknown;
  };
  /** {{count:number}} items */
  'home.count': {
    count: number;
  };
  /** Hello, {{name}}! */
  'home.greeting': {
    name: unknown;
  };
}

declare namespace SvelteKitI18n {
  interface Register {
    schema: TranslationSchema;
    tree: {
      keys:
        | 'home.bullets.0'
        | 'home.choice'
        | 'home.count'
        | 'home.greeting';
      patterns: never;
      next: Typegen.K011b2d95.Level0;
    };
  }
  namespace Typegen.K011b2d95 {
    interface Level0 {
      'home': { next: Level1 };
    }
    interface Level1 {
      'bullets': { next: Level2 };
      'choice': { key: 'home.choice' };
      'count': { key: 'home.count' };
      'greeting': { key: 'home.greeting' };
    }
    interface Level2 {
      '0': { key: 'home.bullets.0' };
    }
  }
}
```

With [`documents`](#documents) and a document found, the file also carries `interface TranslationDocuments`, after the schema, and registers it as `documents: TranslationDocuments` between `schema` and `tree`; the core reads none of it.

`never` is how the core spells a message that takes no payload. A key whose message the extractor could not read is typed `any`, so it narrows the key and leaves the payload alone. The reference text rides along as a doc comment, which is what a completion popup shows.

`tree` is the same keys nested by segment, for [`@sveltekit-i18n/extension-typed-access`](https://github.com/sveltekit-i18n/extensions/tree/master/extension-typed-access#cost), which would otherwise group them itself on every compile — seconds of `tsc` on a catalogue of ten thousand keys in one namespace. The core reads none of it. `keys` and `patterns` are the literal keys and the patterns of a namespace that was not read, the key set the levels were built from; the extension reads the levels only while that is exactly the schema's, so a key you declare yourself next to the generated ones is never lost, only grouped the slow way. The levels live in a namespace named after that key set, so those of another generated file never mix in. An app without the extension pays for parsing the levels: on ten thousand keys, about 0.1 to 0.3 s and 20 to 80 MB more per `tsc` run, growing with the number of distinct key prefixes.

The same file also carries the placeholder — an empty `interface TranslationSchema {}`, registered the same way — written before anything that can fail. An empty interface is not a schema as far as the core is concerned, so keys degrade to plain `string` and the project compiles; it also merges cleanly when the real artifact arrives, and with any key you declare yourself in a `.d.ts` of your own.

## Command line

The package ships a `sveltekit-i18n-typegen` command, which runs the same generation outside `vite dev` and `vite build`, for every plugin of this package the app's Vite config holds:

```sh
npx sveltekit-i18n-typegen generate   # writes the artifact
npx sveltekit-i18n-typegen check      # writes no artifact, and fails when the written artifact is missing or stale
```

| Option | Meaning |
|--------|---------|
| `-c`, `--config <file>` | the Vite config file; defaults to the one Vite finds in the working directory |
| `-m`, `--mode <mode>` | the mode the config is resolved in; defaults to `development` |
| `--strict` | reads every warning of [Diagnostics](#diagnostics-1) as an error, as the plugin's [`diagnostics.strict`](#diagnostics) does; either one is enough |
| `--format <text\|json>` | how the result is printed; defaults to `text` |
| `-h`, `--help` | prints the usage |

`generate` does what the plugin does in a build: it writes the placeholder first, and then the artifact, unless the keys could not be derived, which keeps the previous one. `check` writes no artifact: it generates in memory and compares the result with the file, whose line endings may be CRLF, as a checkout with `core.autocrlf` leaves them. Both report through the plugin's own [`diagnostics`](#diagnostics) option, so a check that is `'off'`, an `'error'` or ignored for the build is so here.

| Exit code | Meaning |
|-----------|---------|
| `0` | done: under `check`, every artifact is up to date |
| `1` | `check` found an artifact missing or stale |
| `2` | a diagnostic is an error — the keys could not be derived, a check is stated as an `'error'`, or a warning under `--strict` or the plugin's `diagnostics.strict` — or an artifact could not be read or written |
| `3` | a usage error, a config that holds no plugin of this package, an app whose dev server does not start, or a run that failed unexpectedly or ran out of work before it finished, as on a promise outside a loader that never settles |

The highest that applies wins, so a stale artifact beside a failing check exits with `2`.

As text, every diagnostic is printed to standard error, prefixed by its severity; an artifact that is written, up to date or skipped is said so on standard output, one that is stale or missing on standard error, and one that failed only through its diagnostics or the error that failed it. `--format json` prints one document to standard output instead, and what the app itself prints there through `process.stdout` or `console` while it runs goes to standard error. A write straight to file descriptor 1, or a child process the app starts with its standard output inherited, still reaches standard output.

```json
{
  "command": "check",
  "strict": false,
  "exitCode": 2,
  "artifacts": [
    {
      "outFile": "src/i18n-schema.d.ts",
      "status": "stale",
      "strict": false,
      "diagnostics": [
        {
          "code": "key-missing",
          "severity": "error",
          "message": "'cs' lacks 1 key the reference 'en' has: 'shop.title'.",
          "locale": "cs",
          "keys": ["shop.title"]
        }
      ]
    }
  ]
}
```

An artifact's `status` is `written`, `up-to-date`, `stale`, `missing`, `failed` (the keys could not be derived, which its diagnostics say, or the file could not be read or written, or the run failed unexpectedly while generating it, which `error` then explains) or `skipped` (its plugin is not enabled); its `strict` says whether warnings were read as errors, by the flag or by the plugin. A diagnostic carries its `code`, `severity` (`warning` or `error`) and `message`, and where they apply the `locale` it is about, every key it found as `keys` (the message names the first ten), the `file` of a `key-duplicate` and the `cause` as text. A run that failed unexpectedly or never got to generate (exit code `3`, past the arguments) says why in a top-level `error`; it starts no write once it failed and lets one under way complete, so an artifact it was generating holds what it held or what was being written, and a new one has no file until `generate` wrote the placeholder. The artifacts come in the order the config holds their plugins and the diagnostics in the one order every report has, so the same catalogues print the same document.

The command starts the app's dev server in middleware mode — nothing listens and nothing is watched — so the config is evaluated as under `vite dev`: in development mode, with SvelteKit's `dev` `true` and its dynamic environment read as `vite dev` reads it. A config that branches on either can type differently from a production build's generation. SvelteKit and Vite write their own files as it starts (`.svelte-kit`, Vite's cache), under `check` too. A plugin whose `enabled` is `false` is skipped.

In CI, generate before the type check, so a fresh clone is typed and a catalogue that drifted fails the job:

```yaml
- run: npx sveltekit-i18n-typegen generate --strict
- run: npx svelte-check
```

A repository that commits the artifact all the same runs `npx sveltekit-i18n-typegen check` instead, which fails while the committed file lags behind the catalogues.

## Diagnostics

A failed generation is reported, never thrown: the artifact is types, and a build that cannot be typed still deploys. The previous artifact stands, so a schema is never replaced by one that is quietly short of the real key set. Only [`diagnostics`](#diagnostics) makes a build fail: on a check stated as an `'error'`, or on anything below under `strict`.

Each warning of the table is a check `diagnostics.checks` can turn `'off'` or into an `'error'`. They are reported in one order, whatever order the loaders settled in: the findings about no one locale first, then locale by locale, each by code and then by message.

| Code | Meaning | Effect |
|------|---------|--------|
| `config-unreadable` | the config could not be read: its module failed to import, or `preprocess` threw on a `config.translations` seed or on the reference locale's catalogue | nothing is written |
| `config-export-missing` | the module carries no such export | nothing is written |
| `core-too-old` | a loader names a `namespace` or an array of locales, which the 3.0 core the config runs on does not read (the message says where that core was found) | nothing is written |
| `reference-locale-missing` | the config names no locale to derive from | nothing is written |
| `locale-unserved` | the config states no `defaultLocale`, neither `initLocale` nor `fallbackLocale` is served as stated, and the reference is the locale `/kit` negotiates one of them to (`en-US` to `en`); an instance built without `/kit` starts on no locale | warning, the schema is written |
| `loader-threw` | a loader failed, so its keys are missing | nothing is written |
| `loader-skipped` | a loader cannot run outside the app: it threw SvelteKit's request-store error (a remote function, such as a `query` or a `prerender`, outside a request), or its `routes` capture params it was not given | warning, the schema is written with that namespace open (see [Limits](#limits)) and the namespace left out of the comparison; a remote function is named as such, in place of SvelteKit's error |
| `no-keys` | the reference locale's catalogue came back empty | nothing is written |
| `extractor-unreadable` | `extractParams` did not resolve to a factory | keys only, payloads `any` |
| `extractor-unreadable` | an entry of `documents` did not resolve to one that builds a detector | payloads unchanged; that extension's documents are not registered |
| `extractor-threw` | one message could not be read | that key's payload is `any` |
| `extractor-threw` | a document detector threw on values of a locale, or answered them with something other than `null` or a list of leaf paths (once per detector and locale, with how many values) | payloads unchanged; those values are no documents |
| `key-missing` | another locale lacks keys the reference has (the message says how many of them render from the locales `fallbackLocale` gives that locale) | warning, the schema is written |
| `key-extra` | another locale has keys the reference lacks, so no type names them | warning, the schema is written |
| `locale-unchecked` | another locale's loader failed, or its catalogue could not be applied (its `preprocess` threw), so that locale was not compared | warning, the schema is written |
| `format-mismatch` | a key is a document in one locale and a string, an object or another extension's document in another; or a document's key is a string key too, in the reference | warning, the schema is written; a document whose key is a string key too is not registered |
| `documents-skipped` | a detector of `documents` was read and the config's `preprocess` is not `'full'` | warning, the schema is written without documents |
| `key-conflict` | more than one loader of a locale delivers different values for one key (the core keeps one, and warns of it only when both land in one load) | warning, the schema is written |
| `key-collision` | a locale spells one key twice, as a dotted key (`"a.b"`) and as nested objects (`{ "a": { "b" } }`), seeds of `config.translations` included; read under the default `'full'` and under `'preserveArrays'`, which join keys so | warning, the schema is written |
| `key-duplicate` | a JSON module of the app evaluated while the config and its loaders ran states a key twice in one object; `JSON.parse` keeps the last value and says nothing (the message names the file, relative to the Vite root) | warning, the schema is written |
| `message-empty` | a message is an empty string, in the reference or in another locale: it renders nothing, and no fallback locale is read for it (an empty text inside a document is not reported) | warning, the schema is written |
| `param-mismatch` | with `extractParams`, a message of another locale takes a parameter the reference's lacks, lacks one it takes, or, where both type one, leaves out a kind the reference's takes (the schema follows the reference, so a call it accepts renders the other locale wrong); a message empty in either locale and what a document holds are not compared | warning, the schema is written |
| `extractor-threw` | a message of another locale could not be read for that comparison (once per locale, with how many) | warning, that message's parameters are not compared |
| `plural-missing` | with `extractSelectors`, a message states a `plural` or an `ordinal` selector without a branch for a category its locale has (the message names each such key, its parameter and the categories) | warning, the schema is written |
| `extractor-unreadable` | `extractSelectors` did not resolve to a factory that builds an extractor | warning, no plural branches are checked |
| `extractor-threw` | the selector extractor threw on messages of a locale, or answered with something other than a list of selectors (once per locale, with how many) | warning, those messages' plural branches are not checked |
| `locale-unchecked` | `Intl.PluralRules` has no rules for a locale whose messages state a plural | warning, that locale's plural branches are not checked |

A loader that never settles is treated as one that threw, after thirty seconds; every locale's loaders run at once, so a generation waits that long at most, and a few seconds more for the requests such a loader left open. A message names the first ten keys it is about. The core swallows a throwing loader to keep a page rendering; this package does not, because a key set silently short of the real one makes the types lie.

## Limits

- **One reference locale.** Keys present only in another locale are not in the schema; `key-extra` reports them.
- **Plural branches are checked only through a selector extractor.** Without [`extractSelectors`](#extractselectors), or with a parser that ships none, a message whose plural selector lacks a category the locale needs (`few` in Czech) is not reported. The check reads each locale's own message against that locale's categories, as the runtime the build runs on knows them (`Intl.PluralRules`), and never compares the branches of two locales. `@sveltekit-i18n/parser-i18next` ships none: i18next chooses a plural by the key's suffix (`item_few`), outside the message, so its catalogues are not checked for plural categories.
- **`key-duplicate` reads every JSON module evaluated while the config and its loaders ran**, whether or not it is a catalogue, but none in `node_modules`, and not a catalogue a loader fetches or reads from disk itself.
- **`key-conflict` names the place where the values met.** Where one of them is an object or a list, that is its own key, so `ignore` matches `home.menu` there, not `home.menu.*`.
- **The comparison reads the keys the core holds**, after `preprocess`. Under the default `'full'` an array is one key per item, so an array of another length is reported; under `'preserveArrays'` or `'none'` the comparison is coarser. A locale only seeded through `config.translations` is not compared: seeds are often the same table in every locale.
- **Documents need `preprocess: 'full'`**, the default. A detector names its leaves as `'full'` joins them; under `'preserveArrays'`, `'none'` or a custom `preprocess`, no document is registered and `documents-skipped` says so.
- **Documents are told apart by shape.** A detector recognises a value by its structure, so a list that merely looks like a document (a menu of `{ children: [{ text }] }` items) is registered as one; `t` keeps every string inside it all the same. Two formats that are both strings, such as HTML and Markdown, cannot be told apart at all: neither is a document, and both stay keys of the schema.
- **A `sanitizeLocales` that changes its own output is typed as 3.1 loads it.** A 3.0 core sanitizes a requested locale twice and a loader's once, so under such a transform it skips loaders the config states; the schema still names their keys.
- **A namespace whose loader cannot run outside the app is open.** A loader backed by a remote function, or one whose `routes` capture params, has nothing to load at build time; its namespace is typed as any key under it (``[key: `post.${string}`]: any``, or `'post': any` under `preprocess: 'none'`), and every other key still narrows. Its keys do not autocomplete, its payloads are not checked, and a key union that spans one of them takes any payload. On a 3.1 core, a loader whose `routes` capture params is skipped whatever it throws, since a build has no params to hand it; a 3.0 core hands a loader no params at all. Under a custom `preprocess` no key shape can be guessed, so such a loader fails the generation as `loader-threw`, as any other throw does.
- **Route scoping is bypassed.** Every loader runs, so the schema covers every route, and each is handed its own first `routes` entry (or `/` when the entry is a pattern) and empty `params`. A loader that derives its *keys* from the route it is given cannot be typed by any single choice.
- **A grouping-dependent `preprocess` is out of contract.** The loaders are applied in one batch, as a single visit to every route would have produced. A custom `preprocess` that looks only at the leaf it is handed sees exactly what your app hands it; one whose output depends on the sibling namespaces in the same batch is decided by how the batch was grouped, and no grouping reproduces every route an app can take.
- **The config is evaluated as `vite dev` would, during a build too.** A config file that refuses to load outside a build, or a config module that throws under `vite dev`, is reported as `config-unreadable`; the build still succeeds and the previous schema stands. Under a SvelteKit 3 build, `$app/env` and `$env` read the modules the build itself generated: a static variable has the value the build's mode and environment give it, and a dynamic one is `undefined`, as the build's server modules leave it until the server starts. Plugins passed only inline to a programmatic build or dev server are not applied to the evaluation — the ones in your config file are, and SvelteKit's always is. SvelteKit's options are read where your config file passes them (or, on SvelteKit 2, from `svelte.config.js`); a programmatic build or dev server that passes `sveltekit({...})` only inline evaluates the config on SvelteKit's defaults; on SvelteKit 3 it still reads the files SvelteKit generated under the `outDir` passed there (under a build, the server options and the env modules).
- **`vite dev` regenerates on a change to the config or to a file a generation reached, and only while Vite's watcher follows that file.** It follows what lies under the root, from the start, on a default dev server. A file outside the root (a linked workspace package) is followed once a generation names it, and so is every file on a bundled dev server (Vite's `experimental.bundledDev`), whose watcher leaves the root to its bundler; there a watch can also be lost to a branch switch that removes a directory and brings it back. A file no generation reached yet (a catalogue created after a loader failed to find it, a config missing when the dev server starts that does not lie under the root on a default dev server, or one named by a subpath import or an alias such as `#lib/i18n.js`) is not followed either. When the schema lags, save the config; when that does not help, restart the dev server.
- **A JavaScript app's types are reported only where JavaScript is checked.** SvelteKit 3's generated `$app/tsconfig` sets `allowJs` and `checkJs`, so its files are checked unless the app turns that off; SvelteKit 2's generated config sets neither, so the app's own `tsconfig.json` or `jsconfig.json` decides, and without `checkJs` a file needs `// @ts-check`.

## Related packages

- [sveltekit-i18n](https://github.com/sveltekit-i18n/lib) – Complete solution, with the Curly Message Format parser included
- [@sveltekit-i18n/base](https://github.com/sveltekit-i18n/base) – The core this types
- [Parsers](https://github.com/sveltekit-i18n/parsers) – Curly, ICU, MessageFormat 2, i18next and Fluent, each shipping the parameter extractor this reads, and all but i18next the selector extractor
- [Extensions](https://github.com/sveltekit-i18n/extensions) – Official extensions for the `config.extensions` pipe
- [@sveltekit-i18n/sv](https://github.com/sveltekit-i18n/sv) – The Svelte CLI add-on that sets sveltekit-i18n up in a SvelteKit project (`npx sv add "@sveltekit-i18n"`), this plugin included when you ask for it

## Contributing

For general contribution guidelines, see the [Contributing Guide](https://github.com/sveltekit-i18n/lib/blob/master/CONTRIBUTING.md) in the main library repository.

Issues live in the [shared tracker](https://github.com/sveltekit-i18n/lib/issues).

## Changelog

See [Releases](https://github.com/sveltekit-i18n/typegen/releases) for version history.

## Sponsor

You can support the maintenance of this package through
[GitHub Sponsors](https://github.com/sponsors/sveltekit-i18n).

## License

MIT
