import { render, screen } from '@testing-library/react'
import { HttpResponse, http } from 'msw'
import { describe, expect, it } from 'vitest'
import type { BackupsState } from '../../api/org'
import { server } from '../../test/mockServer'
import { BackupsSection } from './BackupsSection'

const serve = (lastEncrypted: boolean | undefined) =>
  server.use(
    http.get('/api/admin/org/backups', () =>
      HttpResponse.json({
        enabled: true,
        folder: 'backups/acme/',
        status: {
          lastSuccessAt: '2026-12-15T03:00:00Z',
          lastBytes: 2_000_000,
          ...(lastEncrypted === undefined ? {} : { lastEncrypted }),
        },
        backups: [],
      } satisfies BackupsState),
    ),
  )

describe('BackupsSection (docs/PLAN-crypto-review.md R5)', () => {
  it('says when the last backup was encrypted', async () => {
    serve(true)
    render(<BackupsSection />)
    expect(await screen.findByTestId('backups-encryption')).toHaveTextContent(
      'Encrypted before it left the server.',
    )
  })

  it('says how to encrypt when it was not', async () => {
    serve(false)
    render(<BackupsSection />)
    expect(await screen.findByTestId('backups-encryption')).toHaveTextContent(
      'Not encrypted: set HOTSAUCE_BACKUP_KEY on the server',
    )
  })
})
