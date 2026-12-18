import { product } from '../../brand/product'
import { sendFileUrl } from '../../lib/paths'
import type { AppManifest } from '../registry'

/** Send: share PDF decks with tracked links and slide-by-slide analytics (docs/PLAN-send.md). */
export const sendApp: AppManifest = {
  id: 'send',
  get name() {
    return `${product()} Send`
  },
  label: 'Send',
  about: 'Share decks with tracked links and slide analytics.',
  icon: 'send',
  codename: 'Send',
  route: '/send',
  folder: 'send',
  urlFor: (space, path) => sendFileUrl(space, path) ?? '/send',
  // Full-width layout so link controls and slide analytics charts have room to breathe.
  sidebar: false,
  preload: () => import('./SendPage'),
}
