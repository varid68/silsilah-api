import { gregorianDateOf } from '../src/gregorian-date';

const umalqura = new Intl.DateTimeFormat('en-u-ca-islamic-umalqura', {
  day: 'numeric',
  month: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});

describe('gregorianDateOf', () => {
  test('converts a Hijri date to its Gregorian date', () => {
    expect(gregorianDateOf({ day: 10, month: 7, year: 1440 })).toBe('2019-03-17');
    expect(gregorianDateOf({ day: 1, month: 9, year: 1440 })).toBe('2019-05-06');
  });

  test('has no Gregorian date without a Hijri year', () => {
    expect(gregorianDateOf({ day: 10, month: 7, year: null })).toBeNull();
  });

  test('has no Gregorian date for a day the month does not have', () => {
    // Rajab 1440 has 29 days.
    expect(gregorianDateOf({ day: 30, month: 7, year: 1440 })).toBeNull();
  });

  test('finds the day itself and never the day before or after, over several years', () => {
    for (let ms = Date.UTC(1999, 0, 1); ms < Date.UTC(2027, 0, 1); ms += 17 * 86_400_000) {
      const parts = Object.fromEntries(
        umalqura.formatToParts(new Date(ms)).map(part => [part.type, part.value]),
      );
      const hijri = { day: Number(parts.day), month: Number(parts.month), year: Number(parts.year) };

      expect(gregorianDateOf(hijri)).toBe(new Date(ms).toISOString().slice(0, 10));
    }
  });
});
