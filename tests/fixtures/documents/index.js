// An extension's main entry, as an installed package ships it: a Svelte
// component beside the document detector a schema generator reads.
import Leaf from './Leaf.svelte';

export { Leaf };

// A list of elements, each with a non-empty `children` list of text leaves.
export const documentsFactory = () => (value) => {
  if (typeof Leaf !== 'function' || !Array.isArray(value) || !value.length) return null;

  const leaves = [];
  const read = value.every((element, index) => (
    Array.isArray(element?.children) && element.children.length > 0 && element.children.every((leaf, at) => (
      typeof leaf?.text === 'string' && leaves.push(`${index}.children.${at}.text`)
    ))
  ));

  return read ? leaves : null;
};
