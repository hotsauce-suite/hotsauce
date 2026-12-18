import type { RouteObject } from 'react-router'

export const sendRoutes: RouteObject[] = [
  {
    index: true,
    lazy: async () => ({ Component: (await import('./SendPage')).default }),
  },
  {
    path: ':space/:id',
    lazy: async () => ({ Component: (await import('./DeckPage')).default }),
  },
]
