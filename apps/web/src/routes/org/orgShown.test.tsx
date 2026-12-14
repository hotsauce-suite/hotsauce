import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { OrgState } from '../../api/org'
import { orgShown, Summary } from './sections'

const secret = { set: false, last4: null }
const state = (lockedByEnv: OrgState['lockedByEnv']) =>
  ({
    settings: {
      orgName: 'Old name',
      productName: '',
      allowedDomains: ['old.example'],
      allowedEmails: [],
      adminEmails: ['me@old.example'],
      hostKind: 'local',
    },
    effective: {
      orgName: 'Acme',
      productName: 'Acme Office',
      allowedDomains: ['new.example', 'old.example'],
      allowedEmails: [],
      adminEmails: ['me@old.example', 'me@new.example'],
      hostKind: 'local',
      ai: false,
      transcription: false,
      publicUrl: 'https://office.new.example',
    },
    lockedByEnv,
    secrets: new Proxy({}, { get: () => secret }),
  }) as unknown as OrgState

describe('who can sign in, as shown', () => {
  it('shows what the environment sets, not a stale saved value', () => {
    const shown = orgShown(
      state({ orgName: true, productName: true, allowedDomains: true, adminEmails: true }),
    )
    expect(shown).toEqual({
      orgName: 'Acme',
      productName: 'Acme Office',
      allowedDomains: ['new.example', 'old.example'],
      allowedEmails: [],
      adminEmails: ['me@old.example', 'me@new.example'],
    })
  })

  it('shows the saved value when the environment sets nothing', () => {
    const shown = orgShown(state({}))
    expect(shown.orgName).toBe('Old name')
    expect(shown.allowedDomains).toEqual(['old.example'])
    expect(shown.adminEmails).toEqual(['me@old.example'])
  })

  it('the Workspace summary lists the domains the server enforces', () => {
    render(<Summary state={state({ allowedDomains: true, adminEmails: true })} />)
    expect(screen.getByText('@new.example, @old.example')).toBeInTheDocument()
    expect(screen.getByText('me@old.example, me@new.example')).toBeInTheDocument()
  })
})
