import { expect, test } from './fixtures.js';
import { totp } from '../../api/dist/common/crypto.js';
import { connectDb } from './db.js';
import { expectAccessible, login, shot } from './helpers.js';

const ADMIN = 'admin@demo.wansurvey.test';

test('installation settings: a value saved in the app replaces the deployment’s, and resets', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const db = connectDb();
  const clean = async () => {
    await db.run(
      'UPDATE users SET totp_enabled = 0, totp_secret_enc = NULL, totp_last_step = NULL WHERE email = ?',
      [ADMIN],
    );
    await db.run("DELETE FROM app_settings WHERE [key] = 'installation'", []);
  };
  try {
    await clean();
    await login(page, ADMIN);
    await page.waitForURL(/\/login\/2fa\/setup/);
    const secret = (await page.getByTestId('totp-secret').textContent())!.trim();
    await page.getByLabel('Code').fill(totp(secret));
    await page.getByRole('button', { name: 'Turn on' }).click();
    await expect(page.getByRole('heading', { level: 1, name: /^Welcome/ })).toBeVisible();

    await page.goto('/admin/installation');
    const org = page.getByLabel('Organisation that runs the installation');
    await expect(org).toBeEnabled();
    await expect(page.getByText('Default: e2e@example.org (GEOCODER_EMAIL)')).toBeVisible();
    await expectAccessible(page);
    await shot(page, 'installation-settings', { fullPage: true });

    await org.fill('Instituto Demo de Estadística');
    await expect(page.getByTestId('installation-unsaved')).toHaveText('1 unsaved change');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByRole('status').getByText(/Settings saved/)).toBeVisible();

    // The About page names the organisation at once (this process saved it).
    await page.goto('/about');
    await expect(page.getByText('Instituto Demo de Estadística')).toBeVisible();

    // Reset: the deployment's value (none) applies again.
    await page.goto('/admin/installation');
    await expect(org).toHaveValue('Instituto Demo de Estadística');
    await page
      .getByRole('group', { name: 'Organisation and privacy' })
      .getByRole('button', { name: 'Reset' })
      .first()
      .click();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByRole('status').getByText(/Settings saved/)).toBeVisible();
    await page.goto('/about');
    await expect(page.getByRole('heading', { level: 1, name: 'About WanSurvey' })).toBeVisible();
    await expect(page.getByText('Instituto Demo de Estadística')).toHaveCount(0);
  } finally {
    await clean();
    await db.end();
  }
});
