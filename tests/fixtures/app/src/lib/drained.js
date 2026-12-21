// The app throws once the standard output has drained, which under JSON only
// the report fills.
process.stdout.once('drain', () => {
  throw new Error('thrown as the report drains');
});

export { config } from './sprawling.js';
