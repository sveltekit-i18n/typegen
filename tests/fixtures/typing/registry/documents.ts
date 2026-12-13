import I18n from '@sveltekit-i18n/base';
import parser from '@sveltekit-i18n/parser-curly';

// The documents the registration carries for the extensions that render them:
// `t` keeps the leaves as keys and never takes a document's key.
type Equal<A, B> = (<X>() => X extends A ? 1 : 2) extends (<X>() => X extends B ? 1 : 2) ? true : false;

type Documents = SvelteKitI18n.Register['documents'];

const i18n = new I18n({ parser: parser({ onReport: null }), initLocale: 'en' });

// @ts-expect-error A document is no key of `t`.
i18n.t('page.terms');
i18n.t('page.terms.0.children.0.text', { site: 'Fixture' });
i18n.t('home.greeting', { name: 'Ada' });

const keys: Equal<keyof Documents, 'page.terms' | 'page.plain'> = true;
const terms: Equal<Documents['page.terms'], { site: unknown; count: number }> = true;
const plain: Equal<Documents['page.plain'], never> = true;

export { keys, plain, terms };
