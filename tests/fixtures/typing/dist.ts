import typegen, { type Collection, type Diagnostic, type Entry, type Options } from '@sveltekit-i18n/typegen';
import type { Plugin } from 'vite';

// The shipped declarations, read through the package's own `exports`.
const options: Options.T = { config: 'src/lib/i18n.ts', extractParams: { from: 'sveltekit-i18n' } };
const plugin: Plugin = typegen(options);

const entry: Entry = { key: 'home.title', value: 'Home', params: null };
const diagnostic: Diagnostic.T = { code: 'loader-threw', message: 'Failed.' };
const collection: Collection = { entries: [entry], referenceLocale: 'en', diagnostics: [diagnostic] };

// @ts-expect-error `config` is required.
typegen({});

// @ts-expect-error A code the plugin never reports.
const unknown: Diagnostic.T = { code: 'nope', message: '' };

export { collection, plugin, unknown };
