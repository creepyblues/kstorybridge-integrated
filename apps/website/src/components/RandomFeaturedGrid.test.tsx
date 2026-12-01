import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const service = vi.hoisted(() => ({ getFeaturedTitles: vi.fn() }));

vi.mock('../services/featuredService', () => ({ featuredService: service }));

import RandomFeaturedGrid from './RandomFeaturedGrid';

describe('RandomFeaturedGrid', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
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
