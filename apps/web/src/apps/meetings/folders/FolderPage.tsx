import { useEffect, useMemo } from 'react'
import { useParams } from 'react-router'
import { isVoiceEdition, product } from '../../../brand/product'
import { ListColumn } from '../../../components/ListBar'
import { useSession } from '../../../state/session'
import { ChatPanel } from '../components/ChatPanel'
import { MeetingsPageHeader } from '../components/common'
import { useNow } from '../components/RecordingIndicator'
import { MeetingList } from '../MeetingsHome'
import { useMeetingList } from '../useMeetingList'

/** `/meetings/folder/:space/:name`: one folder's meetings, newest first, and Ask about them. */
export default function FolderPage() {
  const params = useParams()
  const space = params.space ?? ''
  const name = params.name ?? ''
  const session = useSession()
  const now = useNow(30_000)
  const filters = useMemo(() => ({ space, folder: name }), [space, name])
  const list = useMeetingList(filters)

  useEffect(() => {
    document.title = `${name} · ${product()} Meetings`
  }, [name])

  return (
    <>
      <MeetingsPageHeader title={name}>
        <span className="text-sm text-ink-faint" data-testid="folder-space">
          {session.spaceLabel(space)}
        </span>
      </MeetingsPageHeader>
      <div data-testid="folder-page" className="min-h-0 flex-1 overflow-y-auto">
        <ListColumn width="reading">
          <MeetingList
            list={list.meetings}
            status={list.status}
            onRetry={list.reload}
            now={now}
            inFolder
          />
        </ListColumn>
      </div>
      {isVoiceEdition() ? null : (
        <ChatPanel
          key={`${space}:${name}`}
          variant="dock"
          scope={{ space, folder: name }}
          placeholder={`Ask about the meetings in ${name}`}
        />
      )}
    </>
  )
}
