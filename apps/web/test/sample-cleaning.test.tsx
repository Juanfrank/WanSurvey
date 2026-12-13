import { CleaningSettings, ContactRules } from '@wansurvey/schema';
import { render, screen } from '@testing-library/react';
import i18n from 'i18next';
import { afterEach, describe, expect, it } from 'vitest';
import { CleaningEditor } from '../src/cases/CleaningEditor.js';
import { ContactRulesEditor } from '../src/cases/ContactRulesEditor.js';

afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe('sample cleaning and contact rules', () => {
  it('the channels of the contact rules are the plain mode names', async () => {
    await i18n.changeLanguage('es');
    render(<ContactRulesEditor value={ContactRules.parse({})} onChange={() => {}} />);
    for (const name of ['Teléfono', 'Presencial', 'Web', 'Papel'])
      expect(screen.getByRole('checkbox', { name })).toBeTruthy();
    expect(screen.queryByText(/CATI|CAPI|CAWI|PAPI/)).toBeNull();
  });

  it('the cleaning settings say they apply to the sample file, not to collected answers', async () => {
    await i18n.changeLanguage('es');
    render(<CleaningEditor value={CleaningSettings.parse({})} fields={[]} onChange={() => {}} />);
    expect(screen.getByTestId('cleaning-intro').textContent).toMatch(
      /archivo de muestra.*No cambian respuestas/,
    );
    expect(screen.getByRole('group', { name: 'Limpiar el texto de las columnas' })).toBeTruthy();
  });
});

describe('the duplicate check', () => {
  it('names the phone and e-mail in words', async () => {
    await i18n.changeLanguage('es');
    render(
      <CleaningEditor
        value={CleaningSettings.parse({})}
        fields={['first_name']}
        onChange={() => {}}
      />,
    );
    expect(screen.getByRole('checkbox', { name: 'Teléfono' })).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'Correo' })).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: 'phone' })).toBeNull();
  });
});
