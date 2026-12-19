/**
 * In-memory fake Google People API v1 for dev mode (`AUTH_MODE=dev`) and automated tests.
 */
export class FakeGoogleContacts {
  readonly fetch: typeof fetch = async (input) => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
    )

    if (url.pathname.endsWith('/v1/contactGroups')) {
      return Response.json({
        contactGroups: [
          {
            resourceName: 'contactGroups/myContacts',
            name: 'myContacts',
            groupType: 'SYSTEM_CONTACT_GROUP',
          },
          {
            resourceName: 'contactGroups/grp-investors',
            name: 'Investors',
            formattedName: 'Investors',
            groupType: 'USER_CONTACT_GROUP',
          },
          {
            resourceName: 'contactGroups/grp-customers',
            name: 'Customers',
            formattedName: 'Customers',
            groupType: 'USER_CONTACT_GROUP',
          },
          {
            resourceName: 'contactGroups/grp-advisors',
            name: 'Advisors',
            formattedName: 'Advisors',
            groupType: 'USER_CONTACT_GROUP',
          },
        ],
      })
    }

    if (url.pathname.endsWith('/v1/people/me/connections')) {
      return Response.json({
        connections: [
          {
            names: [{ displayName: 'Elena Rostova' }],
            emailAddresses: [{ value: 'elena@northstar.vc', metadata: { primary: true } }],
            organizations: [{ name: 'Northstar Ventures', title: 'Partner' }],
            phoneNumbers: [{ value: '+1 415-555-0192' }],
            addresses: [{ city: 'San Francisco', region: 'CA' }],
            urls: [{ value: 'https://www.linkedin.com/in/elenarostova' }],
            biographies: [{ value: 'Met at SaaStr. Interested in Series A.' }],
            memberships: [
              {
                contactGroupMembership: { contactGroupResourceName: 'contactGroups/grp-investors' },
              },
            ],
          },
          {
            names: [{ displayName: 'Marcus Vance' }],
            emailAddresses: [{ value: 'marcus@acme.co', metadata: { primary: true } }],
            organizations: [{ name: 'Acme Corp', title: 'VP Engineering' }],
            phoneNumbers: [{ value: '+1 212-555-0148' }],
            addresses: [{ city: 'New York', region: 'NY' }],
            memberships: [
              {
                contactGroupMembership: { contactGroupResourceName: 'contactGroups/grp-customers' },
              },
            ],
          },
          {
            names: [{ displayName: 'Priya Menon' }],
            emailAddresses: [{ value: 'priya@menonadvisory.com', metadata: { primary: true } }],
            organizations: [{ name: 'Menon Advisory', title: 'GTM Advisor' }],
            addresses: [{ city: 'Austin', region: 'TX' }],
            biographies: [{ value: 'Helps with enterprise pricing and sales playbooks.' }],
            memberships: [
              {
                contactGroupMembership: { contactGroupResourceName: 'contactGroups/grp-advisors' },
              },
            ],
          },
          {
            // Contact without an email address — should be skipped and counted.
            names: [{ displayName: 'Mom (No Email)' }],
            phoneNumbers: [{ value: '+1 555-0100' }],
          },
        ],
      })
    }

    return new Response('Not found', { status: 404 })
  }
}
