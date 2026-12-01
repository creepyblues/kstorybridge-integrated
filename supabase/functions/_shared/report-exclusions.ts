// Resolves which accounts database-backed reports must leave out of external
// (customer) totals: active admins, plus any auth user whose service-role-
// controlled app_metadata carries `internal_traffic: true` (QA and agent
// accounts that are deliberately not admins).
//
// The flag rule matches getAnalyticsTrafficType in analytics-outbox.ts and the
// frontend isInternalTrafficMetadata: only the boolean `true` counts.
//
// Identity. `user_buyers.id` and `user_creators.id` are the auth user id (see
// profile-create.ts), so the stable key is the auth id. Emails are a fallback:
// profile emails can be mixed case or changed away from the auth email, and an
// admin row may have no auth user at all.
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
  /**
   * Auth user ids to exclude: internal-flagged accounts ∪ the auth accounts of
   * active admins. This is the stable key wherever a table carries a user id.
   */
  userIds: string[]
  /**
   * Lowercased, de-duplicated emails to exclude: active admin emails ∪ the auth
   * emails of every excluded user. Used where only an email exists, and as a
   * fallback for admins that have no auth account.
   */
  emails: string[]
  adminEmails: string[]
  adminUserIds: string[]
  internalEmails: string[]
  internalUserIds: string[]
}

export const NO_REPORT_EXCLUSIONS: ReportExclusions = Object.freeze({
  userIds: [],
  emails: [],
  adminEmails: [],
  adminUserIds: [],
  internalEmails: [],
  internalUserIds: [],
}) as ReportExclusions

export const REPORT_EXCLUSION_LOOKUP_FAILED = 'report_exclusion_lookup_failed'

export type ReportExclusionLookupStage = 'admin' | 'auth'
export type ReportExclusionLookupReason = 'query_error' | 'no_user_list' | 'page_limit_exceeded'

/**
 * Thrown when the excluded-identity set cannot be resolved. The message is
 * built only from fixed strings, so it is safe to log: it never contains an
 * email, a user id, or text returned by the database or auth service.
 */
export class ReportExclusionLookupError extends Error {
  code: typeof REPORT_EXCLUSION_LOOKUP_FAILED
  stage: ReportExclusionLookupStage
  reason: ReportExclusionLookupReason

  constructor(stage: ReportExclusionLookupStage, reason: ReportExclusionLookupReason) {
    super(`${REPORT_EXCLUSION_LOOKUP_FAILED}: stage=${stage} reason=${reason}`)
    this.name = 'ReportExclusionLookupError'
    this.code = REPORT_EXCLUSION_LOOKUP_FAILED
    this.stage = stage
    this.reason = reason
  }
}

const AUTH_USERS_PER_PAGE = 200
// 200 pages x 200 users. Exceeding it throws rather than truncating the scan.
const AUTH_USERS_MAX_PAGES = 200

export function isInternalTrafficMetadata(
  appMetadata?: Record<string, unknown> | null
): boolean {
  return appMetadata?.internal_traffic === true
}

export function normalizeReportEmail(email: string | null | undefined): string | null {
  const value = email?.trim().toLowerCase()
  return value ? value : null
}

async function scanAuthUsers(
  client: ReportExclusionClient,
  options: { perPage?: number; maxPages?: number } = {}
): Promise<ReportExclusionAuthUser[]> {
  const perPage = options.perPage ?? AUTH_USERS_PER_PAGE
  const maxPages = options.maxPages ?? AUTH_USERS_MAX_PAGES
  const users: ReportExclusionAuthUser[] = []

  for (let page = 1; ; page += 1) {
    if (page > maxPages) throw new ReportExclusionLookupError('auth', 'page_limit_exceeded')

    let result: Awaited<ReturnType<ReportExclusionClient['auth']['admin']['listUsers']>>
    try {
      result = await client.auth.admin.listUsers({ page, perPage })
    } catch {
      throw new ReportExclusionLookupError('auth', 'query_error')
    }
    if (result.error) throw new ReportExclusionLookupError('auth', 'query_error')
    if (!result.data || !Array.isArray(result.data.users)) {
      throw new ReportExclusionLookupError('auth', 'no_user_list')
    }

    users.push(...result.data.users)
    if (result.data.users.length < perPage) break
  }

  return users
}

/** Internal-flagged auth users only (no admin lookup). */
export async function listInternalTrafficUsers(
  client: ReportExclusionClient,
  options: { perPage?: number; maxPages?: number } = {}
): Promise<{ emails: string[]; userIds: string[] }> {
  const users = await scanAuthUsers(client, options)
  const emails = new Set<string>()
  const userIds = new Set<string>()
  for (const user of users) {
    if (!isInternalTrafficMetadata(user.app_metadata)) continue
    userIds.add(user.id)
    const email = normalizeReportEmail(user.email)
    if (email) emails.add(email)
  }
  return { emails: [...emails], userIds: [...userIds] }
}

/**
 * Resolve the full exclusion set with one admin query and one auth scan.
 * Call this once per report run and pass the result to every count helper.
 */
export async function resolveReportExclusions(
  client: ReportExclusionClient,
  options: { perPage?: number; maxPages?: number } = {}
): Promise<ReportExclusions> {
  let adminResult: { data: Array<{ email?: string | null }> | null; error: { message?: string } | null }
  try {
    adminResult = await client.from('admin').select('email').eq('active', true)
  } catch {
    throw new ReportExclusionLookupError('admin', 'query_error')
  }
  if (adminResult.error) throw new ReportExclusionLookupError('admin', 'query_error')

  const adminEmails = new Set<string>()
  for (const admin of adminResult.data ?? []) {
    const email = normalizeReportEmail(admin.email)
    if (email) adminEmails.add(email)
  }

  const users = await scanAuthUsers(client, options)

  const adminUserIds = new Set<string>()
  const internalUserIds = new Set<string>()
  const internalEmails = new Set<string>()
  const excludedAuthEmails = new Set<string>()

  for (const user of users) {
    const email = normalizeReportEmail(user.email)
    const isInternal = isInternalTrafficMetadata(user.app_metadata)
    const isAdmin = email !== null && adminEmails.has(email)
    if (!isInternal && !isAdmin) continue

    if (isInternal) {
      internalUserIds.add(user.id)
      if (email) internalEmails.add(email)
    }
    if (isAdmin) adminUserIds.add(user.id)
    if (email) excludedAuthEmails.add(email)
  }

  return {
    userIds: [...new Set([...internalUserIds, ...adminUserIds])],
    emails: [...new Set([...adminEmails, ...excludedAuthEmails])],
    adminEmails: [...adminEmails],
    adminUserIds: [...adminUserIds],
    internalEmails: [...internalEmails],
    internalUserIds: [...internalUserIds],
  }
}
