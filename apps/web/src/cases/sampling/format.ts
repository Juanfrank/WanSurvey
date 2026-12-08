import { useTranslation } from 'react-i18next';
import { locale } from '../../format.js';

/** Number formatters of the sampling panels, in the language of the screen. */
export function useSamplingFormat() {
  const { i18n } = useTranslation();
  const pct = (v: number) =>
    new Intl.NumberFormat(locale(i18n.language), { maximumSignificantDigits: 3 }).format(v);
  const fmt = (v: number) => new Intl.NumberFormat(locale(i18n.language)).format(v);
  return { pct, fmt };
}
