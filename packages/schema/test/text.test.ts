import { describe, expect, it } from 'vitest';
import { exitReasonLabel, pickText } from '../src/index.js';

describe('pickText', () => {
  const text = { es: 'Hola', en: 'Hello', pt: 'Olá' };

  it('prefers the language asked for', () => {
    expect(pickText(text, 'en', 'es')).toBe('Hello');
  });

  it('falls back to the default language before any other', () => {
    expect(pickText({ pt: 'Olá', es: 'Hola' }, 'en', 'es')).toBe('Hola');
  });

  it('then to the first translation there is', () => {
    expect(pickText({ pt: 'Olá', fr: 'Salut' }, 'en', 'es')).toBe('Olá');
    expect(pickText({ pt: 'Olá' }, 'en')).toBe('Olá');
  });

  it('does not treat a region code as its base language', () => {
    expect(pickText({ pt: 'Olá', en: 'Hello' }, 'en-US', 'pt')).toBe('Olá');
  });

  it('keeps an empty translation: it is what the author wrote', () => {
    expect(pickText({ en: '', es: 'Hola' }, 'en', 'es')).toBe('');
  });

  it('is undefined without text', () => {
    expect(pickText(undefined, 'en', 'es')).toBeUndefined();
    expect(pickText({}, 'en', 'es')).toBeUndefined();
  });
});

describe('exitReasonLabel', () => {
  it('picks the language, then Spanish, then the first, then the code', () => {
    expect(exitReasonLabel({ code: 'X', label: { fr: 'Salut', es: 'Hola' } } as never, 'en')).toBe(
      'Hola',
    );
    expect(exitReasonLabel({ code: 'X', label: { fr: 'Salut' } } as never, 'en')).toBe('Salut');
    expect(exitReasonLabel({ code: 'X', label: {} } as never, 'en')).toBe('X');
  });
});
