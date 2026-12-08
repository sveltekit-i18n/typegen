import { PUBLIC_DYNAMIC, PUBLIC_STATIC } from '$app/env/public';

// A config whose keys follow the app's own variables.
export const config = {
  initLocale: 'en',
  loaders: [{ namespace: 'env', locale: 'en', loader: async () => ({ [`dynamic-${PUBLIC_DYNAMIC}`]: 'x', [`static-${PUBLIC_STATIC}`]: 'x' }) }],
};
