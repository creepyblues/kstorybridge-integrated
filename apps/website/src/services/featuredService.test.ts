import { beforeEach, describe, expect, it, vi } from 'vitest';

const query = vi.hoisted(() => {
  const order = vi.fn();
  const select = vi.fn(() => ({ order }));
  const from = vi.fn(() => ({ select }));
  return { from, select, order };
});

vi.mock('../integrations/supabase/client', () => ({
  supabase: { from: query.from },
}));

import { featuredService } from './featuredService';

const publicTitle = {
  title_id: 't-1',
  slug: 'evergreen',
  title_name_en: 'Evergreen',
  title_name_kr: null,
  title_image: 'https://example.com/evergreen.jpg',
  tagline: null,
  genre: ['romance'],
  story_author: 'Author',
};

describe('featuredService.getFeaturedTitles', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('reads titles through the public_titles view, never the raw titles table', async () => {
    query.order.mockResolvedValue({ data: [], error: null });

    await featuredService.getFeaturedTitles();

    expect(query.from).toHaveBeenCalledWith('featured');
    const select = query.select.mock.calls[0][0] as string;
    expect(select).toContain('titles:public_titles(');
    // Anonymous visitors have no grant on public.titles; embedding it returns 401.
    expect(select).not.toMatch(/(^|[\s,])titles\s*\(/);
  });

  it('does not request columns that are absent from the public view', async () => {
    query.order.mockResolvedValue({ data: [], error: null });

    await featuredService.getFeaturedTitles();

    const select = query.select.mock.calls[0][0] as string;
    expect(select).not.toContain('pitch');
    expect(select).not.toContain('creator_id');
  });

  it('requests only the fields the site renders, not editorial featured columns', async () => {
    query.order.mockResolvedValue({ data: [], error: null });

    await featuredService.getFeaturedTitles();

    const select = query.select.mock.calls[0][0] as string;
    expect(select).toBe(
      'id,titles:public_titles(title_id,slug,title_name_en,title_name_kr,title_image,tagline,genre,story_author)'
    );
    expect(select).not.toContain('*');
    expect(select).not.toContain('note');
  });

  it('returns featured rows with their public title', async () => {
    query.order.mockResolvedValue({
      data: [{ id: 'f-1', title_id: 't-1', titles: publicTitle }],
      error: null,
    });

    const result = await featuredService.getFeaturedTitles();

    expect(result).toHaveLength(1);
    expect(result[0].titles.slug).toBe('evergreen');
  });

  it('skips featured rows whose title is not visible', async () => {
    query.order.mockResolvedValue({
      data: [
        { id: 'f-1', title_id: 't-1', titles: publicTitle },
        { id: 'f-2', title_id: 't-2', titles: null },
      ],
      error: null,
    });

    const result = await featuredService.getFeaturedTitles();

    expect(result.map(row => row.id)).toEqual(['f-1']);
  });

  it('throws on a failed request so callers can tell failure from an empty catalog', async () => {
    query.order.mockResolvedValue({
      data: null,
      error: { message: 'permission denied for table titles' },
    });

    await expect(featuredService.getFeaturedTitles()).rejects.toThrow(
      'Failed to fetch featured titles: permission denied for table titles'
    );
  });
});
