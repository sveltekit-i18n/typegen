import { EventEmitter } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, sep } from 'node:path';

import type { Parser } from '@sveltekit-i18n/base';
import { matchLocale, resolveLoaders, toDotNotation } from '@sveltekit-i18n/base/utils';
import { build } from 'vite';
import type { Plugin } from 'vite';
import { describe, expect, it, vi } from 'vitest';

import { collect } from '../../src/collect.js';
import type { Collected } from '../../src/collect.js';

import { derive as deriveWith } from '../../src/derive.js';
import type { DeriveInput, ExtractSelectors } from '../../src/derive.js';
import { grade, ignoring, levelOf, misstated } from '../../src/diagnostics.js';
import { emit, placeholder } from '../../src/emit.js';
import { duplicateKeys, duplicatesIn } from '../../src/json.js';
import { typegen } from '../../src/plugin.js';
import type { Diagnostic, Entry } from '../../src/types.js';
import { writeIfChanged } from '../../src/write.js';

// The plugin's own bookkeeping is driven in process; the collection it starts
// is a real Vite pipeline, which `plugin.spec.ts` covers.
vi.mock('../../src/collect.js', () => ({
  collect: vi.fn(async () => ({ collection: { entries: [], referenceLocale: 'en', diagnostics: [] }, dependencies: [] })),
}));

vi.mock('../../src/write.js', async (original) => ({
  writeIfChanged: vi.fn((await original<typeof import('../../src/write.js')>()).writeIfChanged),
}));

const entry = (key: string, value: unknown, params: Entry['params'] = []): Entry => ({ key, value, params });

type Hook = (...args: unknown[]) => unknown;

// A plugin's hook as Vite calls it, whether it is a function or an object with
// a handler.
const hookOf = (plugin: Plugin, name: string): Hook | undefined => {
  const hook = plugin[name as keyof Plugin] as Hook | { handler: Hook } | undefined;

  return typeof hook === 'object' ? hook.handler : hook;
};

// The default normalization, standing in for the core's published helper.
const sanitizeLocales = (...locales: unknown[]): string[] => locales.map(String);

// The core the suite installs is 3.3, so its `resolveLoaders` reads the
// loaders and its `matchLocale` settles the reference, unless a spec takes the
// 3.0 path by leaving them out.
const derive = (input: DeriveInput) => deriveWith({ resolveLoaders: resolveLoaders as DeriveInput['resolveLoaders'], matchLocale, ...input });

const probeFactory = () => {
  const translations: Record<string, Record<string, unknown>> = {};

  return {
    translations,
    calls: [] as unknown[],
    addTranslations(input: any) {
      this.calls.push(input);

      Object.keys(input ?? {}).forEach((locale) => {
        translations[locale] = { ...translations[locale], ...flatten(input[locale]) };
      });
    },
  };
};

// A stand-in for `preprocess: 'none'` under one call per locale: `flatten`
// grows with the square of the keys, which a timed test cannot afford.
const assigningProbe = () => ({
  translations: {} as Record<string, Record<string, unknown>>,
  addTranslations(input: any) {
    Object.assign(this.translations, input);
  },
});

// A stand-in for `preprocess: 'full'`, enough to key a namespace by dot notation.
const flatten = (input: unknown, prefix = ''): Record<string, unknown> => {
  if (!input || typeof input !== 'object') return { [prefix]: input };

  return Object.keys(input).reduce<Record<string, unknown>>((acc, key) => ({
    ...acc,
    ...flatten((input as any)[key], prefix ? `${prefix}.${key}` : key),
  }), {});
};

describe('emit', () => {
  it('writes a placeholder that degrades rather than narrows', () => {
    // `HasClosedKeys` reads an EMPTY interface as no schema, so a project
    // compiles before the first generation. An index signature would look
    // equivalent and survive the declaration merge, disabling narrowing for
    // good.
    expect(placeholder()).toContain('interface TranslationSchema {}');
    expect(placeholder()).not.toContain('[key: string]');
    expect(placeholder()).not.toContain('Record<');
  });

  it('types a message without parameters as `never`', () => {
    const { contents } = emit([entry('about', 'About us')], 'en');

    expect(contents).toContain("'about': never;");
  });

  it('leaves the payload unchecked when there is no extractor', () => {
    // `any` routes through the core's `IsAny` branch: the key narrows, the
    // payload slot stays open. `never` would reject a legal call.
    const { contents } = emit([entry('greeting', 'Hi {{name}}', null)], 'en');

    expect(contents).toContain("'greeting': any;");
  });

  it('maps every parameter kind to what the parser accepts', () => {
    const { contents } = emit([entry('all', 'x', [
      { name: 'a' },
      { name: 'b', kind: 'string' },
      { name: 'c', kind: 'number' },
      { name: 'd', kind: 'boolean' },
      { name: 'e', kind: 'date' },
      { name: 'f', kind: 'function' },
    ])], 'en');

    expect(contents).toContain('a: unknown;');
    expect(contents).toContain('b: string;');
    expect(contents).toContain('c: number;');
    expect(contents).toContain('d: boolean;');
    expect(contents).toContain('e: Date | number;');
    expect(contents).toContain('f: (chunks: string[]) => string;');
  });

  it('unions several kinds and parenthesizes them', () => {
    const { contents } = emit([entry('x', 'x', [{ name: 'a', kind: ['string', 'number'] }])], 'en');

    expect(contents).toContain('a: (string) | (number);');
  });

  it('reads a kind the table lacks as unknown, a prototype name included', () => {
    const { contents } = emit([entry('x', 'x', [{ name: 'a', kind: 'constructor' as any }, { name: 'b', kind: 'toString' as any }])], 'en');

    expect(contents).toContain('a: unknown;');
    expect(contents).toContain('b: unknown;');
  });

  it('escapes a line terminator in a key and a parameter name', () => {
    const { contents } = emit([entry('a\nb\rc', 'x', [{ name: 'd\ne' }])], 'en');

    expect(contents).toContain("'a\\nb\\rc': {");
    expect(contents).toContain("'d\\ne': unknown;");
  });

  it('escapes a line terminator in a namespace a pattern member names', () => {
    const { contents } = emit([], 'en', [{ namespace: 'a\rb\nc', whole: false }]);

    expect(contents).toContain('[key: `a\\rb\\nc.${string}`]: any;');
  });

  it('keeps a branch from closing the comment it is named in', () => {
    const { contents } = emit([entry('x', 'x', [{ name: 'a', when: [{ param: 'p*/', branch: '*/' }] }])], 'en');

    expect(contents).toContain('/** used when p*\\/ is `*\\/` */');
  });

  it('marks an optional parameter optional', () => {
    const { contents } = emit([entry('x', 'x', [{ name: 'a', optional: true }])], 'en');

    expect(contents).toContain('a?: unknown;');
  });

  it('never closes a union on the values a message names', () => {
    // The contract calls `values` a hint and not an exhaustive set — both
    // official parsers fall back to a default branch, so typing by it would
    // reject a legal call.
    const { contents } = emit([entry('x', 'x', [{ name: 'g', values: ['male', 'female'], optional: true }])], 'en');

    expect(contents).toContain('g?: unknown;');
    expect(contents).not.toContain("'male'");
  });

  it('annotates a branch-scoped parameter instead of discriminating it', () => {
    // A discriminated payload would be the product of every nested selector's
    // branches, and the caller pays for that on each keystroke.
    const { contents } = emit([entry('x', 'x', [
      { name: 'name', optional: true, when: [{ param: 'count', branch: 'one' }] },
    ])], 'en');

    expect(contents).toContain('/** used when count is `one` */');
    expect(contents).toContain('name?: unknown;');
  });

  it('quotes what is not an identifier, and only that', () => {
    const { contents } = emit([entry('odd key', 'x', [{ name: 'user.name' }, { name: 'plain' }])], 'en');

    expect(contents).toContain("'odd key':");
    expect(contents).toContain("'user.name': unknown;");
    expect(contents).toContain('plain: unknown;');
  });

  it('escapes a key that would break out of its own quotes', () => {
    const { contents } = emit([entry("it's\\bad", 'x')], 'en');

    expect(contents).toContain("'it\\'s\\\\bad': never;");
  });

  it('keeps a comment from closing itself', () => {
    const { contents } = emit([entry('x', 'a */ b')], 'en');

    expect(contents).toContain('/** a *\\/ b */');
    expect(contents.split('*/').length - 1).toBe(1);
  });

  it('shows a non-string value as JSON and clips a long one', () => {
    const { contents } = emit([entry('n', 42), entry('long', 'x'.repeat(400))], 'en');

    expect(contents).toContain('/** 42 */');
    expect(contents).toContain('…');
    expect(contents.split('\n').every((line) => line.length < 200)).toBe(true);
  });

  it('leaves undescribed a value JSON cannot hold', () => {
    const circular: Record<string, unknown> = {};

    circular.self = circular;

    const { contents } = emit([entry('big', 1n), entry('loop', circular)], 'en');

    expect(contents).toContain("  'big': never;");
    expect(contents).toContain("  'loop': never;");
    expect(contents).not.toContain('/**');
  });

  it('produces the same bytes for the same catalogue, whatever the order', () => {
    // The write is skipped when the bytes match, so an unstable order would
    // rewrite the file on every run and keep the dev loop going.
    const a = emit([entry('b', '1'), entry('a', '2'), entry('c', '3')], 'en');
    const b = emit([entry('c', '3'), entry('b', '1'), entry('a', '2')], 'en');

    expect(a.contents).toBe(b.contents);
    expect(a.count).toBe(3);
  });

  it('writes a mixed catalogue byte for byte', () => {
    const { contents, count } = emit([
      entry('nav.home', 'Home', null),
      entry('about', 'About us'),
      entry('greeting', 'Hello {name}', [{ name: 'name', kind: 'string' }]),
      entry('cart.items', '{count, plural, one {# item} other {# items}}', [
        { name: 'count', kind: 'number' },
        { name: 'total', kind: ['number', 'string'], optional: true, when: [{ param: 'count', branch: 'other' }] },
      ]),
      entry("it's\nodd", 'a */ b', [{ name: 'on-date', kind: 'date' }]),
      entry('data', { nested: true }),
    ], 'en', [{ namespace: 'remote', whole: false }, { namespace: 'legacy', whole: true }]);

    expect(contents).toBe([
      '// Generated by @sveltekit-i18n/typegen. Do not edit, and do not commit.',
      '// Reference locale: en',
      '',
      'interface TranslationSchema {',
      '  /** About us */',
      "  'about': never;",
      '  /** {count, plural, one {# item} other {# items}} */',
      "  'cart.items': {",
      '    count: number;',
      '    /** used when count is `other` */',
      '    total?: (number) | (string);',
      '  };',
      '  /** {"nested":true} */',
      "  'data': never;",
      '  /** Hello {name} */',
      "  'greeting': {",
      '    name: string;',
      '  };',
      '  /** a *\\/ b */',
      "  'it\\'s\\nodd': {",
      "    'on-date': Date | number;",
      '  };',
      '  /** Home */',
      "  'nav.home': any;",
      '  /** Not read: its loader cannot run outside the app. */',
      "  'legacy': any;",
      '  /** Not read: its loader cannot run outside the app. */',
      '  [key: `remote.${string}`]: any;',
      '}',
      '',
      'declare namespace SvelteKitI18n {',
      '  interface Register {',
      '    schema: TranslationSchema;',
      '    tree: {',
      '      keys:',
      "        | 'about'",
      "        | 'cart.items'",
      "        | 'data'",
      "        | 'greeting'",
      "        | 'it\\'s\\nodd'",
      "        | 'nav.home'",
      "        | 'legacy';",
      '      patterns:',
      '        | `remote.${string}`;',
      '      next: Typegen.Kea84f811.Level0;',
      '    };',
      '  }',
      '  namespace Typegen.Kea84f811 {',
      '    interface Level0 {',
      "      'about': { key: 'about' };",
      "      'cart': { next: Level1 };",
      "      'data': { key: 'data' };",
      "      'greeting': { key: 'greeting' };",
      "      'it\\'s\\nodd': { key: 'it\\'s\\nodd' };",
      "      'legacy': { key: 'legacy' };",
      "      'nav': { next: Level2 };",
      "      'remote': { open: true };",
      '    }',
      '    interface Level1 {',
      "      'items': { key: 'cart.items' };",
      '    }',
      '    interface Level2 {',
      "      'home': { key: 'nav.home' };",
      '    }',
      '  }',
      '}',
      '',
    ].join('\n'));
    expect(count).toBe(6);
  });

  // Tens of milliseconds when each line is appended once; seconds when the
  // lines so far are copied for every key or parameter. The bound follows the
  // core's own bounded-time tests.
  it('emits many keys in bounded time', () => {
    const keys = Array.from({ length: 20000 }, (_, i) => entry(`n.k${i}`, 'x', [{ name: 'a' }]));
    const start = performance.now();

    expect(emit(keys, 'en').count).toBe(20000);
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it('emits a message of many parameters in bounded time', () => {
    const params = Array.from({ length: 20000 }, (_, i) => ({ name: `p${i}`, when: [{ param: 'c', branch: 'one' }] }));
    const start = performance.now();

    expect(emit([entry('k', 'x', params)], 'en').contents).toContain('p19999: unknown;');
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it('records the reference locale it derived from', () => {
    expect(emit([entry('a', 'x')], 'en-GB').contents).toContain('Reference locale: en-GB');
  });

  it('opens a skipped namespace to any key under it, escaped for a template type', () => {
    const { contents } = emit([entry('home.title', 'x')], 'en', [{ namespace: 'a`b${c}\\', whole: false }]);

    expect(contents).toContain('[key: `a\\`b\\${c}\\\\.${string}`]: any;');
    expect(contents).toContain("'home.title': never;");
  });

  it('types a skipped namespace as one key when the keys are not dotted', () => {
    expect(emit([], 'en', [{ namespace: 'post', whole: true }]).contents).toContain("'post': any;");
  });

  it('degrades to no schema when the catalogue is empty', () => {
    expect(emit([], 'en').contents).toContain('interface TranslationSchema {}');
  });

  // A 3.1 core types a config without a `schema` by this registration; 3.0
  // ignores it. With no keys it is fixed text, so it keeps the bytes stable.
  const REGISTER_EMPTY = [
    'declare namespace SvelteKitI18n {',
    '  interface Register {',
    '    schema: TranslationSchema;',
    '    tree: {',
    '      keys: never;',
    '      patterns: never;',
    '      next: Typegen.K811c9dc5.Level0;',
    '    };',
    '  }',
    '  namespace Typegen.K811c9dc5 {',
    '    interface Level0 {}',
    '  }',
    '}',
    '',
  ].join('\n');

  it('registers the schema after the interface', () => {
    const { contents } = emit([entry('b', '1'), entry('a', '2')], 'en');

    expect(contents.endsWith([
      '}',
      '',
      'declare namespace SvelteKitI18n {',
      '  interface Register {',
      '    schema: TranslationSchema;',
      '    tree: {',
      '      keys:',
      "        | 'a'",
      "        | 'b';",
      '      patterns: never;',
      '      next: Typegen.Kcf272368.Level0;',
      '    };',
      '  }',
      '  namespace Typegen.Kcf272368 {',
      '    interface Level0 {',
      "      'a': { key: 'a' };",
      "      'b': { key: 'b' };",
      '    }',
      '  }',
      '}',
      '',
    ].join('\n'))).toBe(true);
    expect(contents.split('declare namespace SvelteKitI18n')).toHaveLength(2);
  });

  it('registers the empty placeholder, which differs from an empty artifact only by the locale line', () => {
    expect(placeholder()).toBe([
      '// Generated by @sveltekit-i18n/typegen. Do not edit, and do not commit.',
      '',
      'interface TranslationSchema {}',
      '',
      REGISTER_EMPTY,
    ].join('\n'));
    expect(emit([], 'en').contents).toBe(placeholder().replace('\n\n', '\n// Reference locale: en\n\n'));
  });

  describe('the tree', () => {
    const levels = (contents: string) => contents.slice(contents.indexOf('    interface Level0'));

    it('nests every key by segment, a key on its own path and segments below it', () => {
      expect(levels(emit([entry('a', 'x'), entry('a.b', 'x'), entry('a..b', 'x'), entry('list.0', 'x'), entry('deep.a.b', 'x')], 'en').contents)).toBe([
        '    interface Level0 {',
        "      'a': { key: 'a'; next: Level1 };",
        "      'deep': { next: Level3 };",
        "      'list': { next: Level5 };",
        '    }',
        '    interface Level1 {',
        "      '': { next: Level2 };",
        "      'b': { key: 'a.b' };",
        '    }',
        '    interface Level2 {',
        "      'b': { key: 'a..b' };",
        '    }',
        '    interface Level3 {',
        "      'a': { next: Level4 };",
        '    }',
        '    interface Level4 {',
        "      'b': { key: 'deep.a.b' };",
        '    }',
        '    interface Level5 {',
        "      '0': { key: 'list.0' };",
        '    }',
        '  }',
        '}',
        '',
      ].join('\n'));
    });

    it('keeps a segment named after a prototype member a segment', () => {
      const { contents } = emit(['__proto__.a', 'constructor.b', 'toString', 'x.hasOwnProperty', 'then.c'].map((key) => entry(key, 'x')), 'en');

      expect(levels(contents)).toBe([
        '    interface Level0 {',
        "      '__proto__': { next: Level1 };",
        "      'constructor': { next: Level2 };",
        "      'then': { next: Level3 };",
        "      'toString': { key: 'toString' };",
        "      'x': { next: Level4 };",
        '    }',
        '    interface Level1 {',
        "      'a': { key: '__proto__.a' };",
        '    }',
        '    interface Level2 {',
        "      'b': { key: 'constructor.b' };",
        '    }',
        '    interface Level3 {',
        "      'c': { key: 'then.c' };",
        '    }',
        '    interface Level4 {',
        "      'hasOwnProperty': { key: 'x.hasOwnProperty' };",
        '    }',
        '  }',
        '}',
        '',
      ].join('\n'));
    });

    it('opens a namespace that was not read, every node below it a key', () => {
      const { contents } = emit([entry('cms.title', 'x'), entry('cms.page.body', 'x')], 'en', [
        { namespace: 'cms', whole: false },
        { namespace: 'blog.post', whole: false },
        { namespace: 'post', whole: true },
      ]);

      expect(contents).toContain([
        '      keys:',
        "        | 'cms.page.body'",
        "        | 'cms.title'",
        "        | 'post';",
        '      patterns:',
        '        | `blog.post.${string}`',
        '        | `cms.${string}`;',
      ].join('\n'));
      expect(levels(contents)).toBe([
        '    interface Level0 {',
        "      'blog': { next: Level1 };",
        "      'cms': { open: true; next: Level2 };",
        "      'post': { key: 'post' };",
        '    }',
        '    interface Level1 {',
        "      'post': { open: true };",
        '    }',
        '    interface Level2 {',
        "      'page': { key: 'cms.page'; next: Level3 };",
        "      'title': { key: 'cms.title' };",
        '    }',
        '    interface Level3 {',
        "      'body': { key: 'cms.page.body' };",
        '    }',
        '  }',
        '}',
        '',
      ].join('\n'));
    });

    it('keeps an empty first segment in a key below an open namespace', () => {
      const { contents } = emit([entry('.cms.title', 'x')], 'en', [{ namespace: '.cms', whole: false }]);

      expect(levels(contents)).toContain("      'title': { key: '.cms.title' };");
    });

    it('sorts the segments by code unit, as the keys are', () => {
      const { contents } = emit(['b', 'B', 'a', '\u00e9', 'Z'].map((key) => entry(key, 'x')), 'en');

      expect(levels(contents).split('\n').slice(1, 6)).toEqual([
        "      'B': { key: 'B' };",
        "      'Z': { key: 'Z' };",
        "      'a': { key: 'a' };",
        "      'b': { key: 'b' };",
        "      '\u00e9': { key: '\u00e9' };",
      ]);
    });

    it('nests a key of many segments', () => {
      const deep = Array.from({ length: 10000 }, (_, i) => `s${i}`).join('.');
      const { contents } = emit([entry(deep, 'x')], 'en', [{ namespace: `${deep}.open`, whole: false }]);

      expect(contents).toContain(`'s9999': { key: '${deep}'; next: Level10000 };`);
      expect(contents).toContain("'open': { open: true };");
    });

    it('writes the same tree whatever the order', () => {
      const keys = ['n.b', 'n.a', 'm', 'n.c.d'];
      const skipped = [{ namespace: 'o', whole: false }, { namespace: 'p.q', whole: false }];

      expect(emit(keys.map((key) => entry(key, 'x')), 'en', skipped).contents)
        .toBe(emit([...keys].reverse().map((key) => entry(key, 'x')), 'en', [...skipped].reverse()).contents);
    });
  });

  it('carries no top-level import or export', () => {
    // One would turn the artifact into a module, and the global it declares
    // and registers would vanish.
    const topLevel = (text: string) => text.split('\n').some((line) => /^\s*(import|export)\b/.test(line));

    expect(topLevel(emit([entry('a', 'x', [{ name: 'd', kind: 'date' }])], 'en').contents)).toBe(false);
    expect(topLevel(placeholder())).toBe(false);
  });
});

describe('derive', () => {
  const loader = (data: unknown) => async () => data;

  it('reads back the keys the core would hold', async () => {
    const probe = probeFactory();
    const collection = await derive({
      probe,
      sanitizeLocales,
      extract: null,
      config: {
        initLocale: 'en',
        translations: { en: { lang: { en: 'English' } } },
        loaders: [{ namespace: 'home', locale: 'en', loader: loader({ title: 'Fixture' }) }],
      },
    });

    expect(collection.referenceLocale).toBe('en');
    expect(collection.entries.map(({ key }) => key).sort()).toEqual(['home.title', 'lang.en']);
    expect(collection.diagnostics).toEqual([]);
  });

  it('applies the static table and the batch in one call each', async () => {
    // The core calls `preprocess` once per load, so a custom one has to see
    // the same input here that it sees there.
    const probe = probeFactory();

    await derive({
      probe,
      sanitizeLocales,
      extract: null,
      config: {
        initLocale: 'en',
        translations: { en: { a: '1' } },
        loaders: [
          { namespace: 'x', locale: 'en', loader: loader({ b: '2' }) },
          { namespace: 'y', locale: 'en', loader: loader({ c: '3' }) },
        ],
      },
    });

    expect(probe.calls).toEqual([{ en: { a: '1' } }, { en: { x: { b: '2' }, y: { c: '3' } } }]);
  });

  it('reads the namespace under the deprecated `key` as well', async () => {
    // The peer range spans cores that accept either name, so a descriptor
    // written the old way has to land under the same namespace.
    const probe = probeFactory();

    await derive({
      probe,
      sanitizeLocales,
      extract: null,
      config: {
        initLocale: 'en',
        loaders: [
          { namespace: 'current', locale: 'en', loader: loader({ a: '1' }) },
          { key: 'legacy', locale: 'en', loader: loader({ b: '2' }) },
        ],
      },
    });

    expect(probe.calls).toEqual([{ en: { current: { a: '1' }, legacy: { b: '2' } } }]);
  });

  it('ignores route scoping so every namespace contributes', async () => {
    // A route-scoped loader carries keys the app reaches on SOME route, and the
    // schema has to describe all of them.
    const seen: unknown[] = [];
    const scoped = (routes: unknown) => ({
      namespace: 'deep',
      locale: 'en',
      routes,
      loader: async (props: unknown) => {
        seen.push(props);

        return { title: 'x' };
      },
    });

    const collection = await derive({
      probe: probeFactory(),
      sanitizeLocales,
      extract: null,
      config: { initLocale: 'en', loaders: [scoped(['/never-visited'])] },
    });

    expect(collection.entries.map(({ key }) => key)).toEqual(['deep.title']);

    // Its own first route, because a loader that reads the route can throw on
    // an empty one, and one that derives keys from it derives the wrong ones.
    expect(seen).toEqual([{ locale: 'en', namespace: 'deep', route: '/never-visited', params: {} }]);

    await derive({
      probe: probeFactory(),
      sanitizeLocales,
      extract: null,
      config: { initLocale: 'en', loaders: [scoped([/^\/shop\/[a-z]+$/]), scoped(undefined)] },
    });

    // A pattern has no route to offer, so the root stands in.
    expect(seen.slice(1)).toEqual([
      { locale: 'en', namespace: 'deep', route: '/', params: {} },
      { locale: 'en', namespace: 'deep', route: '/', params: {} },
    ]);
  });

  it('gives up on a loader that never settles', async () => {
    // The collection runs under a top-level await: one that never settles would
    // hang the build with nothing to read and nothing to report.
    const collection = await derive({
      probe: probeFactory(),
      sanitizeLocales,
      extract: null,
      deadline: 25,
      config: {
        initLocale: 'en',
        translations: { en: { a: '1' } },
        loaders: [{ namespace: 'hangs', locale: 'en', loader: () => new Promise(() => {}) }],
      },
    });

    expect(collection.diagnostics.map(({ code }) => code)).toEqual(['loader-threw']);
    expect(collection.entries.map(({ key }) => key)).toEqual(['a']);
  });

  it('runs only the reference locale when told not to compare', async () => {
    const probe = probeFactory();
    const ran: string[] = [];

    const collection = await derive({
      probe,
      sanitizeLocales,
      extract: null,
      checkLocales: false,
      config: {
        initLocale: 'en',
        loaders: ['en', 'cs'].map((locale) => ({
          namespace: 'home',
          locale,
          loader: async () => {
            ran.push(locale);

            return locale === 'en' ? { title: locale } : {};
          },
        })),
      },
    });

    expect(ran).toEqual(['en']);
    expect(collection.diagnostics).toEqual([]);
  });

  it('reports a throwing loader instead of swallowing it', async () => {
    // The core fails soft here to keep a page rendering. A key set quietly
    // short of the real one would instead make the types lie.
    const probe = probeFactory();
    const collection = await derive({
      probe,
      sanitizeLocales,
      extract: null,
      config: {
        initLocale: 'en',
        loaders: [
          { namespace: 'ok', locale: 'en', loader: loader({ a: '1' }) },
          { namespace: 'bad', locale: 'en', loader: async () => { throw new Error('boom'); } },
        ],
      },
    });

    expect(collection.diagnostics.map(({ code }) => code)).toEqual(['loader-threw']);
    expect(collection.diagnostics[0].message).toContain("'en' > 'bad'");
    expect(collection.entries.map(({ key }) => key)).toEqual(['ok.a']);
  });

  it('merges two loaders that share a namespace', async () => {
    const probe = probeFactory();
    const collection = await derive({
      probe,
      sanitizeLocales,
      extract: null,
      config: {
        initLocale: 'en',
        loaders: [
          { namespace: 'home', locale: 'en', loader: loader({ nested: { a: '1' } }) },
          { namespace: 'home', locale: 'en', loader: loader({ nested: { b: '2' } }) },
        ],
      },
    });

    expect(collection.entries.map(({ key }) => key).sort()).toEqual(['home.nested.a', 'home.nested.b']);
  });

  it('merges two loaders of a wide namespace in bounded time', async () => {
    const probe = assigningProbe();
    const wide = (from: number) => Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`k${from + i}`, 'v']));
    const started = performance.now();

    await derive({
      probe,
      sanitizeLocales,
      extract: null,
      config: {
        initLocale: 'en',
        loaders: [
          { namespace: 'home', locale: 'en', loader: loader(wide(0)) },
          { namespace: 'home', locale: 'en', loader: loader(wide(5000)) },
        ],
      },
    });

    expect(performance.now() - started).toBeLessThan(1000);
    expect(Object.keys(probe.translations.en.home as object)).toHaveLength(10000);
  });

  it('batches many namespaces of a locale in bounded time', async () => {
    const probe = assigningProbe();
    const started = performance.now();

    await derive({
      probe,
      sanitizeLocales,
      extract: null,
      config: {
        initLocale: 'en',
        loaders: Array.from({ length: 5000 }, (_, i) => ({ namespace: `ns${i}`, locale: 'en', loader: loader({ k: 'v' }) })),
      },
    });

    expect(performance.now() - started).toBeLessThan(1000);
    expect(Object.keys(probe.translations.en)).toHaveLength(5000);
  });

  it('batches a namespace named after a prototype member as its own', async () => {
    const probe = assigningProbe();

    await derive({
      probe,
      sanitizeLocales,
      extract: null,
      config: {
        initLocale: 'en',
        loaders: ['__proto__', 'toString'].map((namespace) => ({ namespace, locale: 'en', loader: loader({ k: 'v' }) })),
      },
    });

    expect(Object.keys(probe.translations.en).sort()).toEqual(['__proto__', 'toString']);
  });

  it('keeps a prototype-named key a loader adds to a shared namespace', async () => {
    const collection = await derive({
      probe: probeFactory(),
      sanitizeLocales,
      extract: null,
      config: {
        initLocale: 'en',
        loaders: [
          { namespace: 'home', locale: 'en', loader: loader({ x: '1', n: { x: '1' } }) },
          { namespace: 'home', locale: 'en', loader: loader(JSON.parse('{ "__proto__": { "b": "2" }, "n": { "__proto__": { "c": "3" } } }')) },
        ],
      },
    });

    expect(collection.entries.map(({ key }) => key).sort()).toEqual(['home.__proto__.b', 'home.n.__proto__.c', 'home.n.x', 'home.x']);
  });

  it('merges two loaders without writing into what either returned', async () => {
    const first = { a: '1', nested: { a: '1' } };
    const second = { b: '2', nested: { b: '2' } };

    await derive({
      probe: probeFactory(),
      sanitizeLocales,
      extract: null,
      config: {
        initLocale: 'en',
        loaders: [
          { namespace: 'home', locale: 'en', loader: loader(first) },
          { namespace: 'home', locale: 'en', loader: loader(second) },
        ],
      },
    });

    expect(first).toEqual({ a: '1', nested: { a: '1' } });
    expect(second).toEqual({ b: '2', nested: { b: '2' } });
  });

  it('falls back through initLocale, fallbackLocale and the first locale named', async () => {
    const run = async (config: any) => (await derive({ probe: probeFactory(), sanitizeLocales, extract: null, config })).referenceLocale;

    expect(await run({ initLocale: 'cs', fallbackLocale: 'en', translations: { de: {} } })).toBe('cs');
    expect(await run({ fallbackLocale: 'en', translations: { de: {} } })).toBe('en');
    expect(await run({ translations: { de: { a: '1' } } })).toBe('de');
    expect(await run({ loaders: [{ namespace: 'x', locale: 'sk', loader: loader({ a: '1' }) }] })).toBe('sk');
  });

  it('reads defaultLocale before initLocale and fallbackLocale', async () => {
    const run = async (config: any) => (await derive({ probe: probeFactory(), sanitizeLocales, extract: null, config })).referenceLocale;
    const translations = { de: {}, en: {}, cs: {} };

    expect(await run({ defaultLocale: 'cs', initLocale: 'de', fallbackLocale: 'en', translations })).toBe('cs');
    expect(await run({ defaultLocale: { sk: 'de', '*': 'cs' }, fallbackLocale: 'en', translations })).toBe('cs');
    expect(await run({ defaultLocale: { '*': ['pl', 'cs'] }, fallbackLocale: 'en', translations })).toBe('cs');
    expect(await run({ defaultLocale: { sk: 'cs' }, fallbackLocale: 'en', translations })).toBe('en');
  });

  it('reads a stated defaultLocale as spelled, as the core does', async () => {
    const run = async (config: any) => derive({ probe: probeFactory(), sanitizeLocales, extract: null, config });
    const translations = { de: { a: '1' }, en: { a: '1' }, cs: { a: '1' } };

    const regional = await run({ defaultLocale: 'en-US', translations });

    expect(regional.referenceLocale).toBe('de');
    expect(regional.diagnostics).toEqual([]);
    expect((await run({ defaultLocale: { '*': 'en-US' }, initLocale: 'en-GB', fallbackLocale: 'cs', translations })).referenceLocale).toBe('cs');

    const keyed = await run({ defaultLocale: { sk: 'cs' }, initLocale: 'en-US', translations });

    expect(keyed.referenceLocale).toBe('de');
    expect(keyed.diagnostics).toEqual([]);
  });

  it('reads the locales a fallbackLocale map lists for every locale', async () => {
    const run = async (config: any) => (await derive({ probe: probeFactory(), sanitizeLocales, extract: null, config })).referenceLocale;
    const translations = { de: {}, en: {}, cs: {} };

    expect(await run({ fallbackLocale: { sk: 'cs', '*': 'en' }, translations })).toBe('en');
    expect(await run({ fallbackLocale: { '*': ['pl', 'cs'] }, translations })).toBe('cs');
    expect(await run({ fallbackLocale: { sk: 'cs' }, translations })).toBe('de');
  });

  it('takes the served locale a regional initLocale negotiates to, as /kit does', async () => {
    const collection = await derive({
      probe: probeFactory(),
      sanitizeLocales,
      extract: null,
      config: {
        initLocale: 'en-US',
        loaders: [
          { namespace: 'home', locale: 'en', loader: loader({ a: '1' }) },
          { namespace: 'home', locale: 'cs', loader: loader({ a: '1' }) },
        ],
      },
    });

    expect(collection.referenceLocale).toBe('en');
    expect(collection.entries.map(({ key }) => key)).toEqual(['home.a']);
    expect(collection.diagnostics.map(({ code }) => code)).toEqual(['locale-unserved']);
    expect(collection.diagnostics[0].message).toContain("'en-US'");
  });

  it('keeps a served initLocale that is no language range', async () => {
    const collection = await derive({
      probe: probeFactory(),
      sanitizeLocales,
      extract: null,
      config: {
        sanitizeLocales: false,
        initLocale: 'en_US',
        fallbackLocale: 'de',
        loaders: [
          { namespace: 'home', locale: 'en_US', loader: loader({ a: '1' }) },
          { namespace: 'home', locale: 'de', loader: loader({ a: '1' }) },
        ],
      },
    });

    expect(collection.referenceLocale).toBe('en_US');
  });

  it('says nothing of a regional initLocale when the fallbackLocale is served as stated', async () => {
    const collection = await derive({
      probe: probeFactory(),
      sanitizeLocales,
      extract: null,
      config: {
        initLocale: 'en-US',
        fallbackLocale: 'cs',
        loaders: [
          { namespace: 'home', locale: 'en', loader: loader({ a: '1' }) },
          { namespace: 'home', locale: 'cs', loader: loader({ a: '1' }) },
        ],
      },
    });

    expect(collection.referenceLocale).toBe('en');
    expect(collection.diagnostics).toEqual([]);
  });

  it('settles on the fallbackLocale when the initLocale negotiates to nothing served', async () => {
    const collection = await derive({
      probe: probeFactory(),
      sanitizeLocales,
      extract: null,
      config: {
        initLocale: 'de',
        fallbackLocale: 'cs',
        loaders: [
          { namespace: 'home', locale: 'en', loader: loader({ a: '1' }) },
          { namespace: 'home', locale: 'cs', loader: loader({ a: '1' }) },
        ],
      },
    });

    expect(collection.referenceLocale).toBe('cs');
  });

  it('answers a diagnostic rather than a guess when no locale is named', async () => {
    const collection = await derive({ probe: probeFactory(), sanitizeLocales, extract: null, config: {} });

    expect(collection.diagnostics.map(({ code }) => code)).toEqual(['reference-locale-missing']);
    expect(collection.entries).toEqual([]);
  });

  it('reads any falsy sanitizeLocales but undefined as no normalization, as the core does', async () => {
    const upperCased = (...locales: unknown[]): string[] => locales.map((locale) => String(locale).toUpperCase());

    for (const off of [false, null, 0, '']) {
      const collection = await derive({
        probe: probeFactory(),
        sanitizeLocales: upperCased,
        extract: null,
        config: { initLocale: 'en', sanitizeLocales: off, loaders: [{ namespace: 'x', locale: 'en', loader: loader({ a: '1' }) }] } as any,
      });

      expect(collection.referenceLocale).toBe('en');
      expect(collection.entries.map(({ key }) => key)).toEqual(['x.a']);
    }
  });

  it('honours a custom sanitizeLocales, and degrades when it throws', async () => {
    const upper = async (sanitize: any) => (await derive({
      probe: probeFactory(),
      sanitizeLocales,
      extract: null,
      config: { initLocale: 'en', sanitizeLocales: sanitize, loaders: [{ namespace: 'x', locale: 'en', loader: loader({ a: '1' }) }] },
    }));

    expect((await upper((locale: string) => locale.toUpperCase())).referenceLocale).toBe('EN');
    expect((await upper(() => { throw new Error('nope'); })).referenceLocale).toBe('en');
    expect((await upper(() => '')).referenceLocale).toBe('en');
    expect((await upper(false)).referenceLocale).toBe('en');
  });

  it('files the static table under the locales sanitized once', async () => {
    // The probe sanitizes nothing, since a second pass of a custom
    // `sanitizeLocales` need not be a no-op: every table reaches it filed
    // where the core files it.
    const probe = probeFactory();
    const collection = await derive({
      probe,
      sanitizeLocales,
      extract: null,
      config: {
        initLocale: 'en',
        sanitizeLocales: (locale: string) => ({ en: 'en-US' } as Record<string, string>)[locale] ?? locale.toLowerCase(),
        translations: { en: { lang: { en: 'English' } } },
        loaders: [{ namespace: 'home', locale: 'en', loader: loader({ title: 'x' }) }],
      },
    });

    expect(collection.referenceLocale).toBe('en-US');
    expect(Object.keys(probe.translations)).toEqual(['en-US']);
    expect(collection.entries.map(({ key }) => key).sort()).toEqual(['home.title', 'lang.en']);
  });

  it('keeps a key whose message the extractor cannot read', async () => {
    const collection = await derive({
      probe: probeFactory(),
      sanitizeLocales,
      extract: ((value: any) => {
        if (value === 'bad') throw new Error('unreadable');

        return [{ name: 'a' }];
      }) as any,
      config: { initLocale: 'en', translations: { en: { good: 'fine', bad: 'bad' } } },
    });

    expect(collection.diagnostics.map(({ code }) => code)).toEqual(['extractor-threw']);
    expect(collection.entries.find(({ key }) => key === 'bad')?.params).toBe(null);
    expect(collection.entries.find(({ key }) => key === 'good')?.params).toEqual([{ name: 'a' }]);
  });

  it.each([
    ['a non-object', [null]],
    ['a nameless parameter', [{ kind: 'string' }]],
    ['a non-string name', [{ name: 1 }]],
    ['a non-array condition', [{ name: 'a', when: 'count' }]],
    ['a malformed condition', [{ name: 'a', when: [{ param: 'count' }] }]],
  ])('keeps a key whose parameters the extractor returned as %s', async (_, params) => {
    const collection = await derive({
      probe: probeFactory(),
      sanitizeLocales,
      extract: ((value: any) => (value === 'bad' ? params : [{ name: 'a' }])) as any,
      config: { initLocale: 'en', translations: { en: { good: 'fine', bad: 'bad' } } },
    });

    expect(collection.diagnostics.map(({ code }) => code)).toEqual(['extractor-threw']);
    expect(collection.entries.find(({ key }) => key === 'bad')?.params).toBe(null);
    expect(collection.entries.find(({ key }) => key === 'good')?.params).toEqual([{ name: 'a' }]);
    expect(() => emit(collection.entries, collection.referenceLocale)).not.toThrow();
  });

  it('collects what the extractor cannot read in bounded time, in key order', async () => {
    const keys = Array.from({ length: 40000 }, (_, i) => `k${i}`);
    const started = performance.now();
    const collection = await derive({
      probe: assigningProbe(),
      sanitizeLocales,
      extract: (() => [null]) as any,
      config: { initLocale: 'en', translations: { en: Object.fromEntries(keys.map((key) => [key, 'v'])) } },
    });

    expect(performance.now() - started).toBeLessThan(1000);
    expect(collection.diagnostics.map(({ message }) => message)).toEqual(keys.map((key) => `The extractor returned no parameter list for '${key}'.`));
  });

  it('reports an empty catalogue instead of writing an empty schema silently', async () => {
    const collection = await derive({
      probe: probeFactory(),
      sanitizeLocales,
      extract: null,
      config: { initLocale: 'en' },
    });

    expect(collection.diagnostics.map(({ code }) => code)).toEqual(['no-keys']);
  });

  it('survives a loader descriptor whose properties throw', async () => {
    const hostile = Object.defineProperty({}, 'key', { get() { throw new Error('nope'); }, enumerable: true });
    const collection = await derive({
      probe: probeFactory(),
      sanitizeLocales,
      extract: null,
      config: {
        initLocale: 'en',
        translations: { en: { a: '1' } },
        loaders: [hostile, { namespace: 'x', locale: 'en', loader: loader({ b: '2' }) }],
      },
    });

    expect(collection.entries.map(({ key }) => key).sort()).toEqual(['a', 'x.b']);
  });

  describe('the catalogues', () => {
    // Reads `{{name}}` and `{{name:kind}}`, enough to tell two messages apart.
    const extract = ((value: unknown) => {
      if (value === 'unreadable') throw new Error('unreadable');

      return typeof value === 'string'
        ? [...value.matchAll(/\{\{(\w+)(?::(\w+))?\}\}/g)].map(([, name, kind]) => ({ name, ...kind && { kind } }))
        : [];
    }) as DeriveInput['extract'];

    const of = (collection: { diagnostics: { code: string; message: string }[] }, code: string) => (
      collection.diagnostics.filter((one) => one.code === code).map(({ message }) => message)
    );

    it('reports a key two loaders of a locale deliver different values for', async () => {
      const collection = await derive({
        probe: probeFactory(),
        sanitizeLocales,
        extract: null,
        config: {
          initLocale: 'en',
          loaders: [
            { namespace: 'home', locale: 'en', loader: loader({ title: 'A', same: 'S', nested: { a: '1' } }) },
            { namespace: 'home', locale: 'en', loader: loader({ title: 'B', same: 'S', nested: { b: '2' } }) },
            { namespace: 'home', locale: 'cs', loader: loader({ title: 'A' }) },
            { namespace: 'home', locale: 'cs', loader: loader({ title: { deep: 'B' } }) },
          ],
        },
      });

      expect(of(collection, 'key-conflict')).toEqual([
        "More than one loader of 'en' delivers 1 key, and only one value of each is kept: 'home.title'.",
        "More than one loader of 'cs' delivers 1 key, and only one value of each is kept: 'home.title'.",
      ]);
      expect(collection.entries.map(({ key }) => key).sort()).toEqual(['home.nested.a', 'home.nested.b', 'home.same', 'home.title']);
    });

    it('reads two lists of equal items as one value, as the core keeps either whole', async () => {
      const collection = await derive({
        probe: probeFactory(),
        sanitizeLocales,
        extract: null,
        config: {
          initLocale: 'en',
          loaders: [
            { namespace: 'home', locale: 'en', loader: async () => ({ list: ['a', 'b'], rows: [{ a: '1' }, ['x']], other: ['a'] }) },
            { namespace: 'home', locale: 'en', loader: async () => ({ list: ['a', 'b'], rows: [{ a: '1' }, ['x']], other: ['a', 'b'] }) },
          ],
        },
      });

      expect(of(collection, 'key-conflict')).toEqual([
        "More than one loader of 'en' delivers 1 key, and only one value of each is kept: 'home.other'.",
      ]);
    });

    it('reports a key spelled both dotted and nested, a seed\'s included, where the core joins keys', async () => {
      const config = {
        initLocale: 'en',
        translations: { en: { home: { 'seeded.key': 'S' } } },
        loaders: [{ namespace: 'home', locale: 'en', loader: loader({ 'a.b': '1', a: { b: '2' }, seeded: { key: 'L' }, list: ['x'], 'list.0': 'y' }) }],
      };

      const full = await derive({ probe: probeFactory(), sanitizeLocales, extract: null, config });

      expect(of(full, 'key-collision')).toEqual([
        "'en' spells 3 keys twice, as a dotted key and as nested objects, and only one value of each is kept: 'home.a.b', 'home.list.0', 'home.seeded.key'.",
      ]);

      const arrays = await derive({ probe: probeFactory(), sanitizeLocales, extract: null, config: { ...config, preprocess: 'preserveArrays' } });

      expect(of(arrays, 'key-collision')).toEqual([
        "'en' spells 2 keys twice, as a dotted key and as nested objects, and only one value of each is kept: 'home.a.b', 'home.seeded.key'.",
      ]);

      const none = await derive({ probe: probeFactory(), sanitizeLocales, extract: null, config: { ...config, preprocess: 'none' } });

      expect(of(none, 'key-collision')).toEqual([]);
    });

    it('reports an empty message in the reference and in another locale', async () => {
      const collection = await derive({
        probe: probeFactory(),
        sanitizeLocales,
        extract: null,
        config: {
          initLocale: 'en',
          loaders: [
            { namespace: 'home', locale: 'en', loader: loader({ title: '', body: 'Body', blank: ' ' }) },
            { namespace: 'home', locale: 'cs', loader: loader({ title: 'Titulek', body: '', blank: ' ' }) },
          ],
        },
      });

      expect(of(collection, 'message-empty')).toEqual([
        "'en' holds 1 key whose message is empty, so it renders nothing and no fallback is read: 'home.title'.",
        "'cs' holds 1 key whose message is empty, so it renders nothing and no fallback is read: 'home.body'.",
      ]);
    });

    it('reports a message whose parameters differ from the reference\'s', async () => {
      const collection = await derive({
        probe: probeFactory(),
        sanitizeLocales,
        extract,
        config: {
          initLocale: 'en',
          loaders: [
            { namespace: 'home', locale: 'en', loader: loader({ greeting: 'Hi {{name}}', count: '{{n:number}} items', same: '{{a}} {{b:string}}', loose: '{{x}}', more: 'By {{a}}', odd: 'fine' }) },
            { namespace: 'home', locale: 'cs', loader: loader({ greeting: 'Ahoj {{jmeno}}', count: '{{n:string}} položek', same: '{{b:string}} {{a:number}}', loose: '{{x:date}}', more: '{{a}} {{b}}', odd: 'unreadable' }) },
          ],
        },
      });

      expect(of(collection, 'param-mismatch')).toEqual([
        "3 messages of 'cs' take other parameters than in 'en', which the schema types: 'home.count': 'n' is number in 'en' and string in 'cs'; 'home.greeting': lacks 'name', adds 'jmeno'; 'home.more': adds 'b'.",
      ]);
      expect(of(collection, 'extractor-threw')).toEqual([
        "The extractor threw on, or returned no parameter list for, 1 key in 'cs', so their parameters were not compared: 'home.odd'.",
      ]);
    });

    it('reports a parameter whose kinds do not cover the reference\'s, and none that covers more', async () => {
      const kinds: Record<string, unknown> = { number: 'number', wide: ['number', 'string'], other: ['string', 'date'], open: ['string', 'unknown'], opener: ['number', 'unknown'] };
      const collection = await derive({
        probe: probeFactory(),
        sanitizeLocales,
        extract: ((value: string) => [{ name: 'n', kind: kinds[value] }]) as any,
        config: {
          initLocale: 'en',
          loaders: [
            { namespace: 'home', locale: 'en', loader: loader({ wider: 'number', narrower: 'wide', partly: 'wide', opened: 'number', closed: 'opener' }) },
            { namespace: 'home', locale: 'cs', loader: loader({ wider: 'wide', narrower: 'number', partly: 'other', opened: 'open', closed: 'other' }) },
          ],
        },
      });

      expect(of(collection, 'param-mismatch')).toEqual([
        "2 messages of 'cs' take other parameters than in 'en', which the schema types: 'home.narrower': 'n' is number | string in 'en' and number in 'cs'; 'home.partly': 'n' is number | string in 'en' and date | string in 'cs'.",
      ]);
    });

    it('reports an empty message of another locale once, and compares no parameters of it', async () => {
      const collection = await derive({
        probe: probeFactory(),
        sanitizeLocales,
        extract,
        config: {
          initLocale: 'en',
          loaders: [
            { namespace: 'home', locale: 'en', loader: loader({ greeting: 'Hi {{name}}' }) },
            { namespace: 'home', locale: 'cs', loader: loader({ greeting: '' }) },
          ],
        },
      });

      expect(collection.diagnostics.map(({ code }) => code)).toEqual(['message-empty']);
    });

    it('compares no parameters with an empty message of the reference', async () => {
      const collection = await derive({
        probe: probeFactory(),
        sanitizeLocales,
        extract,
        config: {
          initLocale: 'en',
          loaders: [
            { namespace: 'home', locale: 'en', loader: loader({ greeting: '' }) },
            { namespace: 'home', locale: 'cs', loader: loader({ greeting: 'Ahoj {{name}}' }) },
          ],
        },
      });

      expect(collection.diagnostics.map(({ code, locale }) => ({ code, locale }))).toEqual([{ code: 'message-empty', locale: 'en' }]);
    });

    it('names the locale and the keys of a message the extractor could not read', async () => {
      const collection = await derive({
        probe: probeFactory(),
        sanitizeLocales,
        extract,
        config: {
          initLocale: 'en',
          loaders: [
            { namespace: 'home', locale: 'en', loader: loader({ odd: 'unreadable', bad: 'fine', ok: 'x' }) },
            { namespace: 'home', locale: 'cs', loader: loader({ odd: 'x', bad: 'unreadable', ok: 'x' }) },
          ],
        },
      });

      expect(collection.diagnostics.map(({ code, locale, keys }) => ({ code, locale, keys }))).toEqual([
        { code: 'extractor-threw', locale: 'en', keys: ['home.odd'] },
        { code: 'extractor-threw', locale: 'cs', keys: ['home.bad'] },
      ]);
    });

    it('compares no parameters without an extractor, nor where the reference\'s were not read', async () => {
      const collection = await derive({
        probe: probeFactory(),
        sanitizeLocales,
        extract: ((value: unknown) => (value === 'unreadable' ? (() => { throw new Error('x'); })() : [])) as DeriveInput['extract'],
        config: {
          initLocale: 'en',
          loaders: [
            { namespace: 'home', locale: 'en', loader: loader({ odd: 'unreadable' }) },
            { namespace: 'home', locale: 'cs', loader: loader({ odd: '{{x}}' }) },
          ],
        },
      });

      expect(collection.diagnostics.map(({ code }) => code)).toEqual(['extractor-threw']);
    });

    describe('graded by the diagnostics option', () => {
      const config = {
        initLocale: 'en',
        loaders: [
          { namespace: 'home', locale: 'en', loader: loader({ title: 'Hi {{name}}', empty: '', legacy: { old: '' }, only: 'en' }) },
          { namespace: 'home', locale: 'cs', loader: loader({ title: 'Ahoj {{jmeno}}', empty: '', legacy: { old: '', gone: 'x' }, extra: 'cs' }) },
        ],
      };

      it('names the locale and every key of what a check finds', async () => {
        const collection = await derive({ probe: probeFactory(), sanitizeLocales, extract, config });

        expect(collection.diagnostics.map(({ code, locale, keys }) => ({ code, locale, keys }))).toEqual([
          { code: 'message-empty', locale: 'en', keys: ['home.empty', 'home.legacy.old'] },
          { code: 'key-missing', locale: 'cs', keys: ['home.only'] },
          { code: 'key-extra', locale: 'cs', keys: ['home.extra', 'home.legacy.gone'] },
          { code: 'message-empty', locale: 'cs', keys: ['home.empty', 'home.legacy.old'] },
          { code: 'param-mismatch', locale: 'cs', keys: ['home.title'] },
        ]);
      });

      it('reports nothing of a check that is off, and does not run it', async () => {
        const read = vi.fn(extract!);
        const collection = await derive({
          probe: probeFactory(),
          sanitizeLocales,
          extract: read,
          config,
          diagnostics: { checks: { 'param-mismatch': 'off', 'message-empty': 'off', 'key-extra': 'off' } },
        });

        expect(collection.diagnostics.map(({ code }) => code)).toEqual(['key-missing']);
        // The reference's messages alone, for the schema.
        expect(read.mock.calls.every(([, context]) => context?.locale === 'en')).toBe(true);
        expect(read).toHaveBeenCalledTimes(4);
      });

      it('leaves out the keys the ignore patterns name, by locale and by wildcard', async () => {
        const collection = await derive({
          probe: probeFactory(),
          sanitizeLocales,
          extract,
          config,
          diagnostics: { ignore: ['home.legacy.*', 'cs:home.extra', 'en:*.empty', 'c*:home.title', 'de:home.only'] },
        });

        expect(collection.diagnostics.map(({ code, locale, keys }) => ({ code, locale, keys }))).toEqual([
          { code: 'key-missing', locale: 'cs', keys: ['home.only'] },
          { code: 'message-empty', locale: 'cs', keys: ['home.empty'] },
        ]);
        expect(of(collection, 'message-empty')).toEqual([
          "'cs' holds 1 key whose message is empty, so it renders nothing and no fallback is read: 'home.empty'.",
        ]);
      });

      it('ignores a key in what two loaders deliver, in a key spelled twice and in a document', async () => {
        const input = {
          probe: probeFactory(),
          sanitizeLocales,
          extract: null,
          config: {
            initLocale: 'en',
            loaders: [
              { namespace: 'home', locale: 'en', loader: loader({ 'a.b': 1, 'a': { b: 2 }, 'title': 'A' }) },
              { namespace: 'home', locale: 'en', loader: loader({ title: 'B' }) },
            ],
          },
        };

        expect((await derive(input)).diagnostics.map(({ code, keys }) => ({ code, keys }))).toEqual([
          { code: 'key-conflict', keys: ['home.title'] },
          { code: 'key-collision', keys: ['home.a.b'] },
        ]);
        expect((await derive({ ...input, probe: probeFactory(), diagnostics: { ignore: ['*:home.title', 'home.a.*'] } })).diagnostics).toEqual([]);
        expect((await derive({ ...input, probe: probeFactory(), diagnostics: { checks: { 'key-collision': 'off', 'key-conflict': 'off' } } })).diagnostics).toEqual([]);
      });

      it('ignores a key the extractor throws on in the reference', async () => {
        const picky = ((value: unknown, context: { key: string }) => {
          if (context.key === 'home.broken') throw new Error('unreadable');

          return extract!(value, context);
        }) as typeof extract;
        const input = {
          sanitizeLocales,
          extract: picky,
          config: { initLocale: 'en', loaders: [{ namespace: 'home', locale: 'en', loader: loader({ broken: '{', title: 'Hi' }) }] },
        };

        expect((await derive({ ...input, probe: probeFactory() })).diagnostics.map(({ code, locale, keys }) => ({ code, locale, keys }))).toEqual([
          { code: 'extractor-threw', locale: 'en', keys: ['home.broken'] },
        ]);
        expect((await derive({ ...input, probe: probeFactory(), diagnostics: { ignore: ['*:home.*'] } })).diagnostics).toEqual([]);
      });

      it('never turns off what keeps the previous artifact', async () => {
        const collection = await derive({
          probe: probeFactory(),
          sanitizeLocales,
          extract: null,
          config: { initLocale: 'en', loaders: [{ namespace: 'home', locale: 'en', loader: async () => { throw new Error('down'); } }] },
          diagnostics: { checks: { 'loader-threw': 'off', 'no-keys': 'off' } as never },
        });

        expect(collection.diagnostics.map(({ code, locale }) => ({ code, locale }))).toEqual([{ code: 'loader-threw', locale: 'en' }, { code: 'no-keys', locale: 'en' }]);
      });
    });

    describe('the plural branches', () => {
      type Stated = { param?: string; kind?: string; branches: string[]; fallback?: string };

      // A message states its selectors as JSON, as a parser would report them.
      const selectorsOf = (kinds?: string[]) => Object.assign(vi.fn((value: unknown) => {
        if (value === 'unreadable') throw new Error('unreadable');
        if (value === 'shapeless') return [{ param: 'n' }];

        return typeof value === 'string' && value.startsWith('[') ? JSON.parse(value) as unknown[] : [];
      }), kinds && { kinds });

      const message = (...selectors: Stated[]): string => JSON.stringify(selectors.map((selector) => ({ param: 'n', kind: 'plural', ...selector })));

      const check = (catalogues: Record<string, Record<string, unknown>>, input: Partial<DeriveInput> = {}) => derive({
        probe: probeFactory(),
        sanitizeLocales,
        extract: null,
        extractSelectors: selectorsOf(['plural', 'ordinal', 'select']),
        config: { initLocale: Object.keys(catalogues)[0], loaders: Object.keys(catalogues).map((locale) => ({ namespace: 'shop', locale, loader: loader(catalogues[locale]) })) },
        diagnostics: { checks: { 'key-missing': 'off', 'key-extra': 'off' } },
        ...input,
      });

      it('takes an extractor as the core types it', async () => {
        // Typed by the core's contract, which `derive` reads structurally.
        const typed: Parser.ExtractSelectors = Object.assign(
          (): readonly Parser.Selector[] => [{ param: 'n', kind: 'plural', branches: ['one', '*'], fallback: '*' }],
          { kinds: ['plural'] as const },
        );
        const extractSelectors: ExtractSelectors = typed;

        expect(of(await check({ cs: { items: 'x' } }, { extractSelectors }), 'plural-missing')).toEqual([
          "1 message of 'cs' states a plural without a branch for every category 'cs' has, so such a count renders through the selector's catch-all or the format's own fallback unless a branch states its exact number: 'shop.items' (n: few, many).",
        ]);
      });

      it('reports a category of the locale no branch covers, in each locale by its own rules', async () => {
        const icu = message({ branches: ['one', 'other'], fallback: 'other' });
        const collection = await check({ en: { items: icu }, cs: { items: icu }, ja: { items: message({ branches: ['other'], fallback: 'other' }) } });

        expect(collection.diagnostics).toEqual([{
          code: 'plural-missing',
          locale: 'cs',
          keys: ['shop.items'],
          message: "1 message of 'cs' states a plural without a branch for every category 'cs' has, so such a count renders through the selector's catch-all or the format's own fallback unless a branch states its exact number: 'shop.items' (n: few, many).",
        }]);
      });

      it('reads the reference locale too, and a locale alone', async () => {
        const collection = await check({ cs: { items: message({ branches: ['one', 'few', 'other'], fallback: 'other' }) } });

        expect(of(collection, 'plural-missing')).toEqual([
          "1 message of 'cs' states a plural without a branch for every category 'cs' has, so such a count renders through the selector's catch-all or the format's own fallback unless a branch states its exact number: 'shop.items' (n: many).",
        ]);
      });

      it('takes `other` as covered by a catch-all that is no category of the locale, and by no other', async () => {
        const collection = await check({
          en: {
            // MessageFormat 2: the nameless catch-all.
            nameless: message({ branches: ['one', '*'], fallback: '*' }),
            // Fluent: the default variant is a category itself.
            named: message({ branches: ['other', 'one'], fallback: 'one' }),
            category: message({ branches: ['one'], fallback: 'one' }),
            // Curly: no catch-all among the branches.
            none: message({ branches: ['one', 'other'] }),
            bare: message({ branches: ['one'] }),
            // A catch-all covers `other` alone.
            alone: message({ branches: ['*'], fallback: '*' }),
          },
        });

        expect(collection.diagnostics.map(({ keys }) => keys)).toEqual([['shop.alone', 'shop.bare', 'shop.category']]);
        expect(collection.diagnostics[0].message).toContain("'shop.alone' (n: one), 'shop.bare' (n: other), 'shop.category' (n: other)");
      });

      it('takes an exact number as covering no category', async () => {
        const collection = await check({
          en: {
            icu: message({ branches: ['=0', '=1', 'other'], fallback: 'other' }),
            bare: message({ branches: ['0', '1', 'other'], fallback: 'other' }),
          },
        });

        expect(collection.diagnostics[0].message).toContain("'shop.bare' (n: one), 'shop.icu' (n: one)");
      });

      it('reads an ordinal by the ordinal rules, and leaves a select alone', async () => {
        const collection = await check({
          en: {
            place: message({ param: 'place', kind: 'ordinal', branches: ['one', 'two', 'other'], fallback: 'other' }),
            cardinal: message({ branches: ['one', 'other'], fallback: 'other' }),
            gender: message({ param: 'gender', kind: 'select', branches: ['female'] }),
            unknown: message({ kind: 'range', branches: [] }),
          },
        });

        expect(of(collection, 'plural-missing')).toEqual([
          "1 message of 'en' states a plural without a branch for every category 'en' has, so such a count renders through the selector's catch-all or the format's own fallback unless a branch states its exact number: 'shop.place' (place, ordinal: few).",
        ]);
      });

      it('names each selector of a message once, a nested one among them', async () => {
        const inner = { param: 'm', branches: ['one', 'other'], fallback: 'other', when: [{ param: 'n', branch: 'one' }] };
        const collection = await check({ cs: { both: message({ branches: ['one', 'few', 'many', 'other'], fallback: 'other' }, inner, inner, { branches: ['other'] }) } });

        expect(collection.diagnostics[0].message).toContain("'shop.both' (m: few, many; n: one, few, many).");
      });

      it('checks only the kinds the parser says it reports', async () => {
        const catalogues = { en: { place: message({ kind: 'ordinal', branches: ['other'] }), items: message({ branches: ['other'] }) } };

        expect((await check(catalogues, { extractSelectors: selectorsOf(['plural']) })).diagnostics[0].keys).toEqual(['shop.items']);
        expect((await check(catalogues, { extractSelectors: selectorsOf() })).diagnostics[0].keys).toEqual(['shop.items', 'shop.place']);

        const selects = selectorsOf(['select']);

        expect((await check(catalogues, { extractSelectors: selects })).diagnostics).toEqual([]);
        expect(selects).not.toHaveBeenCalled();
      });

      it('checks nothing without an extractor, nor while the check is off, and says nothing of it', async () => {
        const catalogues = { cs: { items: message({ branches: ['one'] }) } };
        const extractSelectors = selectorsOf(['plural']);

        expect((await check(catalogues, { extractSelectors: null })).diagnostics).toEqual([]);
        expect((await check(catalogues, { extractSelectors: undefined })).diagnostics).toEqual([]);
        expect((await check(catalogues, { extractSelectors, diagnostics: { checks: { 'plural-missing': 'off' } } })).diagnostics).toEqual([]);
        expect(extractSelectors).not.toHaveBeenCalled();
      });

      it('reads no ignored key', async () => {
        const extractSelectors = selectorsOf(['plural']);
        const collection = await check({ cs: { items: message({ branches: ['one'] }), cart: message({ branches: ['one'] }) } }, { extractSelectors, diagnostics: { ignore: ['cs:shop.items'] } });

        expect(collection.diagnostics.map(({ keys }) => keys)).toEqual([['shop.cart']]);
        expect(extractSelectors).toHaveBeenCalledTimes(1);
        expect(extractSelectors).toHaveBeenCalledWith(message({ branches: ['one'] }), { key: 'shop.cart', locale: 'cs' });
      });

      it('reports a message the extractor cannot read, and one it reports no selector list for', async () => {
        const collection = await check({ en: { odd: 'unreadable', shapeless: 'shapeless', fine: message({ branches: ['one', 'other'] }) } });

        expect(collection.diagnostics.map(({ code, locale, keys, message: text }) => ({ code, locale, keys, text }))).toEqual([{
          code: 'extractor-threw',
          locale: 'en',
          keys: ['shop.odd', 'shop.shapeless'],
          text: "The selector extractor threw on, or returned no selector list for, 2 keys in 'en', so their plural branches were not checked: 'shop.odd', 'shop.shapeless'.",
        }]);
        expect((collection.diagnostics[0].cause as Error).message).toBe('unreadable');
      });

      it('leaves a locale Intl has no plural rules for unchecked, and says so once', async () => {
        const stated = message({ branches: ['one'] });
        const collection = await check({ en: { fine: message({ branches: ['one', 'other'] }) }, tlh: { items: stated, cart: stated, plain: 'text' }, 'not a locale': { items: stated } });

        expect(collection.diagnostics.map(({ code, locale, message: text }) => ({ code, locale, text }))).toEqual([
          { code: 'locale-unchecked', locale: 'tlh', text: "`Intl.PluralRules` has no rules for 'tlh', so the plural branches of its messages were not checked." },
          { code: 'locale-unchecked', locale: 'not a locale', text: "`Intl.PluralRules` has no rules for 'not a locale', so the plural branches of its messages were not checked." },
        ]);
      });

      it('reports a selector extractor that was asked for and not read', async () => {
        const collection = await check({ en: { title: 'A' } }, { extractSelectors: null, selectorsFailure: { message: "'parser' has no 'extractSelectorsFactory' export." } });

        expect(collection.diagnostics).toEqual([{ code: 'extractor-unreadable', message: "'parser' has no 'extractSelectorsFactory' export. Plural branches stay unchecked." }]);
      });
    });
  });

  describe('through the core\'s resolveLoaders', () => {
    const run = (config: any, extra: Record<string, unknown> = {}) => derive({
      probe: probeFactory(),
      sanitizeLocales,
      resolveLoaders: resolveLoaders as any,
      extract: null,
      config,
      ...extra,
    });

    const codes = ({ diagnostics }: { diagnostics: { code: string }[] }) => diagnostics.map(({ code }) => code);

    it('expands a loader that lists several locales and namespaces', async () => {
      const seen: unknown[] = [];
      const collection = await run({
        initLocale: 'en',
        loaders: [{
          namespace: ['home', 'about'],
          locale: ['en', 'cs'],
          loader: async (props: any) => {
            seen.push(props);

            return { title: `${props.locale}/${props.namespace}` };
          },
        }],
      }, { checkLocales: false });

      expect(collection.entries.map(({ key, value }) => [key, value]).sort()).toEqual([
        ['about.title', 'en/about'],
        ['home.title', 'en/home'],
      ]);
      expect(seen).toEqual([
        { locale: 'en', namespace: 'home', route: '/', params: {} },
        { locale: 'en', namespace: 'about', route: '/', params: {} },
      ]);
      expect(codes(collection)).toEqual([]);
    });

    it('reports the keys another locale lacks, and those only it has', async () => {
      const keys = (count: number, prefix: string) => Object.fromEntries(Array.from({ length: count }, (_, i) => [`${prefix}${String(i).padStart(2, '0')}`, 'x']));
      const collection = await run({
        initLocale: 'en',
        loaders: [
          { namespace: 'n', locale: 'en', loader: async () => ({ ...keys(14, 'k'), shared: 'x' }) },
          { namespace: 'n', locale: 'cs', loader: async () => ({ ...keys(2, 'k'), shared: 'x', only: 'x' }) },
          { namespace: 'n', locale: 'de', loader: async () => ({ ...keys(14, 'k'), shared: 'x' }) },
        ],
      });

      expect(collection.entries).toHaveLength(15);
      expect(codes(collection)).toEqual(['key-missing', 'key-extra']);

      const [missing, extra] = collection.diagnostics;

      expect(missing.message).toBe("'cs' lacks 12 keys the reference 'en' has: 'n.k02', 'n.k03', 'n.k04', 'n.k05', 'n.k06', 'n.k07', 'n.k08', 'n.k09', 'n.k10', 'n.k11' and 2 more.");
      expect(extra.message).toBe("'cs' has 1 key 'en' lacks, so no type names them: 'n.only'.");
    });

    it('says a missing key renders from the fallback locale', async () => {
      const collection = await run({
        initLocale: 'cs',
        fallbackLocale: 'en',
        loaders: [
          { namespace: 'n', locale: 'cs', loader: async () => ({ a: 'x', b: 'x' }) },
          { namespace: 'n', locale: 'en', loader: async () => ({ a: 'x', b: 'x' }) },
          { namespace: 'n', locale: 'de', loader: async () => ({ a: 'x' }) },
        ],
      });

      expect(collection.diagnostics.map(({ message }) => message)).toEqual(["'de' lacks 1 key the reference 'cs' has: 'n.b'. They render from 'en'."]);
    });

    it('reads the fallback of each locale from the core', async () => {
      const lists: Record<string, string[]> = { sk: ['cs', 'en'], de: ['en'], en: [], cs: ['en'] };
      const collection = await deriveWith({
        probe: probeFactory(),
        sanitizeLocales,
        resolveLoaders: resolveLoaders as DeriveInput['resolveLoaders'],
        matchLocale,
        fallbackLocales: (locale) => lists[locale],
        extract: null,
        config: {
          fallbackLocale: { sk: ['cs', 'en'], '*': 'en' },
          loaders: [
            { namespace: 'n', locale: 'en', loader: async () => ({ a: 'x', b: 'x', c: 'x' }) },
            { namespace: 'n', locale: 'cs', loader: async () => ({ a: 'x', b: 'x', only: 'x' }) },
            { namespace: 'n', locale: 'sk', loader: async () => ({ a: 'x' }) },
            { namespace: 'n', locale: 'de', loader: async () => ({ a: 'x', only: 'x' }) },
          ],
        },
      });

      expect(collection.referenceLocale).toBe('en');
      expect(collection.diagnostics.filter(({ code }) => code === 'key-missing').map(({ message }) => message)).toEqual([
        "'cs' lacks 1 key the reference 'en' has: 'n.c'. They render from 'en'.",
        "'sk' lacks 2 keys the reference 'en' has: 'n.b', 'n.c'. They render from 'cs' or 'en'.",
        "'de' lacks 2 keys the reference 'en' has: 'n.b', 'n.c'. They render from 'en'.",
      ]);
    });

    it('leaves a locale whose loader threw uncompared, and writes the schema', async () => {
      const collection = await run({
        initLocale: 'en',
        loaders: [
          { namespace: 'n', locale: 'en', loader: async () => ({ a: 'x' }) },
          { namespace: 'n', locale: 'cs', loader: async () => { throw new Error('offline'); } },
          { namespace: 'm', locale: 'cs', loader: async () => ({ other: 'x' }) },
        ],
      });

      expect(codes(collection)).toEqual(['locale-unchecked']);
      expect(collection.diagnostics[0].message).toBe("The 'cs' > 'n' loader threw, so 'cs' was not compared with 'en'.");
      expect(collection.diagnostics[0].locale).toBe('cs');
      expect(collection.entries.map(({ key }) => key)).toEqual(['n.a']);
    });

    it('compares nothing when the reference itself is short of keys', async () => {
      const collection = await run({
        initLocale: 'en',
        loaders: [
          { namespace: 'n', locale: 'en', loader: async () => ({ a: 'x' }) },
          { namespace: 'm', locale: 'en', loader: async () => { throw new Error('offline'); } },
          { namespace: 'm', locale: 'cs', loader: async () => ({ b: 'x' }) },
        ],
      });

      expect(codes(collection)).toEqual(['loader-threw']);
    });

    it('does not compare a locale that is only seeded', async () => {
      const collection = await run({
        initLocale: 'en',
        translations: { en: { lang: { en: 'English', cs: 'Čeština' } }, de: { lang: { de: 'Deutsch' } } },
        loaders: [{ namespace: 'n', locale: 'en', loader: async () => ({ a: 'x' }) }],
      });

      expect(codes(collection)).toEqual([]);
    });

    it('compares the keys the core holds, array items included', async () => {
      const collection = await run({
        initLocale: 'en',
        loaders: [
          { namespace: 'n', locale: 'en', loader: async () => ({ bullets: ['a', 'b', 'c'] }) },
          { namespace: 'n', locale: 'cs', loader: async () => ({ bullets: ['a', 'b'] }) },
        ],
      });

      expect(collection.diagnostics.map(({ message }) => message)).toEqual(["'cs' lacks 1 key the reference 'en' has: 'n.bullets.2'."]);
    });

    it('runs every locale at once, so one deadline bounds them all', async () => {
      // The reference's loader settles only once the other locale's has
      // started: run one after the other, the collection would miss the
      // deadline instead.
      let started = (): void => {};
      const other = new Promise<void>((resolve) => {
        started = resolve;
      });

      const collection = await run({
        initLocale: 'en',
        loaders: [
          { namespace: 'n', locale: 'en', loader: async () => { await other; return { a: 'x' }; } },
          { namespace: 'n', locale: 'cs', loader: () => { started(); return new Promise(() => {}); } },
        ],
      }, { deadline: 1_000 });

      expect(codes(collection)).toEqual(['locale-unchecked']);
      expect(collection.entries.map(({ key }) => key)).toEqual(['n.a']);
    });
    it('leaves a locale whose catalogue the core cannot take uncompared, and writes the schema', async () => {
      const probe = probeFactory();
      const add = probe.addTranslations.bind(probe);

      probe.addTranslations = (input: any) => {
        if (input.cs) throw new Error('malformed');

        add(input);
      };

      const collection = await derive({
        probe,
        sanitizeLocales,
        extract: null,
        config: {
          initLocale: 'en',
          loaders: [
            { namespace: 'n', locale: 'en', loader: async () => ({ a: 'x' }) },
            { namespace: 'n', locale: 'cs', loader: async () => ({ a: null }) },
          ],
        },
      });

      expect(collection.diagnostics.map(({ code, locale, message }) => [code, locale, message])).toEqual([
        ['locale-unchecked', 'cs', "The 'cs' catalogue could not be applied, so 'cs' was not compared with 'en'."],
      ]);
      expect(collection.entries.map(({ key }) => key)).toEqual(['n.a']);
    });

    it('names only the missing keys the fallback locale has', async () => {
      const collection = await run({
        initLocale: 'en',
        fallbackLocale: 'de',
        loaders: [
          { namespace: 'n', locale: 'en', loader: async () => ({ a: 'x', b: 'x', c: 'x' }) },
          { namespace: 'n', locale: 'de', loader: async () => ({ a: 'x', b: 'x' }) },
          { namespace: 'n', locale: 'fr', loader: async () => ({ a: 'x' }) },
        ],
      });

      expect(collection.diagnostics.map(({ message }) => message)).toEqual([
        "'de' lacks 1 key the reference 'en' has: 'n.c'.",
        "'fr' lacks 2 keys the reference 'en' has: 'n.b', 'n.c'. 1 of them render from 'de'.",
      ]);
    });
  });

  describe('a loader that cannot run outside the app', () => {
    const requestStore = async () => {
      throw new Error('Could not get the request store. This is an internal error.');
    };

    const withParams = async ({ params }: { params: Record<string, string> }) => {
      if (!params.slug) throw new Error('No slug.');

      return { title: 'x' };
    };

    const run = (config: any) => derive({ probe: probeFactory(), sanitizeLocales, extract: null, config: { initLocale: 'en', ...config } });

    it('skips a loader that needs a request, and writes the rest', async () => {
      const collection = await run({
        loaders: [
          { namespace: 'home', locale: 'en', loader: loader({ title: 'x' }) },
          { namespace: 'post', locale: 'en', cache: false, loader: requestStore },
        ],
      });

      expect(collection.entries.map(({ key }) => key)).toEqual(['home.title']);
      expect(collection.skipped).toEqual([{ namespace: 'post', whole: false }]);
      expect(collection.diagnostics).toEqual([{
        code: 'loader-skipped',
        message: "The 'post' loader calls a SvelteKit remote function, which runs only inside a request ('en'), so any key under 'post' is accepted and its payload is not checked.",
      }]);
    });

    it('skips a loader whose routes capture params', async () => {
      const collection = await run({
        loaders: [
          { namespace: 'home', locale: 'en', loader: loader({ title: 'x' }) },
          { namespace: 'post', locale: 'en', routes: [/^\/blog\/(?<slug>[^/]+)$/], loader: withParams },
        ],
      });

      expect(collection.skipped).toEqual([{ namespace: 'post', whole: false }]);
      expect(collection.diagnostics).toEqual([{
        code: 'loader-skipped',
        message: "The 'post' loader cannot run outside the app ('en'), so any key under 'post' is accepted and its payload is not checked.",
        cause: new Error('No slug.'),
      }]);
    });

    it.each([
      ['the remote function first', ['en', 'cs']],
      ['the params first', ['cs', 'en']],
    ])('names a remote function only where every locale calls one: %s', async (_name, order) => {
      const loaders = {
        en: { namespace: 'post', locale: 'en', loader: requestStore },
        cs: { namespace: 'post', locale: 'cs', routes: [/^\/blog\/(?<slug>[^/]+)$/], loader: withParams },
      };
      const collection = await run({ loaders: order.map((locale) => loaders[locale as keyof typeof loaders]) });

      expect(collection.diagnostics).toEqual([{
        code: 'loader-skipped',
        message: `The 'post' loader cannot run outside the app (${order.map((locale) => `'${locale}'`).join(', ')}), so any key under 'post' is accepted and its payload is not checked.`,
        cause: new Error('No slug.'),
      }]);
    });

    it('still fails on any other throw, whatever the loader', async () => {
      const collection = await run({
        loaders: [{ namespace: 'post', locale: 'en', cache: false, loader: async () => { throw new Error('Offline.'); } }],
      });

      expect(collection.skipped ?? []).toEqual([]);
      expect(collection.diagnostics.map(({ code }) => code)).toContain('loader-threw');
    });

    it('types the namespace as one key under `preprocess: \'none\'`', async () => {
      const collection = await run({
        preprocess: 'none',
        loaders: [{ namespace: 'post', locale: 'en', loader: requestStore }],
      });

      expect(collection.skipped).toEqual([{ namespace: 'post', whole: true }]);
    });

    it('fails under a custom preprocess, which no key shape can be guessed for', async () => {
      const collection = await run({
        preprocess: (input: unknown) => input,
        loaders: [{ namespace: 'post', locale: 'en', loader: requestStore }],
      });

      expect(collection.diagnostics.map(({ code }) => code)).toContain('loader-threw');
    });

    it('fails on an empty namespace, whose keys carry no prefix to open', async () => {
      const collection = await run({ loaders: [{ namespace: '', locale: 'en', loader: requestStore }] });

      expect(collection.diagnostics.map(({ code }) => code)).toContain('loader-threw');
    });

    it('opens an empty namespace under `preprocess: \'none\'`, where it is the key', async () => {
      const collection = await run({ preprocess: 'none', loaders: [{ namespace: '', locale: 'en', loader: requestStore }] });

      expect(collection.skipped).toEqual([{ namespace: '', whole: true }]);
    });

    it('names each locale once, however many of its loaders were skipped', async () => {
      const collection = await run({
        loaders: [
          { namespace: 'post', locale: 'en', loader: requestStore },
          { namespace: 'post', locale: 'en', cache: false, loader: requestStore },
        ],
      });

      expect(collection.diagnostics[0].message).toContain("('en')");
    });

    it('writes a schema when every loader was skipped', async () => {
      const collection = await run({ loaders: [{ namespace: 'post', locale: 'en', loader: requestStore }] });

      expect(collection.diagnostics.map(({ code }) => code)).toEqual(['loader-skipped']);
    });

    it('still compares the other namespaces of the other locales', async () => {
      const collection = await run({
        loaders: [
          { namespace: 'home', locale: 'en', loader: loader({ title: 'x', lead: 'x' }) },
          { namespace: 'home', locale: 'cs', loader: loader({ title: 'x' }) },
          { namespace: 'post', locale: ['en', 'cs'], loader: requestStore },
        ],
      });

      expect(collection.diagnostics.map(({ code }) => code)).toEqual(['loader-skipped', 'key-missing']);
      expect(collection.diagnostics[1].message).toContain("'home.lead'");
    });
  });

  describe('on a 3.0 core, which has no resolveLoaders', () => {
    const run = (config: any) => derive({ probe: probeFactory(), sanitizeLocales, resolveLoaders: undefined, extract: null, config });

    it('reads the namespace under `key`, the only name that core knows', async () => {
      const collection = await run({
        initLocale: 'en',
        loaders: [
          { key: 'home', locale: 'en', loader: loader({ title: 'x' }) },
          { key: 'home', locale: 'cs', loader: loader({ title: 'x', only: 'x' }) },
        ],
      });

      expect(collection.entries.map(({ key }) => key)).toEqual(['home.title']);
      expect(collection.diagnostics.map(({ code }) => code)).toEqual(['key-extra']);
    });

    it('keys a loader without `key` under \'undefined\', as that core does', async () => {
      const collection = await run({
        initLocale: 'en',
        loaders: [{ locale: 'en', loader: loader({ title: 'x' }) }],
      });

      expect(collection.entries.map(({ key }) => key)).toEqual(['undefined.title']);
    });

    it.each([
      ['a `namespace`', { namespace: 'home', locale: 'en' }],
      ['an array of locales', { key: 'home', locale: ['en', 'cs'] }],
    ])('refuses a loader spelled for 3.1, with %s, and names the core it found', async (_, descriptor) => {
      const collection = await derive({
        probe: probeFactory(),
        sanitizeLocales,
        resolveLoaders: undefined,
        coreLocation: '/app/node_modules/@sveltekit-i18n/base/dist/index.js',
        extract: null,
        config: { initLocale: 'en', loaders: [{ ...descriptor, loader: loader({ title: 'x' }) }] },
      });

      expect(collection.entries).toEqual([]);
      expect(collection.diagnostics.map(({ code }) => code)).toEqual(['core-too-old']);
      expect(collection.diagnostics[0].message).toContain('/app/node_modules/@sveltekit-i18n/base/dist/index.js');
    });

    it('reads many loaders in bounded time', async () => {
      const probe = assigningProbe();
      const started = performance.now();

      await derive({
        probe,
        sanitizeLocales,
        resolveLoaders: undefined,
        extract: null,
        config: {
          initLocale: 'en',
          loaders: Array.from({ length: 20000 }, (_, i) => ({ key: `ns${i}`, locale: 'en', loader: loader({ k: 'v' }) })),
        },
      });

      expect(performance.now() - started).toBeLessThan(1000);
      expect(Object.keys(probe.translations.en)).toHaveLength(20000);
    });

    it('sanitizes a loader\'s locale once, as 3.1 loads it', async () => {
      // 3.0 sanitizes the requested locale a second time, so under a custom
      // `sanitizeLocales` that changes its own output it never runs this
      // loader; the schema types what the config states instead.
      const collection = await run({
        initLocale: 'en',
        sanitizeLocales: (locale: string) => ({ en: 'en-US' } as Record<string, string>)[locale] ?? locale.toLowerCase(),
        loaders: [{ key: 'home', locale: 'en', loader: loader({ title: 'x' }) }],
      });

      expect(collection.referenceLocale).toBe('en-US');
      expect(collection.entries.map(({ key }) => key)).toEqual(['home.title']);
    });
  });

  describe('documents', () => {
    type Node = { text?: unknown; children?: unknown };

    // A Slate-shaped detector: a non-empty list of elements, each holding a
    // non-empty `children` list of elements or text leaves.
    const slate = (value: unknown): string[] | null => {
      const leaves: string[] = [];
      const visit = (nodes: unknown, prefix: string, top: boolean): boolean => Array.isArray(nodes) && nodes.length > 0 && nodes.every((node: Node, index) => {
        if (!node || typeof node !== 'object') return false;
        if (!top && typeof node.text === 'string') return !!leaves.push(`${prefix}${index}.text`);

        return visit(node.children, `${prefix}${index}.children.`, false);
      });

      return visit(value, '', true) ? leaves : null;
    };

    // A second format: an object holding one markdown string.
    const markdown = (value: unknown): string[] | null => (
      value && typeof value === 'object' && typeof (value as { md?: unknown }).md === 'string' ? ['md'] : null
    );

    const SLATE = { from: '@fixture/slate', detect: slate };
    const MARKDOWN = { from: '@fixture/markdown', detect: markdown };

    // Names every `{{name}}` a message holds, as the curly extractor would.
    const extract = ((value: unknown) => (typeof value === 'string' ? [...value.matchAll(/\{\{(\w+)\}\}/g)].map(([, name]) => ({ name })) : [])) as any;

    const doc = (...texts: string[][]) => texts.map((paragraph) => ({ type: 'paragraph', children: paragraph.map((text) => ({ text })) }));

    const run = (config: any, input: Partial<DeriveInput> = {}) => derive({
      probe: probeFactory(),
      sanitizeLocales,
      extract,
      documents: [SLATE],
      ...input,
      config: { initLocale: 'en', ...config },
    });

    const codes = (collection: { diagnostics: { code: string }[] }) => collection.diagnostics.map(({ code }) => code);

    it('registers a seeded and a loaded document with the merged payload of its leaves', async () => {
      const collection = await run({
        translations: { en: { intro: { welcome: doc(['Hi {{name}}', ' and {{name}} of {{count}}'], ['plain']), title: 'Title' } } },
        loaders: [{ namespace: 'page', locale: 'en', loader: loader({ terms: doc(['Terms']) }) }],
      });

      expect(collection.diagnostics).toEqual([]);
      expect(collection.documents).toEqual([
        expect.objectContaining({ key: 'intro.welcome', params: [{ name: 'name' }, { name: 'count' }] }),
        expect.objectContaining({ key: 'page.terms', params: [] }),
      ]);
      // `t`'s keys are what they were: every leaf stays a key of its own.
      expect(collection.entries.map(({ key }) => key).sort()).toEqual([
        'intro.title',
        'intro.welcome.0.children.0.text',
        'intro.welcome.0.children.1.text',
        'intro.welcome.0.type',
        'intro.welcome.1.children.0.text',
        'intro.welcome.1.type',
        'page.terms.0.children.0.text',
        'page.terms.0.type',
      ]);

      const { contents } = emit(collection.entries, 'en', collection.skipped, collection.documents);

      expect(contents).toContain([
        'interface TranslationDocuments {',
        "  'intro.welcome': {",
        '    name: unknown;',
        '    count: unknown;',
        '  };',
        "  'page.terms': never;",
        '}',
      ].join('\n'));
      expect(contents).toContain([
        '    schema: TranslationSchema;',
        '    documents: TranslationDocuments;',
        '    tree: {',
      ].join('\n'));
      expect(contents.split('\n').some((line) => /^\s*(import|export)\b/.test(line))).toBe(false);
    });

    it('writes the same bytes as before when no document is recognised', async () => {
      const config = { translations: { en: { title: 'Hi {{name}}', list: ['a', 'b'], nested: { a: 'b' } } } };
      const without = await run(config, { documents: undefined });
      const withDetector = await run(config);

      expect(withDetector.documents ?? []).toEqual([]);
      expect(withDetector.diagnostics).toEqual([]);
      expect(emit(withDetector.entries, 'en', withDetector.skipped, withDetector.documents).contents).toBe(emit(without.entries, 'en', without.skipped).contents);
      expect(emit(without.entries, 'en', without.skipped, []).contents).toBe(emit(without.entries, 'en', without.skipped).contents);
    });

    it('leaves a document payload unchecked in keys-only mode', async () => {
      const collection = await run({ translations: { en: { welcome: doc(['Hi {{name}}']) } } }, { extract: null });

      expect(collection.documents).toEqual([expect.objectContaining({ key: 'welcome', params: null })]);
      expect(emit(collection.entries, 'en', [], collection.documents).contents).toContain("  'welcome': any;");
    });

    it('does not look for a document inside one', async () => {
      // A detector that takes any list would take the inner `children` too.
      const lists = (value: unknown) => (Array.isArray(value) ? ['0.children.0.text'] : null);
      const collection = await run({ translations: { en: { welcome: doc(['Hi']) } } }, { documents: [{ from: 'lists', detect: lists }] });

      expect(collection.documents?.map(({ key }) => key)).toEqual(['welcome']);
    });

    it('lets a string key win over a document of the same key, and says so', async () => {
      const collection = await run({ translations: { en: { intro: { welcome: doc(['Hi {{name}}']) }, 'intro.welcome': 'Hi' } } });

      expect(collection.documents ?? []).toEqual([]);
      expect(collection.entries.map(({ key }) => key)).toContain('intro.welcome');
      expect(collection.diagnostics).toEqual([{
        code: 'format-mismatch',
        message: "'intro.welcome' is a document of '@fixture/slate' and a string in 'en': the string key is typed, and the document is not registered.",
        locale: 'en',
        keys: ['intro.welcome'],
      }]);
    });

    it.each([
      ['a string', 'Terms', 'a string'],
      ['an object', { a: 'Terms' }, 'an object'],
      ['another format\'s document', { md: '**Terms**' }, "a document of '@fixture/markdown'"],
    ])('reports a document that another locale holds as %s', async (_, other, named) => {
      const collection = await run({
        loaders: [
          { namespace: 'page', locale: 'en', loader: loader({ title: 'x', terms: doc(['Terms of {{site}}', 'More']) }) },
          { namespace: 'page', locale: 'cs', loader: loader({ title: 'x', terms: other }) },
        ],
      }, { documents: [SLATE, MARKDOWN] });

      expect(collection.documents?.map(({ key }) => key)).toEqual(['page.terms']);
      expect(collection.diagnostics).toEqual([{
        code: 'format-mismatch',
        message: `'page.terms' is a document of '@fixture/slate' in 'en' and ${named} in 'cs'.`,
        locale: 'cs',
        keys: ['page.terms'],
      }]);
    });

    it.each([
      ['a string', 'Terms', 'a string'],
      ['an object', { a: 'Terms' }, 'an object'],
    ])('reports a document another locale holds where the reference holds %s', async (_, reference, named) => {
      const collection = await run({
        loaders: [
          { namespace: 'page', locale: 'en', loader: loader({ title: 'x', terms: reference }) },
          { namespace: 'page', locale: 'cs', loader: loader({ title: 'x', terms: doc(['Podmínky']) }) },
        ],
      });

      expect(collection.documents ?? []).toEqual([]);
      expect(collection.diagnostics).toEqual([{
        code: 'format-mismatch',
        message: `'page.terms' is ${named} in 'en' and a document of '@fixture/slate' in 'cs'.`,
        locale: 'cs',
        keys: ['page.terms'],
      }]);
    });

    it('compares no parameters of a document\'s leaves, which another locale orders its own way', async () => {
      const collection = await run({
        loaders: [
          { namespace: 'page', locale: 'en', loader: loader({ title: 'Hi {{name}}', terms: doc(['Hi {{name}}', ' you have {{count}}']) }) },
          { namespace: 'page', locale: 'cs', loader: loader({ title: 'Ahoj {{jmeno}}', terms: doc(['Máte {{count}}', ', {{name}}']) }) },
        ],
      });

      expect(collection.diagnostics).toEqual([expect.objectContaining({ code: 'param-mismatch', locale: 'cs', keys: ['page.title'] })]);
    });

    it('compares the parameters of a message whose key lies under a document\'s', async () => {
      const collection = await run({
        loaders: [
          { namespace: 'page', locale: 'en', loader: loader({ terms: doc(['Hi {{name}}']), 'terms.extra': 'Hi {{name}}' }) },
          { namespace: 'page', locale: 'cs', loader: loader({ terms: doc(['Ahoj {{jmeno}}']), 'terms.extra': 'Ahoj {{jmeno}}' }) },
        ],
      });

      expect(collection.diagnostics).toEqual([expect.objectContaining({ code: 'param-mismatch', locale: 'cs', keys: ['page.terms.extra'] })]);
    });

    it.each([
      ['a document of the other locale too', [{ type: 'link', url: '/cs/{{adresa}}', data: { code: 'ahoj' }, children: [{ text: 'Odkaz' }] }], []],
      ['no document in the other locale', { 0: { url: '/cs/{{adresa}}', data: { code: 'ahoj' } } }, ['format-mismatch']],
    ])('compares no parameters of what a document holds beside its text, %s', async (_, theirs, codes) => {
      const collection = await run({
        loaders: [
          { namespace: 'page', locale: 'en', loader: loader({ terms: [{ type: 'link', url: '/en/{{slug}}', data: { code: 'hi {{name}}' }, children: [{ text: 'Link' }] }] }) },
          { namespace: 'page', locale: 'cs', loader: loader({ terms: theirs }) },
        ],
      });

      expect(collection.diagnostics.map(({ code }) => code)).toEqual(codes);
    });

    it('compares the documents of two locales, not their leaves', async () => {
      const collection = await run({
        loaders: [
          { namespace: 'page', locale: 'en', loader: loader({ terms: doc(['Terms', 'More'], ['Even more']) }) },
          { namespace: 'page', locale: 'cs', loader: loader({ terms: doc(['Podmínky']) }) },
        ],
      });

      expect(collection.diagnostics).toEqual([]);
    });

    it('reports no empty text leaf of a document, in either locale, and still an empty message beside it', async () => {
      const collection = await run({
        loaders: [
          { namespace: 'page', locale: 'en', loader: loader({ terms: doc(['', 'Terms', '']), title: '' }) },
          { namespace: 'page', locale: 'cs', loader: loader({ terms: doc(['', 'Podmínky', '']), title: '' }) },
        ],
      });

      expect(collection.diagnostics.filter(({ code }) => code === 'message-empty').map(({ locale, keys }) => ({ locale, keys }))).toEqual([
        { locale: 'en', keys: ['page.title'] },
        { locale: 'cs', keys: ['page.title'] },
      ]);
    });

    it('reports an empty string of a locale that holds no document where the reference does', async () => {
      const collection = await run({
        loaders: [
          { namespace: 'page', locale: 'en', loader: loader({ terms: doc(['Terms']) }) },
          { namespace: 'page', locale: 'cs', loader: loader({ terms: { note: '' } }) },
        ],
      });

      expect(collection.diagnostics.find(({ code }) => code === 'message-empty')).toMatchObject({ locale: 'cs', keys: ['page.terms.note'] });
    });

    it('reports a document another locale lacks once, by its key', async () => {
      const collection = await run({
        loaders: [
          { namespace: 'page', locale: 'en', loader: loader({ title: 'x', terms: doc(['Terms', 'More']) }) },
          { namespace: 'page', locale: 'cs', loader: loader({ title: 'x' }) },
        ],
      });

      expect(collection.diagnostics).toEqual([{
        code: 'key-missing',
        message: "'cs' lacks 1 key the reference 'en' has: 'page.terms'.",
        locale: 'cs',
        keys: ['page.terms'],
      }]);
    });

    it('reports a document only another locale has once, by its key', async () => {
      const collection = await run({
        loaders: [
          { namespace: 'page', locale: 'en', loader: loader({ title: 'x' }) },
          { namespace: 'page', locale: 'cs', loader: loader({ title: 'x', terms: doc(['Podmínky', 'Více']) }) },
        ],
      });

      expect(collection.diagnostics).toEqual([{
        code: 'key-extra',
        message: "'cs' has 1 key 'en' lacks, so no type names them: 'page.terms'.",
        locale: 'cs',
        keys: ['page.terms'],
      }]);
    });

    it.each(['cs', 'en'])('compares no document of a namespace skipped in %s', async (skippedIn) => {
      const requestStore = async () => {
        throw new Error('Could not get the request store. This is an internal error.');
      };
      const post = (locale: string) => ({ namespace: 'post', locale, loader: locale === skippedIn ? requestStore : loader({ body: doc(['Body']) }) });
      const collection = await run({
        loaders: [{ namespace: 'home', locale: ['en', 'cs'], loader: loader({ title: 'x' }) }, post('en'), post('cs')],
      });

      expect(codes(collection)).toEqual(['loader-skipped']);
    });

    it('counts a missing document the fallback locale holds as rendered from it', async () => {
      const collection = await run({
        fallbackLocale: 'en',
        loaders: [
          { namespace: 'a', locale: 'en', loader: loader({ title: 'x', t: 'x', body: doc(['Body']) }) },
          { namespace: 'a', locale: 'cs', loader: loader({ title: 'x' }) },
        ],
      });

      expect(collection.diagnostics).toEqual([{
        code: 'key-missing',
        message: "'cs' lacks 2 keys the reference 'en' has: 'a.body', 'a.t'. They render from 'en'.",
        locale: 'cs',
        keys: ['a.body', 'a.t'],
      }]);
    });

    it('counts a missing document any locale of the fallback chain holds as rendered from it', async () => {
      const lists: Record<string, string[]> = { sk: ['cs', 'en'], cs: ['en'], en: [] };
      const collection = await run({
        fallbackLocale: { sk: ['cs', 'en'], '*': 'en' },
        loaders: [
          { namespace: 'a', locale: 'en', loader: loader({ title: 'x', body: doc(['Body']) }) },
          { namespace: 'a', locale: 'cs', loader: loader({ title: 'x', intro: doc(['Úvod']) }) },
          { namespace: 'a', locale: 'sk', loader: loader({ title: 'x' }) },
        ],
      }, { resolveLoaders: resolveLoaders as DeriveInput['resolveLoaders'], matchLocale, fallbackLocales: (locale) => lists[locale] ?? [] });

      expect(collection.diagnostics.filter(({ code }) => code === 'key-missing').map(({ message }) => message)).toEqual([
        "'cs' lacks 1 key the reference 'en' has: 'a.body'. They render from 'en'.",
        "'sk' lacks 1 key the reference 'en' has: 'a.body'. They render from 'cs' or 'en'.",
      ]);
    });

    it.each(['preserveArrays', 'none', () => ({})])('registers no document under preprocess %s, and says so', async (preprocess) => {
      const collection = await run({ preprocess, translations: { en: { welcome: doc(['Hi']) } } });

      expect(collection.documents ?? []).toEqual([]);
      expect(codes(collection)).toEqual(['documents-skipped']);
    });

    it('says nothing of preprocess when no detector is asked for', async () => {
      const collection = await run({ preprocess: 'preserveArrays', translations: { en: { welcome: doc(['Hi']) } } }, { documents: undefined });

      expect(collection.diagnostics).toEqual([]);
    });

    it('reads a value a detector throws on, or answers wrongly for, as no document', async () => {
      const picky = (value: unknown, { key }: { key: string }) => {
        if (key === 'thrown') throw new Error('unreadable');
        if (key === 'wrong') return [1] as any;

        return slate(value);
      };
      const collection = await run({ translations: { en: { thrown: doc(['a']), wrong: doc(['b']), fine: doc(['c']) } } }, { documents: [{ from: '@fixture/picky', detect: picky }] });

      expect(collection.documents?.map(({ key }) => key)).toEqual(['fine']);
      expect(collection.diagnostics).toEqual([{
        code: 'extractor-threw',
        locale: 'en',
        keys: ['thrown', 'wrong'],
        message: "The '@fixture/picky' document detector threw on, or returned neither null nor a list of leaves for, 2 values, so they are no documents: 'thrown', 'wrong'.",
        cause: new Error('unreadable'),
      }]);
    });

    it('leaves out a detector failure on a key the ignore patterns name', async () => {
      const picky = (value: unknown, { key }: { key: string }) => (key.endsWith('.doc') ? 42 as any : slate(value));
      const config = { translations: { en: { home: { doc: doc(['a']) }, page: { doc: doc(['b']) } } } };
      const documents = [{ from: '@fixture/picky', detect: picky }];

      expect((await run(config, { documents })).diagnostics.map(({ code, keys }) => ({ code, keys }))).toEqual([
        { code: 'extractor-threw', keys: ['home.doc', 'page.doc'] },
      ]);
      expect((await run(config, { documents, diagnostics: { ignore: ['*:home.*', '*:page.*'] } })).diagnostics).toEqual([]);
      expect((await run(config, { documents, diagnostics: { ignore: ['*:home.*'] } })).diagnostics.map(({ code, keys, message }) => ({ code, keys, message }))).toEqual([
        { code: 'extractor-threw', keys: ['page.doc'], message: "The '@fixture/picky' document detector threw on, or returned neither null nor a list of leaves for, 1 value, so it is no document: 'page.doc'." },
      ]);
    });

    it('reports a detector that fails on every value once per locale', async () => {
      const catalogue = { n: Object.fromEntries(Array.from({ length: 11 }, (_, index) => [`k${index}`, { v: 'x' }])) };
      const keys = ['page', 'page.n', ...Array.from({ length: 11 }, (_, index) => `page.n.k${index}`)].sort();
      const named = "'page', 'page.n', 'page.n.k0', 'page.n.k1', 'page.n.k10', 'page.n.k2', 'page.n.k3', 'page.n.k4', 'page.n.k5', 'page.n.k6' and 3 more";
      const collection = await run({
        loaders: [{ namespace: 'page', locale: ['en', 'cs'], loader: loader(catalogue) }],
      }, { documents: [{ from: 'lazy', detect: () => undefined as any }] });

      expect(collection.diagnostics).toEqual([
        { code: 'extractor-threw', locale: 'en', keys, message: `The 'lazy' document detector threw on, or returned neither null nor a list of leaves for, 13 values, so they are no documents: ${named}.` },
        { code: 'extractor-threw', locale: 'cs', keys, message: `The 'lazy' document detector threw on, or returned neither null nor a list of leaves for, 13 values in 'cs', so they are no documents: ${named}.` },
      ]);
    });

    it('passes the key and the locale to the detector', async () => {
      const seen: unknown[] = [];

      await run({ translations: { en: { a: { b: ['x'] } } } }, { documents: [{ from: 'x', detect: (_: unknown, context: unknown) => { seen.push(context); return null; } }] });

      expect(seen).toEqual([{ key: 'a', locale: 'en' }, { key: 'a.b', locale: 'en' }]);
    });

    it('reports a detector that could not be read and keeps the rest', async () => {
      const collection = await run({ translations: { en: { welcome: doc(['Hi']) } } }, {
        documentsFailures: [{ message: "'@fixture/gone' could not be read." }],
      });

      expect(collection.documents?.map(({ key }) => key)).toEqual(['welcome']);
      expect(collection.diagnostics).toEqual([{ code: 'extractor-unreadable', message: "'@fixture/gone' could not be read. Its documents are not registered." }]);
    });

    it('counts a missing key as rendered only where the fallback holds it in kind', async () => {
      const collection = await run({
        fallbackLocale: { sk: 'cs', '*': 'en' },
        loaders: [
          { namespace: 'a', locale: 'en', loader: loader({ title: 'x', s: 'str', body: doc(['Body']) }) },
          { namespace: 'a', locale: 'cs', loader: loader({ title: 'x', s: doc(['Dokument']), body: 'text' }) },
          { namespace: 'a', locale: 'sk', loader: loader({ title: 'x' }) },
        ],
      }, { resolveLoaders: resolveLoaders as DeriveInput['resolveLoaders'], matchLocale, fallbackLocales: (locale) => (locale === 'sk' ? ['cs'] : []) });

      expect(collection.diagnostics.filter(({ code }) => code === 'key-missing').map(({ message }) => message)).toEqual([
        "'sk' lacks 2 keys the reference 'en' has: 'a.body', 'a.s'.",
      ]);
    });

    it('counts no document of a fallback locale whose catalogue could not be applied', async () => {
      const probe = probeFactory();
      const add = probe.addTranslations.bind(probe);

      probe.addTranslations = (input: any) => {
        if (input && Object.hasOwn(input, 'cs')) throw new Error('unappliable');

        add(input);
      };

      const collection = await run({
        loaders: [
          { namespace: 'a', locale: 'en', loader: loader({ title: 'x', body: doc(['Body']) }) },
          { namespace: 'a', locale: 'cs', loader: loader({ title: 'x', body: doc(['Tělo']) }) },
          { namespace: 'a', locale: 'sk', loader: loader({ title: 'x' }) },
        ],
      }, { probe, fallbackLocales: (locale) => (locale === 'sk' ? ['cs'] : []) });

      expect(collection.diagnostics.filter(({ code }) => code === 'key-missing').map(({ message }) => message)).toEqual([
        "'sk' lacks 1 key the reference 'en' has: 'a.body'.",
      ]);
    });

    it('counts the seeds of a fallback locale whose catalogue could not be applied', async () => {
      const probe = probeFactory();
      const add = probe.addTranslations.bind(probe);

      probe.addTranslations = (input: any) => {
        if (input && Object.hasOwn(input, 'cs') && Object.hasOwn(input.cs, 'a')) throw new Error('unappliable');

        add(input);
      };

      const collection = await run({
        translations: { en: { seeded: { s: 'x', body: doc(['Body']) } }, cs: { seeded: { s: 'x', body: doc(['Tělo']) } } },
        loaders: [
          { namespace: 'a', locale: 'en', loader: loader({ title: 'x' }) },
          { namespace: 'a', locale: 'cs', loader: loader({ title: 'x', body: doc(['Tělo']) }) },
          { namespace: 'a', locale: 'sk', loader: loader({ title: 'x' }) },
        ],
      }, { probe, fallbackLocales: (locale) => (locale === 'sk' ? ['cs'] : []) });

      expect(collection.diagnostics.filter(({ code }) => code === 'key-missing').map(({ message }) => message)).toEqual([
        "'sk' lacks 2 keys the reference 'en' has: 'seeded.body', 'seeded.s'. They render from 'cs'.",
      ]);
    });

    it('looks past a fallback holding a value that is no string under a document key, as the extension does', async () => {
      const lists: Record<string, string[]> = { sk: ['cs', 'en'], cs: ['en'], en: [] };
      const collection = await run({
        fallbackLocale: { sk: ['cs', 'en'], '*': 'en' },
        loaders: [
          { namespace: 'a', locale: 'en', loader: loader({ title: 'x', body: doc(['Body']) }) },
          { namespace: 'a', locale: 'cs', loader: loader({ title: 'x', body: 0 }) },
          { namespace: 'a', locale: 'sk', loader: loader({ title: 'x' }) },
        ],
      }, { resolveLoaders: resolveLoaders as DeriveInput['resolveLoaders'], matchLocale, fallbackLocales: (locale) => lists[locale] ?? [] });

      expect(collection.diagnostics.filter(({ code }) => code === 'key-missing').map(({ message }) => message)).toEqual([
        "'sk' lacks 1 key the reference 'en' has: 'a.body'. They render from 'cs' or 'en'.",
      ]);
    });

    it('counts no document of a fallback that holds a string under the same key, which the extension reads first', async () => {
      const collection = await run({
        fallbackLocale: { sk: 'cs', '*': 'en' },
        loaders: [
          { namespace: 'a', locale: 'en', loader: loader({ title: 'x', p: { body: doc(['Body']) } }) },
          { namespace: 'a', locale: 'cs', loader: loader({ title: 'x', p: { body: doc(['Tělo']) }, 'p.body': 'text' }) },
          { namespace: 'a', locale: 'sk', loader: loader({ title: 'x' }) },
        ],
      }, { resolveLoaders: resolveLoaders as DeriveInput['resolveLoaders'], matchLocale, fallbackLocales: (locale) => (locale === 'sk' ? ['cs'] : []) });

      expect(collection.diagnostics.filter(({ code }) => code === 'key-missing').map(({ message }) => message)).toEqual([
        "'sk' lacks 1 key the reference 'en' has: 'a.p.body'.",
      ]);
    });

    it('reports no mismatch between two locales that hold a document and a string under one key alike', async () => {
      const catalogue = { title: 'x', a: { b: doc(['Hi']) }, 'a.b': 'Hi' };
      const collection = await run({ loaders: [{ namespace: 'page', locale: ['en', 'cs'], loader: loader(catalogue) }] });

      expect(collection.diagnostics).toEqual([{
        code: 'format-mismatch',
        message: "'page.a.b' is a document of '@fixture/slate' and a string in 'en': the string key is typed, and the document is not registered.",
        locale: 'en',
        keys: ['page.a.b'],
      }]);
    });

    it('registers no document under a namespace skipped in the reference, whose keys the schema leaves open', async () => {
      const requestStore = async () => {
        throw new Error('Could not get the request store. This is an internal error.');
      };
      const collection = await run({
        translations: { en: { post: { body: doc(['Hi {{name}}']) } } },
        loaders: [{ namespace: 'home', locale: 'en', loader: loader({ title: 'x' }) }, { namespace: 'post', locale: 'en', loader: requestStore }],
      });

      expect(collection.documents ?? []).toEqual([]);
      expect(codes(collection)).toEqual(['loader-skipped']);
    });

    it('leaves a document payload unchecked when its detector names a leaf that is no key', async () => {
      const collection = await run({ translations: { en: { welcome: doc(['Hi {{name}}']) } } }, { documents: [{ from: 'nope', detect: (value: unknown) => (slate(value) ? ['nope'] : null) }] });

      expect(collection.documents).toEqual([expect.objectContaining({ key: 'welcome', params: null })]);
    });

    it('reads keys thousands of segments deep with a detector in time linear in the catalogue', async () => {
      // Each key one level below the last: a cost per prefix of each key
      // is cubic in the depth here.
      const depth = 2000;
      const chain = (text: string) => {
        const root: Record<string, unknown> = {};
        let node = root;

        for (let level = 0; level < depth; level += 1) {
          node.v = `${text} ${level}`;
          node = (node.n = {});
        }

        return root;
      };
      // The core's own flattening: the suite's probe is quadratic in the keys.
      const translations: Record<string, Record<string, unknown>> = {};
      const probe = {
        translations,
        addTranslations: (input: Record<string, unknown>) => Object.keys(input).forEach((locale) => {
          translations[locale] = { ...translations[locale], ...toDotNotation(input[locale] as Record<string, unknown>) };
        }),
      };
      const started = performance.now();
      // Loaded, not seeded: a locale only seeded is not compared.
      const collection = await run({
        loaders: [
          { namespace: 'page', locale: 'en', loader: loader({ deep: chain('en'), welcome: doc(['Hi']) }) },
          { namespace: 'page', locale: 'cs', loader: loader({ deep: chain('cs'), welcome: doc(['Ahoj']) }) },
        ],
      }, { probe: probe });

      expect(collection.documents?.map(({ key }) => key)).toEqual(['page.welcome']);
      expect(collection.diagnostics).toEqual([]);
      // Measured at 5 s with a cost per prefix of each key, at under 0.1 s without.
      expect(performance.now() - started).toBeLessThan(1500);
    });
  });
});

describe('the diagnostics option', () => {
  const found: Diagnostic.T[] = [
    { code: 'key-missing', locale: 'cs', keys: ['b'], message: 'cs lacks b' },
    { code: 'message-empty', locale: 'en', keys: ['a'], message: 'en empty' },
    { code: 'key-duplicate', file: 'en.json', keys: ['a'], message: 'twice' },
    { code: 'key-extra', locale: 'cs', keys: ['c'], message: 'cs adds c' },
    { code: 'loader-threw', message: 'threw' },
    { code: 'key-missing', locale: 'cs', keys: ['a'], message: 'cs lacks a' },
  ];

  it('grades a check a warning, and what keeps the artifact an error', () => {
    expect(grade(found).map(({ code, severity }) => `${code}: ${severity}`)).toEqual([
      'loader-threw: error',
      'key-duplicate: warning',
      'key-missing: warning',
      'key-missing: warning',
      'key-extra: warning',
      'message-empty: warning',
    ]);
  });

  it('orders what it grades by locale, code and message, whatever order it was found in', () => {
    const order = grade(found).map(({ message }) => message);

    expect(order).toEqual(['threw', 'twice', 'cs lacks a', 'cs lacks b', 'cs adds c', 'en empty']);
    expect(grade([...found].reverse()).map(({ message }) => message)).toEqual(order);
  });

  it('grades by the level stated, and drops a check that is off', () => {
    const graded = grade(found, { checks: { 'key-missing': 'error', 'key-extra': 'off', 'message-empty': 'warn', 'loader-threw': 'off' } as never });

    expect(graded.map(({ code, severity }) => `${code}: ${severity}`)).toEqual([
      'loader-threw: error',
      'key-duplicate: warning',
      'key-missing: error',
      'key-missing: error',
      'message-empty: warning',
    ]);
  });

  it('grades every warning an error under strict, and still drops a check that is off', () => {
    const graded = grade(found, { strict: true, checks: { 'key-extra': 'off' } });

    expect(graded.map(({ severity }) => severity)).toEqual(['error', 'error', 'error', 'error', 'error']);
    expect(graded.some(({ code }) => code === 'key-extra')).toBe(false);
  });

  it('reads a level it does not know, and a prototype name, as a warning', () => {
    expect(levelOf({ checks: { 'key-missing': 'fatal' } as never })('key-missing')).toBe('warn');
    expect(levelOf({ checks: Object.create({ 'key-missing': 'off' }) as never })('key-missing')).toBe('warn');
    expect(levelOf()('key-missing')).toBe('warn');
  });

  it('matches an ignore pattern by locale and by wildcard, dots included', () => {
    const ignored = ignoring(['legacy.*', 'cs:shop.*.title', 'de-*:*', '*:a:b', 'exact', '*.end', 'a*b*c']);

    expect([
      ignored('en', 'legacy.a.b'),
      ignored('en', 'legacy'),
      ignored('cs', 'shop.cart.title'),
      ignored('cs', 'shop.a.b.title'),
      ignored('en', 'shop.cart.title'),
      ignored('cs', 'shop.title'),
      ignored('de-AT', 'anything'),
      ignored('de', 'anything'),
      ignored('en', 'a:b'),
      ignored('en', 'exact'),
      ignored('en', 'exact.not'),
      ignored('en', 'the.end'),
      ignored('en', 'axbxc'),
      ignored('en', 'abc'),
      ignored('en', 'ab'),
      ignored('en', 'acb'),
    ]).toEqual([true, false, true, true, false, false, true, false, true, true, false, true, true, true, false, false]);
    expect(ignoring()('en', 'a')).toBe(false);
  });

  it('matches a pattern of many wildcards without backtracking', () => {
    const ignored = ignoring([`${'a*'.repeat(5_000)}b`]);

    expect(ignored('en', 'a'.repeat(50_000))).toBe(false);
    expect(ignored('en', `${'a'.repeat(50_000)}b`)).toBe(true);
  });

  it('tells what an option states that it cannot read', () => {
    expect(misstated(undefined)).toBeUndefined();
    expect(misstated({ checks: { 'key-missing': 'error', 'plural-missing': 'off' }, ignore: ['a'], strict: true })).toBeUndefined();
    expect(misstated({ checks: { 'key-missing': undefined }, ignore: undefined, strict: undefined })).toBeUndefined();
    expect(misstated([])).toBe('`diagnostics` is no object.');
    expect(misstated({ checks: { 'key-mising': 'error' } })).toBe("`diagnostics.checks` names 'key-mising', which is no diagnostic code.");
    expect(misstated({ checks: { 'loader-threw': 'off' } })).toBe("`diagnostics.checks` names 'loader-threw', which is always an error: the key set cannot be trusted.");
    expect(misstated({ checks: { 'key-missing': 'eror' } })).toBe("`diagnostics.checks['key-missing']` is none of 'off', 'warn' and 'error'.");
    expect(misstated({ ignore: 'a' })).toBe('`diagnostics.ignore` is no list of patterns.');
    expect(misstated({ check: { 'key-missing': 'error' } })).toBe("`diagnostics` holds 'check', which is none of 'checks', 'ignore' and 'strict'.");
    expect(misstated({ 'key-missing': 'error' })).toBe("`diagnostics` holds 'key-missing', which is none of 'checks', 'ignore' and 'strict'.");
    expect(misstated({ strict: 'yes' })).toBe('`diagnostics.strict` is no boolean.');
  });

  it('is refused by the plugin where it cannot be read', () => {
    expect(() => typegen({ config: 'src/lib/i18n.js', diagnostics: { checks: { 'key-missing': 'eror' as never } } })).toThrow("[sveltekit-i18n-typegen] `diagnostics.checks['key-missing']` is none of 'off', 'warn' and 'error'.");
    expect(() => typegen({ config: 'src/lib/i18n.js', diagnostics: { strict: true } })).not.toThrow();
  });
});

describe('a JSON catalogue', () => {
  it('names each key an object states twice, by its dotted path', () => {
    const text = '{"a": 0, "a": 1, "b": {"c": [{"d": 1}, {"d": 2, "d": 3}]}, "e": "{\\"a\\": 1, \\"a\\": 2}", "f\\\\\\"": 0, "f\\\\\\"": 1, "__proto__": 0, "__proto__": 1}';

    expect(JSON.parse(text)).toBeTruthy();
    expect(duplicateKeys(text)).toEqual(['a', 'b.c.1.d', 'f\\"', '__proto__']);
  });

  it('scans a deep catalogue without recursion', () => {
    const depth = 20_000;
    const text = `${'{"a":'.repeat(depth)}{"b":1,"b":2}${'}'.repeat(depth)}`;

    expect(duplicateKeys(text)).toEqual([`${'a.'.repeat(depth)}b`]);
  });

  it('reports the JSON modules that state a key twice, relative to the root', async () => {
    const root = await mkdtemp(resolve(tmpdir(), 'typegen-json-'));

    try {
      await writeFile(resolve(root, 'twice.json'), '{"title": "A", "title": "B", "x": {"y": 1, "y": 2}}');
      await writeFile(resolve(root, 'marked.json'), '\uFEFF{"title": "A", "title": "B"}');
      await writeFile(resolve(root, 'once.json'), '{"title": "A"}');
      await writeFile(resolve(root, 'broken.json'), '{"title": "A", "title"');
      await writeFile(resolve(root, 'script.js'), '{"title": "A", "title": "B"}');

      expect(await duplicatesIn(['twice.json', 'marked.json', 'once.json', 'broken.json', 'script.js', 'gone.json'].map((name) => resolve(root, name)), root)).toEqual([{
        code: 'key-duplicate',
        file: 'twice.json',
        keys: ['title', 'x.y'],
        message: "'twice.json' states 2 keys more than once, and only the last value of each is read: 'title', 'x.y'.",
      }, {
        code: 'key-duplicate',
        file: 'marked.json',
        keys: ['title'],
        message: "'marked.json' states 1 key more than once, and only the last value of each is read: 'title'.",
      }]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('the build claim', () => {
  const call = (plugin: ReturnType<typeof typegen>, name: string, ...args: unknown[]) => hookOf(plugin, name)?.call({ warn: () => {} }, ...args);

  const instance = (root: string) => {
    const plugin = typegen({ config: 'src/i18n.js', outFile: 'schema.d.ts' });

    call(plugin, 'configResolved', { root, command: 'build' });

    return plugin;
  };

  it('lets the next round of a watcher generate after one that never closed its bundle', async () => {
    const root = await mkdtemp(resolve(tmpdir(), 'typegen-'));

    vi.mocked(collect).mockClear();

    try {
      const outer = instance(root);

      await call(outer, 'buildStart');
      // SvelteKit's client build, from the config file loaded again.
      await call(instance(root), 'buildStart');

      expect(collect).toHaveBeenCalledTimes(1);

      // The round failed while writing its bundle, so no `closeBundle`; the
      // watcher answers the next change with a new round, run by the same
      // instance on the same resolved config.
      call(outer, 'watchChange', resolve(root, 'src/i18n.js'), { event: 'update' });

      await call(outer, 'buildStart');

      expect(collect).toHaveBeenCalledTimes(2);

      await call(outer, 'closeBundle');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('lets the next build generate after a plugin before it failed to close its bundle', async () => {
    const root = await mkdtemp(resolve(tmpdir(), 'typegen-'));
    // An adapter, run by the plugin listed before this one, that fails.
    const adapter: Plugin = { name: 'adapter', closeBundle: () => { throw new Error('Adapter failed.'); } };
    const once = () => build({
      root,
      logLevel: 'silent',
      configFile: false,
      plugins: [adapter, typegen({ config: 'src/i18n.js', outFile: 'schema.d.ts' })],
      build: { lib: { entry: 'main.js', formats: ['es'] }, write: false },
    }).catch(() => undefined);

    vi.mocked(collect).mockClear();

    try {
      await writeFile(resolve(root, 'main.js'), 'export default 1;\n', 'utf8');
      await once();
      await once();

      expect(collect).toHaveBeenCalledTimes(2);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('a dev server\'s generation', () => {
  // A generation writes the placeholder to disk before it collects, which a
  // slow filesystem can stretch past `waitFor`'s default second.
  const generation = { timeout: 30_000 };

  it.each([
    ['writes for a server that still serves', false],
    ['leaves the artifact to the server that replaced it', true],
  ])('%s', async (_, closed) => {
    const root = await mkdtemp(resolve(tmpdir(), 'typegen-'));
    const collection = { entries: [entry('late', 'late')], referenceLocale: 'en', diagnostics: [], skipped: [] };
    let finish: (collected: Collected) => void = () => {};

    vi.mocked(collect).mockClear().mockImplementationOnce(() => new Promise((done) => { finish = done; }));
    vi.mocked(writeIfChanged).mockClear();

    try {
      const plugin = typegen({ config: 'src/i18n.js', outFile: 'schema.d.ts' });
      const watcher = Object.assign(new EventEmitter(), { add: () => watcher });
      const server = {
        watcher,
        config: { experimental: {}, logger: { warn: () => {}, error: () => {} } },
        environments: { client: { pluginContainer: { buildStart: async () => {} } } },
      };
      const hook = (name: 'configResolved' | 'configureServer' | 'buildStart', self: unknown, ...args: unknown[]) => (
        hookOf(plugin, name)?.call(self, ...args)
      );

      hook('configResolved', {}, { root, command: 'serve' });
      hook('configureServer', {}, server);
      await hook('buildStart', { environment: { name: 'client' } });
      await vi.waitFor(() => expect(collect).toHaveBeenCalledTimes(1), generation);

      // What chokidar does the moment a server starts to close.
      if (closed) watcher.removeAllListeners();

      finish({ collection, dependencies: [], reached: [] });
      // Nothing is left past the collection but microtasks until a write
      // starts, which is then waited on.
      await new Promise((flushed) => { setTimeout(flushed, 0); });
      await Promise.all(vi.mocked(writeIfChanged).mock.results.map(({ value }) => value));

      const written = vi.mocked(writeIfChanged).mock.calls.map(([, contents]) => contents);

      expect(written).toEqual(closed ? [placeholder()] : [placeholder(), emit(collection.entries, 'en').contents]);
    } finally {
      vi.mocked(collect).mockReset();
      await rm(root, { recursive: true, force: true });
    }
  });

  // Each generation is held until the test releases it; `bursts[n]` lands
  // while generation n runs, and `reads[n]` is what generation n reached.
  it.each([
    ['answers a burst of changes with one generation after the running one', [[['src/i18n.js', 10]]], [], 2],
    ['answers a change once the queued generation has started with one more', [[['src/i18n.js', 1]], [['src/i18n.js', 1]]], [], 3],
    ['answers a catalogue the running generation read before it changed with the queued one', [[['src/i18n.js', 1], ['src/en.json', 1]]], [['src/en.json']], 2],
  ] as [string, [string, number][][], string[][], number][])('%s', async (_, bursts, reads, generations) => {
    const root = await mkdtemp(resolve(tmpdir(), 'typegen-'));
    const gates: (() => void)[] = [];

    vi.mocked(collect).mockClear().mockImplementation(() => new Promise((done) => {
      const dependencies = (reads[gates.length] ?? []).map((path) => resolve(root, path).split(sep).join('/'));

      gates.push(() => done({ collection: { entries: [], referenceLocale: 'en', diagnostics: [], skipped: [] }, dependencies, reached: dependencies }));
    }));

    try {
      const plugin = typegen({ config: 'src/i18n.js', outFile: 'schema.d.ts' });
      const watcher = Object.assign(new EventEmitter(), { add: () => watcher });
      const server = {
        watcher,
        config: { experimental: {}, logger: { warn: () => {}, error: () => {} } },
        environments: { client: { pluginContainer: { buildStart: async () => {} } } },
      };
      const hook = (name: 'configResolved' | 'configureServer' | 'buildStart', self: unknown, ...args: unknown[]) => (
        hookOf(plugin, name)?.call(self, ...args)
      );

      hook('configResolved', {}, { root, command: 'serve' });
      hook('configureServer', {}, server);
      await hook('buildStart', { environment: { name: 'client' } });

      for (const [index, burst] of bursts.entries()) {
        await vi.waitFor(() => expect(collect).toHaveBeenCalledTimes(index + 1), generation);
        burst.forEach(([path, times]) => Array.from({ length: times }).forEach(() => watcher.emit('change', resolve(root, path))));
        gates[index]();
      }

      await vi.waitFor(() => expect(collect).toHaveBeenCalledTimes(generations), generation);
      gates[generations - 1]();

      // A generation queued past the last one starts within a filesystem
      // round trip; none must.
      await expect(vi.waitFor(() => expect(collect).toHaveBeenCalledTimes(generations + 1), { timeout: 500 })).rejects.toThrow();
    } finally {
      vi.mocked(collect).mockReset();
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each([
    ['a skipped loader\'s, without its stack', 'loader-skipped', () => 'Error: no slug'],
    ['an unchecked locale\'s, with its stack', 'locale-unchecked', (cause: Error) => cause.stack],
  ] as const)('reports the cause of a warning as a warning: %s', async (_name, code, logged) => {
    const root = await mkdtemp(resolve(tmpdir(), 'typegen-'));
    const cause = new Error('no slug');
    const diagnostics = [{ code, message: 'A warning.', cause }];
    const logger = { warn: vi.fn(), error: vi.fn() };

    vi.mocked(collect).mockClear().mockResolvedValueOnce({
      collection: { entries: [entry('late', 'late')], referenceLocale: 'en', diagnostics, skipped: [] },
      dependencies: [],
      reached: [],
    });

    try {
      const plugin = typegen({ config: 'src/i18n.js', outFile: 'schema.d.ts' });
      const watcher = Object.assign(new EventEmitter(), { add: () => watcher });
      const server = {
        watcher,
        config: { experimental: {}, logger },
        environments: { client: { pluginContainer: { buildStart: async () => {} } } },
      };
      const hook = (name: 'configResolved' | 'configureServer' | 'buildStart', self: unknown, ...args: unknown[]) => (
        hookOf(plugin, name)?.call(self, ...args)
      );

      hook('configResolved', {}, { root, command: 'serve' });
      hook('configureServer', {}, server);
      await hook('buildStart', { environment: { name: 'client' } });
      await vi.waitFor(() => expect(logger.warn).toHaveBeenCalledTimes(2), generation);

      expect(logger.error).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenLastCalledWith(logged(cause));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
