import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import i18next from 'i18next';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { router as appRouter } from '../src/router.js';

/** A designer page that cannot read its questionnaire, under the app's error page. */
function renderFailing(fail: { now: boolean }) {
  const root = createRootRoute({ component: () => <Outlet /> });
  const project = createRoute({
    getParentRoute: () => root,
    path: '/projects/$projectId',
    component: () => <p>Project page</p>,
  });
  const designer = createRoute({
    getParentRoute: () => root,
    path: '/projects/$projectId/questionnaires/$qid',
    component: () => {
      if (fail.now) throw new Error("Cannot read properties of undefined (reading 'map')");
      return <p>Designer</p>;
    },
  });
  const router = createRouter({
    routeTree: root.addChildren([project, designer]),
    history: createMemoryHistory({ initialEntries: ['/projects/p1/questionnaires/q1'] }),
    defaultErrorComponent: appRouter.options.defaultErrorComponent,
  });
  render(<RouterProvider router={router} />);
  return router;
}

describe('a page that fails', () => {
  // The router logs what failed: expected here.
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
  afterEach(async () => {
    quiet.mockClear();
    await i18next.changeLanguage('en');
  });

  it('shows the app’s error page in place of the router’s, with the way back to its project', async () => {
    const user = userEvent.setup();
    const router = renderFailing({ now: true });
    const page = await screen.findByTestId('route-error');
    expect(page.getAttribute('role')).toBe('alert');
    expect(screen.getByRole('heading', { name: 'This page could not be shown' })).toBeTruthy();
    expect(screen.queryByText('Something went wrong!')).toBeNull();
    expect(page.querySelector('details')!.textContent).toContain('reading');
    await user.click(screen.getByRole('link', { name: 'Back to the project' }));
    expect(await screen.findByText('Project page')).toBeTruthy();
    expect(router.state.location.pathname).toBe('/projects/p1');
  });

  it('shows the page again with "Try again" once the cause is gone', async () => {
    const user = userEvent.setup();
    const fail = { now: true };
    renderFailing(fail);
    await screen.findByTestId('route-error');
    fail.now = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Designer')).toBeTruthy();
  });

  it('speaks Spanish when the interface does', async () => {
    await i18next.changeLanguage('es');
    renderFailing({ now: true });
    expect(
      await screen.findByRole('heading', { name: 'No se pudo mostrar esta página' }),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Volver a intentar' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Volver al proyecto' })).toBeTruthy();
  });
});
