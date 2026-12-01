import assert from 'node:assert/strict'
import test from 'node:test'

import {
  isInternalTrafficMetadata,
  listInternalTrafficUsers,
  resolveReportExclusions,
} from './report-exclusions.ts'

function createClient({ admins = [], adminError = null, pages = [[]], listError = null } = {}) {
  const calls = { listUsers: [], adminQuery: [] }
  return {
    calls,
    from: table => ({
      select: columns => ({
        eq: async (column, value) => {
          calls.adminQuery.push({ table, columns, column, value })
          return { data: adminError ? null : admins, error: adminError }
        },
      }),
    }),
    auth: {
      admin: {
        listUsers: async params => {
          calls.listUsers.push(params)
          if (listError) return { data: null, error: listError }
          return { data: { users: pages[params.page - 1] ?? [] }, error: null }
        },
      },
    },
  }
}

const qaUser = {
  id: '5ab0754d-a09b-49dc-8e73-8443f99cfaf6',
  email: 'QA.Agent@Example.com ',
  app_metadata: { provider: 'google', internal_traffic: true },
}
const customer = { id: 'cust-1', email: 'buyer@studio.com', app_metadata: { provider: 'google' } }

test('trusts only the explicit boolean app_metadata flag', () => {
  assert.equal(isInternalTrafficMetadata({ internal_traffic: true }), true)
  assert.equal(isInternalTrafficMetadata({ internal_traffic: 'true' }), false)
  assert.equal(isInternalTrafficMetadata({ internal_traffic: 1 }), false)
  assert.equal(isInternalTrafficMetadata({}), false)
  assert.equal(isInternalTrafficMetadata(null), false)
  assert.equal(isInternalTrafficMetadata(undefined), false)
})

test('returns only flagged users, with normalized emails and their auth ids', async () => {
  const client = createClient({
    pages: [[
      qaUser,
      customer,
      { id: 'str-flag', email: 'string@flag.com', app_metadata: { internal_traffic: 'true' } },
      { id: 'no-meta', email: 'nometa@studio.com' },
    ]],
  })

  const result = await listInternalTrafficUsers(client)

  assert.deepEqual(result.emails, ['qa.agent@example.com'])
  assert.deepEqual(result.userIds, [qaUser.id])
})

test('keeps the id of a flagged user that has no email', async () => {
  const client = createClient({
    pages: [[{ id: 'phone-only', email: null, app_metadata: { internal_traffic: true } }]],
  })

  const result = await listInternalTrafficUsers(client)

  assert.deepEqual(result.emails, [])
  assert.deepEqual(result.userIds, ['phone-only'])
})

test('pages through every auth user until a short page', async () => {
  const client = createClient({
    pages: [
      [customer, { ...customer, id: 'cust-2' }],
      [{ ...customer, id: 'cust-3' }, qaUser],
      [{ id: 'late', email: 'late@internal.test', app_metadata: { internal_traffic: true } }],
    ],
  })

  const result = await listInternalTrafficUsers(client, { perPage: 2 })

  assert.deepEqual(client.calls.listUsers, [
    { page: 1, perPage: 2 },
    { page: 2, perPage: 2 },
    { page: 3, perPage: 2 },
  ])
  assert.deepEqual(result.userIds, [qaUser.id, 'late'])
})

test('requests one more page when the last page is exactly full', async () => {
  const client = createClient({ pages: [[customer, qaUser]] })

  const result = await listInternalTrafficUsers(client, { perPage: 2 })

  assert.equal(client.calls.listUsers.length, 2)
  assert.deepEqual(result.userIds, [qaUser.id])
})

test('fails closed when the auth lookup errors', async () => {
  const client = createClient({ listError: { message: 'service unavailable' } })

  await assert.rejects(
    () => listInternalTrafficUsers(client),
    /Failed to resolve internal accounts: service unavailable/
  )
})

test('fails closed when the auth lookup returns no user list', async () => {
  const client = createClient()
  client.auth.admin.listUsers = async () => ({ data: {}, error: null })

  await assert.rejects(
    () => listInternalTrafficUsers(client),
    /Failed to resolve internal accounts: auth user list unavailable/
  )
})

test('fails closed instead of truncating when the scan exceeds its page limit', async () => {
  const client = createClient({ pages: [[customer], [customer], [customer]] })

  await assert.rejects(
    () => listInternalTrafficUsers(client, { perPage: 1, maxPages: 2 }),
    /auth user scan exceeded its page limit/
  )
})

test('combines active admins and flagged accounts into one de-duplicated email set', async () => {
  const client = createClient({
    admins: [
      { email: ' Admin@KStoryBridge.com' },
      { email: null },
      { email: 'qa.agent@example.com' },
    ],
    pages: [[qaUser, customer]],
  })

  const result = await resolveReportExclusions(client)

  assert.deepEqual(client.calls.adminQuery, [
    { table: 'admin', columns: 'email', column: 'active', value: true },
  ])
  assert.deepEqual(result.adminEmails, ['admin@kstorybridge.com', 'qa.agent@example.com'])
  assert.deepEqual(result.internalEmails, ['qa.agent@example.com'])
  assert.deepEqual(result.emails, ['admin@kstorybridge.com', 'qa.agent@example.com'])
  assert.deepEqual(result.internalUserIds, [qaUser.id])
})

test('never excludes an ordinary customer', async () => {
  const client = createClient({ admins: [], pages: [[customer]] })

  const result = await resolveReportExclusions(client)

  assert.deepEqual(result.emails, [])
  assert.deepEqual(result.internalUserIds, [])
})

test('fails closed when the admin lookup errors', async () => {
  const client = createClient({ adminError: { message: 'permission denied' } })

  await assert.rejects(
    () => resolveReportExclusions(client),
    /Failed to load active admins: permission denied/
  )
  assert.equal(client.calls.listUsers.length, 0)
})

test('fails closed when admins load but the auth lookup errors', async () => {
  const client = createClient({
    admins: [{ email: 'admin@kstorybridge.com' }],
    listError: { message: 'timeout' },
  })

  await assert.rejects(
    () => resolveReportExclusions(client),
    /Failed to resolve internal accounts: timeout/
  )
})
