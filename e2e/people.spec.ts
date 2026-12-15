import { uid } from './fixtures'
import { expect, test } from './meetings-fixtures'

// People (ARCHITECTURE §17, plan P7): open a meeting note, click an attendee, see their page with
// that meeting, write an About line, reload, and it's still there.

test('P7: attendee → person page → About survives a reload', async ({ page, member }) => {
  const id = uid()
  const email = `guest-${id}@partner-${id}.test`
  const title = `Partner intro ${id}`
  // A team meeting: the team can see Gia, so she can have a team note.
  const path = `meetings/2026/11/partner-${id}.md`
  const content = [
    '---',
    'type: meeting',
    `title: ${title}`,
    `date: ${new Date(Date.now() - 86_400_000).toISOString()}`,
    'attendees:',
    `  - ${member.name} <${member.email}>`,
    `  - Gia Guest <${email}>`,
    '---',
    `# ${title}`,
    '',
    'Talked pilots.',
    '',
  ].join('\n')
  const put = await member.request.put(`/api/spaces/${member.team}/file`, {
    data: { path, content },
  })
  expect(put.status(), await put.text()).toBeLessThan(300)

  await page.goto(`/meetings/${member.team}/${path}`)
  await page.getByTestId('meeting-attendee').filter({ hasText: 'Gia Guest' }).click()
  await expect(page).toHaveURL(new RegExp(`/people/${encodeURIComponent(email)}$`))

  const person = page.getByTestId('person-page')
  await expect(page.getByTestId('page-back')).toHaveText('People')
  await expect(page.getByTestId('page-header')).toContainText('Gia Guest')
  await expect(person.getByTestId('person-meeting').filter({ hasText: title })).toBeVisible()

  const about = `Leads partnerships ${id}.`
  await person.getByTestId('person-about-edit').click()
  await person.getByTestId('person-about-input').fill(about)
  await person.getByTestId('person-about-save').click()
  await expect(person.getByTestId('person-about-text')).toHaveText(about)

  await page.reload()
  await expect(page.getByTestId('person-about-text')).toHaveText(about)

  // They're on the People list too.
  await page.goto('/people')
  await page.getByTestId('people-search').fill(id)
  await expect(page.getByTestId('people-row')).toHaveCount(1)
  await expect(page.getByTestId('people-row')).toHaveAttribute('data-email', email)
})

test('add a team contact, save a private follow-up, snooze and finish it', async ({
  page,
  member,
}) => {
  const id = uid()
  const email = `pilot-${id}@partner.test`
  const title = `Send pricing ${member.name} ${id}`
  await page.goto('/people')
  await page.getByRole('button', { name: 'Add contact' }).click()
  await page.getByLabel('Email', { exact: true }).fill(email)
  await page.getByLabel('Full name').fill('Jamie Pilot')
  await page.getByLabel('Tags (comma separated)').fill('pilot, founder')
  await page.getByRole('button', { name: 'Add to team' }).click()
  await expect(page.getByTestId('page-header')).toContainText('Jamie Pilot')
  await page.getByRole('button', { name: '+ Follow-up' }).click()
  await page.getByLabel('Private task').fill(title)
  await page.getByLabel('Due', { exact: true }).fill('2026-01-01')
  await page.getByRole('button', { name: 'Save follow-up' }).click()
  await expect(page.getByRole('link', { name: title })).toBeVisible()
  await page.goto('/people')
  await page.getByRole('tab', { name: 'Needs attention' }).click()
  const row = page.getByRole('link', { name: title }).locator('xpath=../..')
  await row.getByRole('button', { name: 'Tomorrow' }).click()
  await expect(row).toHaveCount(0)
  await page.getByRole('button', { name: /All open/ }).click()
  await row.getByRole('button', { name: 'Done' }).click()
  await expect(row).toHaveCount(0)
})

test('Network searches a meeting title and clears private mail when leaving', async ({
  page,
  member,
}) => {
  const id = uid()
  const email = `guest-${id}@work.test`
  const title = `Review ${id}`
  const content = [
    '---',
    'type: meeting',
    `title: ${title}`,
    `date: ${new Date(Date.now() - 86400000).toISOString()}`,
    'attendees:',
    `  - ${member.email}`,
    `  - Guest Person <${email}>`,
    '---',
    title,
  ].join('\n')
  const saved = await member.request.put(`/api/spaces/${member.personal}/file`, {
    data: { path: `meetings/2026/12/${id}.md`, content },
  })
  expect(saved.ok()).toBeTruthy()
  await page.route('**/api/people/gmail', (r) =>
    r.fulfill({
      json: {
        connect: false,
        checked: 1,
        skipped: 0,
        contacts: [
          {
            email: 'private@partner.test',
            name: 'Private Recipient',
            sent: 1,
            lastSent: new Date().toISOString(),
          },
        ],
      },
    }),
  )
  await page.goto('/people')
  const network = page.getByRole('tab', { name: 'Network' })
  await network.click()
  const field = page.getByLabel('Who are you looking for?')
  await field.fill(title)
  await expect(page.getByText(email, { exact: true })).toBeVisible()
  await field.fill('')
  await page.locator('summary').filter({ hasText: 'Gmail' }).click()
  await page.getByRole('button', { name: 'Sync Gmail' }).click()
  const audience = page.getByLabel('People to include')
  await audience.selectOption('external')
  await field.fill('private@partner.test')
  // Typing preserves the audience dropdown and Gmail-only external contacts remain visible.
  await expect(audience).toHaveValue('external')
  await expect(page.getByText('Private Recipient', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Reset' }).click()
  await expect(audience).toHaveValue('any')
  await expect(field).toHaveValue('')
  await page.getByRole('tab', { name: 'Directory' }).click()
  await network.click()
  await field.fill('private@partner.test')
  await expect(page.getByText('Try fewer words or reset the filters.')).toBeVisible()

  // Navigating from a real person to a 404 address must clear the previous person's card.
  await page.goto(`/people/${encodeURIComponent(email)}`)
  await expect(page.getByTestId('person-page')).toBeVisible()
  await page.goto(`/people/${encodeURIComponent(`missing-${id}@example.test`)}`)
  await expect(page.getByRole('alert')).toContainText('No one by that address')
  await expect(page.getByTestId('person-page')).toHaveCount(0)
})

test('private check-ins and saved searches survive navigation', async ({ page, member }) => {
  const id = uid()
  const email = `check-${id}@example.org`
  const content = [
    '---',
    'type: meeting',
    'title: Follow up',
    `date: ${new Date(Date.now() - 14 * 86400000).toISOString()}`,
    'attendees:',
    `  - ${member.email}`,
    `  - ${email}`,
    '---',
    'Follow up',
  ].join('\n')
  expect(
    (
      await member.request.put(`/api/spaces/${member.personal}/file`, {
        data: { path: `meetings/2026/12/${id}.md`, content },
      })
    ).ok(),
  ).toBeTruthy()
  await page.goto('/people/' + encodeURIComponent(email))
  await page.getByLabel('Keep in touch', { exact: true }).selectOption('weekly')
  await expect(page.getByText(/Overdue since/)).toBeVisible()
  await page.goto('/people?view=attention')
  await page.getByRole('button', { name: 'We spoke today' }).click()
  await expect(page.getByRole('button', { name: 'We spoke today' })).toHaveCount(0)
  await page.getByRole('tab', { name: 'Network' }).click()
  const field = page.getByLabel('Who are you looking for?')
  await field.fill(id)
  await page.getByRole('button', { name: 'Save search', exact: true }).click()
  await page.getByLabel('Search name').fill('Key partners')
  await page.getByRole('button', { name: 'Save privately' }).click()
  const saved = page.getByRole('button', { name: 'Key partners', exact: true })
  await expect(saved).toBeVisible()
  await page.reload()
  await saved.click()
  await expect(field).toHaveValue(id)
  await expect(page.getByText(email, { exact: true }).first()).toBeVisible()
})

test('directory shows a readable suggested name above the original address', async ({
  page,
  member,
}) => {
  const id = uid()
  const email = `ada.lovelace+intro@partner-${id}.test`
  const content = [
    '---',
    'type: meeting',
    'title: Introduction',
    `date: ${new Date().toISOString()}`,
    'attendees:',
    `  - ${member.email}`,
    `  - ${email}`,
    '---',
    'Intro',
  ].join('\n')
  expect(
    (
      await member.request.put(`/api/spaces/${member.personal}/file`, {
        data: { path: `meetings/2026/12/${id}.md`, content },
      })
    ).ok(),
  ).toBeTruthy()
  await page.goto('/people')
  await page.getByTestId('people-search').fill('Ada Lovelace')
  const row = page.getByTestId('people-row').filter({ hasText: email })
  await expect(row).toContainText('Ada Lovelace')
  await expect(row).toContainText('From email')
  await row.getByRole('link').click()
  await expect(page.getByTestId('page-header')).toContainText('Ada Lovelace')
  await expect(page.getByRole('link', { name: email, exact: true })).toBeVisible()
})

test('People checks three profiles after opt-in and can be turned off', async ({
  page,
  member,
}) => {
  await member.request.get('/api/people')
  let enabled = false
  let checked = 0
  await page.route('**/api/people/enrichment', async (route) => {
    const { action } = route.request().postDataJSON()
    if (action === 'enable') enabled = true
    if (action === 'disable') enabled = false
    if (action === 'next') checked++
    await route.fulfill({ json: { allowed: true, enabled, checked } })
  })
  await page.goto('/people')
  await page.locator('summary').filter({ hasText: 'Automatic enrichment' }).click()
  const enable = page.getByRole('button', { name: 'Enable web research' })
  await expect(enable).toBeVisible()
  expect(checked).toBe(0)
  await enable.click()
  await expect(page.getByText('3 checked in 90 days')).toBeVisible()
  await page.reload()
  await page.locator('summary').filter({ hasText: 'Automatic enrichment' }).click()
  await expect(page.getByText('6 checked in 90 days')).toBeVisible()
  await page.getByRole('button', { name: 'Turn off and clear suggestions' }).click()
  await expect(enable).toBeVisible()
  expect(enabled).toBe(false)
})
