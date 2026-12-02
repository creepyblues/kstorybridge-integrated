// In-memory stand-in for the parts of supabase-js the report helpers use.
// Shared by the unit tests and by the dry-run script's --fixture mode.
// It only reads: there is no insert, update, delete or rpc.

const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

/**
 * @param {object} options
 * @param {Record<string, object[]>} options.tables   rows per table
 * @param {object[]} [options.authUsers]               auth.users records
 * @param {Record<string, object>} [options.errors]    table -> error to return
 * @param {number} [options.maxRows]                   server-side row cap (PostgREST max-rows)
 * @param {boolean} [options.authError]                make the auth scan fail
 */
export function createFakeReportClient({
  tables = {},
  authUsers = [],
  errors = {},
  maxRows = Infinity,
  authError = false,
} = {}) {
  const calls = { queries: [], listUsers: [] }

  const query = table => {
    const state = { table, filters: [], orderBy: null, from: 0, to: Infinity, columns: null }
    const run = () => {
      calls.queries.push({ table, filters: state.filters.map(f => f.label), range: [state.from, state.to] })
      if (errors[table]) return { data: null, error: errors[table], count: null }
      let rows = (tables[table] ?? []).filter(row => state.filters.every(f => f.test(row)))
      if (state.orderBy) rows = [...rows].sort((a, b) => compare(a[state.orderBy], b[state.orderBy]))
      const count = rows.length
      const end = Math.min(state.to, state.from + maxRows - 1)
      return { data: rows.slice(state.from, end + 1), error: null, count }
    }
    const builder = {
      eq: (column, value) => {
        state.filters.push({ label: `${column}=eq.${value}`, test: row => row[column] === value })
        return builder
      },
      gte: (column, value) => {
        state.filters.push({ label: `${column}=gte`, test: row => row[column] != null && row[column] >= value })
        return builder
      },
      lt: (column, value) => {
        state.filters.push({ label: `${column}=lt`, test: row => row[column] != null && row[column] < value })
        return builder
      },
      not: (column, operator, value) => {
        if (operator !== 'is' || value !== null) throw new Error('fake client: unsupported not()')
        state.filters.push({ label: `${column}=not.is.null`, test: row => row[column] != null })
        return builder
      },
      // Exact, case-sensitive match — the same as PostgREST `in`.
      in: (column, values) => {
        state.filters.push({ label: `${column}=in`, test: row => values.includes(row[column]) })
        return builder
      },
      order: column => {
        state.orderBy = column
        return builder
      },
      range: (from, to) => {
        state.from = from
        state.to = to
        return builder
      },
      then: (resolve, reject) => Promise.resolve().then(run).then(resolve, reject),
    }
    return builder
  }

  return {
    calls,
    from: table => ({ select: () => query(table) }),
    auth: {
      admin: {
        listUsers: async ({ page, perPage }) => {
          calls.listUsers.push({ page, perPage })
          if (authError) return { data: null, error: { message: 'auth unavailable for someone@example.com' } }
          return { data: { users: authUsers.slice((page - 1) * perPage, page * perPage) }, error: null }
        },
      },
    },
  }
}

// One reporting week containing the fixture activity.
export const FIXTURE_WINDOW = Object.freeze({
  start: new Date('2026-11-30T08:00:00.000Z'),
  endExclusive: new Date('2026-12-07T08:00:00.000Z'),
  startDate: '2026-11-30',
  endDate: '2026-12-06',
})

const inside = '2026-12-01T23:20:00.000Z'

/**
 * A small world covering every identity case the exclusion rules must handle.
 * Emails use reserved example domains.
 */
export function createReportFixture() {
  const authUsers = [
    { id: 'u-customer', email: 'buyer@studio.example', app_metadata: { provider: 'google' } },
    { id: 'u-customer-2', email: 'second@studio.example', app_metadata: {} },
    { id: 'u-qa', email: 'qa.agent@internal.example', app_metadata: { provider: 'google', internal_traffic: true } },
    { id: 'u-qa-mixed', email: 'mixed.case@internal.example', app_metadata: { internal_traffic: true } },
    { id: 'u-qa-changed', email: 'changed.auth@internal.example', app_metadata: { internal_traffic: true } },
    { id: 'u-admin', email: 'admin@kstorybridge.example', app_metadata: {} },
    { id: 'u-creator', email: 'creator@studio.example', app_metadata: {} },
    { id: 'u-qa-creator', email: 'qa.creator@internal.example', app_metadata: { internal_traffic: true } },
    { id: 'u-string-flag', email: 'stringflag@studio.example', app_metadata: { internal_traffic: 'true' } },
  ]

  const tables = {
    admin: [
      { email: ' Admin@KStoryBridge.example ', active: true },
      { email: 'legacy.admin@kstorybridge.example', active: true }, // no auth account
      { email: 'former.admin@studio.example', active: false },
    ],
    user_buyers: [
      { id: 'u-customer', email: 'buyer@studio.example', created_at: inside },
      { id: 'u-customer-2', email: 'second@studio.example', created_at: inside },
      { id: 'u-string-flag', email: 'stringflag@studio.example', created_at: inside },
      { id: 'u-qa', email: 'qa.agent@internal.example', created_at: inside },
      // Same account, profile email stored in mixed case.
      { id: 'u-qa-mixed', email: 'Mixed.Case@Internal.Example', created_at: inside },
      // Profile email changed away from the auth email: only the id still links it.
      { id: 'u-qa-changed', email: 'new.profile@elsewhere.example', created_at: inside },
      { id: 'u-admin', email: 'ADMIN@kstorybridge.example', created_at: inside },
      // Admin with no auth account: only the email links it, in mixed case.
      { id: 'p-legacy-admin', email: 'Legacy.Admin@KStoryBridge.example', created_at: inside },
      // Outside the window.
      { id: 'u-old', email: 'old@studio.example', created_at: '2026-11-20T00:00:00.000Z' },
    ],
    user_creators: [
      { id: 'u-creator', email: 'creator@studio.example', created_at: inside },
      { id: 'u-qa-creator', email: 'Qa.Creator@Internal.example', created_at: inside },
      // Legacy creator row not keyed by auth id, linked to the admin by email only.
      { id: 'p-admin-creator', email: 'Admin@KStoryBridge.example', created_at: '2026-01-01T00:00:00.000Z' },
    ],
    title_drafts: [
      { id: 'd-1', creator_id: 'u-creator', created_at: inside, submitted_at: inside, approved_at: inside, published_title_id: 't-1' },
      { id: 'd-2', creator_id: 'u-creator', created_at: inside, submitted_at: null, approved_at: null, published_title_id: null },
      { id: 'd-3', creator_id: 'u-qa-creator', created_at: inside, submitted_at: inside, approved_at: inside, published_title_id: 't-3' },
      { id: 'd-4', creator_id: 'p-admin-creator', created_at: inside, submitted_at: inside, approved_at: null, published_title_id: null },
      { id: 'd-5', creator_id: null, created_at: inside, submitted_at: null, approved_at: null, published_title_id: null },
      { id: 'd-6', creator_id: 'u-creator', created_at: '2026-11-01T00:00:00.000Z', submitted_at: null, approved_at: null, published_title_id: null },
    ],
    title_interests: [
      { id: 'i-1', buyer_email: 'buyer@studio.example', created_at: inside },
      { id: 'i-2', buyer_email: 'qa.agent@internal.example', created_at: inside },
      { id: 'i-3', buyer_email: 'MIXED.CASE@internal.example', created_at: inside },
      // Recorded under the changed profile email.
      { id: 'i-4', buyer_email: 'New.Profile@Elsewhere.example', created_at: inside },
      { id: 'i-5', buyer_email: 'admin@kstorybridge.example', created_at: inside },
      // Documented limit: an address that is no longer the account's auth or profile email.
      { id: 'i-6', buyer_email: 'retired.address@internal.example', created_at: inside },
      { id: 'i-7', buyer_email: 'second@studio.example', created_at: '2026-12-07T08:00:00.000Z' }, // at endExclusive
      { id: 'i-8', buyer_email: 'second@studio.example', created_at: '2026-11-30T08:00:00.000Z' }, // at start
    ],
  }

  return { authUsers, tables }
}
