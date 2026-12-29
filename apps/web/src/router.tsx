import { createBrowserRouter } from 'react-router'
import { boardsRoutes } from './apps/boards/routes'
import { briefcastRoutes } from './apps/briefcast/routes'
import { checkinsRoutes } from './apps/checkins/routes'
import { clipsRoutes } from './apps/clips/routes'
import { dictateRoutes } from './apps/dictate/routes'
import { filesRoutes } from './apps/files/routes'
import { forYouRoutes } from './apps/for-you/routes'
import { formsRoutes } from './apps/forms/routes'
import { linksRoutes } from './apps/links/routes'
import { meetingsRoutes } from './apps/meetings/routes'
import { notesRoutes } from './apps/notes/routes'
import { pagesRoutes } from './apps/pages/routes'
import { peopleRoutes } from './apps/people/routes'
import { sendRoutes } from './apps/send/routes'
import { signRoutes } from './apps/sign/routes'
import { tablesRoutes } from './apps/tables/routes'
import { tasksRoutes } from './apps/tasks/routes'
import { todayRoutes } from './apps/today/routes'
import { AuthRoot, BootError } from './auth/AuthRoot'
import { loadBoot } from './brand/boot'
import AppShell from './components/AppShell'
import { Launch } from './routes/Launch'
import { NOT_FOUND_ROUTE_ID } from './routes/notFound'
import { settingsRoute } from './routes/settings/routes'

// Route-level code splitting: the shell ships in the entry chunk so the sidebar paints at
// once; the editor (CodeMirror), sign-in and Clerk load on demand.
//
// A function, not a module-level router: creating it starts the first navigation (and the
// /api/health loader), which must wait until the dev mock API is listening.
export const createAppRouter = () =>
  createBrowserRouter([
    {
      id: 'root',
      loader: loadBoot,
      element: <AuthRoot />,
      errorElement: <BootError />,
      HydrateFallback: () => null,
      children: [
        { path: '/', element: <Launch /> },
        {
          path: '/setup',
          lazy: async () => ({ Component: (await import('./routes/SetupRoute')).default }),
        },
        {
          path: '/sign-in',
          lazy: async () => ({ Component: (await import('./routes/SignInRoute')).default }),
        },
        {
          // The Mac app's sign-in through the browser (ARCHITECTURE §9.4.1).
          path: '/desktop/connect',
          lazy: async () => ({ Component: (await import('./routes/DesktopConnectRoute')).default }),
        },
        {
          // The Android app's widgets connecting to this member (docs/PLAN-android.md R5).
          path: '/phone/connect',
          lazy: async () => ({ Component: (await import('./routes/PhoneConnectRoute')).default }),
        },
        {
          // The Allow page AI tools open to connect by signing in (ARCHITECTURE §8.4).
          path: '/oauth/authorize',
          lazy: async () => ({ Component: (await import('./routes/OAuthAuthorizeRoute')).default }),
        },
        {
          path: '/desktop/finish',
          lazy: async () => ({ Component: (await import('./routes/DesktopFinishRoute')).default }),
        },
        {
          // A booking link's public page (ARCHITECTURE §19): signed out, no app shell.
          path: '/book/:handle/:slug',
          lazy: async () => ({
            Component: (await import('./apps/meetings/booking/BookPage')).default,
          }),
        },
        {
          // A read-only link (ARCHITECTURE §20): outside the shell, signed out when allowed.
          path: '/s/:token',
          lazy: async () => ({ Component: (await import('./routes/SharedLinkRoute')).default }),
        },
        {
          // A signing link's page (docs/PLAN-sign.md R14): outside the shell, no account.
          path: '/signing/:token',
          lazy: async () => ({
            Component: (await import('./apps/sign/SigningLinkPage')).default,
          }),
        },
        {
          // A Send tracked deck viewer (docs/PLAN-send.md R4): outside the shell, no account.
          path: '/d/:token',
          lazy: async () => ({
            Component: (await import('./apps/send/PublicDeckPage')).default,
          }),
        },
        {
          // A form's fill page (ARCHITECTURE §21.3): outside the shell, signed out for a public form.
          path: '/f/:link',
          lazy: async () => ({ Component: (await import('./apps/forms/FillPage')).default }),
        },
        {
          path: '/sso-callback',
          lazy: async () => ({
            Component: (await import('./auth/clerkAuth')).ClerkSsoCallback,
          }),
        },
        {
          // One shell around every app (src/apps/registry.ts), so switching keeps the session.
          element: <AppShell />,
          children: [
            {
              path: '/docs',
              children: [
                {
                  index: true,
                  lazy: async () => ({ Component: (await import('./routes/DocsIndex')).default }),
                },
                {
                  // Doc edits made offline that are still only on this device (PLAN-offline A4).
                  path: 'kept',
                  lazy: async () => ({ Component: (await import('./routes/KeptRoute')).default }),
                },
                {
                  // The pages and the links between them (PLAN-double-bracket-links R23).
                  path: 'graph',
                  lazy: async () => ({
                    Component: (await import('./apps/docs/graph/GraphPage')).default,
                  }),
                },
                {
                  path: ':space/*',
                  lazy: async () => ({ Component: (await import('./routes/DocRoute')).default }),
                },
              ],
            },
            { path: '/meetings', children: meetingsRoutes },
            settingsRoute,
            {
              path: '/feedback',
              lazy: async () => ({ Component: (await import('./routes/FeedbackRoute')).default }),
            },
            { path: '/dictate', children: dictateRoutes },
            { path: '/clips', children: clipsRoutes },
            { path: '/tasks', children: tasksRoutes },
            { path: '/notes', children: notesRoutes },
            { path: '/boards', children: boardsRoutes },
            { path: '/people', children: peopleRoutes },
            { path: '/today', children: todayRoutes },
            { path: '/files', children: filesRoutes },
            { path: '/forms', children: formsRoutes },
            { path: '/sign', children: signRoutes },
            { path: '/send', children: sendRoutes },
            { path: '/checkins', children: checkinsRoutes },
            { path: '/for-you', children: forYouRoutes },
            { path: '/tables', children: tablesRoutes },
            { path: '/links', children: linksRoutes },
            { path: '/briefcast', children: briefcastRoutes },
            { path: '/pages', children: pagesRoutes },
            {
              // An address no page owns: the lost-sauce page (docs/PLAN-easter-eggs.md E6).
              id: NOT_FOUND_ROUTE_ID,
              path: '*',
              lazy: async () => ({ Component: (await import('./routes/NotFoundRoute')).default }),
            },
          ],
        },
      ],
    },
  ])
