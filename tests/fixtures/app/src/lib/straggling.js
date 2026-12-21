// The app fills the standard error past what a pipe holds, then throws
// outside any loader while a loader is still running.
process.stderr.write(`${'noise '.repeat(50_000)}\n`);

setTimeout(() => {
  throw new Error('thrown by the app');
});

export const config = {
  initLocale: 'en',
  loaders: [{ namespace: 'home', locale: 'en', loader: () => new Promise((loaded) => { setTimeout(() => loaded({ title: 'Title' }), 300); }) }],
};
