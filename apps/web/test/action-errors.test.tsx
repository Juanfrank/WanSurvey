import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { Me } from '../src/api.js';
import { InfoTip } from '../src/cases/samplingControls.js';
import { SettingsEditor } from '../src/designer/SettingsEditor.js';
import { ScenariosPanel } from '../src/preview/panels.js';
import { CommentList } from '../src/review/ReviewPage.js';
import { AccountMenu } from '../src/routes/AccountMenu.js';

afterEach(() => vi.unstubAllGlobals());

const show = (ui: ReactNode) => {
  const router = createRouter({
    routeTree: createRootRoute({ component: () => ui }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
};

/** Every write is refused; the reads answer with nothing. */
const refuseWrites = () =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) =>
      (init?.method ?? 'GET') === 'GET'
        ? new Response('{}', { status: 200 })
        : new Response('{}', { status: 403 }),
    ),
  );

it('an (i) button has its name on pages that never load the sampling words', async () => {
  show(<InfoTip id="x" term="Usuarios" text="…" />);
  // The catalogue has the words by itself: not `cases.sampling.*`, which only a project loads.
  expect(await screen.findByRole('button', { name: /^(Ayuda|About): Usuarios$/ })).toBeTruthy();
});

it('changing organisation says why it failed', async () => {
  refuseWrites();
  const me = {
    user: { id: 'u1', email: 'a@x', name: 'Ana' },
    tenantId: 't1',
    tenants: [
      { id: 't1', name: 'Uno' },
      { id: 't2', name: 'Dos' },
    ],
  } as unknown as Me;
  const onSwitchTenant = vi.fn(async () => {
    throw new Error('No se pudo cambiar');
  });
  show(<AccountMenu me={me} onSwitchTenant={onSwitchTenant} onSignOut={() => undefined} />);
  await userEvent.click(await screen.findByRole('button', { name: /Ana/ }));
  await userEvent.selectOptions(screen.getByDisplayValue('Uno'), 'Dos');
  expect((await screen.findByRole('alert')).textContent).toBe('No se pudo cambiar');
});

it('a review comment that cannot be resolved says so', async () => {
  refuseWrites();
  const onChange = vi.fn();
  const comment = { id: 'c1', author: 'Eva', body: 'Revisar', createdAt: '2026-12-01T10:00:00Z' };
  show(<CommentList comments={[comment as never]} onChange={onChange} />);
  await userEvent.click(await screen.findByRole('button'));
  expect((await screen.findByRole('alert')).textContent).toBeTruthy();
  expect(onChange).not.toHaveBeenCalled();
});

it('a scenario that cannot be saved or read says so, and keeps the name typed', async () => {
  const store = {
    list: [],
    save: async () => {
      throw new Error('No se pudo guardar');
    },
    remove: () => undefined,
  };
  const { container } = render(
    <ScenariosPanel store={store} compiled={{} as never} toScenario={() => ({}) as never} />,
  );
  await userEvent.type(screen.getByRole('textbox'), 'Rechazo');
  await userEvent.keyboard('{Enter}');
  expect((await screen.findByRole('alert')).textContent).toBe('No se pudo guardar');
  expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('Rechazo');
  const file = new File(['no es JSON'], 'x.json', { type: 'application/json' });
  await userEvent.upload(container.querySelector('input[type=file]') as HTMLInputElement, file);
  await waitFor(() =>
    expect(screen.getByRole('alert').textContent).toMatch(/not a scenario|no es un escenario/),
  );
});

it('a language or answer set that cannot be added says why', async () => {
  const draft = {
    id: 'Q',
    title: { es: 'Q' },
    languages: ['es'],
    defaultLanguage: 'es',
    answerSets: { likert: [] },
    sections: [],
  } as never;
  const change = vi.fn();
  show(
    <>
      <SettingsEditor draft={draft} change={change} variables={[]} part="answerSets" />
      <SettingsEditor draft={draft} change={change} variables={[]} part="languages" />
    </>,
  );
  await userEvent.type(await screen.findByLabelText(/New answer set|nuevo conjunto/), 'likert');
  expect(await screen.findByText(/already a set|Ya hay un conjunto/)).toBeTruthy();
  await userEvent.type(screen.getByLabelText(/Add language|Agregar idioma/), 'es{Enter}');
  expect(await screen.findByText(/already has this language|ya tiene este idioma/)).toBeTruthy();
  expect(change).not.toHaveBeenCalled();
});
