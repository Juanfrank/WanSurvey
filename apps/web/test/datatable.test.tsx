import { fireEvent, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DataTable, type DataColumn } from '../src/routes/ui.js';

interface Case {
  id: string;
  code: string;
  status: string;
  city: string;
  due: string;
  priority: number;
  note: string;
}

const rows: Case[] = [
  {
    id: '1',
    code: 'HH0043',
    status: 'Ready',
    city: 'Lima',
    due: '1 Dec',
    priority: 2,
    note: 'Gate',
  },
  {
    id: '2',
    code: 'HH0046',
    status: 'Started',
    city: 'Cusco',
    due: '2 Dec',
    priority: 0,
    note: '',
  },
  {
    id: '3',
    code: 'HH0049',
    status: 'Ready',
    city: 'Puno',
    due: '3 Dec',
    priority: 1,
    note: 'Dog',
  },
];

const columns: DataColumn<Case>[] = [
  { id: 'code', header: 'Case', sticky: 'start', cell: (r) => r.code },
  { id: 'status', header: 'State', card: 'status', cell: (r) => r.status },
  { id: 'city', header: 'Place', cell: (r) => r.city },
  { id: 'due', header: 'Due', cell: (r) => r.due },
  { id: 'priority', header: 'Priority', priority: 2, cell: (r) => r.priority },
  { id: 'note', header: 'Note', priority: 3, cell: (r) => r.note || '—' },
];

/** The screen as wide as `width`: media queries on max-width answer for it. */
function atWidth(width: number) {
  vi.stubGlobal('matchMedia', (query: string) => {
    const max = /max-width:\s*(\d+)px/.exec(query);
    return {
      matches: max ? width <= Number(max[1]) : false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    };
  });
}

afterEach(() => vi.unstubAllGlobals());

function List({
  onStart = () => {},
  onReturn = () => {},
  selectable = false,
  mobile,
}: {
  onStart?: (c: Case) => void;
  onReturn?: (c: Case) => void;
  selectable?: boolean;
  mobile?: 'cards' | 'scroll';
}) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  return (
    <>
      <DataTable
        label="Cases on this device"
        rows={rows}
        rowKey={(r) => r.id}
        rowLabel={(r) => r.code}
        rowProps={(r) => ({ 'data-case': r.code })}
        columns={columns}
        mobile={mobile}
        primaryAction={(r) => (
          <button type="button" onClick={() => onStart(r)}>
            Start {r.code}
          </button>
        )}
        moreActions={(r) =>
          r.status === 'Ready'
            ? [
                {
                  type: 'item',
                  id: 'return',
                  label: `Give back ${r.code}`,
                  onSelect: () => onReturn(r),
                },
              ]
            : []
        }
        selection={selectable ? { selected, onChange: setSelected } : undefined}
      />
      <output data-testid="picked">{[...selected].sort().join(',')}</output>
    </>
  );
}

const headings = () => screen.getAllByRole('columnheader').map((h) => h.textContent);

describe('DataTable', () => {
  it('shows every column on a computer, as a named table', () => {
    atWidth(1280);
    render(<List />);
    const table = screen.getByRole('table', { name: 'Cases on this device' });
    expect(table.getAttribute('data-view')).toBe('table');
    expect(headings()).toEqual(['Case', 'State', 'Place', 'Due', 'Priority', 'Note', 'Actions']);
    expect(screen.getByRole('region', { name: 'Cases on this device' })).toBeTruthy();
    // No hidden columns: no "More data" buttons.
    expect(screen.queryByRole('button', { name: /^More data/ })).toBeNull();
    expect(table.querySelector('tr[data-case="HH0043"]')).toBeTruthy();
  });

  it('leaves out priority 3 under 1024 px and priority 2 under 768 px, shown under the row', async () => {
    const user = userEvent.setup();
    atWidth(820);
    const { unmount } = render(<List />);
    expect(headings()).toEqual(['Case', 'State', 'Place', 'Due', 'Priority', 'Actions']);
    unmount();

    atWidth(700);
    render(<List />);
    expect(headings()).toEqual(['Case', 'State', 'Place', 'Due', 'Actions']);
    const more = screen.getByRole('button', { name: 'More data for HH0043' });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    await user.click(more);
    expect(more.getAttribute('aria-expanded')).toBe('true');
    const detail = document.getElementById(more.getAttribute('aria-controls')!)!;
    expect(detail.tagName).toBe('TR');
    expect(within(detail).getByText('Priority')).toBeTruthy();
    expect(within(detail).getByText('2')).toBeTruthy();
    expect(within(detail).getByText('Note')).toBeTruthy();
    expect(within(detail).getByText('Gate')).toBeTruthy();
    await user.click(more);
    expect(document.getElementById(detail.id)).toBeNull();
  });

  it('keeps the first and the actions column in view while scrolling', () => {
    atWidth(820);
    render(<List />);
    const row = document.querySelector('tr[data-case="HH0043"]')!;
    const cells = row.querySelectorAll('td');
    expect(cells[0]!.className).toMatch(/\bsticky\b/);
    expect(cells[0]!.className).toMatch(/\bleft-0\b/);
    expect(cells[cells.length - 1]!.className).toMatch(/\bsticky\b/);
    expect(cells[cells.length - 1]!.className).toMatch(/\bright-0\b/);
    expect(cells[1]!.className).not.toMatch(/\bsticky\b/);
  });

  it('cuts a cell at two lines with the whole text in its title', () => {
    atWidth(1280);
    render(<List />);
    const cell = screen.getByText('Lima');
    expect(cell.className).toMatch(/line-clamp-2/);
    expect(cell.getAttribute('title')).toBe('Lima');
  });

  it('turns each row into a named card on a phone, with the main action and «⋯»', async () => {
    const user = userEvent.setup();
    const onStart = vi.fn();
    const onReturn = vi.fn();
    atWidth(390);
    render(<List onStart={onStart} onReturn={onReturn} />);
    expect(screen.queryByRole('table')).toBeNull();
    const list = screen.getByRole('list', { name: 'Cases on this device' });
    const cards = within(list).getAllByRole('listitem');
    expect(cards).toHaveLength(3);
    const card = within(list).getByRole('listitem', { name: 'HH0043' });
    expect(card.getAttribute('data-case')).toBe('HH0043');
    // Title and status on top; label/value pairs of priority 1–2 (three at most).
    expect(within(card).getByText('Ready')).toBeTruthy();
    const terms = within(card)
      .getAllByRole('term')
      .map((d) => d.textContent);
    expect(terms).toEqual(['Place', 'Due', 'Priority']);
    expect(within(card).queryByText('Gate')).toBeNull();
    // What does not fit (priority 3) is under "More data".
    const moreData = within(card).getByRole('button', { name: 'More data for HH0043' });
    await user.click(moreData);
    expect(moreData.getAttribute('aria-expanded')).toBe('true');
    const extra = document.getElementById(moreData.getAttribute('aria-controls')!)!;
    expect(within(extra).getByText('Note')).toBeTruthy();
    expect(within(extra).getByText('Gate')).toBeTruthy();
    // The main action, visible.
    await user.click(within(card).getByRole('button', { name: 'Start HH0043' }));
    expect(onStart).toHaveBeenCalledWith(rows[0]);
    // The rest under «⋯», named after the row.
    const more = within(card).getByRole('button', { name: 'Actions for HH0043' });
    expect(more.className).toMatch(/\bh-11\b/);
    expect(more.className).toMatch(/\bw-11\b/);
    await user.click(more);
    await user.click(screen.getByRole('menuitem', { name: 'Give back HH0043' }));
    expect(onReturn).toHaveBeenCalledWith(rows[0]);
    // No entries, no «⋯».
    const started = within(list).getByRole('listitem', { name: 'HH0046' });
    expect(within(started).queryByRole('button', { name: /^Actions/ })).toBeNull();
  });

  it("keeps the table on a phone for 'scroll' tables", () => {
    atWidth(390);
    render(<List mobile="scroll" />);
    expect(screen.getByRole('table', { name: 'Cases on this device' })).toBeTruthy();
    expect(headings()).toEqual(['Case', 'State', 'Place', 'Due', 'Actions']);
  });

  it('ticks rows, all of them from the heading, and a range with Shift', async () => {
    const user = userEvent.setup();
    atWidth(1280);
    render(<List selectable />);
    const picked = screen.getByTestId('picked');
    await user.click(screen.getByRole('checkbox', { name: 'Select HH0043' }));
    expect(picked.textContent).toBe('1');
    const all = screen.getByRole('checkbox', { name: 'Select all shown' }) as HTMLInputElement;
    expect(all.indeterminate).toBe(true);
    // Shift+click on the third ticks the second too.
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select HH0049' }), { shiftKey: true });
    expect(picked.textContent).toBe('1,2,3');
    expect(all.checked).toBe(true);
    await user.click(all);
    expect(picked.textContent).toBe('');
    // The tick box has a 44 px target around it.
    const box = screen.getByRole('checkbox', { name: 'Select HH0043' });
    expect(box.closest('label')!.className).toMatch(/\bh-11 w-11\b/);
  });

  it('starts a Shift range afresh when the last ticked row is gone', () => {
    atWidth(1280);
    const onChange = vi.fn();
    const props = {
      label: 'Cases',
      rowKey: (r: Case) => r.id,
      rowLabel: (r: Case) => r.code,
      columns,
    };
    const { rerender } = render(
      <DataTable {...props} rows={rows} selection={{ selected: new Set(), onChange }} />,
    );
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select HH0049' }));
    expect([...onChange.mock.lastCall![0]]).toEqual(['3']);
    rerender(
      <DataTable
        {...props}
        rows={rows.slice(0, 2)}
        selection={{ selected: new Set(), onChange }}
      />,
    );
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select HH0046' }), { shiftKey: true });
    expect([...onChange.mock.lastCall![0]]).toEqual(['2']);
  });

  it('ticks a card on a phone', async () => {
    const user = userEvent.setup();
    atWidth(390);
    render(<List selectable />);
    const card = screen.getByRole('listitem', { name: 'HH0046' });
    await user.click(within(card).getByRole('checkbox', { name: 'Select HH0046' }));
    expect(screen.getByTestId('picked').textContent).toBe('2');
    expect(card.className).toMatch(/bg-indigo-50/);
  });

  it('folds `details` under "More data" at every width, in a table and in a card', async () => {
    const user = userEvent.setup();
    const details = (r: Case) => (
      <div className="contents">
        <dt>Note</dt>
        <dd>{r.note || '—'}</dd>
      </div>
    );
    const few = columns.slice(0, 3);
    atWidth(1280);
    const { unmount } = render(
      <DataTable
        label="Cases"
        rows={rows}
        rowKey={(r) => r.id}
        rowLabel={(r) => r.code}
        columns={few}
        details={details}
      />,
    );
    // Every column is shown, and the row still folds its details.
    expect(headings()).toEqual(['Case', 'State', 'Place', 'Actions']);
    expect(screen.queryByText('Gate')).toBeNull();
    const more = screen.getByRole('button', { name: 'More data for HH0043' });
    await user.click(more);
    const detail = document.getElementById(more.getAttribute('aria-controls')!)!;
    expect(within(detail).getByText('Gate')).toBeTruthy();
    unmount();

    atWidth(390);
    render(
      <DataTable
        label="Cases"
        rows={rows}
        rowKey={(r) => r.id}
        rowLabel={(r) => r.code}
        columns={few}
        details={details}
      />,
    );
    const card = screen.getByRole('listitem', { name: 'HH0043' });
    expect(within(card).queryByText('Gate')).toBeNull();
    await user.click(within(card).getByRole('button', { name: 'More data for HH0043' }));
    expect(within(card).getByText('Gate')).toBeTruthy();
  });

  it('shows the empty message instead of a table with no rows', () => {
    atWidth(1280);
    render(
      <DataTable
        label="Teams"
        rows={[]}
        rowKey={(r: Case) => r.id}
        rowLabel={(r) => r.code}
        columns={columns}
        empty={<p>No teams yet.</p>}
      />,
    );
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getByText('No teams yet.')).toBeTruthy();
  });

  it('shows what a row has open across the table, or at the foot of its card', () => {
    const open = (r: Case) => (r.id === '2' ? <p>Details of {r.code}</p> : null);
    for (const width of [1280, 390]) {
      atWidth(width);
      const { unmount } = render(
        <DataTable
          label="Cases"
          rows={rows}
          rowKey={(r) => r.id}
          rowLabel={(r) => r.code}
          columns={columns}
          expanded={open}
        />,
      );
      expect(screen.getAllByText(/^Details of/).map((e) => e.textContent)).toEqual([
        'Details of HH0046',
      ]);
      if (width === 1280) {
        const cell = screen.getByText('Details of HH0046').closest('td')!;
        expect(cell.colSpan).toBe(columns.length);
        expect(cell.closest('tr')!.previousElementSibling!.textContent).toContain('HH0046');
      } else {
        const card = screen.getByRole('listitem', { name: 'HH0046' });
        expect(within(card).getByText('Details of HH0046')).toBeTruthy();
      }
      unmount();
    }
  });
});
