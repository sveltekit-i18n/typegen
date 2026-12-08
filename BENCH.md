# Benchmark

What `npm run bench` measured on `@sveltekit-i18n/typegen` 3.1.2, written by the release that published it. A pull request compares its branch with its base in a comment; this file keeps the figures of each release beside its code.

Node v24.22.3, linux x64; times and heap readings are medians of 11 processes, a time each the median of its rounds, or of one call where an app generates once; a spread leaves out the lowest and the highest quarter of them, rounded down.

## Counts

Calls, config loads, and the checker's types and instantiations: the same on every machine. A pull request that grows one fails its benchmark job unless it carries the `bench-accepted` label.

| Row | Value |
| --- | ---: |
| loader calls, a generation (10,000 keys in namespaces, 2 locales) | 1,000  |
| extractor calls, a generation (10,000 keys in namespaces) | 10,000  |
| addTranslations calls, a generation (10,000 keys in namespaces, 2 locales) | 2  |
| checker types, the artifact of 10,000 flat keys and five t calls | 38,388  |
| checker instantiations, the artifact of 10,000 flat keys and five t calls | 1,560  |
| checker types, the artifact of 10,000 keys in namespaces and five t calls | 39,388  |
| checker instantiations, the artifact of 10,000 keys in namespaces and five t calls | 1,560  |
| checker types, the artifact of 10,000 keys in one namespace and five t calls | 38,390  |
| checker instantiations, the artifact of 10,000 keys in one namespace and five t calls | 1,560  |
| checker types, the artifact of 10,000 nested keys and five t calls | 40,610  |
| checker instantiations, the artifact of 10,000 nested keys and five t calls | 1,560  |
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
| derive, 1,000 flat keys | 5.38 ms | 5.15 ms to 5.8 ms |
| emit, 1,000 flat keys | 4.79 ms | 4.62 ms to 4.99 ms |
| derive, 10,000 flat keys | 51.3 ms | 47.1 ms to 55.3 ms |
| emit, 10,000 flat keys | 58 ms | 56.5 ms to 61.9 ms |
| derive, 100,000 flat keys | 774 ms | 750 ms to 819 ms |
| emit, 100,000 flat keys | 635 ms | 627 ms to 639 ms |
| derive, 1,000 keys in namespaces | 3.5 ms | 3.5 ms to 3.54 ms |
| emit, 1,000 keys in namespaces | 4.83 ms | 4.82 ms to 4.86 ms |
| derive, 10,000 keys in namespaces | 46.5 ms | 46.1 ms to 47.5 ms |
| emit, 10,000 keys in namespaces | 63.9 ms | 62 ms to 64.5 ms |
| derive, 100,000 keys in namespaces | 723 ms | 706 ms to 740 ms |
| emit, 100,000 keys in namespaces | 648 ms | 645 ms to 649 ms |
| derive, 1,000 keys in one namespace | 3.36 ms | 3.32 ms to 3.39 ms |
| emit, 1,000 keys in one namespace | 4.67 ms | 4.62 ms to 4.78 ms |
| derive, 10,000 keys in one namespace | 45.6 ms | 45.3 ms to 46.4 ms |
| emit, 10,000 keys in one namespace | 60.4 ms | 58.2 ms to 63.5 ms |
| derive, 100,000 keys in one namespace | 707 ms | 679 ms to 737 ms |
| emit, 100,000 keys in one namespace | 683 ms | 672 ms to 727 ms |
| derive, 1,000 nested keys | 3.21 ms | 3.2 ms to 3.32 ms |
| emit, 1,000 nested keys | 4.76 ms | 4.74 ms to 4.81 ms |
| derive, 10,000 nested keys | 42.9 ms | 41.8 ms to 43.8 ms |
| emit, 10,000 nested keys | 55.6 ms | 55.2 ms to 61.5 ms |
| derive, 100,000 nested keys | 608 ms | 582 ms to 628 ms |
| emit, 100,000 nested keys | 640 ms | 632 ms to 646 ms |
| a build's first generation, on an empty cache, 1,000 keys in namespaces | 836 ms | 815 ms to 843 ms |
| a build's generation, 1,000 keys in namespaces | 627 ms | 615 ms to 633 ms |
| a dev regeneration after a catalogue change, 1,000 keys in namespaces | 356 ms | 349 ms to 361 ms |

## Heap

Bytes of heap retained per dev regeneration, read in a process of their own: they move from process to process and differ from one Node version to another, and a reading near zero, on either side of it, means nothing retained.

| Row | Median | Spread |
| --- | ---: | --- |
| heap retained per dev regeneration, 1,000 keys in namespaces | 1,146,689 B | 1,115,844 B to 1,154,790 B |
