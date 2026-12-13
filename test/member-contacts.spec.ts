import { isValidPhone, readMemberContacts } from '../scripts/member-contacts';

const people = [
  { id: 'budi', name: 'Budi' },
  { id: 'siti', name: 'Siti' },
  { id: 'nara', name: 'Nara' },
];
const header = 'person_id,nama,cabang,generasi,keterangan,kota,no_hp,bagikan_hp';
const read = (...lines: string[]) => readMemberContacts([header, ...lines].join('\n'), people);

describe('isValidPhone', () => {
  test('takes the numbers the app can dial', () => {
    for (const phone of ['081234567890', '0812-3456-7890', '+62 812 3456 7890', '6281234567890', '(0812) 3456 7890']) {
      expect(isValidPhone(phone)).toBe(true);
    }
  });

  test('refuses what a spreadsheet leaves behind, and other junk', () => {
    for (const phone of ['81234567890', '0812', 'abc', '0812345678901234567', '+0812345678']) {
      expect(isValidPhone(phone)).toBe(false);
    }
  });
});

describe('readMemberContacts', () => {
  test('reads a city and a number, and shares the number only when it says ya', () => {
    const { rows, skipped, errors } = read(
      'budi,Budi,A,3,,Jepara,081234567890,ya',
      'siti,Siti,A,3,,"Kota Bandung, Jawa Barat",+6281234567891,tidak',
      'nara,Nara,A,4,,,081234567892,',
    );

    expect(errors).toEqual([]);
    expect(skipped).toBe(0);
    expect(rows).toEqual([
      { personId: 'budi', name: 'Budi', city: 'Jepara', phone: '081234567890', phoneShared: true },
      { personId: 'siti', name: 'Siti', city: 'Kota Bandung, Jawa Barat', phone: '+6281234567891', phoneShared: false },
      { personId: 'nara', name: 'Nara', city: null, phone: '081234567892', phoneShared: false },
    ]);
  });

  test('skips a row with nothing filled in, and a city alone leaves the number alone', () => {
    const { rows, skipped, errors } = read('budi,Budi,A,3,,,,', 'siti,Siti,A,3,,Semarang,,', '', ',,,,,,,');

    expect(errors).toEqual([]);
    expect(skipped).toBe(1);
    expect(rows).toEqual([{ personId: 'siti', name: 'Siti', city: 'Semarang', phone: null, phoneShared: false }]);
  });

  test('collects every problem with its line', () => {
    const { rows, errors } = read(
      'nobody,Nobody,A,3,,Jepara,,',
      'budi,Budi,A,3,,Jepara,81234567890,ya',
      'budi,Budi,A,3,,Jepara,,',
      'siti,Siti,A,3,,Jepara,,ya',
      'nara,Nara,A,4,,Jepara,081234567892,mungkin',
      `nara,Nara,A,4,,${'k'.repeat(101)},,`,
    );

    expect(rows).toEqual([]);
    expect(errors).toHaveLength(6);
    expect(errors[0]).toContain('Line 2');
    expect(errors[0]).toContain('"nobody" is not an active member');
    expect(errors[1]).toContain('no_hp must look like');
    expect(errors[2]).toContain('appears more than once');
    expect(errors[3]).toContain('bagikan_hp needs a no_hp');
    expect(errors[4]).toContain('must be ya or tidak');
    expect(errors[5]).toContain('longer than 100');
  });

  test('asks for a header it can read', () => {
    expect(readMemberContacts('id,kota\nbudi,Jepara', people).errors[0]).toContain('missing the column(s)');
  });
});
