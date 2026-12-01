// Resolves which accounts database-backed reports must leave out of external
// (customer) totals: active admins, plus any auth user whose service-role-
// controlled app_metadata carries `internal_traffic: true` (QA and agent
// accounts that are deliberately not admins).
//
// The flag rule matches getAnalyticsTrafficType in analytics-outbox.ts and the
// frontend isInternalTrafficMetadata: only the boolean `true` counts.
//
// Every lookup fails closed. A report that cannot resolve its exclusions must
// not publish totals that silently include internal accounts.

export interface ReportExclusionAuthUser {
  id: string
  email?: string | null
  app_metadata?: Record<string, unknown> | null
}

export interface ReportExclusionClient {
  from: (table: string) => {
    select: (columns: string) => {
      eq: (
        column: string,
        value: unknown
      ) => PromiseLike<{
        data: Array<{ email?: string | null }> | null
        error: { message?: string } | null
      }>
    }
  }
  auth: {
    admin: {
      listUsers: (params: { page: number; perPage: number }) => Promise<{
        data: { users?: ReportExclusionAuthUser[] } | null
        error: { message?: string } | null
      }>
    }
  }
}

export interface ReportExclusions {
  /** Lowercased, de-duplicated: active admin emails ∪ internal-flagged emails. */
  emails: string[]
  adminEmails: string[]
  internalEmails: string[]
  /** auth.users ids of internal-flagged accounts. */
  internalUserIds: string[]
}

const AUTH_USERS_PER_PAGE = 200
// 200 pages x 200 users. Exceeding it throws rather than truncating the scan.
const AUTH_USERS_MAX_PAGES = 200

export function isInternalTrafficMetadata(
  appMetadata?: Record<string, unknown> | null
): boolean {
  return appMetadata?.internal_traffic === true
}

function normalizeEmail(email: string | null | undefined): string | null {
  const value = email?.trim().toLowerCase()
  return value ? value : null
}

export async function listInternalTrafficUsers(
  client: ReportExclusionClient,
  options: { perPage?: number; maxPages?: number } = {}
): Promise<{ emails: string[]; userIds: string[] }> {
  const perPage = options.perPage ?? AUTH_USERS_PER_PAGE
  const maxPages = options.maxPages ?? AUTH_USERS_MAX_PAGES
  const emails = new Set<string>()
  const userIds = new Set<string>()

  for (let page = 1; ; page += 1) {
    if (page > maxPages) {
      throw new Error('Failed to resolve internal accounts: auth user scan exceeded its page limit')
    }
    const { data, error } = await client.auth.admin.listUsers({ page, perPage })
    if (error || !data || !Array.isArray(data.users)) {
      throw new Error(
        `Failed to resolve internal accounts: ${error?.message ?? 'auth user list unavailable'}`
      )
    }

    for (const user of data.users) {
      if (!isInternalTrafficMetadata(user.app_metadata)) continue
      userIds.add(user.id)
      const email = normalizeEmail(user.email)
      if (email) emails.add(email)
    }

    if (data.users.length < perPage) break
  }

  return { emails: [...emails], userIds: [...userIds] }
}

export async function resolveReportExclusions(
  client: ReportExclusionClient
): Promise<ReportExclusions> {
  const { data: admins, error: adminError } = await client
    .from('admin')
    .select('email')
    .eq('active', true)
  if (adminError) {
    throw new Error(`Failed to load active admins: ${adminError.message ?? 'unknown error'}`)
  }

  const adminEmails = [
    ...new Set(
      (admins ?? [])
        .map(admin => normalizeEmail(admin.email))
        .filter((email): email is string => email !== null)
    ),
  ]
  const internal = await listInternalTrafficUsers(client)

  return {
    emails: [...new Set([...adminEmails, ...internal.emails])],
    adminEmails,
    internalEmails: internal.emails,
    internalUserIds: internal.userIds,
  }
}
