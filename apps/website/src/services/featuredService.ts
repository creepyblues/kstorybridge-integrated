import { supabase } from '../integrations/supabase/client';
import type { Database } from '../integrations/supabase/types';

export type Featured = Database['public']['Tables']['featured']['Row'];

/**
 * Columns read from the `public_titles` view. Anonymous visitors cannot read
 * the raw `titles` table (anon lockdown, 2026-07-04), so the marketing site
 * must only ever read the public-safe view.
 */
export const PUBLIC_FEATURED_TITLE_COLUMNS = [
  'title_id',
  'slug',
  'title_name_en',
  'title_name_kr',
  'title_image',
  'tagline',
  'genre',
  'content_format',
  'story_author',
] as const;

export interface PublicFeaturedTitle {
  title_id: string;
  slug: string | null;
  title_name_en: string | null;
  title_name_kr: string | null;
  title_image: string | null;
  tagline: string | null;
  genre: string[] | string | null;
  content_format: string | null;
  story_author: string | null;
}

export type FeaturedWithTitle = Featured & {
  titles: PublicFeaturedTitle;
};

type FeaturedRowWithOptionalTitle = Featured & {
  titles: PublicFeaturedTitle | null;
};

const FEATURED_SELECT = `*, titles:public_titles(${PUBLIC_FEATURED_TITLE_COLUMNS.join(',')})`;

// Fisher-Yates shuffle helper
function shuffleArray<T>(array: T[]): T[] {
  const shuffled = [...array];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled;
}

export const featuredService = {
  async getFeaturedTitles(): Promise<FeaturedWithTitle[]> {
    const { data, error } = await supabase
      .from('featured')
      .select(FEATURED_SELECT)
      .order('created_at', { ascending: false });

    if (error) {
      throw new Error(`Failed to fetch featured titles: ${error.message}`);
    }

    const rows = (data ?? []) as unknown as FeaturedRowWithOptionalTitle[];
    return rows.filter((row): row is FeaturedWithTitle => row.titles !== null);
  },

  async getRandomFeaturedTitles(count: number = 6): Promise<FeaturedWithTitle[]> {
    const allFeatured = await this.getFeaturedTitles();
    return shuffleArray(allFeatured).slice(0, Math.min(count, allFeatured.length));
  }
};