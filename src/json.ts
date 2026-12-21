import { readFile } from 'node:fs/promises';
import { relative, sep } from 'node:path';

import type { Diagnostic } from './types.js';

// How `preprocess: 'full'` joins a key to its parent's.
const join = (prefix: string, key: string): string => (prefix ? `${prefix}.${key}` : key);

type Frame = { keys: Set<string> | null; path: string; key: string; index: number };

/**
 * The keys a JSON text states twice in one object, by their dotted path, a
 * list's items by their index. `JSON.parse` keeps the last value of each and
 * says nothing, so a catalogue loses the first one without a trace. Scanned
 * without recursion, since a catalogue is consumer data; the text is assumed
 * to parse.
 */
export const duplicateKeys = (text: string): string[] => {
  const found: string[] = [];
  const stack: Frame[] = [];
  let expectsKey = false;

  const childPath = (): string => {
    const top = stack.at(-1);

    if (!top) return '';

    return join(top.path, top.keys ? top.key : String(top.index));
  };

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];

    if (char === '"') {
      let end = index + 1;

      while (end < text.length && text[end] !== '"') end += text[end] === '\\' ? 2 : 1;

      const top = stack.at(-1);

      if (top?.keys && expectsKey) {
        const key = JSON.parse(text.slice(index, end + 1)) as string;

        if (top.keys.has(key)) found.push(join(top.path, key));
        else top.keys.add(key);

        top.key = key;
        expectsKey = false;
      }

      index = end;
    } else if (char === '{' || char === '[') {
      stack.push({ keys: char === '{' ? new Set() : null, path: childPath(), key: '', index: 0 });
      expectsKey = char === '{';
    } else if (char === '}' || char === ']') {
      stack.pop();
      expectsKey = false;
    } else if (char === ',') {
      const top = stack.at(-1);

      if (top?.keys) expectsKey = true;
      else if (top) top.index += 1;
    }
  }

  return found;
};

/**
 * What the JSON modules the loaders evaluated state twice. Vite parses one
 * with `JSON.parse`, which keeps the last value of a key and says nothing, so
 * the first one is gone before any loader sees it.
 */
export const duplicatesIn = async (files: readonly string[], root: string): Promise<Diagnostic.T[]> => {
  const read = await Promise.all(files.filter((file) => file.endsWith('.json')).map(async (file) => {
    try {
      // Vite drops a byte order mark, which `JSON.parse` rejects.
      const text = (await readFile(file, 'utf8')).replace(/^\uFEFF/, '');

      JSON.parse(text);

      return { file, keys: [...new Set(duplicateKeys(text))].sort() };
    } catch {
      return { file, keys: [] };
    }
  }));

  return read.filter(({ keys }) => keys.length).map(({ file, keys }) => ({ file: relative(root, file).split(sep).join('/'), keys })).map(({ file, keys }) => ({
    code: 'key-duplicate',
    file,
    keys,
    message: `'${file}' states ${keys.length === 1 ? '1 key' : `${keys.length} keys`} more than once, and only the last value of each is read: ${keys.slice(0, 10).map((key) => `'${key}'`).join(', ')}${keys.length > 10 ? ` and ${keys.length - 10} more` : ''}.`,
  }));
};
