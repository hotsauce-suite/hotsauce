---
about: People, the directory of everyone you meet with.
help: https://hotsauce.work/help/people.html
---
# People

People combines team contacts with people from your meetings, tasks and calendar.

## Find People

Click People in the left bar, or press {key:go.people}. It opens [People](/people).

## Look someone up

Search by name, email, company, tag, owner, location or job title, and open their page: past and next meetings, open tasks and a shared note.

## Add a note about someone

Open their page and write in the shared note. The whole team sees it.

## Add a contact or update a profile

1. Choose **Add contact**, enter an email and any details you know, then choose **Add to team**. Everyone on the team can see this contact.
2. To import saved contacts from Google, choose **Google Contacts** at the top of People, filter by label or search, select who to bring in, and choose **Import**. Existing contacts only have blank fields filled in (saved details are never overwritten).
3. On a shared contact, choose **Add profile details** or **Edit profile**. Add a role, company, location, phone number, LinkedIn profile, relationship owner, introduction or tags, then choose **Save profile**. The owner is a label. It doesn’t assign tasks.
4. People from private meetings stay private unless you add them as team contacts yourself. Company pages group contacts by work email domain.

## Follow up

1. Open a person and choose **+ Follow-up**. You can also expand the open items from recent meetings and choose **Use as follow-up**. These are suggestions from the meeting, whoever owns them.
2. Review the private task and date, then choose **Save follow-up**. It appears in Tasks and in Today when due. Completing it leaves the original meeting checklist alone.
3. Open **Needs attention** in People for due and overdue follow-ups. Show all open follow-ups to include future dates. Choose **Tomorrow** to move a due date or **Done** to complete the task.

## What you can't do here

You can rename a shared contact in their profile. You can’t change their email, move, delete or restore a contact here. Share a profile by sending its address. Each member sees only the meetings and tasks they can read.

## Search your network

1. Choose **Network** in People. Type names, roles, tags or topics from the five latest meeting titles. Select **Has an introduction path** for recorded introductions and teammates who attended a meeting with that person. Open the linked meeting to check.
2. For a question like “Which outside founders have we met more than twice?”, choose **Ask AI**. Only the question goes to the workspace model. Check the filters it chose. If AI is unavailable, use keywords.
3. Activity counts meetings from the past 90 days. A recent sent email adds one point, however many you sent. Frequent means at least three points. Choose Quiet for 30 or 90 days since the last recorded activity. Missing dates are separate.
4. Add a line starting with Role, Company or Location followed by a colon in About, or include a single LinkedIn profile URL. People fills gaps from these notes without changing saved profile fields.

## Sync recent Gmail contacts

1. In Network, expand Gmail and choose **Sync Gmail**. If asked, allow Google metadata access, then return and sync again. Your admin must have enabled Gmail API access for the Google sign-in app.
2. This checks up to 50 sent messages for dates and single To recipients. It skips mail with several recipients, Cc or Bcc, and never reads subjects or bodies. If Gmail is busy, wait a few minutes and sync again. Results last until you leave Network or choose **Clear results**. Sync again for fresh activity.
3. For a new recipient choose **Review team contact**. Check the fields before choosing **Add to team**. Other members can then see those fields. Your mail activity stays private.

## Keep in touch

On a person’s page choose **Keep in touch** and pick weekly, monthly, quarterly or yearly. The reminder starts from your last dated meeting note or today if there isn’t one. A later meeting note resets it. Choose **We spoke today** for a call or email, **Snooze 1 week** to put off a due reminder or **Off** to stop. Only you see these settings.

## Save a Network search

Choose **Save search** after filtering Network or using Ask AI. Name it, choose how often to review it and select **Save privately**. Pick On demand to keep it as a shortcut. **Manage saved searches** lets you change the schedule or remove a search.

Open **Needs attention** or the People tile on Today for due reminders and current match counts. Reviews reuse the saved filters on directory contacts, excluding temporary Gmail results. Open a search to see the matches. Choose **Mark reviewed** in Needs attention to start the next interval. Reviews appear in the app without sending email or push alerts.

## Automatic enrichment

The directory fills missing details from attendee names, labeled About lines such as **Role** and Based in, and company names saved for the same work domain. Conflicting company names are skipped. Saved profile fields always take priority.

For optional public lookups, an admin must configure Anthropic, set a positive monthly assistant limit and turn on **Allow web research in People** in **Organization → AI**. Each member can then open **Automatic enrichment** in the directory and choose **Enable web research**. It sends the full name and work domain of external contacts from past meetings to Anthropic. It skips guessed names and recognized personal email domains. Checks count toward your assistant allowance. A check that fails waits a day before trying that person again, so revisiting the directory doesn't spend more. If another check is already running, wait a minute and choose **Check next 3**.

Each visit checks up to three eligible profiles. Choose **Check next 3** for another batch. Checks expire after 90 days, including searches without a match. Open a profile to review private suggestions and their sources on the employer’s website. Verify them before adding anything to the shared profile. **Turn off and clear suggestions** stops new lookups and clears current suggestions from personal space. Earlier versions remain in Git history.
