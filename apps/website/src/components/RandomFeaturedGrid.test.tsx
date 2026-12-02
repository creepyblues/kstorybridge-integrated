import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const service = vi.hoisted(() => ({ getFeaturedTitles: vi.fn() }));

vi.mock('../services/featuredService', () => ({ featuredService: service }));
vi.mock('../config/urls', () => ({
  getDashboardUrl: () => 'https://dashboard.kstorybridge.com',
}));

import RandomFeaturedGrid from './RandomFeaturedGrid';

const featuredTitle = (id: string, slug: string | null, name: string) => ({
  id,
  titles: {
    title_id: `title-${id}`,
    slug,
    title_name_en: name,
    title_name_kr: null,
    title_image: `https://example.com/${id}.jpg`,
    tagline: null,
    genre: null,
    story_author: null,
  },
});

// jsdom never loads images; resolve every cover as loadable.
class LoadableImage {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  set src(_value: string) {
    queueMicrotask(() => this.onload?.());
  }
}

describe('RandomFeaturedGrid', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.stubGlobal('Image', LoadableImage);
    delete window.KSB_ANALYTICS_INTERNAL_URL_HANDOFF;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete window.KSB_ANALYTICS_INTERNAL_URL_HANDOFF;
  });

  it('renders each card as a link to its public title page', async () => {
    service.getFeaturedTitles.mockResolvedValue([featuredTitle('1', 'evergreen', 'Evergreen')]);

    render(<RandomFeaturedGrid />);

    const link = await screen.findByRole('link', { name: /Evergreen/ });
    expect(link).toHaveAttribute('href', 'https://dashboard.kstorybridge.com/titles/evergreen');
    // A native anchor is reachable and activatable from the keyboard.
    expect(link.tagName).toBe('A');
    expect(link).not.toHaveAttribute('tabindex', '-1');
  });

  it('keeps card links free of the internal marker on hosts that share the cookie', async () => {
    window.KSB_ANALYTICS_INTERNAL = true;
    window.KSB_ANALYTICS_INTERNAL_URL_HANDOFF = false;
    service.getFeaturedTitles.mockResolvedValue([featuredTitle('1', 'evergreen', 'Evergreen')]);

    render(<RandomFeaturedGrid />);

    const link = await screen.findByRole('link', { name: /Evergreen/ });
    expect(link.getAttribute('href')).not.toContain('analytics_internal');
    delete window.KSB_ANALYTICS_INTERNAL;
  });

  it('does not render a link for a title without a slug', async () => {
    service.getFeaturedTitles.mockResolvedValue([featuredTitle('1', null, 'No Slug')]);

    render(<RandomFeaturedGrid />);

    expect(await screen.findByText('No Slug')).toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('shows a service-failure message instead of an empty catalog when loading fails', async () => {
    service.getFeaturedTitles.mockRejectedValue(new Error('Failed to fetch featured titles'));

    render(<RandomFeaturedGrid />);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Featured titles are temporarily unavailable'
    );
    expect(screen.queryByText('No featured titles available.')).not.toBeInTheDocument();
  });

  it('shows the empty message when the catalog genuinely has no featured titles', async () => {
    service.getFeaturedTitles.mockResolvedValue([]);

    render(<RandomFeaturedGrid />);

    expect(await screen.findByText('No featured titles available.')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
