// Catalogues that disagree in ways a type cannot show.
const descriptor = (locale) => ({
  namespace: 'shop',
  locale,
  loader: async () => (await import(`./catalogued/${locale}.json`)).default,
});

export const config = {
  initLocale: 'en',
  loaders: ['en', 'cs'].map(descriptor),
};
