import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { LAWFUL_BASES } from '@wansurvey/schema';
import { describe, expect, it } from 'vitest';
import { BasisGuide, BasisMeaning } from '../src/cawi/LawfulBasis.js';

describe('lawful basis help', () => {
  it('says what the chosen basis means, and nothing while none is chosen', () => {
    const { rerender } = render(<BasisMeaning basis={null} />);
    expect(screen.queryByTestId('basis-meaning')).toBeNull();
    rerender(<BasisMeaning basis="public_task" />);
    expect(screen.getByTestId('basis-meaning').textContent).toMatch(/official statistics/);
  });

  it('folds a guide with every basis and the reminder about the notice', async () => {
    render(<BasisGuide />);
    await userEvent.click(screen.getByText('Which one to choose?'));
    const guide = screen.getByTestId('basis-guide');
    expect(guide.querySelectorAll('dt')).toHaveLength(LAWFUL_BASES.length);
    expect(guide.textContent).toMatch(/Legitimate interest/);
    expect(guide.textContent).toMatch(/information notice/);
  });
});
