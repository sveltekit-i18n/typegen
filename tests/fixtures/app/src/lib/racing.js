import { watch } from 'node:fs';

let thrown = 0;

// The app throws outside any loader each time the artifact changes: while
// the command line writes it, and after.
watch('src/i18n-schema.d.ts', () => {
  thrown += 1;
  throw new Error(`thrown by the app, time ${thrown}`);
});

// 100,000 keys: an artifact of megabytes, which no one write call puts down.
export const config = {
  initLocale: 'en',
  loaders: [{ namespace: 'home', locale: 'en', loader: async () => ({ title: 'Title', ...Object.fromEntries(Array.from({ length: 100_000 }, (_, index) => [`title${index}`, 'Title'])) }) }],
};
