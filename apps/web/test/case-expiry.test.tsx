import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { FieldworkSettings } from '@wansurvey/schema';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { CaseExpiryEditor } from '../src/cases/CaseExpiryEditor.js';

/** The editor in a form of its own; `seen` gets every change. */
function Harness({ start, seen }: { start: FieldworkSettings; seen: FieldworkSettings[] }) {
  const [f, setF] = useState(start);
  return (
    <CaseExpiryEditor
      value={f}
      timezone="America/Lima"
      onChange={(next) => {
        seen.push(next);
        setF(next);
      }}
    />
  );
}

describe('case deadline editor', () => {
  it('shows an older hours setting, and edits write the new rule and drop the older fields', async () => {
    const seen: FieldworkSettings[] = [];
    render(<Harness start={FieldworkSettings.parse({ caseExpiryHours: 48 })} seen={seen} />);
    expect((screen.getByTestId('expiry-from') as HTMLInputElement).value).toBe('assigned');
    expect((screen.getByLabelText('Period', { exact: true }) as HTMLInputElement).value).toBe('48');
    expect(
      (screen.getByLabelText('Unit of the time to work a case') as HTMLInputElement).value,
    ).toBe('hours');
    // Hours always count the time of day: no switch for it.
    expect(screen.queryByTestId('expiry-exact-time')).toBeNull();
    expect(screen.getByTestId('expiry-preview').textContent).toMatch(
      /^A case assigned on .+ is due on .+\.$/,
    );

    await userEvent.selectOptions(screen.getByTestId('expiry-from'), 'added');
    await userEvent.selectOptions(screen.getByLabelText('Unit of the time to work a case'), 'days');
    await userEvent.selectOptions(screen.getByTestId('expiry-day-kind'), 'business');
    await userEvent.click(screen.getByTestId('expiry-exact-time'));
    const last = seen.at(-1)!;
    // 48 hours became 2 days.
    expect(last).toMatchObject({
      caseExpiryHours: null,
      caseExpiryDays: null,
      caseExpiry: { from: 'added', amount: 2, unit: 'days', dayKind: 'business', exactTime: false },
    });
    // Without the time the example ends at 23:59 (the 23:59:59 of the last day).
    expect(screen.getByTestId('expiry-preview').textContent).toMatch(/^A case added on .+23:59\.$/);
    // Holidays: folded while there are none.
    expect((screen.getByTestId('expiry-holidays') as HTMLDetailsElement).open).toBe(false);
  });

  it('asks for a date with a fixed deadline, and "never" removes the deadline', async () => {
    const seen: FieldworkSettings[] = [];
    render(<Harness start={FieldworkSettings.parse({})} seen={seen} />);
    expect((screen.getByTestId('expiry-from') as HTMLInputElement).value).toBe('none');
    expect(screen.queryByLabelText('Period')).toBeNull();
    await userEvent.selectOptions(screen.getByTestId('expiry-from'), 'deadline');
    // A date to start with (today), no period.
    expect(seen.at(-1)!.caseExpiry).toMatchObject({ from: 'deadline' });
    expect(seen.at(-1)!.caseExpiry!.fromDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(screen.queryByLabelText('Period')).toBeNull();
    expect(screen.getByTestId('expiry-preview').textContent).toMatch(/^Every case is due on /);
    await userEvent.selectOptions(screen.getByTestId('expiry-from'), 'none');
    expect(seen.at(-1)!.caseExpiry).toBeNull();
  });
});
