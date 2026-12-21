// Catalogues whose plurals lack a branch one of the locales needs.
const descriptor = (locale) => ({
  namespace: 'shop',
  locale,
  loader: async () => (await import(`./plurals/${locale}.json`)).default,
});

export const config = {
  initLocale: 'en',
  loaders: ['en', 'cs'].map(descriptor),
};
