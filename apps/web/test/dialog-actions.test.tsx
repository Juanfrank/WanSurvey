import { render, screen, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Dialog } from '../src/ui/Dialog.js';
import { DataTable } from '../src/routes/ui.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Renders a dialog and says whether it warned about actions out of its footer. */
function warns(ui: ReactElement) {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  render(ui);
  return warn.mock.calls.some((c) => String(c[0]).includes('`footer`'));
}

describe('Dialog: actions out of the footer (R5)', () => {
  it('warns, in development, when a row of buttons ends the body', () => {
    expect(
      warns(
        <Dialog title="Save these permissions?" onClose={() => {}}>
          <div className="flex flex-col gap-4">
            <p>Two changes.</p>
            <div className="flex gap-3">
              <button type="button">Save</button>
              <button type="button">Cancel</button>
            </div>
          </div>
        </Dialog>,
      ),
    ).toBe(true);
  });

  it('warns for a lone "Done" under a message', () => {
    expect(
      warns(
        <Dialog title="Signing secret" onClose={() => {}}>
          <div>
            <p>Shown once.</p>
            <button type="button">Done</button>
          </div>
        </Dialog>,
      ),
    ).toBe(true);
  });

  it('says nothing when the actions are in the footer', () => {
    expect(
      warns(
        <Dialog
          title="Close fieldwork"
          onClose={() => {}}
          footer={
            <>
              <button type="button">Cancel</button>
              <button type="button">Close fieldwork</button>
            </>
          }
        >
          <p>It takes no new fills.</p>
        </Dialog>,
      ),
    ).toBe(false);
  });

  it('says nothing for a search form or a list of buttons in a panel', () => {
    expect(
      warns(
        <Dialog side title="Look up a number" onClose={() => {}}>
          <div>
            <form>
              <label>
                Number <input />
              </label>
              <button type="submit">Search</button>
            </form>
          </div>
        </Dialog>,
      ),
    ).toBe(false);
    expect(
      warns(
        <Dialog title="Share links" onClose={() => {}}>
          <ul>
            <li>
              <button type="button">Copy</button>
              <button type="button">Revoke</button>
            </li>
          </ul>
        </Dialog>,
      ),
    ).toBe(false);
  });
});

describe('DataTable: cardAction (R2)', () => {
  const rows = [
    { id: '1', name: 'Ana' },
    { id: '2', name: 'Luis' },
  ];
  const atWidth = (width: number) =>
    vi.stubGlobal('matchMedia', (query: string) => {
      const max = /max-width:\s*(\d+)px/.exec(query);
      const min = /min-width:\s*(\d+)px/.exec(query);
      return {
        matches: (!max || width <= Number(max[1])) && (!min || width >= Number(min[1])),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      };
    });
  const list = () => (
    <DataTable
      label="Users"
      rows={rows}
      rowKey={(r) => r.id}
      rowLabel={(r) => r.name}
      columns={[{ id: 'name', header: 'Name', cell: (r) => r.name }]}
      primaryAction={(r) => (r.id === '2' ? <button type="button">Assign a role</button> : null)}
      cardAction={(r) => <button type="button">Change roles of {r.name}</button>}
      moreActions={() => [{ type: 'item', id: 'x', label: 'Deactivate', onSelect: () => {} }]}
    />
  );

  it('shows on a card that has no main action of its own', () => {
    atWidth(390);
    render(list());
    const [ana, luis] = screen.getAllByRole('listitem');
    expect(within(ana!).getByRole('button', { name: 'Change roles of Ana' })).toBeTruthy();
    expect(within(luis!).getByRole('button', { name: 'Assign a role' })).toBeTruthy();
    expect(within(luis!).queryByRole('button', { name: /Change roles/ })).toBeNull();
  });

  it('is left out of the table, where the «⋯» holds it', () => {
    atWidth(1280);
    render(list());
    expect(screen.queryByRole('button', { name: /Change roles/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Assign a role' })).toBeTruthy();
  });
});

describe('Dialog: the focused field clear of the sticky bars (WCAG 2.4.11)', () => {
  it('keeps scroll padding as tall as the sticky heading and footer, and none for bars that scroll', () => {
    // jsdom lays nothing out: the heading and the footer are given a height, and sticking.
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.hasAttribute('data-dialog-head')
        ? 60
        : this.hasAttribute('data-sticky-footer')
          ? 50
          : 0;
    });
    const computed = window.getComputedStyle.bind(window);
    let headSticks = true;
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => {
      const style = computed(el, pseudo);
      const sticky =
        el.hasAttribute('data-sticky-footer') ||
        (headSticks && el.hasAttribute('data-dialog-head'));
      return sticky ? ({ ...style, position: 'sticky' } as CSSStyleDeclaration) : style;
    });
    const dialog = () => screen.getByRole('dialog', { hidden: true });
    const { unmount } = render(
      <Dialog title="Long form" onClose={() => {}} footer={<button type="button">Save</button>}>
        <input aria-label="Field" />
      </Dialog>,
    );
    expect(dialog().style.scrollPaddingBlock).toBe('68px 58px');
    unmount();
    // From 640 px with no `header` the heading scrolls away with the body: nothing to clear.
    headSticks = false;
    render(
      <Dialog title="Short form" onClose={() => {}}>
        <input aria-label="Field" />
      </Dialog>,
    );
    expect(dialog().style.scrollPaddingBlock).toBe('0px 0px');
  });
});
