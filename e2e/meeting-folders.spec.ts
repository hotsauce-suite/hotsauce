import { expect, test } from './meetings-fixtures'

// docs/PLAN-meeting-folders.md R13: a meeting with the same person as two filed ones offers
// "Add to Acme"; ✓ files it, and the folder's page in the sidebar lists all three.

const note = (title: string, date: string) =>
  `---\ntype: meeting\ntitle: ${title}\ndate: ${date}\nattendees:\n  - Dana Lee <dana@acme.example>\ntranscript: t.transcript.md\n---\n# ${title}\n\nNotes.\n`

test('files a meeting from its Add to suggestion and finds it in the folder', async ({
  page,
  member,
}) => {
  const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString()
  await member.api.writeFile(
    member.personal,
    'meetings/Acme/2026/10/intro.md',
    note('Acme intro', day(30)),
  )
  await member.api.writeFile(
    member.personal,
    'meetings/Acme/2026/11/scoping.md',
    note('Acme scoping', day(10)),
  )
  await member.api.writeFile(
    member.personal,
    'meetings/2026/12/kickoff.md',
    note('Acme kickoff', day(1)),
  )
  await member.api.writeFile(
    member.personal,
    'meetings/2026/12/t.transcript.md',
    '# Acme kickoff: transcript\n\n[00:00:01] **Me:** hello\n',
  )

  await page.goto('/meetings')
  const row = page
    .getByRole('listitem')
    .filter({ has: page.getByText('Acme kickoff') })
    .last()
  // The index takes the commits just after they land.
  await expect(async () => {
    await page.reload()
    await expect(row.getByTestId('folder-suggestion')).toContainText('Add to Acme', {
      timeout: 2_000,
    })
  }).toPass({ timeout: 20_000 })

  await row.getByTestId('folder-suggestion-accept').click()
  await expect(row.getByTestId('row-folder')).toContainText('Acme')
  await expect(page.getByTestId('folder-suggestion')).toHaveCount(0)

  const folder = page.getByTestId('meeting-folder').filter({ hasText: 'Acme' })
  await expect(folder).toContainText('3')
  await folder.click()
  await expect(page).toHaveURL(/\/meetings\/folder\/[^/]+\/Acme$/)
  await expect(page.getByTestId('folder-page').getByTestId('meeting-item')).toHaveCount(3)

  // The transcript went with the note.
  const moved = await member.api.readFile(member.personal, 'meetings/Acme/2026/12/t.transcript.md')
  expect(moved?.content).toContain('hello')
})
