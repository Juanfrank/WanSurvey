import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { ConfirmHost, useConfirm, type ConfirmOptions } from '../src/ui/confirm.js';

function Harness({ options, onAnswer }: { options: ConfirmOptions; onAnswer(a: boolean): void }) {
  const confirm = useConfirm();
  return (
    <>
      <button type="button" onClick={async () => onAnswer(await confirm(options))}>
        open
      </button>
      <ConfirmHost />
    </>
  );
}

describe('useConfirm', () => {
  it('resolves true on the confirm button and shows the title, message and label', async () => {
    const user = userEvent.setup();
    const answers: boolean[] = [];
    render(
      <Harness
        options={{
          title: 'Delete team',
          message: 'Delete it for good?',
          confirmLabel: 'Delete',
          danger: true,
        }}
        onAnswer={(a) => answers.push(a)}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'open' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete team' });
    expect(dialog.textContent).toContain('Delete it for good?');
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    expect(answers).toEqual([true]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('resolves false on Cancel and on Escape, and uses the default title and labels', async () => {
    const user = userEvent.setup();
    const answers: boolean[] = [];
    render(<Harness options={{ message: 'Sure?' }} onAnswer={(a) => answers.push(a)} />);
    await user.click(screen.getByRole('button', { name: 'open' }));
    expect(await screen.findByRole('dialog', { name: 'Please confirm' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await user.click(screen.getByRole('button', { name: 'open' }));
    const dialog = await screen.findByRole('dialog');
    // The browser raises `cancel` on the dialog when Escape is pressed.
    act(() => void fireEvent(dialog, new Event('cancel', { cancelable: true })));
    await waitFor(() => expect(answers).toEqual([false, false]));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
