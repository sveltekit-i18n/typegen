# Benchmark

What `npm run bench` measured on `@sveltekit-i18n/typegen` 3.2.0, written by the release that published it. A pull request compares its branch with its base in a comment; this file keeps the figures of each release beside its code.

Node v24.22.3, linux x64; times and heap readings are medians of 11 processes, a time each the median of its rounds, or of one call where an app generates once; a spread leaves out the lowest and the highest quarter of them, rounded down.

## Counts

Calls, config loads, and the checker's types and instantiations: the same on every machine. A pull request that grows one fails its benchmark job unless it carries the `bench-accepted` label.

| Row | Value |
| --- | ---: |
| loader calls, a generation (10,000 keys in namespaces, 2 locales) | 1,000  |
| extractor calls, a generation (10,000 keys in namespaces) | 10,000  |
| addTranslations calls, a generation (10,000 keys in namespaces, 2 locales) | 2  |
| detector calls, a generation (10,000 keys in namespaces, one in four a document, 2 locales) | 6,000  |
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
| derive, 1,000 flat keys | 4.97 ms | 4.79 ms to 5.47 ms |
| emit, 1,000 flat keys | 5.3 ms | 5.2 ms to 5.46 ms |
| derive, 10,000 flat keys | 43.2 ms | 42.5 ms to 48.7 ms |
| emit, 10,000 flat keys | 58.7 ms | 58.2 ms to 59.8 ms |
| derive, 100,000 flat keys | 631 ms | 625 ms to 636 ms |
| emit, 100,000 flat keys | 642 ms | 637 ms to 646 ms |
| derive, 1,000 keys in namespaces | 3.6 ms | 3.59 ms to 3.61 ms |
| emit, 1,000 keys in namespaces | 5.56 ms | 5.53 ms to 5.58 ms |
| derive, 10,000 keys in namespaces | 43.2 ms | 42.7 ms to 44.3 ms |
| emit, 10,000 keys in namespaces | 64.2 ms | 63.3 ms to 65 ms |
| derive, 100,000 keys in namespaces | 604 ms | 573 ms to 622 ms |
| emit, 100,000 keys in namespaces | 672 ms | 666 ms to 718 ms |
| derive, 1,000 keys in one namespace | 3.49 ms | 3.45 ms to 3.71 ms |
| emit, 1,000 keys in one namespace | 5.35 ms | 5.33 ms to 5.43 ms |
| derive, 10,000 keys in one namespace | 42.6 ms | 42.4 ms to 43.7 ms |
| emit, 10,000 keys in one namespace | 62.3 ms | 60.4 ms to 63.2 ms |
| derive, 100,000 keys in one namespace | 577 ms | 554 ms to 598 ms |
| emit, 100,000 keys in one namespace | 701 ms | 691 ms to 751 ms |
| derive, 1,000 nested keys | 3.5 ms | 3.44 ms to 3.66 ms |
| emit, 1,000 nested keys | 5.51 ms | 5.48 ms to 5.56 ms |
| derive, 10,000 nested keys | 40 ms | 38.9 ms to 40.5 ms |
| emit, 10,000 nested keys | 60.1 ms | 59.3 ms to 61.1 ms |
| derive, 100,000 nested keys | 495 ms | 492 ms to 513 ms |
| emit, 100,000 nested keys | 671 ms | 651 ms to 740 ms |
| derive, 1,000 keys in namespaces, one in four a document | 6.02 ms | 5.93 ms to 6.11 ms |
| derive, 10,000 keys in namespaces, one in four a document | 76 ms | 75 ms to 78 ms |
| derive, 100,000 keys in namespaces, one in four a document | 1,060 ms | 1,020 ms to 1,080 ms |
| a build's first generation, on an empty cache, 1,000 keys in namespaces | 795 ms | 781 ms to 798 ms |
| a build's generation, 1,000 keys in namespaces | 603 ms | 597 ms to 608 ms |
| a dev regeneration after a catalogue change, 1,000 keys in namespaces | 344 ms | 339 ms to 347 ms |

## Heap

Bytes of heap retained per dev regeneration, read in a process of their own: they move from process to process and differ from one Node version to another, and a reading near zero, on either side of it, means nothing retained.

| Row | Median | Spread |
| --- | ---: | --- |
| heap retained per dev regeneration, 1,000 keys in namespaces | 1,173,854 B | 1,169,649 B to 1,206,209 B |
