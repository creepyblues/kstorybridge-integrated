import { useState, useEffect } from 'react';
import { Card, CardContent } from '@kstorybridge/ui';
import { featuredService, type FeaturedWithTitle } from '../services/featuredService';
import { getDashboardUrl } from '../config/urls';
import { buildDashboardTitleUrl } from '../utils/titleRedirect';

interface RandomFeaturedGridProps {
  className?: string;
  count?: number;
}

const checkImage = (url: string): Promise<boolean> =>
  new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(true);
    img.onerror = () => resolve(false);
    img.src = url;
  });

const shuffle = <T,>(arr: T[]): T[] => {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
};

const RandomFeaturedGrid = ({ className = "", count = 6 }: RandomFeaturedGridProps) => {
  const [featuredTitles, setFeaturedTitles] = useState<FeaturedWithTitle[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      try {
        setLoading(true);
        setLoadFailed(false);
        const all = await featuredService.getFeaturedTitles();
        const candidates = shuffle(all).filter((f) => Boolean(f.titles?.title_image));

        const validations = await Promise.all(
          candidates.map(async (item) => ({
            item,
            ok: await checkImage(item.titles.title_image as string),
          }))
        );

        const valid = validations
          .filter((v) => v.ok)
          .map((v) => v.item)
          .slice(0, count);

        if (!cancelled) setFeaturedTitles(valid);
      } catch (error) {
        console.error('Error loading random featured titles:', error);
        if (!cancelled) setLoadFailed(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    load();

    return () => {
      cancelled = true;
    };
  }, [count]);

  if (loading) {
    return (
      <div className={`text-center text-midnight-ink-600 py-8 ${className}`}>
        Loading featured titles...
      </div>
    );
  }

  if (loadFailed) {
    return (
      <div role="alert" className={`text-center text-midnight-ink-600 py-8 ${className}`}>
        Featured titles are temporarily unavailable. Please try again shortly.
      </div>
    );
  }

  if (featuredTitles.length === 0) {
    return (
      <div className={`text-center text-midnight-ink-600 py-8 ${className}`}>
        No featured titles available.
      </div>
    );
  }

  return (
    <div className={className}>
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-6">
        {featuredTitles.map((featured) => {
          const title = featured.titles;
          const titleName = title.title_name_en || title.title_name_kr || 'Featured title';
          const card = (
            <Card className="bg-white rounded-xl border-0 shadow-lg overflow-hidden hover:shadow-xl transition-shadow duration-300 group h-full flex flex-col">
              <div className="aspect-[3/4] bg-gradient-to-br from-porcelain-blue-100 to-hanok-teal-100 relative overflow-hidden">
                <img
                  src={title.title_image as string}
                  alt={titleName}
                  className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                  loading="lazy"
                />
              </div>

              <CardContent className="p-4 flex-1 flex flex-col">
                <h3 className="font-bold text-midnight-ink text-sm mb-1 line-clamp-2 flex-1">
                  {titleName}
                </h3>

                {title.story_author && (
                  <p className="text-xs text-midnight-ink-600">
                    by {title.story_author}
                  </p>
                )}
              </CardContent>
            </Card>
          );

          // A title without a slug has no public page to link to.
          if (!title.slug) {
            return <div key={featured.id}>{card}</div>;
          }

          return (
            <a
              key={featured.id}
              href={buildDashboardTitleUrl({
                dashboardUrl: getDashboardUrl(),
                slug: title.slug,
                carryInternalMarker: window.KSB_ANALYTICS_INTERNAL_URL_HANDOFF === true,
              })}
              className="block h-full rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-hanok-teal focus-visible:ring-offset-2"
            >
              {card}
            </a>
          );
        })}
      </div>
    </div>
  );
};

export default RandomFeaturedGrid;
