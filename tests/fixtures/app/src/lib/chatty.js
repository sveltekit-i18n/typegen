// A config that writes to the standard output as it is read and as its
// loader runs, as a debug logger does.
console.log('config evaluated');
process.stdout.write('written by the config\n');

export const config = {
  initLocale: 'en',
  loaders: [{
    namespace: 'shop',
    locale: 'en',
    loader: async () => {
      console.info('loader ran');
      console.debug('loader debugged');

      return { title: 'Title' };
    },
  }],
};
