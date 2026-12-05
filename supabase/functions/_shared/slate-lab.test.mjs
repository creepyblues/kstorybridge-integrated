import assert from 'node:assert/strict'
import test from 'node:test'

import {
  DEFAULT_BAR,
  buildMandateText,
  buildRankingPrompt,
  computeStats,
  evaluateBar,
  extractJsonObject,
  formatCandidate,
  htmlToText,
  namesForCodes,
  normalizeCompanyUrl,
  parseRanking,
  sanitizeProfile,
  scoreReplay,
  statsByVersion,
} from './slate-lab.ts'

// ── URL safety ────────────────────────────────────────────────────────────────

test('accepts a public site and adds https when the scheme is missing', () => {
  assert.deepEqual(normalizeCompanyUrl('  example-studio.com/about#team '), {
    ok: true,
    url: 'https://example-studio.com/about',
    host: 'example-studio.com',
  })
  assert.equal(normalizeCompanyUrl('http://www.example.co.kr').ok, true)
})

test('rejects non-web, private and credentialed addresses', () => {
  for (const bad of [
    '', null, 42, 'not a url at all', 'ftp://example.com', 'file:///etc/passwd', 'javascript:alert(1)',
    'http://localhost:3000', 'http://127.0.0.1', 'http://10.0.0.5', 'http://192.168.1.1', 'http://172.16.0.1',
    'http://169.254.169.254/latest/meta-data', 'http://[::1]/', 'http://intranet', 'http://printer.local',
    'http://service.internal', 'http://8.8.8.8', 'https://user:pass@example.com',
  ]) {
    assert.equal(normalizeCompanyUrl(bad).ok, false, String(bad))
  }
})

// ── Website text ──────────────────────────────────────────────────────────────

test('reduces a page to readable text without scripts, styles or tags', () => {
  const text = htmlToText(`<html><head><title>Acme &amp; Co Pictures</title>
    <meta name="description" content="Premium drama for global audiences">
    <style>.a{color:red}</style><script>var secret = 1;</script></head>
    <body><h1>About us</h1><p>We made <b>Night Tide</b>&nbsp;and  Harbor.</p><!-- hidden --><noscript>x</noscript></body></html>`)
  assert.match(text, /PAGE TITLE: Acme & Co Pictures/)
  assert.match(text, /META DESCRIPTION: Premium drama for global audiences/)
  assert.match(text, /About us\nWe made Night Tide and Harbor\./)
  assert.doesNotMatch(text, /secret|color:red|hidden|<b>/)
})

test('caps the amount of website text', () => {
  assert.equal(htmlToText(`<body>${'word '.repeat(10000)}</body>`, 500).length, 500)
})

// ── Profile ───────────────────────────────────────────────────────────────────

test('sanitizes a model profile and drops unusable parts', () => {
  const profile = sanitizeProfile(
    {
      company_name: '  Acme   Pictures ',
      company_type: 'production company',
      summary: 'Makes drama.',
      people: [{ name: 'Jane Doe', role: 'Producer' }, { role: 'no name' }, 'junk'],
      productions: [
        { title: 'Night Tide', year: 2023, format: 'TV series', source_url: 'https://www.imdb.com/title/tt1' },
        { title: 'Harbor', source_url: 'javascript:alert(1)' },
        { year: '2020' },
      ],
      inferred_interests: { formats: ['TV series', 7, ''], genres: ['thriller'], notes: 'Female-led.' },
      confidence: 'HIGH',
      sources: [{ url: 'https://acme.example/about', title: 'About' }, { url: 'ftp://x' }, null],
    },
    'acme.example'
  )
  assert.equal(profile.company_name, 'Acme Pictures')
  assert.deepEqual(profile.people, [{ name: 'Jane Doe', role: 'Producer' }])
  assert.equal(profile.productions.length, 2)
  assert.equal(profile.productions[0].source_url, 'https://www.imdb.com/title/tt1')
  assert.equal(profile.productions[1].source_url, null)
  assert.deepEqual(profile.inferred_interests.formats, ['TV series'])
  assert.equal(profile.confidence, 'high')
  assert.deepEqual(profile.sources, [{ url: 'https://acme.example/about', title: 'About' }])
})

test('an empty or malformed profile falls back to a low-confidence shell', () => {
  for (const raw of [null, 'text', [], {}]) {
    const profile = sanitizeProfile(raw, 'acme.example')
    assert.equal(profile.company_name, 'acme.example')
    assert.equal(profile.confidence, 'low')
    assert.deepEqual(profile.productions, [])
  }
})

test('mandate text carries the company, interests and past work', () => {
  const text = buildMandateText(
    sanitizeProfile(
      {
        company_name: 'Acme',
        company_type: 'studio',
        productions: [{ title: 'Night Tide' }],
        inferred_interests: { formats: ['TV series'], genres: ['thriller'], tones: ['dark'], audiences: ['adult'], notes: 'Female-led.' },
      },
      'x'
    )
  )
  for (const expected of ['Acme', 'TV series', 'thriller', 'dark', 'adult', 'Night Tide', 'Female-led.']) {
    assert.ok(text.includes(expected), expected)
  }
})

test('extracts a JSON object from fenced or chatty model output', () => {
  assert.deepEqual(extractJsonObject('Here you go:\n```json\n{"a":1}\n```'), { a: 1 })
  assert.deepEqual(extractJsonObject('prefix {"a":{"b":2}} suffix'), { a: { b: 2 } })
  assert.throws(() => extractJsonObject('no json here'), /model_returned_no_json/)
})

// ── Candidates and ranking ────────────────────────────────────────────────────

const candidate = (n, extra = {}) => ({
  title_id: `t-${n}`, slug: `slug-${n}`, title_name_en: `Title ${n}`, title_name_kr: null,
  tagline: `Tagline ${n}`, synopsis: null, genre: ['thriller'], content_format: 'webtoon', tone: 'dark',
  audience: 'adult', comps: ['Show A'], views: 1000 * n, rating: 9.1, chapters: 80, completed: true, ...extra,
})
const candidates = [1, 2, 3, 4].map(n => candidate(n))

test('a candidate line carries only catalog facts', () => {
  const line = formatCandidate(candidate(2), 1)
  assert.match(line, /^\[C2\] Title 2 — /)
  for (const fact of ['format webtoon', 'genre thriller', 'comps Show A', 'views 2000', 'rating 9.1', 'chapters 80', 'completed', 'Tagline 2']) {
    assert.ok(line.includes(fact), fact)
  }
  assert.doesNotMatch(formatCandidate(candidate(3, { views: 0, rating: null, completed: false }), 2), /views|rating|completed/)
})

test('the ranking prompt includes lessons, past decisions and the no-padding rule', () => {
  const { system, user } = buildRankingPrompt({
    profile: sanitizeProfile({ company_name: 'Acme', inferred_interests: { genres: ['thriller'] } }, 'x'),
    candidates,
    lessons: ['Never pitch school romance to genre-thriller companies.'],
    examples: [{ company_name: 'Beta Films', interests: 'crime thrillers', accepted: [{ title: 'Title 9', reason: 'strong hook' }], rejected: [{ title: 'Title 8' }] }],
  })
  assert.match(system, /Recommend FEWER, or none/)
  assert.match(system, /Do not invent plot, numbers, awards, rights or availability/)
  assert.match(user, /Never pitch school romance/)
  assert.match(user, /Beta Films — wanted: crime thrillers/)
  assert.match(user, /ACCEPTED: Title 9 \(strong hook\)/)
  assert.match(user, /\[C4\] Title 4/)
})

test('with no history the prompt says so instead of inventing examples', () => {
  const { user } = buildRankingPrompt({ profile: sanitizeProfile({}, 'x'), candidates, lessons: [], examples: [] })
  assert.equal((user.match(/None yet\./g) || []).length, 2)
})

test('parseRanking keeps valid picks, ordered by score, with ranks from 1', () => {
  const { recommendations, noFitNote } = parseRanking(
    {
      recommendations: [
        { code: 'C2', fit_score: 71, rationale: 'Fits their thriller slate.', gaps: 'Long.' },
        { code: 'C4', fit_score: 88.4, rationale: 'Closest to Night Tide.', gaps: '' },
      ],
      no_fit_note: 'Catalog is thin on this genre.',
    },
    candidates
  )
  assert.deepEqual(recommendations.map(r => [r.rank, r.title_id, r.fit_score]), [[1, 't-4', 88], [2, 't-2', 71]])
  assert.equal(noFitNote, 'Catalog is thin on this genre.')
})

test('parseRanking drops invented, duplicate, weak and unexplained picks', () => {
  const { recommendations } = parseRanking(
    {
      recommendations: [
        { code: 'C9', fit_score: 95, rationale: 'Not a candidate.' },
        { code: 'title-1', fit_score: 95, rationale: 'Bad code.' },
        { code: 'C1', fit_score: 90, rationale: 'Good.' },
        { code: 'c1', fit_score: 85, rationale: 'Duplicate.' },
        { code: 'C2', fit_score: 49, rationale: 'Too weak.' },
        { code: 'C3', fit_score: 'high', rationale: 'No number.' },
        { code: 'C4', fit_score: 80, rationale: '' },
      ],
    },
    candidates
  )
  assert.deepEqual(recommendations.map(r => r.title_id), ['t-1'])
})

test('parseRanking caps the list and tolerates an empty or malformed reply', () => {
  const many = Array.from({ length: 12 }, (_, i) => candidate(i + 1))
  const { recommendations } = parseRanking(
    { recommendations: many.map((_, i) => ({ code: `C${i + 1}`, fit_score: 60 + i, rationale: 'ok', fit: 1 })) },
    many
  )
  assert.equal(recommendations.length, 6)
  assert.equal(recommendations[0].fit_score, 71)
  assert.deepEqual(parseRanking({ recommendations: [], no_fit_note: 'Nothing fits.' }, candidates), { recommendations: [], noFitNote: 'Nothing fits.' })
  assert.deepEqual(parseRanking('garbage', candidates).recommendations, [])
})

// ── Scoring ───────────────────────────────────────────────────────────────────

const run = (id, decisions, extra = {}) => ({
  id, created_at: `2026-12-${String(extra.day ?? 1).padStart(2, '0')}T00:00:00Z`, agent_version: extra.version ?? 'v1',
  replay_of: extra.replayOf ?? null,
  recommendations: decisions.map((decision, i) => ({ title_id: `${id}-${i}`, rank: i + 1, decision })),
})

test('stats count only fully judged live runs for the per-run measures', () => {
  const stats = computeStats([
    run('a', ['accept', 'reject', 'accept', 'accept', 'reject', 'accept']), // 3 of top 5
    run('b', ['reject', 'reject', 'reject']), // empty
    run('c', ['accept', null]), // partly judged
    run('d', ['accept'], { replayOf: 'a' }), // replay, ignored
  ])
  assert.equal(stats.runs, 3)
  assert.equal(stats.fully_judged_runs, 2)
  assert.equal(stats.decisions, 10)
  assert.equal(stats.accepts, 5)
  assert.equal(stats.accept_rate, 0.5)
  assert.equal(stats.avg_accepted_in_top5, 1.5)
  assert.equal(stats.hit_rate_top3, 0.5)
  assert.equal(stats.empty_rate, 0.5)
})

test('stats are null, not zero, when nothing has been judged', () => {
  const stats = computeStats([run('a', [null, null])])
  assert.equal(stats.accept_rate, null)
  assert.equal(stats.avg_accepted_in_top5, null)
  assert.equal(stats.hit_rate_top3, null)
})

test('the production bar needs enough runs and both thresholds', () => {
  const good = Array.from({ length: 20 }, (_, i) => run(`g${i}`, ['accept', 'accept', 'accept', 'reject', 'reject'], { day: i + 1 }))
  assert.equal(evaluateBar(good).met, true)
  assert.equal(evaluateBar(good.slice(0, 19)).met, false)
  assert.equal(evaluateBar(good.slice(0, 19)).enough_runs, false)

  const weak = good.map((r, i) => (i < 3 ? run(`w${i}`, ['reject', 'reject', 'reject', 'accept', 'accept'], { day: i + 1 }) : r))
  const result = evaluateBar(weak)
  assert.equal(result.stats.hit_rate_top3, 0.85)
  assert.equal(result.met, false)
  assert.deepEqual(DEFAULT_BAR, { window: 20, min_avg_accepted_in_top5: 3, min_hit_rate_top3: 0.9 })
})

test('the bar looks only at the most recent window', () => {
  const old = Array.from({ length: 5 }, (_, i) => run(`o${i}`, ['reject', 'reject', 'reject'], { day: i + 1 }))
  const recent = Array.from({ length: 20 }, (_, i) => run(`n${i}`, ['accept', 'accept', 'accept'], { day: i + 6 }))
  assert.equal(evaluateBar([...old, ...recent]).met, true)
})

test('stats are broken down by agent version', () => {
  const rows = statsByVersion([
    run('a', ['accept', 'accept'], { version: 'v1' }),
    run('b', ['reject', 'reject'], { version: 'v2' }),
  ])
  assert.deepEqual(rows.map(r => [r.agent_version, r.accept_rate]), [['v1', 1], ['v2', 0]])
})

test('a replay is scored only against titles already judged', () => {
  const known = new Map([['t1', 'accept'], ['t2', 'reject'], ['t3', 'accept'], ['t9', 'accept']])
  assert.deepEqual(scoreReplay(['t1', 't2', 't3', 'new-a', 'new-b', 't9'], known), {
    top_k: 5,
    known_accepted_in_top5: 2,
    known_rejected_in_top5: 1,
    unjudged_in_top5: 2,
    recall_of_known_accepts: 0.667,
  })
  assert.equal(scoreReplay(['x'], new Map([['y', 'reject']])).recall_of_known_accepts, null)
})

test('candidate codes left in prose are replaced with title names', () => {
  assert.equal(namesForCodes('C2 fits; C4 is close. C99 unknown.', candidates), '"Title 2" fits; "Title 4" is close. C99 unknown.')
  const { recommendations } = parseRanking(
    { recommendations: [{ code: 'C1', fit_score: 80, rationale: 'C1 matches their slate.', gaps: 'Weaker than C3.' }] },
    candidates
  )
  assert.equal(recommendations[0].rationale, '"Title 1" matches their slate.')
  assert.equal(recommendations[0].gaps, 'Weaker than "Title 3".')
})

test('a generic adaptation remark is dropped as a gap; a specific one is kept', () => {
  const pick = gaps => parseRanking({ recommendations: [{ code: 'C1', fit_score: 80, rationale: 'Good.', gaps }] }, candidates).recommendations[0].gaps
  assert.equal(pick('The webtoon format may require adaptation to fit film or TV formats.'), '')
  assert.equal(pick('Format might need significant adaptation.'), '')
  assert.equal(pick('The target audience is teens, which may not suit their adult slate.'), 'The target audience is teens, which may not suit their adult slate.')
})
