// MSW routes for Hotsauce Tables (`/api/tables`, ARCHITECTURE §22), in memory and shaped like the
// server's (apps/server/src/tables). Formulas work as they do in the app: the grid works them out
// in the browser. Excel export and import aren't in the demo; CSV export gives worked-out values, as the server's does.

import {
  type Column,
  fitColumns,
  isTableId,
  MAX_TABLE_COLUMNS,
  MAX_TABLE_ROWS,
  newId,
  normalizeCells,
  parseCsv,
  TableFrontmatter,
  tableProblem,
} from '@hotsauce/format'
import { type AnyHandler, delay, HttpResponse, http } from 'msw'
import type { AnswerTable, TableSummary, TableView } from '../api/tables'
import type { FakeUser } from './fakeRepo'
import { ADA, PRIYA, SAM, seedId } from './seed'

const HOUR = 3_600_000
const DAY = 24 * HOUR

const error = (status: number, code: string, message: string) =>
  HttpResponse.json({ error: { code, message } }, { status })

const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z')
/** A date `n` days from today, as a date column holds it, so the samples never go stale. */
const day = (n: number) => iso(Date.now() + n * DAY).slice(0, 10)

let version = 0
const nextBlobOid = () => `table-blob-${++version}`

interface FakeTable {
  space: string
  id: string
  title: string
  columns: Column[]
  cells: string[][]
  created: string
  createdBy: string
  updated: string
  updatedBy: string
  blobOid: string
}

export class FakeTables {
  readonly tables = new Map<string, FakeTable>()
  /** Members whose personal sample table is in already. */
  readonly seeded = new Set<string>()

  key(space: string, id: string): string {
    return `${space}/${id}`
  }

  get(space: string, id: string): FakeTable | undefined {
    return this.tables.get(this.key(space, id))
  }

  put(table: FakeTable): void {
    this.tables.set(this.key(table.space, table.id), table)
  }
}

function sample(
  space: string,
  id: string,
  title: string,
  by: string,
  ago: number,
  columns: Column[],
  cells: string[][],
): FakeTable {
  const at = iso(Date.now() - ago)
  return {
    space,
    id,
    title,
    columns: fitColumns(columns, cells[0]?.length ?? 1),
    cells: normalizeCells(cells),
    created: at,
    createdBy: by,
    updated: at,
    updatedBy: by,
    blobOid: nextBlobOid(),
  }
}

/** The team's sample tables: a budget with formulas, a pipeline with choices, a visit log. */
export function seedTables(fake: FakeTables): void {
  fake.put(
    sample(
      'team',
      seedId('TB', 1),
      'Q1 budget',
      PRIYA.email,
      3 * HOUR,
      [{ type: 'text' }, { type: 'number' }, { type: 'number' }, { type: 'number' }],
      [
        ['Item', 'Planned', 'Spent', 'Left'],
        ['Software', '4800', '4150', '=B2-C2'],
        ['Travel', '6000', '3720', '=B3-C3'],
        ['Equipment', '12500', '11980', '=B4-C4'],
        ['Training', '2500', '900', '=B5-C5'],
        ['Events', '3000', '3240', '=B6-C6'],
        ['Total', '=SUM(B2:B6)', '=SUM(C2:C6)', '=B7-C7'],
      ],
    ),
  )
  fake.put(
    sample(
      'team',
      seedId('TB', 2),
      'Hiring pipeline',
      SAM.email,
      DAY + 2 * HOUR,
      [
        { type: 'text' },
        { type: 'text' },
        { type: 'choice', options: ['Applied', 'Phone screen', 'Interview', 'Offer', 'Hired'] },
        { type: 'person' },
        { type: 'date' },
        { type: 'checkbox' },
      ],
      [
        ['Candidate', 'Role', 'Stage', 'Owner', 'Next step', 'References checked'],
        ['Jordan Reyes', 'Product designer', 'Interview', ADA.email, day(5), 'FALSE'],
        ['Mei Chen', 'Operations lead', 'Offer', PRIYA.email, day(2), 'TRUE'],
        ['Tomás Silva', 'Product designer', 'Phone screen', SAM.email, day(3), 'FALSE'],
        ['Aisha Bello', 'Data engineer', 'Applied', ADA.email, day(7), 'FALSE'],
        ['Noah Fischer', 'Operations lead', 'Hired', PRIYA.email, day(-8), 'TRUE'],
      ],
    ),
  )
  fake.put(
    sample(
      'team',
      seedId('TB', 3),
      'Customer workshops',
      ADA.email,
      4 * DAY,
      [
        { type: 'text' },
        { type: 'date' },
        { type: 'number' },
        { type: 'number' },
        { type: 'link' },
      ],
      [
        ['Customer', 'Held', 'Attendees', 'Hours', 'Notes'],
        ['Northwind', day(-21), '14', '2.5', 'https://example.com/notes/northwind'],
        ['Riverside Co', day(-19), '9', '2', 'https://example.com/notes/riverside'],
        ['Harbor & Sons', day(-14), '21', '3', 'https://example.com/notes/harbor'],
        ['Hilltop Labs', day(-7), '6', '1.5', 'https://example.com/notes/hilltop'],
        ['Total', '', '=SUM(C2:C5)', '=SUM(D2:D5)', ''],
      ],
    ),
  )
}

function seedPersonalTable(fake: FakeTables, user: FakeUser): void {
  fake.put(
    sample(
      user.handle,
      seedId('TB', 9),
      'Reading list',
      user.email,
      2 * DAY,
      [{ type: 'text' }, { type: 'text' }, { type: 'checkbox' }, { type: 'number' }],
      [
        ['Title', 'Author', 'Done', 'Rating'],
        ['Thinking in Systems', 'Donella Meadows', 'TRUE', '5'],
        ['The Mom Test', 'Rob Fitzpatrick', 'TRUE', '4'],
        ['Shape Up', 'Ryan Singer', 'FALSE', ''],
      ],
    ),
  )
}

const summaryOf = (t: FakeTable): TableSummary => ({
  space: t.space,
  id: t.id,
  title: t.title,
  updated: t.updated,
  updatedBy: t.updatedBy,
})

const viewOf = (t: FakeTable): TableView => ({
  ...summaryOf(t),
  columns: t.columns,
  cells: t.cells,
  created: t.created,
  createdBy: t.createdBy,
  blobOid: t.blobOid,
})

const cleanTitle = (title: string) => title.replace(/\s+/g, ' ').trim().slice(0, 200)

export interface TableHandlerDeps {
  tables: FakeTables
  latencyMs: number
  principal: (request: Request) => FakeUser | Response
  seeded: boolean
  /** A form's answers as a table (the form routes' own), or a Response when it can't be read. */
  answerTable: (user: FakeUser, space: string, id: string) => AnswerTable | Response
}

export function tableHandlers(deps: TableHandlerDeps): AnyHandler[] {
  const { tables: fake, principal } = deps
  const wait = () => (deps.latencyMs > 0 ? delay(deps.latencyMs) : Promise.resolve())
  const canAccess = (user: FakeUser, space: string) => space === 'team' || space === user.handle
  const forbidden = (space: string) =>
    error(403, 'forbidden', `You don't have access to the space "${space}"`)

  type Args = { request: Request; user: FakeUser; params: Record<string, unknown> }
  const authed =
    (fn: (args: Args) => Response | Promise<Response>) =>
    async ({ request, params }: { request: Request; params: Record<string, unknown> }) => {
      await wait()
      const user = principal(request)
      if (user instanceof Response) return user
      if (deps.seeded && !fake.seeded.has(user.email)) {
        fake.seeded.add(user.email)
        seedPersonalTable(fake, user)
      }
      return fn({ request, user, params })
    }

  const one = (user: FakeUser, params: Record<string, unknown>): FakeTable | Response => {
    const space = String(params.space)
    const id = String(params.id)
    if (!canAccess(user, space)) return forbidden(space)
    const table = isTableId(id) ? fake.get(space, id) : undefined
    return table ?? error(404, 'not_found', 'No such table')
  }

  /** A new table, checked as the server checks it. */
  const create = (
    user: FakeUser,
    space: string,
    input: { title: string; columns?: Column[]; cells?: string[][] },
  ): Response => {
    if (!canAccess(user, space)) return forbidden(space)
    const cells = normalizeCells(input.cells ?? [['Name', 'Notes']])
    const columns = fitColumns(input.columns ?? [], cells[0]?.length ?? 1)
    const problem = tableProblem(columns, cells)
    if (problem) return error(400, 'bad_request', problem)
    const now = iso(Date.now())
    const table: FakeTable = {
      space,
      id: newId(),
      title: cleanTitle(input.title) || 'Untitled table',
      columns,
      cells,
      created: now,
      createdBy: user.email,
      updated: now,
      updatedBy: user.email,
      blobOid: nextBlobOid(),
    }
    fake.put(table)
    return HttpResponse.json(viewOf(table))
  }

  return [
    http.get(
      '/api/tables',
      authed(({ user }) => {
        const list = [...fake.tables.values()]
          .filter((t) => canAccess(user, t.space))
          .map(summaryOf)
          .sort((a, b) => (b.updated ?? '').localeCompare(a.updated ?? ''))
        return HttpResponse.json({ tables: list })
      }),
    ),

    http.post(
      '/api/tables/import',
      authed(async ({ request, user }) => {
        const form = await request.formData()
        const space = String(form.get('space') ?? '')
        const file = form.get('file')
        // Not `instanceof File`: a test's File and the request's can come from different realms.
        if (!file || typeof file === 'string') {
          return error(400, 'bad_request', 'Choose a file to import')
        }
        const lower = file.name.toLowerCase()
        if (!lower.endsWith('.csv') && !lower.endsWith('.tsv') && !lower.endsWith('.txt')) {
          return error(400, 'bad_request', 'The demo imports .csv files; the app takes .xlsx too')
        }
        const text = await file.text()
        const rows = lower.endsWith('.tsv')
          ? text.split(/\r?\n/).map((l) => l.split('\t'))
          : parseCsv(text)
        if (rows.length > MAX_TABLE_ROWS) {
          return error(400, 'bad_request', `A table can have ${MAX_TABLE_ROWS - 1} rows at most`)
        }
        const cells = rows.map((row) => {
          let end = row.length
          while (end > 0 && row[end - 1] === '') end--
          return row.slice(0, end)
        })
        if (cells.some((r) => r.length > MAX_TABLE_COLUMNS)) {
          return error(400, 'bad_request', `A table can have ${MAX_TABLE_COLUMNS} columns at most`)
        }
        return create(user, space, { title: file.name.replace(/\.[^.]+$/, ''), cells })
      }),
    ),

    http.post(
      '/api/tables',
      authed(async ({ request, user }) => {
        const body = (await request.json().catch(() => ({}))) as {
          space?: unknown
          title?: unknown
          fromForm?: { space?: unknown; id?: unknown }
        }
        const space = String(body.space ?? '')
        if (body.fromForm) {
          const answers = deps.answerTable(
            user,
            String(body.fromForm.space ?? ''),
            String(body.fromForm.id ?? ''),
          )
          if (answers instanceof Response) return answers
          return create(user, space, {
            title: `${answers.title} answers`,
            columns: answers.columns,
            cells: answers.cells,
          })
        }
        return create(user, space, { title: String(body.title ?? '') })
      }),
    ),

    http.get(
      '/api/tables/:space/:id',
      authed(({ user, params }) => {
        const table = one(user, params)
        return table instanceof Response ? table : HttpResponse.json(viewOf(table))
      }),
    ),

    http.put(
      '/api/tables/:space/:id',
      authed(async ({ request, user, params }) => {
        const table = one(user, params)
        if (table instanceof Response) return table
        const body = (await request.json().catch(() => ({}))) as {
          title?: unknown
          columns?: unknown
          cells?: unknown
          blobOid?: unknown
        }
        if (body.blobOid !== table.blobOid) {
          return error(
            409,
            'conflict',
            'Someone changed this table at the same time; reload to see it',
          )
        }
        if (!Array.isArray(body.cells)) return error(400, 'bad_request', 'Send the cells')
        const cells = normalizeCells(body.cells as string[][])
        const parsed = TableFrontmatter.shape.columns.safeParse(body.columns)
        if (!parsed.success) return error(400, 'bad_request', 'Those columns can’t be saved')
        const columns = fitColumns(parsed.data, cells[0]?.length ?? 1)
        const title = cleanTitle(String(body.title ?? ''))
        if (!title) return error(400, 'bad_request', 'A table needs a name')
        const problem = tableProblem(columns, cells)
        if (problem) return error(400, 'bad_request', problem)
        Object.assign(table, {
          title,
          columns,
          cells,
          updated: iso(Date.now()),
          updatedBy: user.email,
          blobOid: nextBlobOid(),
        })
        return HttpResponse.json(viewOf(table))
      }),
    ),

    http.delete(
      '/api/tables/:space/:id',
      authed(({ user, params }) => {
        const table = one(user, params)
        if (table instanceof Response) return table
        fake.tables.delete(fake.key(table.space, table.id))
        return new HttpResponse(null, { status: 204 })
      }),
    ),

    http.get(
      '/api/tables/:space/:id/csv',
      authed(async ({ user, params }) => {
        const table = one(user, params)
        if (table instanceof Response) return table
        const name = `${table.title.replace(/[^\w .-]+/g, '').trim() || 'table'}.csv`
        // Worked-out values, as the server exports them; the grid's own engine does the sums.
        const { loadEngine, Sheet } = await import('../apps/tables/sheet')
        await loadEngine()
        const sheet = new Sheet(table.cells)
        const lines = table.cells.map((row, r) =>
          row
            .map((_, c) => {
              const v = sheet.value(r, c)
              const safe = /^[=+\-@\t\r]/.test(v) && !/^-?\d+(\.\d+)?$/.test(v) ? `'${v}` : v
              return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
            })
            .join(','),
        )
        return new HttpResponse(`\uFEFF${lines.join('\r\n')}\r\n`, {
          headers: {
            'content-type': 'text/csv; charset=utf-8',
            'content-disposition': `attachment; filename="${name}"`,
          },
        })
      }),
    ),
  ]
}
