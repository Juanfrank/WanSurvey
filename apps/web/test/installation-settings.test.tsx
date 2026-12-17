import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { INSTALLATION_KEYS, INSTALLATION_SETTINGS } from '@wansurvey/schema';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  InstallationForm,
  type InstallationSettingView,
  type InstallationView,
} from '../src/admin/InstallationPage.js';

afterEach(() => vi.unstubAllGlobals());

function viewOf(canChange: boolean): InstallationView {
  const settings = Object.fromEntries(
    INSTALLATION_KEYS.map((k) => {
      const spec = INSTALLATION_SETTINGS[k] as { kind: string; min?: number; max?: number };
      const text = spec.kind === 'text';
      return [
        k,
        {
          value: null,
          default: text ? null : 10,
          effective: text ? null : 10,
          env: spec.kind === 'text' ? 'TEXT_VAR' : 'NUMBER_VAR',
          min: spec.min ?? null,
          max: spec.max ?? (text ? null : 10),
        } satisfies InstallationSettingView,
      ];
    }),
  ) as InstallationView['settings'];
  settings.orgName = {
    ...settings.orgName,
    value: 'Instituto',
    effective: 'Instituto',
    env: 'ORG_NAME',
  };
  settings.sessionIdleMinutes = {
    ...settings.sessionIdleMinutes,
    default: 60,
    effective: 60,
    env: 'SESSION_IDLE_MINUTES',
  };
  return { canChange, settings };
}

function renderForm(canChange: boolean) {
  const posted: unknown[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') posted.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify(viewOf(canChange)), { status: 200 });
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <InstallationForm view={viewOf(canChange)} />
    </QueryClientProvider>,
  );
  return posted;
}

describe('the installation settings form', () => {
  it('shows each setting with its default and range, grouped', () => {
    renderForm(true);
    expect(screen.getByRole('group', { name: 'Sessions and security' })).toBeTruthy();
    const idle = screen.getByLabelText('Session idle time (minutes)') as HTMLInputElement;
    expect(idle.placeholder).toBe('60');
    expect(screen.getByText(/From 5 to 720\. Default: 60 \(SESSION_IDLE_MINUTES\)/)).toBeTruthy();
    expect(screen.getAllByText(/Default: not set \(TEXT_VAR\)/).length).toBeGreaterThan(1);
    expect((screen.getByLabelText(/Organisation that runs/) as HTMLInputElement).value).toBe(
      'Instituto',
    );
  });

  it('refuses a value out of range before sending it', () => {
    const posted = renderForm(true);
    fireEvent.change(screen.getByLabelText('Session idle time (minutes)'), {
      target: { value: '2' },
    });
    expect(screen.getByText('Enter a number from 5 to 720.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    expect(posted).toEqual([]);
  });

  it('counts the changes, saves them and clears with Reset', async () => {
    const posted = renderForm(true);
    fireEvent.change(screen.getByLabelText('Session idle time (minutes)'), {
      target: { value: '30' },
    });
    fireEvent.click(screen.getAllByRole('button', { name: 'Reset' })[0]!);
    expect(screen.getByTestId('installation-unsaved').textContent).toBe('2 unsaved changes');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(posted).toEqual([{ orgName: null, sessionIdleMinutes: 30 }]));
    expect(await screen.findByText(/Settings saved/)).toBeTruthy();
  });

  it('is read only for who may not change it', () => {
    renderForm(false);
    expect(screen.getByText(/Only the people who run the installation/)).toBeTruthy();
    expect(
      (screen.getByLabelText('Session idle time (minutes)') as HTMLInputElement).disabled,
    ).toBe(true);
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reset' })).toBeNull();
  });
});
