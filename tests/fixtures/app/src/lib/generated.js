import { asset } from '$app/paths';
import { env } from '$env/dynamic/public';

// A config that reads modules SvelteKit serves from the files it generates.
export const config = {
  initLocale: 'en',
  loaders: [{ namespace: 'generated', locale: 'en', loader: async () => ({ asset: asset('/favicon.png'), origin: env.PUBLIC_ORIGIN ?? 'unset' }) }],
};
