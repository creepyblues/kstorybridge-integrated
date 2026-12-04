/**
 * Slate Lab (admin only)
 *
 * Enter a company website. The agent works out who the company is and what it
 * has produced, predicts what it would want to adapt, and recommends titles
 * from the catalog. Accept or reject each recommendation: those decisions teach
 * the agent and are how its quality is measured.
 */

import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Icon } from '@iconify/react';
import AdminLayout from '@/components/layout/AdminLayout';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/hooks/useAuth';
import { useToast } from '@/hooks/use-toast';
import {
  slateLabService,
  type Decision,
  type ReplayScore,
  type SlateLabOverview,
  type SlateLabRecommendation,
  type SlateLabRun,
} from '@/services/slateLabService';

const cardClass = 'bg-transparent border-gray-300 shadow-none rounded-2xl';
const outline = 'border-gray-300 hover:bg-gray-100';

const percent = (value: number | null) => (value === null ? '—' : `${Math.round(value * 100)}%`);
const number = (value: number | null) => (value === null ? '—' : String(value));

function Scoreboard({ overview }: { overview: SlateLabOverview }) {
  const { stats, bar } = overview;
  const tiles = [
    { label: 'Companies analysed', value: String(stats.runs), hint: `${stats.fully_judged_runs} fully judged` },
    { label: 'Accepted in top 5', value: number(stats.avg_accepted_in_top5), hint: `Target ${bar.bar.min_avg_accepted_in_top5} or more` },
    { label: 'A good pick in top 3', value: percent(stats.hit_rate_top3), hint: `Target ${percent(bar.bar.min_hit_rate_top3)}` },
    { label: 'Nothing accepted', value: percent(stats.empty_rate), hint: 'Runs where every pick was rejected' },
  ];
  return (
    <Card className={cardClass}>
      <CardContent className="p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold text-black">How the agent is doing</h2>
          <Badge variant="outline" className="border-gray-300 text-black">
            {bar.met
              ? 'Production bar met'
              : bar.enough_runs
                ? 'Below the production bar'
                : `${bar.runs_counted} of ${bar.bar.window} judged companies needed`}
          </Badge>
        </div>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          {tiles.map(tile => (
            <div key={tile.label} className="rounded-xl border border-gray-300 p-4">
              <div className="text-xs text-gray-600">{tile.label}</div>
              <div className="text-2xl font-semibold text-black">{tile.value}</div>
              <div className="text-xs text-gray-500">{tile.hint}</div>
            </div>
          ))}
        </div>
        <p className="text-xs text-gray-600">
          The bar is judged on the latest {bar.bar.window} fully judged companies. Models in use — research:{' '}
          {overview.models.research.join(', ')}; picking: {overview.models.rank}.
        </p>
        {overview.by_version.length > 1 && (
          <div className="text-xs text-gray-700 space-y-1">
            {overview.by_version.map(row => (
              <div key={row.agent_version}>
                <span className="font-mono">{row.agent_version}</span>: {row.fully_judged_runs} judged, accepted in top 5{' '}
                {number(row.avg_accepted_in_top5)}, good pick in top 3 {percent(row.hit_rate_top3)}
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function ProfileCard({ run }: { run: SlateLabRun }) {
  const profile = run.profile;
  const interests = profile.inferred_interests;
  const tags = (label: string, values: string[]) =>
    values.length > 0 && (
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-gray-600 w-20">{label}</span>
        {values.map(value => (
          <Badge key={value} variant="outline" className="border-gray-300 text-black font-normal">
            {value}
          </Badge>
        ))}
      </div>
    );
  return (
    <Card className={cardClass}>
      <CardContent className="p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="text-lg font-semibold text-black">{profile.company_name}</h2>
            <a href={run.source_url} target="_blank" rel="noreferrer" className="text-sm text-black hover:text-gray-700 underline">
              {run.source_url}
            </a>
          </div>
          <div className="flex gap-2">
            <Badge variant="outline" className="border-gray-300 text-black">{profile.company_type}</Badge>
            <Badge variant="outline" className="border-gray-300 text-black">Confidence: {profile.confidence}</Badge>
          </div>
        </div>
        {run.research_mode === 'website_only' && (
          <p className="text-sm text-black border border-gray-300 rounded-xl p-3">
            Web research was unavailable for this run, so this profile uses only what the website says. Treat it with care.
          </p>
        )}
        {profile.summary && <p className="text-sm text-black">{profile.summary}</p>}
        {profile.confidence_reason && <p className="text-xs text-gray-600">{profile.confidence_reason}</p>}

        <div>
          <h3 className="text-sm font-semibold text-black mb-2">What they have made</h3>
          {profile.productions.length === 0 ? (
            <p className="text-sm text-gray-600">No verified productions found.</p>
          ) : (
            <ul className="text-sm text-black space-y-1">
              {profile.productions.map((production, index) => (
                <li key={`${production.title}-${index}`}>
                  {production.source_url ? (
                    <a href={production.source_url} target="_blank" rel="noreferrer" className="underline hover:text-gray-700">
                      {production.title}
                    </a>
                  ) : (
                    production.title
                  )}
                  <span className="text-gray-600">
                    {[production.year, production.format, production.role].filter(Boolean).map(part => ` · ${part}`).join('')}
                    {!production.source_url && ' · no source'}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        {profile.people.length > 0 && (
          <p className="text-sm text-black">
            <span className="font-semibold">People: </span>
            {profile.people.map(person => (person.role ? `${person.name} (${person.role})` : person.name)).join(', ')}
          </p>
        )}

        <div className="space-y-2">
          <h3 className="text-sm font-semibold text-black">What the agent thinks they want now</h3>
          {tags('Formats', interests.formats)}
          {tags('Genres', interests.genres)}
          {tags('Tone', interests.tones)}
          {tags('Audience', interests.audiences)}
          {interests.notes && <p className="text-sm text-black">{interests.notes}</p>}
        </div>
      </CardContent>
    </Card>
  );
}

function RecommendationCard({
  recommendation,
  readOnly,
  onDecide,
}: {
  recommendation: SlateLabRecommendation;
  readOnly: boolean;
  onDecide: (decision: Decision, reason: string) => Promise<void>;
}) {
  const title = recommendation.titles;
  const [reason, setReason] = useState(recommendation.decision_reason ?? '');
  const [saving, setSaving] = useState(false);
  const name = title?.title_name_en || title?.title_name_kr || 'Untitled';

  const decide = async (decision: Decision) => {
    setSaving(true);
    try {
      await onDecide(decision, reason);
    } finally {
      setSaving(false);
    }
  };

  const facts = [
    title?.content_format,
    title?.genre?.slice(0, 4).join(' / '),
    title?.tone,
    typeof title?.views === 'number' && title.views > 0 ? `${title.views.toLocaleString()} views` : null,
    typeof title?.rating === 'number' && title.rating > 0 ? `rating ${title.rating}` : null,
    typeof title?.chapters === 'number' && title.chapters > 0 ? `${title.chapters} chapters` : null,
    title?.completed ? 'completed' : null,
  ].filter(Boolean);

  return (
    <Card className={cardClass}>
      <CardContent className="p-5 flex gap-4">
        {title?.title_image && (
          <img src={title.title_image} alt="" className="w-20 h-28 object-cover rounded-lg border border-gray-300 shrink-0" loading="lazy" />
        )}
        <div className="flex-1 min-w-0 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm text-gray-600">#{recommendation.rank}</span>
            {title?.slug ? (
              <Link to={`/buyers/titles/${title.slug}`} target="_blank" className="font-semibold text-black hover:text-gray-700 underline">
                {name}
              </Link>
            ) : (
              <span className="font-semibold text-black">{name}</span>
            )}
            <Badge variant="outline" className="border-gray-300 text-black">Fit {recommendation.fit_score}</Badge>
            {recommendation.decision && (
              <Badge variant="outline" className="border-gray-300 text-black">
                {recommendation.decision === 'accept' ? 'Accepted' : 'Rejected'}
              </Badge>
            )}
          </div>
          {facts.length > 0 && <p className="text-xs text-gray-600">{facts.join(' · ')}</p>}
          {title?.tagline && <p className="text-sm text-black">{title.tagline}</p>}
          <p className="text-sm text-black"><span className="font-semibold">Why it fits: </span>{recommendation.rationale}</p>
          {recommendation.gaps && (
            <p className="text-sm text-black"><span className="font-semibold">Where it falls short: </span>{recommendation.gaps}</p>
          )}
          {!readOnly && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Input
                value={reason}
                onChange={event => setReason(event.target.value)}
                placeholder="Reason (optional, but it is what the agent learns from)"
                className="flex-1 min-w-[220px] border-gray-300"
                maxLength={500}
              />
              <Button variant="outline" className={outline} disabled={saving} onClick={() => decide('accept')}>
                <Icon icon="solar:check-circle-linear" className="mr-1 h-4 w-4" /> Accept
              </Button>
              <Button variant="outline" className={outline} disabled={saving} onClick={() => decide('reject')}>
                <Icon icon="solar:close-circle-linear" className="mr-1 h-4 w-4" /> Reject
              </Button>
              {recommendation.decision && (
                <Button variant="outline" className={outline} disabled={saving} onClick={() => decide(null)}>
                  Clear
                </Button>
              )}
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function ReplayResult({ comparison }: { comparison: { original: ReplayScore; replay: ReplayScore } }) {
  const row = (label: string, score: ReplayScore) => (
    <tr>
      <td className="pr-4 py-1 font-semibold">{label}</td>
      <td className="pr-4">{score.known_accepted_in_top5}</td>
      <td className="pr-4">{score.known_rejected_in_top5}</td>
      <td className="pr-4">{score.unjudged_in_top5}</td>
      <td>{percent(score.recall_of_known_accepts)}</td>
    </tr>
  );
  return (
    <div className="text-sm text-black border border-gray-300 rounded-xl p-4">
      <p className="mb-2">
        Replay with today's lessons and examples, scored against the decisions already made for this company. Titles that were
        never judged are counted as unjudged, not as right or wrong.
      </p>
      <table className="text-sm">
        <thead>
          <tr className="text-xs text-gray-600 text-left">
            <th className="pr-4" />
            <th className="pr-4">Accepted in top 5</th>
            <th className="pr-4">Rejected in top 5</th>
            <th className="pr-4">Unjudged</th>
            <th>Accepted titles found</th>
          </tr>
        </thead>
        <tbody>
          {row('Original', comparison.original)}
          {row('Replay', comparison.replay)}
        </tbody>
      </table>
    </div>
  );
}

export default function SlateLab() {
  const { user } = useAuth();
  const { toast } = useToast();
  const adminId = user?.id ?? '';

  const [overview, setOverview] = useState<SlateLabOverview | null>(null);
  const [run, setRun] = useState<SlateLabRun | null>(null);
  const [comparison, setComparison] = useState<{ original: ReplayScore; replay: ReplayScore } | null>(null);
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [newLesson, setNewLesson] = useState('');

  const fail = useCallback(
    (error: unknown) =>
      toast({ title: 'Something went wrong', description: error instanceof Error ? error.message : String(error), variant: 'destructive' }),
    [toast]
  );

  const refresh = useCallback(async () => {
    if (!adminId) return;
    try {
      setOverview(await slateLabService.overview(adminId));
    } catch (error) {
      fail(error);
    }
  }, [adminId, fail]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const analyze = async () => {
    if (!url.trim()) return;
    setBusy('analyze');
    setComparison(null);
    try {
      const result = await slateLabService.analyze(adminId, url.trim());
      setRun(result.run);
      setUrl('');
      await refresh();
    } catch (error) {
      fail(error);
    } finally {
      setBusy(null);
    }
  };

  const openRun = async (runId: string) => {
    setBusy('open');
    setComparison(null);
    try {
      setRun((await slateLabService.run(adminId, runId)).run);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (error) {
      fail(error);
    } finally {
      setBusy(null);
    }
  };

  const decide = async (recommendation: SlateLabRecommendation, decision: Decision, reason: string) => {
    try {
      const result = await slateLabService.decide(adminId, recommendation.id, decision, reason);
      setRun(current =>
        current && {
          ...current,
          slate_lab_recommendations: current.slate_lab_recommendations.map(item =>
            item.id === recommendation.id
              ? { ...item, decision: result.recommendation.decision, decision_reason: result.recommendation.decision_reason }
              : item
          ),
        }
      );
      await refresh();
    } catch (error) {
      fail(error);
    }
  };

  const replay = async () => {
    if (!run) return;
    setBusy('replay');
    try {
      const result = await slateLabService.replay(adminId, run.replay_of ?? run.id);
      setRun(result.run);
      setComparison(result.comparison);
      await refresh();
    } catch (error) {
      fail(error);
    } finally {
      setBusy(null);
    }
  };

  const addLesson = async () => {
    if (!newLesson.trim()) return;
    setBusy('lesson');
    try {
      await slateLabService.addLesson(adminId, newLesson.trim());
      setNewLesson('');
      await refresh();
    } catch (error) {
      fail(error);
    } finally {
      setBusy(null);
    }
  };

  const distill = async () => {
    setBusy('distill');
    try {
      const result = await slateLabService.distill(adminId);
      toast({
        title: result.lessons.length ? `${result.lessons.length} suggested lessons added` : 'No repeating pattern found yet',
        description: result.lessons.length ? 'They are switched off until you turn them on.' : undefined,
      });
      await refresh();
    } catch (error) {
      fail(error);
    } finally {
      setBusy(null);
    }
  };

  const toggleLesson = async (lessonId: string, active: boolean) => {
    try {
      await slateLabService.setLesson(adminId, lessonId, active);
      await refresh();
    } catch (error) {
      fail(error);
    }
  };

  const recommendations = run?.slate_lab_recommendations ?? [];
  const isReplay = Boolean(run?.replay_of);

  return (
    <AdminLayout>
      <div className="p-6 max-w-5xl mx-auto space-y-6">
        <div>
          <h1 className="text-2xl font-semibold text-black">Slate Lab</h1>
          <p className="text-sm text-gray-600">
            Enter a company's website. The agent researches who they are, predicts what they would want to adapt, and recommends
            titles from our catalog. Your accept and reject decisions teach it.
          </p>
        </div>

        <Card className={cardClass}>
          <CardContent className="p-6 space-y-3">
            <div className="flex flex-wrap gap-2">
              <Input
                value={url}
                onChange={event => setUrl(event.target.value)}
                onKeyDown={event => event.key === 'Enter' && busy === null && analyze()}
                placeholder="company-website.com"
                className="flex-1 min-w-[240px] border-gray-300"
                disabled={busy !== null}
              />
              <Button variant="outline" className={outline} onClick={analyze} disabled={busy !== null || !url.trim()}>
                {busy === 'analyze' ? 'Researching…' : 'Analyse'}
              </Button>
            </div>
            {busy === 'analyze' && (
              <p className="text-sm text-gray-600">
                Reading the site, searching for credits and ranking the catalog. This usually takes under two minutes.
              </p>
            )}
          </CardContent>
        </Card>

        {run && (
          <>
            <ProfileCard run={run} />

            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-lg font-semibold text-black">
                {isReplay ? 'Replay recommendations' : 'Recommendations'} ({recommendations.length})
              </h2>
              <Button variant="outline" className={outline} onClick={replay} disabled={busy !== null}>
                {busy === 'replay' ? 'Replaying…' : 'Replay with current lessons'}
              </Button>
            </div>
            <p className="text-xs text-gray-600">
              Chosen from {run.candidate_count} candidate titles, using {run.lessons_used} lessons and {run.examples_used} past
              companies. Version <span className="font-mono">{run.agent_version}</span>.
            </p>
            {comparison && <ReplayResult comparison={comparison} />}
            {run.no_fit_note && (
              <p className="text-sm text-black border border-gray-300 rounded-xl p-3">{run.no_fit_note}</p>
            )}
            {recommendations.length === 0 && !run.no_fit_note && (
              <p className="text-sm text-gray-600">The agent found nothing in the catalog worth recommending for this company.</p>
            )}
            {isReplay && (
              <p className="text-xs text-gray-600">Replays are for comparison only. Decisions are recorded on the original run.</p>
            )}
            <div className="space-y-3">
              {recommendations.map(recommendation => (
                <RecommendationCard
                  key={recommendation.id}
                  recommendation={recommendation}
                  readOnly={isReplay}
                  onDecide={(decision, reason) => decide(recommendation, decision, reason)}
                />
              ))}
            </div>
          </>
        )}

        {overview && <Scoreboard overview={overview} />}

        {overview && (
          <Card className={cardClass}>
            <CardContent className="p-6 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-lg font-semibold text-black">Lessons the agent follows</h2>
                <Button variant="outline" className={outline} onClick={distill} disabled={busy !== null}>
                  {busy === 'distill' ? 'Looking for patterns…' : 'Suggest lessons from my rejections'}
                </Button>
              </div>
              {overview.lessons.length === 0 && <p className="text-sm text-gray-600">No lessons yet.</p>}
              <ul className="space-y-2">
                {overview.lessons.map(lesson => (
                  <li key={lesson.id} className="flex items-start justify-between gap-3 text-sm text-black">
                    <span>
                      {lesson.lesson}{' '}
                      <span className="text-xs text-gray-600">
                        ({lesson.source === 'derived' ? 'suggested' : 'written by you'}
                        {lesson.active ? '' : ', off'})
                      </span>
                    </span>
                    <Button variant="outline" className={`${outline} shrink-0`} onClick={() => toggleLesson(lesson.id, !lesson.active)}>
                      {lesson.active ? 'Turn off' : 'Turn on'}
                    </Button>
                  </li>
                ))}
              </ul>
              <div className="flex flex-wrap gap-2">
                <Textarea
                  value={newLesson}
                  onChange={event => setNewLesson(event.target.value)}
                  placeholder="Add a rule in your own words, e.g. “Don't pitch school romance to companies that only make crime thrillers.”"
                  className="flex-1 min-w-[240px] border-gray-300"
                  rows={2}
                  maxLength={400}
                />
                <Button variant="outline" className={outline} onClick={addLesson} disabled={busy !== null || !newLesson.trim()}>
                  Add lesson
                </Button>
              </div>
            </CardContent>
          </Card>
        )}

        {overview && overview.runs.length > 0 && (
          <Card className={cardClass}>
            <CardContent className="p-6 space-y-3">
              <h2 className="text-lg font-semibold text-black">Past companies</h2>
              <ul className="divide-y divide-gray-200">
                {overview.runs.map(item => (
                  <li key={item.id} className="py-2 flex flex-wrap items-center justify-between gap-2 text-sm text-black">
                    <button className="text-left underline hover:text-gray-700" onClick={() => openRun(item.id)} disabled={busy !== null}>
                      {item.company_name || item.source_url}
                    </button>
                    <span className="text-xs text-gray-600">
                      {new Date(item.created_at).toLocaleDateString()} · {item.accepted} of {item.recommended} accepted
                      {item.undecided > 0 && ` · ${item.undecided} to judge`}
                    </span>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        )}
      </div>
    </AdminLayout>
  );
}
