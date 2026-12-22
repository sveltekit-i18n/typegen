// Runs the benchmark: `npm run bench` measures this tree, and
// `npm run bench -- --compare <dir>` measures it against the package checked
// out at `<dir>` (master, in CI), printing a table of both. Node runs this file
// as it is, so it imports nothing it would have to compile: Node's modules,
// esbuild, which builds the subjects, and `compare.ts`, which Node runs as it
// is too.
//
//   --compare <dir>   the package root to measure against
//   --samples <n>     processes per side for the time rows (default 11)
//   --report <file>   also writes the table, as Markdown, to <file>
//   --write           writes BENCH.md from this tree's rows
//
// It exits with 1 when a project of this tree failed, and with 2 when only the
// comparison failed: a count grew, a time is surely slower by more than 10%, a
// row of the base is missing from this tree, or a project of the base failed.
// The `bench-accepted` label lets the second pass in CI.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { arch, platform } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { buildSync } from 'esbuild';

import { change, CONFIDENCE, FAILING, FAILING_CONFIDENCE, flagOf, formatInterval, intervalOf, median, NOTICEABLE, spreadOf, THRESHOLD, type Kind } from './compare.ts';

type Row = { id: string; kind: Kind; unit: string; value: number };
type Subject = 'master' | 'head';
type Project = 'counts' | 'times' | 'cold' | 'generate' | 'dev';
type Measured = { kind: Kind; unit: string; values: number[] };

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'bench/out');
const KINDS: Kind[] = ['count', 'size', 'time', 'heap'];

/** Whether a row of `kind` is read from samples of its own processes. */
const sampled = (kind: Kind) => kind === 'time' || kind === 'heap';

const { values: args } = parseArgs({
  options: {
    compare: { type: 'string' },
    samples: { type: 'string', default: '11' },
    report: { type: 'string' },
    write: { type: 'boolean', default: false },
  },
});

const samples = Number(args.samples);
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { name: string; version: string };
const name = pkg.name.split('/').pop() ?? pkg.name;
const roots: Partial<Record<Subject, string>> = { head: ROOT, ...(args.compare ? { master: resolve(args.compare) } : {}) };
const subjects = Object.keys(roots) as Subject[];
const failed: Record<Subject, Set<Project>> = { master: new Set(), head: new Set() };
// A project a signal ended, its timeout's or a crash's, is not run again, so
// a hang costs one timeout; each is kept with the sample it ended in.
const hung: Record<Subject, Map<Project, number>> = { master: new Map(), head: new Map() };
const where = (project: Project, sample: number) => (project === 'counts' ? '' : ` in sample ${sample + 1} of ${samples}, and no later sample runs it`);

/**
 * Builds a subject's source as `tsup.config.js` bundles it, beside this tree's
 * install, so both subjects run on the same dependencies: `emit` too, which
 * the package does not export. Returns where it landed, or nothing when the
 * subject cannot be built, and then every project of it fails.
 */
const build = (subject: Subject): string | undefined => {
  const lib = join(OUT, 'lib', subject);

  rmSync(lib, { recursive: true, force: true });

  try {
    buildSync({
      entryPoints: ['index', 'emit', 'derive'].map((entry) => join(roots[subject]!, 'src', `${entry}.ts`)),
      outdir: lib,
      bundle: true,
      format: 'esm',
      platform: 'node',
      target: 'es2022',
      packages: 'external',
      splitting: true,
      minify: true,
      logLevel: 'error',
    });

    return lib;
  } catch {
    return undefined;
  }
};

const libs = Object.fromEntries(subjects.map((subject) => [subject, build(subject)])) as Partial<Record<Subject, string>>;

// The dev project reads the heap a regeneration retains, after a collection.
const FLAGS: Partial<Record<Project, string[]>> = { dev: ['--expose-gc'] };

/** Runs one project against one subject in a process of its own and reads back its rows. */
const run = (subject: Subject, project: Project, sample: number): Row[] => {
  const out = join(OUT, subject, `${project}-${sample}.json`);
  const lib = libs[subject];

  rmSync(out, { force: true });

  const { status, signal, error } = lib && !hung[subject].has(project)
    ? spawnSync(process.execPath, [...FLAGS[project] ?? [], join(ROOT, 'bench', `${project}.ts`)], {
      cwd: ROOT,
      stdio: ['ignore', 'inherit', 'inherit'],
      // A project takes seconds; one that never exits fails, and with each
      // project of both sides timing out once, the report still posts within
      // the job's time.
      timeout: 180_000,
      // Vite states the `NODE_ENV` its command implies, a build's or a dev
      // server's, unless one is set.
      env: { ...process.env, NODE_ENV: undefined, BENCH_LIB: lib, BENCH_OUT: out },
    })
    : { status: 1, signal: null, error: undefined };

  if (status !== 0) failed[subject].add(project);
  if (signal) {
    hung[subject].set(project, sample);
    console.error(`The ${project} project of ${subject} ended by ${signal}${error ? ` (${error.message})` : ''}${where(project, sample)}.`);
  }

  return status === 0 && existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) as Row[] : [];
};

const measured: Record<Subject, Map<string, Measured>> = { master: new Map(), head: new Map() };

const add = (subject: Subject, rows: Row[]) => rows.forEach(({ id, kind, unit, value }) => {
  const entry = measured[subject].get(id) ?? { kind, unit, values: [] };

  entry.values.push(value);
  measured[subject].set(id, entry);
});

// Counts and sizes are the same on every run, so one run of each side does.
for (const subject of subjects) add(subject, run(subject, 'counts', 0));

// Times and heap readings alternate between the sides, each sample in a fresh
// process, so a drift of the machine lands on both.
for (let sample = 0; sample < samples; sample++) {
  const order = sample % 2 ? [...subjects].reverse() : subjects;

  for (const subject of order) {
    for (const project of ['times', 'cold', 'generate', 'dev'] as const) add(subject, run(subject, project, sample));
  }
}

const format = (value: number, unit: string) => {
  if (unit === 'ms' || unit === 'µs') return `${value.toLocaleString('en-US', { maximumSignificantDigits: 3 })} ${unit}`;

  return `${Math.round(value).toLocaleString('en-US')} ${unit}`;
};

const spread = ({ values, unit }: Measured) => (values.length > 1 ? spreadOf(values).map((bound) => format(bound, unit)).join(' to ') : '');

type Line = { id: string; kind: Kind; master?: Measured; head?: Measured; flag: string; delta: string; interval: string };

const compare = (id: string): Line => {
  const master = measured.master.get(id);
  const head = measured.head.get(id);
  const kind = (head ?? master)!.kind;

  if (!head) return { id, kind, master, flag: 'missing', delta: '', interval: '' };

  if (!master) return { id, kind, head, flag: args.compare ? 'new' : '', delta: '', interval: '' };

  const [from, to] = [median(master.values), median(head.values)];
  const share = change(from, to);
  // A heap reading can sit at zero, where a share means nothing.
  const delta = from === to ? '0' : `${to > from ? '+' : ''}${format(to - from, head.unit)}${Number.isFinite(share) && kind !== 'heap' ? ` (${to > from ? '+' : ''}${(100 * share).toFixed(1)}%)` : ''}`;

  const interval = sampled(kind) ? intervalOf(kind, master.values, head.values) : undefined;

  return { id, kind, master, head, delta, interval: interval ? formatInterval(kind, head.unit, interval) : '', flag: flagOf(kind, master.values, head.values) };
};

const ids = [...new Set([...measured.head.keys(), ...measured.master.keys()])];
const lines = KINDS.flatMap((kind) => ids.map(compare).filter((line) => line.kind === kind));

const grew = lines.filter(({ flag }) => flag === 'grew, fails');
const slowed = lines.filter(({ flag }) => flag === 'slower, fails');
const missing = lines.filter(({ flag }) => flag === 'missing');
const review = lines.filter(({ flag }) => flag.endsWith('review'));

const cell = (text: string) => text.replaceAll('|', '\\|');
const value = (entry?: Measured) => (entry ? format(median(entry.values), entry.unit) : 'n/a');

const table = args.compare
  ? [
    `| Row | Kind | Master | Head | Delta | ${CONFIDENCE}% interval | Flag |`,
    '| --- | --- | ---: | ---: | ---: | --- | --- |',
    ...lines.map((line) => `| ${cell(line.id)} | ${line.kind} | ${value(line.master)} | ${value(line.head)} | ${line.delta} | ${line.interval} | ${line.flag} |`),
  ]
  : [
    '| Row | Kind | Value | Spread |',
    '| --- | --- | ---: | --- |',
    ...lines.map((line) => `| ${cell(line.id)} | ${line.kind} | ${value(line.head)} | ${line.head ? spread(line.head) : ''} |`),
  ];

const compared = failed.master.size + missing.length + slowed.length + grew.length;

const verdict = [
  ...[...failed.head].map((project) => `- **Failed:** the ${project} project of this branch. The job fails.`),
  ...[...failed.master].map((project) => `- **Failed on the base:** the ${project} project; its rows hold only the samples it completed, and a row it did not measure reads n/a.`),
  ...subjects.flatMap((subject) => [...hung[subject]].map(([project, sample]) => `- **Ended by a signal${subject === 'master' ? ' on the base' : ''}:** the ${project} project${where(project, sample)}.`)),
  ...missing.map(({ id }) => `- **Missing on head:** ${id}.`),
  grew.length ? `- **${grew.length} count${grew.length === 1 ? '' : 's'} grew.**` : '',
  slowed.length ? `- **${slowed.length} time${slowed.length === 1 ? '' : 's'} slower by more than ${100 * FAILING}%**, the whole interval above zero at ${FAILING_CONFIDENCE}% confidence too.` : '',
  compared && !failed.head.size ? '- The job fails on the comparison unless the PR carries the `bench-accepted` label.' : '',
  review.length ? `- ${review.length} row${review.length === 1 ? '' : 's'} to review: a size that grew, any other time slower by ${100 * THRESHOLD}% or more, its whole interval above zero, or a heap reading whose whole interval lies above zero. None of them fails the job.` : '',
].filter(Boolean);

// How to read the column beside a figure: the interval of a change, or the
// spread of this tree's samples.
const noise = `. An interval holds the change at ${CONFIDENCE}% confidence, read off the differences between every sample of one side and every sample of the other; a row whose interval holds zero, or a time whose median moved by less than ${100 * NOTICEABLE}%, is \`within noise\`.`;
const spreads = '; a spread leaves out the lowest and the highest quarter of them, rounded down.';

const environment = `Node ${process.version}, ${platform()} ${arch()}; times and heap readings are medians of ${samples} process${samples === 1 ? '' : 'es'}${args.compare ? ' per side' : ''}, a time each the median of its rounds, or of one call where an app generates once${args.compare ? noise : spreads}`;

const report = [
  `<!-- bench:${name} -->`,
  `## Benchmark: \`${pkg.name}\``,
  '',
  args.compare ? 'This branch against its base.' : 'This tree.',
  environment,
  '',
  ...(verdict.length ? [...verdict, ''] : args.compare ? [`No count or size grew, no time is slower by ${100 * THRESHOLD}% or more beyond noise, and no heap reading grew beyond noise.`, ''] : []),
  ...table,
  '',
].join('\n');

console.log(`\n${report}`);

if (args.report) writeFileSync(resolve(args.report), report);

if (args.write) {
  const section = (kind: Kind, title: string, blurb: string) => {
    const rows = lines.filter((line) => line.kind === kind && line.head);

    return [
      `## ${title}`,
      '',
      blurb,
      '',
      ...(sampled(kind) ? ['| Row | Median | Spread |', '| --- | ---: | --- |'] : ['| Row | Value |', '| --- | ---: |']),
      ...rows.map((line) => `| ${cell(line.id)} | ${value(line.head)} |${sampled(kind) ? ` ${spread(line.head!)} |` : ''}`),
      '',
    ];
  };

  writeFileSync(join(ROOT, 'BENCH.md'), [
    '# Benchmark',
    '',
    `What \`npm run bench\` measured on \`${pkg.name}\` ${pkg.version}, written by the release that published it. A pull request compares its branch with its base in a comment; this file keeps the figures of each release beside its code.`,
    '',
    environment,
    '',
    ...section('count', 'Counts', 'Calls, config loads, and the checker\'s types and instantiations: the same on every machine. A pull request that grows one fails its benchmark job unless it carries the `bench-accepted` label.'),
    ...section('size', 'Sizes', 'Bytes of the artifact: the same on every machine.'),
    ...section('time', 'Times', 'Milliseconds, of one machine at one time: compare them only with figures measured beside them.'),
    ...section('heap', 'Heap', 'Bytes of heap retained per dev regeneration, read in a process of their own: they move from process to process and differ from one Node version to another, and a reading near zero, on either side of it, means nothing retained.'),
  ].join('\n'));
}

if (failed.head.size) process.exitCode = 1;
else if (compared) process.exitCode = 2;
