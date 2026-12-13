import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { SaveRow } from '../src/cati/calls/SaveRow.js';

const props = {
  canSave: true,
  interrupted: false,
  skip: () => undefined,
  callbackProblem: null,
  exitMissing: false,
  needsQuestionnaire: false,
};

describe('an outcome that closes the case', () => {
  it('saves as usual until armed, then says it closes the case and asks to press again', () => {
    const { rerender } = render(<SaveRow {...props} outcome="refusal" />);
    expect(screen.getByRole('button', { name: /^Save outcome/ })).toBeTruthy();
    expect(screen.queryByTestId('closes-case')).toBeNull();
    rerender(<SaveRow {...props} outcome="refusal" armed />);
    expect(screen.getByRole('alert').textContent).toBe(
      '“Refused” closes the case: it is not called again and this cannot be undone. Press again to confirm, or choose another outcome.',
    );
    const confirm = screen.getByRole('button', { name: /^Confirm: close the case/ });
    expect(confirm.getAttribute('aria-keyshortcuts')).toBe('Control+Enter');
  });
});
