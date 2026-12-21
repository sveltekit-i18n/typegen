import adapter from '@sveltejs/adapter-node';
import { sveltekit } from '@sveltejs/kit/vite';

import typegen from '../../../dist/index.js';

const served = (id, code) => ({
  name: id,
  resolveId: (source) => (source === id ? `\0${id}` : undefined),
  load: (source) => (source === `\0${id}` ? code() : undefined),
});

// Plugins of the app's own, each one a spec names in `TYPEGEN_FIXTURE`.
const fixtures = {
  // A module only a plugin of the app serves.
  served: served('virtual:greeting', () => "export default { title: 'Served' };"),
  // A module whose loading never settles, as a fetch without a timeout.
  never: served('virtual:never', () => new Promise(() => {})),
  // A plugin that refuses to start under `vite dev`.
  refuse: { name: 'refuse', apply: 'serve', options: () => { throw new Error('Refused while serving.'); } },
  // A plugin that names the watcher its server runs on.
  watcher: { name: 'watcher', configureServer: (server) => { console.log(`Watcher: ${server.watcher.constructor.name}.`); } },
  // A plugin whose server never finishes starting, with nothing left to wait on.
  stuckStart: { name: 'stuck-start', configureServer: () => new Promise(() => {}) },
  // A plugin whose server never finishes starting, and that throws meanwhile.
  strayStart: {
    name: 'stray-start',
    configureServer: () => {
      setTimeout(() => { throw new Error('Thrown while starting.'); });

      return new Promise(() => {});
    },
  },
};

// The plugin where an app puts it: in the config file, which SvelteKit 2 loads
// a second time for its client build.
export default {
  plugins: [
    sveltekit({ adapter: adapter(), version: { name: 'fixture' } }),
    ...(process.env.TYPEGEN_FIXTURE ? [fixtures[process.env.TYPEGEN_FIXTURE]] : []),
    typegen(JSON.parse(process.env.TYPEGEN_OPTIONS)),
  ],
};
