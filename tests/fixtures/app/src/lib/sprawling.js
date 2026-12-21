// A reference far larger than the other locale, so a report of what that
// locale lacks runs past what a pipe holds at once.
const keys = Object.fromEntries(Array.from({ length: 50_000 }, (_, index) => [`key-${index}`, `Message ${index}`]));

export const config = {
  initLocale: 'en',
  loaders: [
    { namespace: 'shop', locale: 'en', loader: async () => keys },
    { namespace: 'shop', locale: 'cs', loader: async () => ({ 'key-0': 'Zpráva' }) },
  ],
};
