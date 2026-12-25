# Benchmark

What `npm run bench` measured on `@sveltekit-i18n/typegen` 3.3.0, written by the release that published it. A pull request compares its branch with its base in a comment; this file keeps the figures of each release beside its code.

Node v24.24.0, linux x64; times and heap readings are medians of 11 processes, a time each the median of its rounds, or of one call where an app generates once; a spread leaves out the lowest and the highest quarter of them, rounded down.

## Counts

Calls, config loads, and the checker's types and instantiations: the same on every machine. A pull request that grows one fails its benchmark job unless it carries the `bench-accepted` label.

| Row | Value |
| --- | ---: |
| loader calls, a generation (10,000 keys in namespaces, 2 locales) | 1,000  |
| extractor calls, a generation (10,000 keys in namespaces) | 20,000  |
| addTranslations calls, a generation (10,000 keys in namespaces, 2 locales) | 2  |
| detector calls, a generation (10,000 keys in namespaces, one in four a document, 2 locales) | 6,000  |
| selector extractor calls, a generation (10,000 keys in namespaces, 2 locales) | 20,000  |
| checker types, the artifact of 10,000 flat keys and five t calls | 38,387  |
| checker instantiations, the artifact of 10,000 flat keys and five t calls | 1,519  |
| checker types, the artifact of 10,000 keys in namespaces and five t calls | 39,387  |
| checker instantiations, the artifact of 10,000 keys in namespaces and five t calls | 1,519  |
| checker types, the artifact of 10,000 keys in one namespace and five t calls | 38,389  |
| checker instantiations, the artifact of 10,000 keys in one namespace and five t calls | 1,519  |
| checker types, the artifact of 10,000 nested keys and five t calls | 40,609  |
| checker instantiations, the artifact of 10,000 nested keys and five t calls | 1,519  |
| config loads, a build's generation (1,000 keys in namespaces) | 1  |

## Sizes

Bytes of the artifact: the same on every machine.

| Row | Value |
| --- | ---: |
| the artifact, 1,000 flat keys | 119,583 B |
| the artifact, 10,000 flat keys | 1,242,333 B |
| the artifact, 100,000 flat keys | 12,919,833 B |
| the artifact, 1,000 keys in namespaces | 137,105 B |
| the artifact, 10,000 keys in namespaces | 1,448,407 B |
| the artifact, 100,000 keys in namespaces | 15,294,909 B |
| the artifact, 1,000 keys in one namespace | 131,643 B |
| the artifact, 10,000 keys in one namespace | 1,362,393 B |
| the artifact, 100,000 keys in one namespace | 14,119,893 B |
| the artifact, 1,000 nested keys | 142,799 B |
| the artifact, 10,000 nested keys | 1,526,773 B |
| the artifact, 100,000 nested keys | 16,286,497 B |

## Times

Milliseconds, of one machine at one time: compare them only with figures measured beside them.

| Row | Median | Spread |
| --- | ---: | --- |
| derive, 1,000 flat keys | 4.43 ms | 4.26 ms to 5.11 ms |
| emit, 1,000 flat keys | 3.61 ms | 3.46 ms to 3.73 ms |
| derive, 10,000 flat keys | 43.9 ms | 43.5 ms to 45 ms |
| emit, 10,000 flat keys | 46.5 ms | 45.8 ms to 48 ms |
| derive, 100,000 flat keys | 682 ms | 678 ms to 698 ms |
| emit, 100,000 flat keys | 512 ms | 503 ms to 515 ms |
| derive, 1,000 keys in namespaces | 4.39 ms | 4.35 ms to 4.55 ms |
| emit, 1,000 keys in namespaces | 3.82 ms | 3.8 ms to 3.85 ms |
| derive, 10,000 keys in namespaces | 52.3 ms | 50.7 ms to 53.4 ms |
| emit, 10,000 keys in namespaces | 48.4 ms | 46.5 ms to 51.2 ms |
| derive, 100,000 keys in namespaces | 752 ms | 738 ms to 756 ms |
| emit, 100,000 keys in namespaces | 514 ms | 513 ms to 518 ms |
| derive, 1,000 keys in one namespace | 4.52 ms | 4.31 ms to 4.58 ms |
| emit, 1,000 keys in one namespace | 3.64 ms | 3.62 ms to 3.68 ms |
| derive, 10,000 keys in one namespace | 53.6 ms | 51.9 ms to 54.9 ms |
| emit, 10,000 keys in one namespace | 46.6 ms | 45.9 ms to 49.2 ms |
| derive, 100,000 keys in one namespace | 746 ms | 733 ms to 769 ms |
| emit, 100,000 keys in one namespace | 538 ms | 528 ms to 580 ms |
| derive, 1,000 nested keys | 4.18 ms | 3.99 ms to 4.34 ms |
| emit, 1,000 nested keys | 3.74 ms | 3.73 ms to 3.77 ms |
| derive, 10,000 nested keys | 48.2 ms | 47.1 ms to 48.8 ms |
| emit, 10,000 nested keys | 48.1 ms | 46.2 ms to 48.5 ms |
| derive, 100,000 nested keys | 623 ms | 612 ms to 639 ms |
| emit, 100,000 nested keys | 583 ms | 497 ms to 589 ms |
| derive, 1,000 keys in namespaces, one in four a document | 6.36 ms | 6.14 ms to 6.5 ms |
| derive, 10,000 keys in namespaces, one in four a document | 85.8 ms | 84 ms to 88.2 ms |
| derive, 100,000 keys in namespaces, one in four a document | 1,240 ms | 1,210 ms to 1,270 ms |
| derive, 1,000 keys in namespaces, with a selector extractor | 5.48 ms | 5.21 ms to 5.75 ms |
| derive, 10,000 keys in namespaces, with a selector extractor | 55.7 ms | 55.3 ms to 57 ms |
| derive, 100,000 keys in namespaces, with a selector extractor | 792 ms | 745 ms to 802 ms |
| a build's first generation, on an empty cache, 1,000 keys in namespaces | 716 ms | 713 ms to 723 ms |
| a build's generation, 1,000 keys in namespaces | 556 ms | 549 ms to 565 ms |
| a dev regeneration after a catalogue change, 1,000 keys in namespaces | 324 ms | 320 ms to 330 ms |

## Heap

Bytes of heap retained per dev regeneration, read in a process of their own: they move from process to process and differ from one Node version to another, and a reading near zero, on either side of it, means nothing retained.

| Row | Median | Spread |
| --- | ---: | --- |
| heap retained per dev regeneration, 1,000 keys in namespaces | 1,769,085 B | 1,628,115 B to 1,899,086 B |
