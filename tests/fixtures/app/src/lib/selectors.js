// A parser's selector extractor, as base's `Parser.ExtractSelectors` spells
// it: a stand-in that reads the options of a `plural` or an `ordinal`
// placeholder, without a catch-all, as the Curly Message Format has none.
const SELECTION = /\{\{(\w+):(plural|ordinal);([^}]*)\}\}/g;

export const extractSelectorsFactory = () => Object.assign((message) => (
  typeof message !== 'string' ? [] : [...message.matchAll(SELECTION)].map(([, param, kind, options]) => ({
    param,
    kind,
    branches: options.split(';').map((option) => option.split(':')[0].trim()).filter((key) => key && key !== 'default'),
  }))
), { kinds: ['plural', 'ordinal'] });
