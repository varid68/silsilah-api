import type { HijriDate } from '@silsilah/family';

const umalqura = new Intl.DateTimeFormat('en-u-ca-islamic-umalqura', {
  day: 'numeric',
  month: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});

const msPerDay = 86_400_000;
// 1 Muharram 1 AH fell on 19 July 622 (proleptic Gregorian); a Hijri year averages 354.367 days.
const hijriEpoch = Date.UTC(622, 6, 19);
// The average drifts from the real calendar by a few days, so the date is searched around it.
const searchDays = 20;

function hijriOf(ms: number) {
  const parts = Object.fromEntries(
    umalqura.formatToParts(new Date(ms)).map(part => [part.type, part.value]),
  );

  return { day: Number(parts.day), month: Number(parts.month), year: Number(parts.year) };
}

/**
 * The Gregorian date ("2019-03-17") of a Hijri date in the Umm al-Qura calendar, which can differ
 * by a day from the Indonesian government's calendar. Null without a year, or when the day does
 * not exist (a 30th in a month of 29 days).
 */
export function gregorianDateOf({ day, month, year }: HijriDate): string | null {
  if (year === null) {
    return null;
  }

  const estimate = hijriEpoch + ((year - 1) * 354.367 + (month - 1) * 29.53 + day - 1) * msPerDay;
  const estimatedDay = Math.round(estimate / msPerDay) * msPerDay;

  for (let offset = -searchDays; offset <= searchDays; offset += 1) {
    const ms = estimatedDay + offset * msPerDay;
    const found = hijriOf(ms);

    if (found.year === year && found.month === month && found.day === day) {
      return new Date(ms).toISOString().slice(0, 10);
    }
  }

  return null;
}
