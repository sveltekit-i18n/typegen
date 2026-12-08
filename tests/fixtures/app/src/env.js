import { defineEnvVars } from '@sveltejs/kit/env';

// SvelteKit 3's explicit variables, which SvelteKit 2 never reads. Optional,
// so a case that sets none still builds.
export const variables = defineEnvVars({
  PUBLIC_DYNAMIC: { public: true, schema: (value) => value },
  PUBLIC_STATIC: { public: true, static: true, schema: (value) => value },
});
