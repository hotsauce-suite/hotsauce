/** A separate opt-in key. Existing dictation, widget and personal keys keep their scopes. */
export const IPHONE_PREFIX = 'hiw_'

export function workspaceRequest(method: string, path: string): boolean {
  if (method === 'GET')
    return (
      [
        '/ws/meetings',
        '/api/widgets/today',
        '/api/calendar/upcoming',
        '/api/calendar/prep',
        '/api/meetings',
        '/api/tasks',
        '/api/notes',
        '/api/search',
        '/api/people',
      ].includes(path) || /^\/api\/spaces\/[^/]+\/file$/.test(path)
    )
  if (method === 'POST')
    return (
      ['/api/meetings/sessions', '/api/tasks', '/api/notes', '/api/tokens/iphone/push'].includes(
        path,
      ) ||
      /^\/api\/meetings\/sessions\/[^/]+\/(stop|pause|resume)$/.test(path) ||
      /^\/api\/tasks\/[^/]+\/[^/]+\/complete$/.test(path)
    )
  if (method === 'PATCH') return /^\/api\/(tasks|notes)\/[^/]+\/[^/]+$/.test(path)
  return (
    method === 'DELETE' && ['/api/tokens/iphone/self', '/api/tokens/iphone/push'].includes(path)
  )
}
