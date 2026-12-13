import i18n from 'i18next';
import { describe, expect, it } from 'vitest';
import { toReach } from '../src/device/DevicePage.js';

const t = i18n.t.bind(i18n);

describe('a downloaded case, to find the household offline', () => {
  it('shows its addresses and the fields the project marks as needed, then the place', () => {
    const lines = toReach(
      {
        context: {
          case: {
            first_name: 'Rosa',
            phone_1: '809 555 0101',
            reference: '•••',
            Ciudad: 'Santiago',
            sector: 'Los Jardines',
            age: 40,
          },
          personal: ['first_name'],
          fieldwork: ['first_name', 'phone_1', 'reference'],
          addresses: [
            { value: 'Calle 5 #12', label: 'Casa' },
            { value: '•••', label: null },
          ],
        },
      },
      t,
    );
    expect(lines).toEqual([
      { label: 'Casa', value: 'Calle 5 #12' },
      { label: 'First name', value: 'Rosa' },
      { label: 'Phone 1', value: '809 555 0101' },
      // What this interviewer may not see (masked by the server) is left out.
      { label: 'Place', value: 'Los Jardines, Santiago' },
    ]);
  });

  it('keeps to the place when the project marks nothing for the field', () => {
    expect(toReach({ context: { case: { city: 'Lima', region: 9 } } }, t)).toEqual([
      { label: 'Place', value: 'Lima, 9' },
    ]);
    expect(toReach({ context: {} }, t)).toEqual([]);
  });
});
