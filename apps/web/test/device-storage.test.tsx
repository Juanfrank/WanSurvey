import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readyToDownload, StorageNotice } from '../src/device/storage.js';
import { storageProtection } from '../src/interview/store.js';
import i18next from 'i18next';

/** Puts a storage manager on the navigator for one test (jsdom has none). */
function stubStorage(storage: Partial<StorageManager> | undefined) {
  Object.defineProperty(navigator, 'storage', { value: storage, configurable: true });
}

afterEach(() => {
  Reflect.deleteProperty(navigator, 'storage');
});

const t = (key: string) => i18next.t(key);

describe('storage protection on the device page', () => {
  it('reads whether the data is kept and the estimate, without asking for anything', async () => {
    const persist = vi.fn(() => Promise.resolve(true));
    stubStorage({
      persisted: () => Promise.resolve(false),
      persist,
      estimate: () => Promise.resolve({ usage: 5 * 1024 * 1024, quota: 2 * 1024 ** 3 }),
    });
    expect(await storageProtection()).toEqual({
      persisted: false,
      usage: 5 * 1024 * 1024,
      quota: 2 * 1024 ** 3,
    });
    expect(persist).not.toHaveBeenCalled();
  });

  it('counts a browser that cannot say as not protected', async () => {
    stubStorage(undefined);
    expect(await storageProtection()).toEqual({ persisted: false });
    stubStorage({ persisted: () => Promise.reject(new Error('private window')) });
    expect(await storageProtection()).toEqual({ persisted: false });
  });

  it('shows "not protected" with what to do and the space used', () => {
    const onProtect = vi.fn();
    render(
      <StorageNotice
        protection={{ persisted: false, usage: 5 * 1024 * 1024, quota: 2 * 1024 ** 3 }}
        onProtect={onProtect}
      />,
    );
    const notice = screen.getByRole('region', { name: 'Offline data not protected' });
    expect(notice.textContent).toContain('Install the app');
    expect(notice.textContent).toContain('Using 5.0 MB of 2.0 GB available.');
    screen.getByRole('button', { name: 'Allow storage' }).click();
    expect(onProtect).toHaveBeenCalled();
  });

  it('says the data is protected, quietly, when the browser promised to keep it', () => {
    render(<StorageNotice protection={{ persisted: true }} onProtect={() => undefined} />);
    expect(screen.queryByRole('region')).toBeNull();
    expect(screen.getByTestId('storage').textContent).toContain('Offline data protected');
  });

  it('downloads at once when the browser agrees to keep the data', async () => {
    stubStorage({ persisted: () => Promise.resolve(false), persist: () => Promise.resolve(true) });
    const confirm = vi.fn(() => Promise.resolve(false));
    expect(await readyToDownload(confirm, t)).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
  });

  it('asks before downloading to a device whose data is not protected', async () => {
    stubStorage({ persisted: () => Promise.resolve(false), persist: () => Promise.resolve(false) });
    const confirm = vi.fn(() => Promise.resolve(false));
    expect(await readyToDownload(confirm, t)).toBe(false);
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Download to an unprotected device?',
        confirmLabel: 'Download anyway',
      }),
    );
    confirm.mockResolvedValueOnce(true);
    expect(await readyToDownload(confirm, t)).toBe(true);
  });
});
