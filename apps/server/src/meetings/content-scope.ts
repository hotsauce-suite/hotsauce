import { HotsauceError } from '../errors.js'
import { normalizeRepoPath } from '../git/validate.js'
import { isIndexable, kindOf } from '../index/index.js'

/** Use the same content boundary for direct reads, referenced transcripts and AI excerpts. */
export function assertMeetingContent(path: string, noteOnly = false): void {
  const normalized = normalizeRepoPath(path)
  const kind = kindOf(normalized)
  if (
    normalized !== path ||
    !isIndexable(normalized) ||
    (kind !== 'meeting' && (noteOnly || kind !== 'transcript'))
  ) {
    throw new HotsauceError('forbidden', 'Only meeting notes and transcripts are available here')
  }
}
