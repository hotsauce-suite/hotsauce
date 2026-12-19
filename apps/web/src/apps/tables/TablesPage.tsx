import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { googleDriveApi } from '../../api/googleDrive'
import { type TableSummary, tablesApi } from '../../api/tables'
import { product } from '../../brand/product'
import { useShell } from '../../components/AppShell'
import { EmptyState } from '../../components/EmptyState'
import { GoogleDriveDialog } from '../../components/GoogleDriveBrowser'
import { Icon } from '../../components/Icon'
import {
  inScope,
  ListBar,
  ListColumn,
  ListPanel,
  matchesName,
  scopeTabs,
  useScope,
} from '../../components/ListBar'
import { ListCard, listLinkRowClass } from '../../components/ListCard'
import { LoadError } from '../../components/LoadError'
import { MenuItem } from '../../components/Menu'
import { OfficePasswordDialog } from '../../components/OfficePasswordDialog'
import { MoreMenu, NewInSpaceButton, PageHeader } from '../../components/PageHeader'
import { useLoad } from '../../hooks/useLoad'
import { useSession } from '../../state/session'
import { day } from '../forms/FormsPage'

const TABLE_IMPORT_ACCEPT =
  '.csv,.tsv,.xlsx,.xlsm,.xlsb,.xls,.ods,.ots,.fods,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,application/vnd.oasis.opendocument.spreadsheet'

function isCompoundHeader(buf: ArrayBuffer): boolean {
  const b = new Uint8Array(buf, 0, Math.min(4, buf.byteLength))
  return b.length >= 4 && b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0
}

/** `/tables`: every table in a space the member can open (ARCHITECTURE §22). */
export default function TablesPage() {
  const { me, spaces, spaceLabel } = useSession()
  const navigate = useNavigate()
  const { compact } = useShell()
  const list = useLoad(() => tablesApi.list().then((r) => r.tables))
  const tables: TableSummary[] | null = list.data
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [q, setQ] = useState('')
  const [scope, setScope] = useScope(['all', 'mine', 'team'])
  const [pwPrompt, setPwPrompt] = useState<{
    space: string
    file: File
    error: string | null
  } | null>(null)
  const teamSpace = spaces.find((s) => s.kind === 'team')?.name ?? null
  const shown = tables?.filter((t) => inScope(scope, t.space, teamSpace) && matchesName(t.title, q))
  const file = useRef<HTMLInputElement>(null)

  useEffect(() => {
    document.title = `Tables · ${product()}`
  }, [])

  // Whose the imported file will be, chosen before the file picker opens.
  const importInto = useRef('team')

  const run = async (
    work: () => Promise<{ space: string; id: string }>,
    failed: string,
    fresh = false,
  ) => {
    setBusy(true)
    setError(null)
    try {
      const t = await work()
      navigate(`/tables/${encodeURIComponent(t.space)}/${t.id}`, fresh ? { state: { fresh } } : {})
    } catch (e) {
      setError(e instanceof Error ? e.message : failed)
      setBusy(false)
    }
  }

  const importSpreadsheet = async (space: string, f: File, password?: string) => {
    setBusy(true)
    setError(null)
    const dot = f.name.lastIndexOf('.')
    const ext = dot > 0 ? f.name.slice(dot + 1).toLowerCase() : ''

    try {
      const needsWasm =
        ext === 'xls' ||
        ext === 'xlsb' ||
        ext === 'xlsm' ||
        ext === 'ods' ||
        ext === 'ots' ||
        ext === 'fods' ||
        (ext === 'xlsx' &&
          (password !== undefined || isCompoundHeader(await f.slice(0, 4).arrayBuffer())))

      let upload: File = f
      if (needsWasm) {
        const [{ readOds, readXls, readXlsx }, { sheetToCsvFile }] = await Promise.all([
          import('../../lib/office/readOffice'),
          import('../../lib/office/sheet'),
        ])
        const data = await f.arrayBuffer()
        const sheet =
          ext === 'xls'
            ? await readXls(data, password)
            : ext === 'ods' || ext === 'ots' || ext === 'fods'
              ? await readOds(data, password)
              : await readXlsx(data, password)
        if (sheet.rows.length === 0) {
          throw new Error('That spreadsheet has no cells to import.')
        }
        upload = sheetToCsvFile(sheet, f.name)
      }
      setPwPrompt(null)
      const t = await tablesApi.importFile(space, upload)
      navigate(`/tables/${encodeURIComponent(t.space)}/${t.id}`)
    } catch (e) {
      const errName = e instanceof Error ? e.name : ''
      if (errName === 'PasswordRequiredError' || errName === 'WrongPasswordError') {
        setBusy(false)
        setPwPrompt({
          space,
          file: f,
          error: errName === 'WrongPasswordError' ? 'The password is incorrect. Try again.' : null,
        })
        return
      }
      setPwPrompt(null)
      setError(e instanceof Error ? e.message : 'Couldn’t import that file')
      setBusy(false)
    }
  }

  const [driveSpace, setDriveSpace] = useState<string | null>(null)

  return (
    <>
      {driveSpace ? (
        <GoogleDriveDialog
          title="Import table from Google Drive"
          filter="tables"
          defaultExportAs="office"
          onClose={() => setDriveSpace(null)}
          onSelect={async (items) => {
            const first = items[0]
            if (!first) return
            const targetSpace = driveSpace
            const downloaded = await googleDriveApi.downloadAsFile(first.id, 'office', first.name)
            setDriveSpace(null)
            await importSpreadsheet(targetSpace, downloaded)
          }}
        />
      ) : null}
      {pwPrompt ? (
        <OfficePasswordDialog
          fileName={pwPrompt.file.name}
          error={pwPrompt.error}
          busy={busy}
          onSubmit={(pw) => void importSpreadsheet(pwPrompt.space, pwPrompt.file, pw)}
          onCancel={() => setPwPrompt(null)}
        />
      ) : null}
      <PageHeader title="Tables" menu={false}>
        {compact && (!me || busy || spaces.length === 0) ? null : compact ? (
          <MoreMenu>
            {(close) => (
              <>
                {spaces.map((space) => (
                  <MenuItem
                    key={space.name}
                    icon="upload"
                    testId={`import-table-button-in-${space.name}`}
                    onSelect={() => {
                      close()
                      importInto.current = space.name
                      file.current?.click()
                    }}
                  >
                    {spaces.length === 1
                      ? 'Import a file'
                      : `Import into ${spaceLabel(space.name)}`}
                  </MenuItem>
                ))}
                {spaces.map((space) => (
                  <MenuItem
                    key={`drive-${space.name}`}
                    icon="drive"
                    testId={`import-table-drive-in-${space.name}`}
                    onSelect={() => {
                      close()
                      setDriveSpace(space.name)
                    }}
                  >
                    {spaces.length === 1
                      ? 'Import from Google Drive'
                      : `Google Drive → ${spaceLabel(space.name)}`}
                  </MenuItem>
                ))}
              </>
            )}
          </MoreMenu>
        ) : (
          <>
            <NewInSpaceButton
              secondary
              spaces={spaces}
              busy={busy || !me}
              testId="import-table-drive-button"
              onCreate={(space) => setDriveSpace(space)}
            >
              Google Drive
            </NewInSpaceButton>
            <NewInSpaceButton
              secondary
              spaces={spaces}
              busy={busy || !me}
              testId="import-table-button"
              onCreate={(space) => {
                importInto.current = space
                file.current?.click()
              }}
            >
              Import
            </NewInSpaceButton>
          </>
        )}
        <input
          ref={file}
          type="file"
          accept={TABLE_IMPORT_ACCEPT}
          className="hidden"
          data-testid="import-table"
          onChange={(e) => {
            const f = e.target.files?.[0]
            e.target.value = ''
            if (f) void importSpreadsheet(importInto.current, f)
          }}
        />
        <NewInSpaceButton
          spaces={spaces}
          busy={busy || !me}
          testId="new-table"
          onCreate={(space) =>
            void run(
              () => tablesApi.create(space, 'Untitled table'),
              'Couldn’t make the table',
              true,
            )
          }
        >
          New table
        </NewInSpaceButton>
      </PageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <ListColumn width="reading">
          <ListBar
            tabs={scopeTabs(['all', 'mine', 'team'], 'tables')}
            tab={scope}
            onTab={setScope}
            tabsLabel="Whose tables"
            search={{ value: q, onChange: setQ, label: 'Search tables', testId: 'tables-search' }}
          />
          <ListPanel tab={scope}>
            {error ? (
              <p role="alert" className="mb-4 rounded-lg bg-ember-wash px-3 py-2 text-sm text-ink">
                {error}
              </p>
            ) : null}
            {list.failed ? (
              <LoadError things="tables" onRetry={list.reload} className="mb-4" />
            ) : null}
            {!list.failed && tables && tables.length === 0 ? (
              <EmptyState icon="table" title="No tables yet" testId="tables-empty">
                Trackers and lists with spreadsheet formulas, kept in {product()} so search and your
                AI tools can read them. Press New table, or import a CSV, Excel or OpenDocument
                file.
              </EmptyState>
            ) : null}
            {!list.failed && tables && tables.length > 0 && shown?.length === 0 ? (
              <EmptyState
                icon="table"
                title={
                  q.trim()
                    ? 'No tables match that'
                    : scope === 'team'
                      ? 'No team tables yet'
                      : 'No personal tables yet'
                }
                testId="tables-no-match"
              >
                {q.trim()
                  ? 'Search looks at table names.'
                  : scope === 'team'
                    ? 'Tables shared with the team show here.'
                    : 'Tables only you can see show here.'}
              </EmptyState>
            ) : null}
            <ListCard data-testid="tables-list">
              {(shown ?? []).map((t) => (
                <li key={`${t.space}/${t.id}`}>
                  <Link
                    to={`/tables/${encodeURIComponent(t.space)}/${t.id}`}
                    className={listLinkRowClass}
                  >
                    <Icon name="table" className="size-4 shrink-0 text-ink-faint" />
                    <span className="min-w-0 flex-1 truncate font-medium text-ink">{t.title}</span>
                    <span className="text-xs text-ink-faint">
                      {spaceLabel(t.space)} · {day(t.updated)}
                    </span>
                  </Link>
                </li>
              ))}
            </ListCard>
          </ListPanel>
        </ListColumn>
      </div>
    </>
  )
}
