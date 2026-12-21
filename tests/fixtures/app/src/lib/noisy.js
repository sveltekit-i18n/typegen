// A config that writes more to the standard error than a pipe holds at once,
// as a verbose logger does.
process.stderr.write(`${'noise '.repeat(50_000)}\n`);

export const config = {
  initLocale: 'en',
  loaders: [{ namespace: 'home', locale: 'en', loader: async () => ({ title: 'Title' }) }],
};
