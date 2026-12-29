import { Hono } from 'hono'
import {
  type AppDeps,
  type AppEnv,
  accountRoutes,
  adminOrgRoutes,
  androidWellKnownRoutes,
  assetRoutes,
  assistantRoutes,
  authenticate,
  authorizeSpace,
  boardRoutes,
  bookingRoutes,
  breakRoutes,
  briefcastRoutes,
  briefRoutes,
  calendarRoutes,
  catchUpRoutes,
  chatRoutes,
  checkinRoutes,
  clipRoutes,
  commentRoutes,
  conflictRoutes,
  desktopRoutes,
  dictationRoutes,
  driveRoutes,
  feedbackRoutes,
  fileRoutes,
  formFillRoutes,
  formRoutes,
  forYouRoutes,
  googleDriveRoutes,
  guardOrigin,
  handleError,
  historyRoutes,
  limitBody,
  linkRoutes,
  meetingRoutes,
  needsYouRoutes,
  noteRoutes,
  orgPublicRoutes,
  pageRoutes,
  peopleRoutes,
  photoRoutes,
  publicBookingRoutes,
  publicRoutes,
  recapRoutes,
  recipeRoutes,
  searchRoutes,
  sendRoutes,
  sendViewRoutes,
  setupRoutes,
  shareRoutes,
  signLinkRoutes,
  signRoutes,
  slideRoutes,
  tableRoutes,
  taskRoutes,
  testRoutes,
  themeRoutes,
  tidyRoutes,
  todayRoutes,
  tokenRoutes,
  usageRoutes,
  wikiLinkRoutes,
  writeOutRoutes,
} from './api/index.js'
import { HotsauceError } from './errors.js'
import { mcpRoutes } from './mcp/index.js'
import {
  mcpChallenge,
  oauthApiRoutes,
  oauthBodyLimit,
  oauthServerRoutes,
  oauthWellKnownRoutes,
} from './oauth/index.js'

/**
 * The HTTP API (ARCHITECTURE §3.8), built from injected services. main.ts adds /ws and the web
 * app around it; tests call `app.request()` on it directly.
 */
export function createApp(deps: AppDeps) {
  const app = new Hono<AppEnv>()
  const routes = app
    .use('/api/*', guardOrigin(deps))
    .use('/api/*', authenticate(deps))
    .use('/api/*', limitBody())
    .use('/api/spaces/:space/*', authorizeSpace(deps))
    .route('/api', publicRoutes(deps))
    .route('/api', orgPublicRoutes(deps))
    .route('/api', setupRoutes(deps))
    .route('/api', publicBookingRoutes(deps))
    .route('/api', adminOrgRoutes(deps))
    .route('/api', usageRoutes(deps))
    .route('/api', accountRoutes(deps))
    .route('/api', photoRoutes(deps))
    .route('/api', themeRoutes(deps))
    .route('/api', searchRoutes(deps))
    .route('/api', chatRoutes(deps))
    .route('/api', fileRoutes(deps))
    .route('/api', historyRoutes(deps))
    .route('/api', conflictRoutes(deps))
    .route('/api', assetRoutes(deps))
    .route('/api', meetingRoutes(deps))
    .route('/api', calendarRoutes(deps))
    .route('/api', tokenRoutes(deps))
    .route('/api', dictationRoutes(deps))
    .route('/api', clipRoutes(deps))
    .route('/api', desktopRoutes(deps))
    .route('/api', taskRoutes(deps))
    .route('/api', noteRoutes(deps))
    .route('/api', briefRoutes(deps))
    .route('/api', recapRoutes(deps))
    .route('/api', feedbackRoutes(deps))
    .route('/api', slideRoutes(deps))
    .route('/api', boardRoutes(deps))
    .route('/api', todayRoutes(deps))
    .route('/api', breakRoutes(deps))
    .route('/api', recipeRoutes(deps))
    .route('/api', peopleRoutes(deps))
    .route('/api', bookingRoutes(deps))
    .route('/api', driveRoutes(deps))
    .route('/api', googleDriveRoutes(deps))
    .route('/api', briefcastRoutes(deps))
    .route('/api', shareRoutes(deps))
    .route('/api', pageRoutes(deps))
    .route('/api', formRoutes(deps))
    .route('/api', signRoutes(deps))
    .route('/api', signLinkRoutes(deps))
    .route('/api', sendRoutes(deps))
    .route('/api', sendViewRoutes(deps))
    .route('/api', formFillRoutes(deps))
    .route('/api', tableRoutes(deps))
    .route('/api', linkRoutes(deps))
    .route('/api', checkinRoutes(deps))
    .route('/api', commentRoutes(deps))
    .route('/api', forYouRoutes(deps))
    .route('/api', needsYouRoutes(deps))
    .route('/api', tidyRoutes(deps))
    .route('/api', catchUpRoutes(deps))
    .route('/api', wikiLinkRoutes(deps))
    .route('/api', writeOutRoutes(deps))
    .route('/api', assistantRoutes(deps))
    .route('/api', oauthApiRoutes(deps))
  // e2e hooks (ARCHITECTURE §7.8); never mounted outside NODE_ENV=test.
  if (deps.config.NODE_ENV === 'test') app.route('/api', testRoutes(deps))
  // The MCP endpoint for agents (ARCHITECTURE §8.2): same authentication and body limit as /api.
  // A 401 there says where to sign in (§8.4).
  app
    .use('/mcp', mcpChallenge(deps))
    .use('/mcp', authenticate(deps))
    .use('/mcp', limitBody())
    .route('/mcp', mcpRoutes(deps))
  // Signing an app in to /mcp (§8.4): discovery, client registration and the token endpoint.
  app
    .route('/.well-known', oauthWellKnownRoutes(deps))
    .route('/.well-known', androidWellKnownRoutes(deps))
    .use('/oauth/*', oauthBodyLimit())
    .route('/oauth', oauthServerRoutes(deps))
  // Unknown API paths get a JSON 404, never the web app's index.html.
  app.all('/api/*', () => {
    throw new HotsauceError('not_found', 'No such API route')
  })
  app.onError(handleError)
  return routes
}

/** The API's type, for the web client's `hc<AppType>()`. */
export type AppType = ReturnType<typeof createApp>
