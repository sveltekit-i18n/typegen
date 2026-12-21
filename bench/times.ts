import type { Collection } from '../src/types.js';

import { record, time } from './collect.ts';
import { of, SHAPES, SIZES, withDocuments } from './data.ts';
import { collection, config, detector, emit, extract, probe, selectors } from './subject.ts';

// Each size warms the code for the next, and the largest is timed once: a
// generation derives and emits once per build and once per change.
const rounds = (keys: number) => ({ rounds: Math.max(1, Math.round(30_000 / keys)), warmups: keys < 10_000 ? 3 : 0 });

for (const shape of SHAPES) {
  for (const keys of SIZES) {
    const input = config(keys, shape);
    let derived: Collection | undefined;

    record(`derive, ${of(keys, shape)}`, 'time', 'ms', await time(async () => { derived = await collection({ config: input, probe: probe(), extract }); }, rounds(keys)));

    if (derived?.entries.length !== keys || derived.diagnostics.length) throw new Error(`The collection of ${of(keys, shape)} is not what it should be.`);

    const { entries, referenceLocale } = derived;

    record(`emit, ${of(keys, shape)}`, 'time', 'ms', await time(() => emit(entries, referenceLocale), rounds(keys)));
  }
}

// A detector asks at every object or list of each locale, and a document's
// payload merges its leaves'. A tree that reads no `documents` has no such
// rows.
let asked = false;

await collection({
  config: config(SIZES[0], 'namespaces', withDocuments(SIZES[0])),
  probe: probe(),
  extract,
  documents: [{ ...detector, detect: (...args) => { asked = true; return detector.detect(...args); } }],
});

for (const keys of asked ? SIZES : []) {
  const input = config(keys, 'namespaces', withDocuments(keys));
  let derived: Collection | undefined;

  record(`derive, ${of(keys, 'namespaces')}, one in four a document`, 'time', 'ms', await time(async () => { derived = await collection({ config: input, probe: probe(), extract, documents: [detector] }); }, rounds(keys)));

  if (derived?.documents?.length !== keys / 4 || derived.diagnostics.length) throw new Error(`The collection of ${of(keys, 'namespaces')}, one in four a document, is not what it should be.`);
}

// A selector extractor reads every message of each locale, and each plural it
// reports is held against the locale's categories. A tree that reads no
// `extractSelectors` has no such rows.
let selected = false;

await collection({
  config: config(SIZES[0], 'namespaces'),
  probe: probe(),
  extract,
  extractSelectors: (...args) => { selected = true; return selectors(...args); },
});

for (const keys of selected ? SIZES : []) {
  const input = config(keys, 'namespaces');
  let derived: Collection | undefined;

  record(`derive, ${of(keys, 'namespaces')}, with a selector extractor`, 'time', 'ms', await time(async () => { derived = await collection({ config: input, probe: probe(), extract, extractSelectors: selectors }); }, rounds(keys)));

  if (derived?.entries.length !== keys || derived.diagnostics.length) throw new Error(`The collection of ${of(keys, 'namespaces')}, with a selector extractor, is not what it should be.`);
}
