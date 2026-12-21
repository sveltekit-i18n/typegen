# AGENTS.md

Behavioral guidelines for LLM coding assistants working on
**`@sveltekit-i18n/typegen`**. Applies to anything that drives commits, PRs, or
file edits on this repo.

**Precedence:** These repo rules override individual LLM memory or personal
preference. If your own memory conflicts with this file, follow this file.

This repo follows the same working rules as
[`base`'s AGENTS.md](https://github.com/sveltekit-i18n/base/blob/master/AGENTS.md)
(sections 1-14: think before coding, simplicity first, surgical changes,
verify and review cycle with release planning, commit on approval, fixup
hygiene, branch & push discipline, PRs, docs track code, coding conventions,
security posture, English-only artifacts, test rules, terse output, no
emojis). What follows is only what differs here.

Those rules are not in this file, and nothing loads them for you: before any
change, read base's AGENTS.md in full — `../base/AGENTS.md` when `base` is
checked out beside this repository on an up-to-date `master`, otherwise
[the raw file](https://raw.githubusercontent.com/sveltekit-i18n/base/master/AGENTS.md)
— and follow it as fully as the rules below.

---

## The package

The build-time half of v3's typed translations. `base` ships the `config.schema`
slot ([lib#221](https://github.com/sveltekit-i18n/lib/issues/221)) and the
parsers ship the `extractParams` contract
([lib#227](https://github.com/sveltekit-i18n/lib/issues/227)); this package is
what fills the slot, as
[lib#234](https://github.com/sveltekit-i18n/lib/issues/234) set out. It is
build-time tooling, so it is deliberately NOT in `base` — the core keeps its
zero runtime dependencies and this repo keeps its own release cadence.

Stack: npm with `package-lock.json`, TypeScript ESM, tsup, Vitest, ESLint 10
flat config, Node 22+. The peer is `vite`; `sveltekit-i18n`,
`@sveltekit-i18n/base` and `@sveltejs/kit` are OPTIONAL peers — an app brings
one of the two cores, and a required peer on base would install a second copy
next to the one `sveltekit-i18n` depends on. The plugin works in a plain Vite
app, and Kit's plugins are simply picked up when the app has them. The Kit
range is `^2.53.0 || ^3.0.0`: 2.53 is the first SvelteKit 2 to accept Vite 8,
the required peer. SvelteKit 3 takes its options inline, in `sveltekit({...})`,
and rejects a `svelte.config.js`; SvelteKit 2 reads a `svelte.config.js`, and
from 2.62 inline options too.

The base range is `^3.0.0 || ^3.1.0-next.0`: `sveltekit-i18n` 3.0 pins base
3.0.0 exactly, so an app on it has no 3.1 core to offer. The loaders are read
through the core's own `resolveLoaders` when the app's copy has one (3.1), and
through a local copy of 3.0's reading otherwise; the collector imports the
core's `/utils` as a namespace so a 3.0 core still links. That copy sanitizes
each locale once, as 3.1 does: 3.0 sanitizes a requested locale a second time,
which only a `sanitizeLocales` that changes its own output tells apart, and
there it skips loaders the config states.

The suite runs on Node only. Unlike the runtime packages there are no Bun and
Deno legs: this never ships to a consumer's runtime. Windows IS in the matrix,
because the package resolves module ids and writes paths: its smoke test runs
a real build and a dev server's regeneration from `plugin.spec.ts`.

A release is planned with the rest of the family, in the order its
dependency graph gives (base's §4, *Releases*): after `base` and after
`sveltekit-i18n`, which this package's tests install, so its
`devDependencies` and lockfile move to the released versions of both before
its publish, even when it needs nothing they bring; `lib`'s examples, which
run it, move to it afterwards.
`README.md` is the npm page, so it describes the version being published,
leaves out nothing it or the family brings, and each of its links resolves.

Issues for this repo live in the `lib` tracker.

## Repository map

| Path | Role |
|------|------|
| `src/index.ts` | entry — the plugin and the public types |
| `src/plugin.ts` | the Vite plugin: when to generate, the dev watch set |
| `src/generate.ts` | one generation, shared by the plugin and the command line: collect, grade and report, emit, and what of the report fails a build |
| `src/cli.ts` | the `bin`, `sveltekit-i18n-typegen generate\|check [--strict] [--format json]`, its exit codes and its JSON document; a SEPARATE tsup entry |
| `src/collect.ts` | the driver — resolves the app's config again and runs the collector in its server environment |
| `src/collector.ts` | the source of the virtual module the collection runs as |
| `src/derive.ts` | runs the loaders, reads the keys back and compares the other locales with the reference; a SEPARATE tsup entry |
| `src/emit.ts` | pure: `ParamSpec[]` and values in, `.d.ts` text out |
| `src/write.ts` | `writeIfChanged` |
| `src/diagnostics.ts` | the codes in report order, which of them are fatal, and the `diagnostics` option: its validation, a check's level, the `ignore` patterns and `grade`, which sorts a report and gives each entry its severity |
| `src/json.ts` | the keys a JSON module the loaders evaluated states twice (`key-duplicate`) |
| `src/types.ts` | public types and the diagnostic codes |
| `tests/specs/index.spec.ts` | `emit` and `derive`, in-process |
| `tests/specs/plugin.spec.ts` | real `vite build`, dev server and command line over the fixture app |
| `tests/specs/typing.spec.ts` | compiles the emitted artifact against the published types |
| `tests/specs/bench.spec.ts` | how the benchmark reads a row against the base (`bench/compare.ts`) |
| `tests/fixtures/run.js` | runs the SHIPPED plugin over a fixture, per case, in its own process |
| `tests/fixtures/app/` | a real SvelteKit app (adapter-node), several configs as several exports, in the form both majors read (SvelteKit 2 from 2.63): Kit's options inline in `vite.config.js`, no `svelte.config.js`, `#lib` as a subpath import, `$app/env`; it declares its dependencies, as the app's own server needs them declared to compile the core |
| `tests/fixtures/classic/` | a SvelteKit 2 app in the form every SvelteKit 2 reads, and the only one before 2.62: its options in `svelte.config.js`, `$lib`, `$app/environment`; one case builds it, from its config file and from a bare inline `sveltekit()`, and is skipped on SvelteKit 3 |
| `tests/fixtures/rooted/` | a plain Vite app whose config states a `root` other than its own directory, which the command line serves |
| `tests/fixtures/typing/` | `ok.ts` / `bad.ts` / `degrades.ts` / `skipped.ts` — deliberately broken TypeScript, excluded from `tsconfig` and from ESLint, typed by the cast on a 3.0 core; `registry/` holds the cases a 3.1 core types by the registration; `dist.ts` consumes the shipped declarations |
| `bench/` | the benchmark: `run.ts` builds each tree's source with esbuild and runs it, one process per project and sample, and `compare.ts` reads each row against the base; `counts.ts`, `times.ts`, `cold.ts`, `generate.ts` (both through `build.ts`) and `dev.ts` measure its rows, `app/` is the SvelteKit app the last three run the plugin in |
| `BENCH.md` | the benchmark of the last release, written into its release commit by `publish.yml` |

## Architecture you must respect

- **Keys come from EXECUTION, never from static analysis.** `config.preprocess`
  owns the shape of the keys that reach `translations` and a custom one is
  opaque, `key` prefixes a namespace at load time, and a loader is a function.
  A glob over the catalogues answers a different question. There is no
  type-level counterpart to reach for either — a second implementation of
  `preprocess` as a type would diverge silently, in the direction where the
  types claim a key the runtime does not have.
- **The collection runs in the app's own server environment.** The app's
  config is resolved again, for `serve` and with the build's inline options,
  mode and a cache of its own, and one runnable `ssr` environment is built
  from it — no server, so no watcher, no `configureServer` and nothing of
  Kit's dev handler. The config then resolves, pre-bundles and compiles
  exactly as the app's pages do under `vite dev`; never copy resolve options
  across by hand, as each copy misses a case the app handles (a pre-bundled
  core is compiled by the Svelte plugin, a runner without the optimizer runs
  it raw). Its plugins and then the optimizer are started as a server's
  `listen()` starts its client's, and the
  pre-bundles land under `cacheDir/typegen`, so the app's own are never
  rewritten under a dev server it runs meanwhile.
- **The collector is one virtual module, under top-level await.** The
  environment is closed once the import returns, so a loader called afterwards
  throws — everything has to happen before the exports are read. That is also
  what makes the returned `dependencies` non-empty: lazy loaders never evaluate
  their catalogues otherwise, and the dev watch set would be empty. A run names
  what it evaluated (`dependencies`) and what its module graph holds
  (`reached`): the graph also holds what a reached module could import and
  never did, every file a dynamic import's glob matches, and it holds a module
  once it has loaded, before its transform can fail — a catalogue a loader
  could not transform is in it and not among what was evaluated. What lies in
  `node_modules` or the cache is left out of both; what lies outside the root,
  a linked workspace package, is not.
- **The nested config evaluates the plugin again, and it stays inert there.**
  The config is resolved for `serve`, so `buildStart` returns at once, and no
  server is created, so `configureServer` never runs. It logs through a silent
  logger of its own, never through `logLevel`: the Svelte plugin sets the level
  of a logger it shares with the app's, and the build's warnings would go
  quiet. The price is that the Svelte plugin's own messages about the nested
  config print at the app's level — in a SvelteKit app there are none, while
  a plain Svelte app without a `svelte.config.js` is told so, at `info`, on
  every generation. Closing the environment waits for every request still open, so it is
  given a few seconds, and a failure to close never hides why it failed to
  start. Vite's native resolver keeps a closed environment alive, so its
  module graph is invalidated once it closes, or a dev server would keep what
  every generation transformed.
- **A dev server generates once its own optimizers have loaded.** Vite clears
  the stale pre-bundling directories of the first cache a process loads, so
  the app's cache has to be that one. Vite loads them the moment the client's
  plugins have started, on `listen()` or, behind a framework's server, once
  the server is created. The plugin's own `buildStart` for the client is the
  signal: the start is then Vite's, so it is joined and never made, a start
  that failed is Vite's to report, and a server that never starts its client
  never generates. A bundled dev server starts the client through its bundler,
  after the optimizers. The server never waits for a generation. Its watcher is
  the one sign of whether it still serves: chokidar drops the listeners the
  moment `close()` starts, so a generation checks that the watcher still
  carries the plugin's own before it writes, reports or watches anything, and
  a closing server's watcher is never added to — that would open it again and
  keep the process alive. A restarted server has a successor writing the same
  file, so its own generation still in flight writes nothing. A plugin instance can
  outlive its server (a restart with inline plugins), so nothing of this is
  kept on the instance. A change that lands while a generation is queued or
  running is kept until the next generation to name its watch set, or read by
  one that starts after it: the generation may have read the file before it
  changed, and the first one has no watch set to match it against. Changes
  coalesce: at most one generation waits behind the running one, and a change
  the watcher reports before it starts joins it instead of queueing another,
  since it reads every file after that change. It stops waiting as it starts,
  before it reads anything, so a change reported while it runs queues the
  next. Only a generation without an error narrows the watch
  set, to what it evaluated; one that failed, a `loader-threw` included, adds
  everything it reached, and one that never reached the app
  leaves it alone, since a failed one may not have reached the file whose next
  change fixes it. The config is answered whatever the set holds, and so are an
  addition and a removal: a branch switch removes a file and brings it back.
  The watch set is named before the artifact is written, so a file outside the
  root is added to the watcher before anything announces the generation. All
  of it is answered only while Vite's watcher follows the file, and chokidar
  decides that: it starts a watch asynchronously, follows nothing of the root
  on a bundled dev server, and can lose a watch whose directory is removed.
  A missing path is never added to the watcher to cover a gap: chokidar
  watches it through its parent instead, and the server's own watch of a
  directory created later goes blind. The README's `vite dev` limit states
  the gaps as one rule, with the remedy (save the config, else restart);
  another watcher edge case belongs under that rule, not in more code.
- **The command line serves the app as `vite dev` does, and generates
  itself.** `cli.ts` starts the app's dev server in middleware mode, with no
  watcher and no WebSocket, so SvelteKit 3 writes its server options and env
  modules as under `vite dev`; a bare `resolveConfig` has no one to write
  them, and a config importing `$app/paths` or `$env` fails. A flag on
  `globalThis` (`COMMAND`) keeps the plugin's `configureServer` inert there,
  and the command reads each instance's settings off its `api` and runs
  `produce`, the generation the plugin runs. `check` writes no artifact. The
  watcher is turned off as the config resolves, since Vite merges Kit's
  `server.watch` over an inline `null`. Exit
  codes, the highest that applies: `0` done, `1` a stale or missing artifact
  under `check`, `2` a diagnostic graded an error (a fatal code always, as
  the command exists to gate) or an artifact it could not read or write, `3` a usage
  error, no plugin, an app that does not start, a wait outside a
  loader on what never settles (`beforeExit`: nothing else keeps the process alive) or a throw past
  the arguments, which is no stale artifact and fails the artifact being
  generated: from then on the run starts no write and prints nothing more,
  and exits once a write under way completed, so a failed artifact is never
  left cut short. `check` reads an artifact with CRLF line
  endings as the same one. `--strict` joins the
  plugin's own `diagnostics.strict`, never replaces it. `--format json`
  prints one document to the standard output — what the app prints there
  through `process.stdout` or `console` while it runs goes to the standard
  error — once, and the process exits once both outputs have drained, as a
  pipe takes only part of a write at once: `produce` returns the graded report, so the command prints what the plugin
  logs, in the same order, with a cause as its name and message, since a
  stack differs between machines. It adds no dependency: its
  arguments are read with `node:util`'s `parseArgs`.
- **A pre-bundled package is read back to its installed file.** The core is
  resolved from the package the config reached it through, and a bundle in the
  cache resolves from the app root instead; the optimizer's metadata maps it
  back, for the resolution and for the location a diagnostic names.
- **Build a FRESH `sveltekit()` only where the nested config lacks Kit, never
  reuse `resolved.plugins`.** Kit's plugins share one closure; re-running
  their `configResolved` for the nested config overwrites the config the outer
  build later reads, the adapter never runs, and the build still exits zero.
  A config file supplies its own, with the options it passes Kit; a
  programmatic build or dev server without one gets a fresh copy, without the
  options it passed inline: SvelteKit 2 reads `svelte.config.js` again,
  SvelteKit 3 runs on its defaults, but for the files it generated, which the
  outer config's alias names: all of `<sveltekit:generated>` under a dev
  server, whose files they all are, and the server options and env modules
  under a build. The options Kit validated are not handed back to it:
  validating them again warns of every deprecated option at its default.
- **The probe is built from the core the config runs on.** The collector
  watches the config's imports resolve and asks for the core afterwards, from
  a virtual module: base as `sveltekit-i18n` resolves it when the config
  imports that, as the config resolves it when it imports base, and from the
  root, `sveltekit-i18n` first, when it imports neither. The app root need not
  resolve base at all (pnpm), and a stray root copy of another version must
  not type the app.
- **One build collects once.** SvelteKit 2 builds its client inside the
  server build, from the config file loaded again, so a second instance of the
  plugin starts while the first build is open. SvelteKit 3 builds both
  environments from one resolved config, one after the other, which the
  `generated` set keyed by that config answers. The artifact being generated
  is held in a registry on `globalThis` (the module itself can load twice)
  from `buildStart` until the claiming build's `closeBundle` (ordered `pre`, so
  another plugin's failing one cannot skip it), its `buildEnd` with an error
  or its watcher's next change, so the next build — a watcher's round, a
  programmatic one — generates again.
- **`NODE_ENV` is the build's, and so is `dev`.** Vite states `NODE_ENV`
  before any hook runs and never overrides one that is set, so the nested
  config reads the build's, and SvelteKit 2's `dev` follows it. SvelteKit 3's
  `dev` is the command its config was resolved for, which is `serve` here, so
  under a build the nested config states its define, `__SVELTEKIT_DEV__`, as
  `false` in a `config` hook ordered after Kit's: `dev` is `false` in a
  production build, as in the app's own server bundle. SvelteKit 3 serves
  `$app/*` and `$env` from the files it generates for `serve`, in the
  directory a dev server of the same app reads, and writes its env modules
  there, for the mode it runs in, as its plugins start. So the plugins of the
  `ssr` environment start as a dev server's do — none that does not ask to —
  and the same hook points `<sveltekit:generated>/server.js` and
  `<sveltekit:generated>/env` at the build's own files, in the directory the
  build's own alias names: Kit writes the server
  options in its `config` hook and the env modules as its plugins start, which
  this plugin's `buildStart`, ordered `post`, follows. A dev server beside the
  build keeps its own, and a dynamic variable reads `undefined`, as the
  build's server modules leave it until the server calls `set_env`. The
  manifest stays the one the `serve` resolution writes: the build's holds
  placeholders only its bundle fills. Under `vite dev` the app's server has
  written them all.
- **Never derive through `loadTranslations`.** `fetchTranslations` swallows a
  throwing loader by contract, which would turn one broken loader into a
  silently truncated schema. The loaders are called here, each against a
  deadline, and a failure is a diagnostic.
- **The placeholder is an EMPTY interface, and it is written first.** It is
  written before anything that can throw, so a failed generation leaves a
  project that still compiles. It must never become an index signature or a
  `type` alias: an index signature survives the declaration merge and makes
  `Schema.HasClosedKeys` `false` FOREVER — a perfect artifact, no diagnostic,
  and nothing narrows. A `type` alias is a duplicate identifier that
  `skipLibCheck: true` hides.
- **The artifact is a global script `.d.ts`: no top-level `import` or
  `export`, ever.** One turns it into a module and the global vanishes, with an
  error that points at the consumer rather than at the artifact. External types
  go in as inline `import('…')`. It holds `interface TranslationSchema` and,
  after it, a block registering it —
  `declare namespace SvelteKitI18n { interface Register { schema: TranslationSchema; tree: … } }`
  — which base and `sveltekit-i18n` 3.1 read for every config that states no
  `schema`, and which 3.0 ignores; the placeholder carries the same block,
  with an empty tree. The interface keeps its global name, so the cast
  (`schema: {} as TranslationSchema`) still types a 3.0 core and still
  overrides per instance.
- **`tree` is a contract with `extension-typed-access`**, which the core never
  reads. It holds `keys`, the literal keys, and `patterns`, the template keys
  of the namespaces that were not read — apart, since `keyof` drops a literal
  a pattern matches, and with it a key the app declares under an open
  namespace — and `next`, the root of `SvelteKitI18n.Typegen.K<hash>.Level*`
  interfaces: one per level, a member per segment (split on every dot, sorted
  by code unit, numbered in preorder), each `{ key?, open?, next? }` — `key`
  on a key and on every node below an open namespace, `open: true` on a
  namespace that was not read. The namespace is named by an FNV-1a hash of
  `keys` and `patterns`, so the levels of two artifacts in one program never
  merge by name. The extension reads the levels only while `keys` and
  `patterns` are exactly its schema's, and groups the keys itself otherwise.
  The segments are consumer data, so the levels are built from `Map`s, and
  without recursion, since a key can hold thousands of segments. A change of
  this shape is a change of the extension's input: its
  `tests/types/tree/schema.d.ts` is this package's output, pasted, and is
  regenerated in the same release plan.
- **`emit` is pure and byte-stable.** Keys are sorted, so an unchanged
  catalogue produces unchanged bytes and `writeIfChanged` skips the write. That
  is not an optimization: the artifact lands inside the tree the dev server
  watches, and an unconditional write regenerates forever.
- **A failed generation is reported, never thrown.** The artifact is types; a
  build that cannot be typed still deploys. A fatal code (`FATAL`: the key
  set cannot be trusted) keeps the previous
  artifact rather than writing a key set short of the real one. A write that
  fails is reported as one, never as a config that could not be read.
- **Only the `diagnostics` option fails a build, and only a build.** Every
  code that is not fatal is a check with a level, `'warn'` unless
  `diagnostics.checks` states `'off'` or `'error'`, and `strict` reads each
  warning as an error. A check at `error` fails `vite build` through
  `this.error`, after the artifact is written, since the artifact is right
  and the catalogues are what is wrong; a fatal code fails it only under
  `strict`. A dev server logs and never fails. A level is read where the work
  is: `derive` and `collect` skip what an `'off'` check would compute, and
  `derive` drops the keys `ignore` names before a finding is counted, so a
  message never names a key it was told to leave out. `grade` then sorts the
  report (locale, code, message) and states each severity, so two runs over
  one catalogue print the same lines whatever order the loaders settled in.
  The option is validated as the plugin is created and a misstated one
  throws: a gate that read a mistyped level as a warning would pass what it
  was set up to stop.
- **The extractor's output is read at the boundary.** It is the app's parser:
  a parameter list whose entry has no string `name`, or a `when` other than a
  list of string `param` and `branch` pairs, costs that key its payload as a
  throw would (`extractor-threw`). A `kind` the table lacks, a prototype name
  included, reads as `unknown`. A key, a name or a namespace is written with
  its line terminators escaped.
- **The catalogues are checked as the core reads them, and only warned of by default.**
  `derive` reports two loaders of a locale that deliver different values for
  one key (`key-conflict`, from its own copy of the core's merge), a key
  spelled dotted and nested where the core joins keys (`key-collision`,
  under `'full'` and `'preserveArrays'`, the seeds merged under the batch),
  an empty message (`message-empty`, but for an empty text inside a document)
  and, with an extractor, a message of another locale whose parameters differ
  from the reference's by name, or by a kind the reference's takes and its own
  does not, where both narrow (`param-mismatch`; one it cannot read is that locale's
  `extractor-threw`; a message empty in either locale and what a document holds
  are not compared). `collect` reads back the `.json` files among what the
  loaders evaluated and reports a key one states twice (`key-duplicate`),
  which `JSON.parse` drops without a trace. None of them changes the
  artifact.
- **Plural branches are checked through the parser's selector extractor,
  never by a parser this package knows.** `extractSelectors` names the
  factory (base's optional `Parser.ExtractSelectors`), loaded as
  `extractParams` is; without the option nothing is checked and nothing said,
  and an export that is not there is one `extractor-unreadable`. `derive`
  types its output structurally and reads it at the boundary, as the
  parameter extractor's: no type is imported from the core, whose 3.0 line
  the peer range still takes. Each locale's own message is held against
  `Intl.PluralRules(locale, { type }).resolvedOptions().pluralCategories`,
  for a `plural` and an `ordinal` the extractor's `kinds` names (all, when it
  states none), by the contract's rule: a category is covered by a branch of
  its name, `other` also by a `fallback` that is no category of the locale,
  and an exact-number branch covers none. A `select` is never checked. A
  locale `Intl` has no rules for is `locale-unchecked`, told by a
  `supportedLocalesOf` that is empty, since the constructor falls back to
  the default locale's rules.
- **Documents are added, never subtracted.** `documents` names detectors
  (`Extension.Documents`, base 3.5) loaded as `extractParams` is. `derive`
  walks the RAW values of each locale, the seeds merged under the batch, and
  asks each detector at every object or list by its dotted key; the first
  answer that is a list of strings makes it a document, not looked into
  further. Any other answer but `null`, and a throw, is no document, reported
  once per detector and locale with how many values it took
  (`extractor-threw`). Only under `preprocess: 'full'`, whose joins the leaf
  paths assume (`documents-skipped` otherwise, once a detector was read).
  The schema is untouched: a document goes
  into a second interface, `TranslationDocuments`, with the merged payload of
  its leaves, registered as `documents` between `schema` and `tree`, and only
  when one was found, so every other artifact keeps its bytes and `tree` and
  its hash never change. A document whose key is a schema key is not
  registered (two payloads on one key break the extensions' component
  types), and is a `format-mismatch`, as is a key that is a document in one
  locale and anything else in another; nor is one under a namespace skipped
  in the reference, whose keys the schema leaves open. A document is
  compared as one key, never by its leaves, and not at all under a namespace
  skipped in either locale. A missing one counts as rendered as the
  extension looks it up along the fallback chain: the first locale holding a
  string under its key or a document there ends the search, and renders it
  only when that is a document of the same detector; of a locale whose
  catalogue could not be applied, only the seeds count. A generation that
  registers none builds nothing for them.
- **Keys-only mode emits `any`, not `never`.** `never` is how the core spells a
  message that takes NO payload, so it rejects every legal call that passes one.
- **`ParamSpec.values` never closes a union.** The contract calls it a hint;
  both official parsers fall back to a default branch. `when` is read as a doc
  comment and never discriminated — an open fallback makes a discriminated
  payload provably equivalent to the flat one, and a closed one rejects a
  selector computed at runtime.

## Tests

- Three specs, three jobs: `index.spec.ts` drives the pure halves in process,
  `plugin.spec.ts` drives real builds, a real dev server and the shipped
  command line, `typing.spec.ts`
  compiles what `emit` wrote, block included, against a 3.0 core through the
  cast (`sveltekit-i18n-3.0`, an aliased `sveltekit-i18n@3.0.0` with its own
  base, which ignores the registration, so only the cast types those cases)
  and against the 3.1 cores through the registration, and compiles a
  consumer of the shipped `dist/` declarations (`dist.ts`), read through the
  package's own `exports`.
- A fourth, `bench.spec.ts`, pins how the benchmark reads a row against its
  base (`bench/compare.ts`).
- **`typing.spec.ts` runs `tsc` at `skipLibCheck: false`.** Two regression
  classes — an artifact that is a `type` alias, and a key a user redeclares
  differently — are invisible at the `skipLibCheck: true` every SvelteKit app
  inherits, and would break only for a stricter consumer.
- **Every case in `plugin.spec.ts` spawns its own process.** Kit's plugins keep
  module-level state, and the plugin's work happens inside a nested pipeline of
  exactly those plugins — two builds in one process would not be independent.
  A build runs as `vite build` runs it, through `createBuilder(…, null)` and
  `buildApp()`: SvelteKit 3 builds its environments from `buildApp`, which
  `build()` never calls.
- **`plugin.spec.ts` runs on both Kit majors.** The lockfile installs
  SvelteKit 2; the `Kit-3` job of `tests.yml` installs SvelteKit 3 over it,
  with TypeScript 6, which SvelteKit 3 asks for once one is installed, after
  the build, and runs that spec alone. Locally: `npm run build`, then
  `npm install --no-save @sveltejs/kit@^3.0.0 @sveltejs/adapter-node@^6.0.0 typescript@^6.0.0`
  and `npx vitest run tests/specs/plugin.spec.ts`; `npm ci` puts SvelteKit 2
  back. The case over `tests/fixtures/classic/` reads the installed SvelteKit's
  major and runs on SvelteKit 2 only.
- **`tests.yml` runs the family's matrix**, base's reusable `matrix.yml`,
  with this package's commands: the suite on Linux on Node 22, 24 and 26, and
  a smoke test on macOS and on Windows on Node 24 (the build and two cases of
  `plugin.spec.ts`), on a push to `master`, from `platforms.yml`, so a macOS
  job GitHub finds no runner for leaves the `Tests` badge alone, and on a
  release, never on a pull request. Its `TypeScript` legs install
  TypeScript 5.9 and the current 7 over the lockfile's 6: on 5.9 the whole suite
  runs; 7 ships no compiler API, which tsup's declarations and ESLint use, so
  its leg builds on the lockfile's TypeScript first, for the declarations
  `typing.spec.ts` compiles, and runs that spec alone, which calls the `tsc`
  binary, on Linux. SvelteKit 3 accepts 7
  only from 7.1, so the `Kit-3` job, which `tests.yml` keeps beside the
  matrix, stays on 6.
- The suite runs against base 3.7, and the fixture app against the base its
  `sveltekit-i18n` pins. The 3.0 path — no `resolveLoaders` in the core's
  `/utils` — is covered in process, by calling `derive` without it; the
  aliased 3.0 core serves `typing.spec.ts`'s cast cases only.
- Vitest sets `fileParallelism: false` and a two-minute timeout: a spec starts
  real Vite pipelines.
- Fixture apps and the typing subjects are excluded from `tsconfig.json` and
  from ESLint. Both are deliberate — one is an app with a config of its own, the
  other is TypeScript that is SUPPOSED to fail to compile.

## Benchmark

`npm run bench` measures this tree, and `npm run bench -- --compare <dir>`
measures it against the package checked out at `<dir>`, as `bench.yml` does
on every pull request that touches what it measures, against its base. It
reads rows as base's benchmark does (base's §4): a project of the branch
that fails fails the job; a count that grew, a time slower by more than
10% with its whole 99.9% interval above zero, a row of the base the branch
lacks or a project of the base that failed fails it unless the pull request
carries the `bench-accepted` label (`bench-label.yml` re-runs the job when the
label changes); and a size that
grew, any other time slower by 5% or more and heap that grew, both beyond noise, are
flagged for review. `bench/compare.ts` reads the rows, a copy of base's, byte
for byte. `publish.yml` writes `BENCH.md` into the
release commit.

- **Each side runs its own source on one install.** `run.ts` bundles each
  tree's `src` with esbuild into `bench/out/lib/<side>`, dependencies left
  external, so `emit`, which the package does not export, is measured too, and
  a difference between the sides is the source's.
- **Counts:** the calls a generation makes, a document detector's and a
  selector extractor's included,
  the config loads of a build's generation, and what the artifact costs the
  checker of an app calling `t` with it registered, read off the installed
  `sveltekit-i18n`. The artifact is checked as a source file, so its own
  declarations count, the tree's levels included, which the core never
  reads. The probe proves the schema narrows by a missing payload, never by a
  key the schema lacks: the core rejects such a key at a cost that grows
  faster than the schema.
- **Times:** `derive` and `emit` in process, against a stand-in of the core
  (base's `toDotNotation` behind `addTranslations`), since the core's rune
  modules need a compiler, `derive` also with a stand-in detector over
  namespaces one in four of whose messages is a document, and with a
  stand-in selector extractor that reports a plural per number; a build's
  generation, the plugin's own `buildStart`, each in a process of its own, on
  an empty pre-bundle cache and on the one an earlier generation left; a dev
  regeneration after a catalogue change, on a server in middleware mode, which waits for a key each
  change adds and assumes of the artifact only that it names the dotted key. A flat catalogue is a `config.translations`
  seed, the other shapes a loader per namespace and locale.
- **The app's runs stay at 1,000 keys.** A generation applies the catalogue
  through the installed core, whose cost grows with the keys it holds.
- **A project that waits fails by a deadline** (`within`), and the jobs carry
  a `timeout-minutes`, so a change that never lets one finish fails the run
  instead of holding a pull request or a release.
