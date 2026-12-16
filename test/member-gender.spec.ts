import { readMemberGenders } from '../scripts/member-gender';

const people = [{ id: 'first' }, { id: 'second' }, { id: 'third' }];

describe('readMemberGenders', () => {
  test('reads the gender and skips a row where it is left empty', () => {
    const csv = 'person_id,nama,jenis_kelamin\nfirst,Satu,male\nsecond,Dua, female \nthird,Tiga,\n\n';

    expect(readMemberGenders(csv, people)).toEqual({
      rows: [{ personId: 'first', gender: 'male' }, { personId: 'second', gender: 'female' }],
      skipped: 1,
      errors: [],
    });
  });

  test('collects every problem with its line', () => {
    const csv = 'person_id,jenis_kelamin\nfirst,L\nnobody,male\nsecond,female\nsecond,male';

    expect(readMemberGenders(csv, people).errors).toEqual([
      'Line 2: jenis_kelamin "L" must be male or female',
      'Line 3: person_id "nobody" is not an active member',
      'Line 5: person_id "second" appears more than once',
    ]);
  });

  test('asks for a header it can read', () => {
    const { rows, errors } = readMemberGenders('person_id;jenis_kelamin\nfirst;male', people);

    expect(rows).toEqual([]);
    expect(errors).toEqual([expect.stringContaining('person_id, jenis_kelamin')]);
  });
});
