import { parseCsv, readDeathDates } from '../scripts/death-dates';

const people = [
  { id: 'ali', name: 'Ali Murtadlo (W)', annotations: ['W'] },
  { id: 'khunayati', name: 'Khunayati (W)', annotations: ['W'] },
  { id: 'nara', name: 'Nara Rahayu', annotations: [] },
];
const header = 'person_id,nama,cabang,generasi,keterangan,tanggal,bulan,tahun_h';

describe('parseCsv', () => {
  test('reads quoted fields, quotes inside them, Windows line ends and a leading BOM', () => {
    expect(parseCsv('﻿a,"b, c","say ""hi"""\r\nd,,e\r\n')).toEqual([
      ['a', 'b, c', 'say "hi"'],
      ['d', '', 'e'],
    ]);
  });

  test('keeps the last row when the file does not end with a line break', () => {
    expect(parseCsv('a,b\nc,d')).toEqual([['a', 'b'], ['c', 'd']]);
  });
});

describe('readDeathDates', () => {
  test('reads a filled-in row and skips the rows without a date', () => {
    const csv = [
      header,
      "ali,Ali Murtadlo,Rif'an,3,,29,3,1443",
      "khunayati,Khunayati,Qona'ah,3,,,,",
    ].join('\n');

    expect(readDeathDates(csv, people)).toEqual({
      rows: [{ personId: 'ali', name: 'Ali Murtadlo (W)', day: 29, month: 3, year: 1443 }],
      skipped: 1,
      errors: [],
    });
  });

  test('accepts a date without a year', () => {
    const csv = `${header}\nkhunayati,Khunayati,Qona'ah,3,,27,7,`;

    expect(readDeathDates(csv, people).rows).toEqual([
      { personId: 'khunayati', name: 'Khunayati (W)', day: 27, month: 7, year: null },
    ]);
  });

  test('reports every problem with its line instead of stopping at the first', () => {
    const csv = [
      header,
      'unknown,X,Y,3,,10,7,1440',
      'nara,Nara Rahayu,Utara,3,,10,7,1440',
      'ali,Ali Murtadlo,Rif\'an,3,,31,7,1440',
      'khunayati,Khunayati,Qona\'ah,3,,10,13,1440',
      'khunayati,Khunayati,Qona\'ah,3,,10,7,144',
      'khunayati,Khunayati,Qona\'ah,3,,,7,1440',
      'khunayati,Khunayati,Qona\'ah,3,,ten,7,1440',
    ].join('\n');

    const { rows, errors } = readDeathDates(csv, people);

    expect(rows).toEqual([]);
    expect(errors).toEqual([
      'Line 2: person_id "unknown" is not a member',
      'Line 3: Nara Rahayu is not marked as deceased (W)',
      'Line 4: tanggal "31" must be a number from 1 to 30',
      'Line 5: bulan "13" must be a number from 1 to 12',
      'Line 6: person_id "khunayati" appears more than once; tahun_h "144" must be empty or a number from 1300 to 1500',
      'Line 7: person_id "khunayati" appears more than once; tanggal "" must be a number from 1 to 30',
      'Line 8: person_id "khunayati" appears more than once; tanggal "ten" must be a number from 1 to 30',
    ]);
  });

  test('says so when the file is not comma separated', () => {
    const csv = header.replace(/,/g, ';');

    expect(readDeathDates(csv, people).errors).toEqual([
      'The header is missing the column(s): person_id, tanggal, bulan, tahun_h. Save the file as CSV with commas.',
    ]);
  });
});
