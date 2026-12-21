import { svelte } from '@sveltejs/vite-plugin-svelte';

import typegen from '../../../dist/index.js';

// A plain Vite app whose config states its root, beside which its config lies.
export default {
  root: 'web',
  plugins: [svelte(), typegen({ config: 'src/i18n.js' })],
};
