import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OutcomeRatesSection } from '../src/analysis/OutcomeRatesSection.js';

const rates = (v: number | null) =>
  Object.fromEntries(
    [
      'rr1',
      'rr2',
      'rr3',
      'rr4',
      'rr5',
      'rr6',
      'coop1',
      'coop2',
      'coop3',
      'coop4',
      'ref1',
      'ref2',
      'ref3',
      'con1',
      'con2',
      'con3',
    ].map((k) => [k, v]),
  );

describe('the outcome rates', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('shows every rate for the project and each wave, e and how it was set, and the CSV', async () => {
    const seen: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        seen.push(url);
        const body = {
          cases: 10,
          open: 2,
          counts: { I: 4, P: 0, R: 2, NC: 1, O: 0, U: 2, NE: 1 },
          rates: { ...rates(0.5), rr3: null },
          eligibility: { e: 0.875, method: 'resolved_proportion' },
          waves: [{ id: 'w1', name: 'Wave one', cases: 6, rates: rates(0.25) }],
        };
        return new Response(JSON.stringify(body), { status: 200 });
      }),
    );
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <OutcomeRatesSection projectId="p1" />
      </QueryClientProvider>,
    );
    const rr1 = await screen.findByTestId('outcome-rr1');
    expect(seen[0]).toContain('/projects/p1/metrics/outcomes');
    // Each rate says what it is, not only its acronym.
    expect(within(rr1).getByRole('rowheader').textContent).toBe(
      'RR1Response: completes ÷ (eligible + unknown eligibility)',
    );
    expect(screen.getByTestId('outcomes').textContent).toContain(
      '10 cases, 2 still open (counted provisionally).',
    );
    expect(screen.getByTestId('outcomes').textContent).toContain('open link have no case');
    const cells = within(rr1).getAllByRole('cell');
    expect(cells).toHaveLength(2);
    expect(cells[0]!.textContent).toMatch(/50/);
    expect(cells[1]!.textContent).toMatch(/25/);
    expect(screen.getAllByTestId(/^outcome-/)).toHaveLength(16);
    expect(screen.getByRole('columnheader', { name: 'Wave one' })).toBeTruthy();
    expect(screen.getByTestId('outcomes').textContent).toMatch(/0[.,]875/);
    const link = screen.getByRole('link', { name: /CSV/ });
    expect(link.getAttribute('href')).toBe('/api/v1/projects/p1/metrics/dispositions.csv');
  });
});

describe('the outcome rates in Spanish', () => {
  it('agree "aún abierto" with the open cases, not with all of them', async () => {
    const { default: i18next } = await import('i18next');
    await i18next.changeLanguage('es');
    try {
      const t = (open: number) =>
        i18next.t('analysis.outcomes.cases', {
          count: 5,
          open: i18next.t('analysis.outcomes.open', { count: open }),
        });
      expect(t(1)).toBe('5 casos, 1 aún abierto (contado de forma provisional).');
      expect(t(3)).toBe('5 casos, 3 aún abiertos (contados de forma provisional).');
    } finally {
      await i18next.changeLanguage('en');
    }
  });
});
