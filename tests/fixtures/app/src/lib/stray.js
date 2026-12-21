// The app throws outside any loader while the command line runs.
setTimeout(() => {
  throw new Error('thrown by the app');
});

export const config = {
  initLocale: 'en',
  loaders: [{ namespace: 'home', locale: 'en', loader: () => new Promise((loaded) => { setTimeout(() => loaded({ title: 'Title' }), 100); }) }],
};
