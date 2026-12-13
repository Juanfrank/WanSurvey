import i18next from 'i18next';
import { afterEach, describe, expect, it } from 'vitest';
import { syncNote } from '../src/device/DevicePage.js';
import { noteText } from '../src/i18n-messages.js';

afterEach(() => i18next.changeLanguage('en'));

const say = (submitted: number, checkedIn: number) =>
  noteText(i18next.t, syncNote({ submitted, checkedIn }));

describe('what a sync did, said as it happened', () => {
  it('after an interview sent online: nothing to send, and its case left the device', () => {
    // It used to read "0 interviews sent, 1 cases returned".
    expect(say(0, 1)).toBe(
      'Synced: nothing was waiting to be sent. 1 finished case was removed from this device: it is saved on the server and needs nothing more here.',
    );
  });

  it('counts interviews and cases in the singular and the plural, in Spanish too', async () => {
    expect(say(1, 0)).toBe('Synced: 1 interview sent.');
    expect(say(3, 3)).toMatch(/^Synced: 3 interviews sent\. 3 finished cases were removed/);
    await i18next.changeLanguage('es');
    expect(say(1, 1)).toBe(
      'Sincronizado: se envió 1 entrevista. 1 caso terminado se quitó de este dispositivo: ya está guardado en el servidor y no necesita nada más aquí.',
    );
    expect(say(2, 0)).toBe('Sincronizado: se enviaron 2 entrevistas.');
    expect(say(0, 0)).toBe('Sincronizado: no quedaba nada por enviar.');
  });

  it('says which cases moved to the version in use of the questionnaire', async () => {
    const moved = (updated: number) =>
      noteText(i18next.t, syncNote({ submitted: 0, checkedIn: 0, updated, updatedTo: 3 }));
    expect(moved(2)).toBe(
      'Synced: nothing was waiting to be sent. 2 cases not started moved to version 3 of the questionnaire: new interviews use that version.',
    );
    await i18next.changeLanguage('es');
    expect(moved(1)).toBe(
      'Sincronizado: no quedaba nada por enviar. 1 caso sin empezar pasó a la versión 3 del cuestionario: las entrevistas nuevas usan esa versión.',
    );
  });

  it('a withdrawal of one case is not "1 cases"', async () => {
    expect(i18next.t('cases.withdraw.title', { count: 1 })).toBe('Withdraw 1 case');
    await i18next.changeLanguage('es');
    expect(i18next.t('cases.withdraw.title', { count: 1 })).toBe('Retirar 1 caso');
    expect(i18next.t('cases.import.cleaning.duplicates_exclude', { count: 1 })).toBe(
      '1 fila repetida dejada fuera',
    );
  });
});
