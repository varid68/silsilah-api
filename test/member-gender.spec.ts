import { normalizeSource } from '@silsilah/family/import';

const source = {
  title: 'Uji',
  root_couple: { husband: 'Kakek', wife: 'Nenek' },
  notes: '',
  families: [{
    id: 1,
    parents: { name: 'Anak', gender: 'female', spouse: 'Menantu' },
    children: [
      { name: 'Cucu', gender: 'male', spouses: [{ spouse: 'Istri pertama' }] },
      { name: 'Cicit', spouse: 'Tanpa gender' },
    ],
  }],
};

const genders = (input: unknown) => Object.fromEntries(
  normalizeSource(input).graph.people.map(person => [person.name, person.gender ?? null]),
);

describe('gender in the family source', () => {
  test('is read for blood members, and a spouse gets the other one', () => {
    expect(genders(source)).toEqual({
      Kakek: 'male', Nenek: 'female',
      Anak: 'female', Menantu: 'male',
      Cucu: 'male', 'Istri pertama': 'female',
      Cicit: null, 'Tanpa gender': null,
    });
  });

  test('rejects any other value', () => {
    const wrong = { ...source, families: [{ id: 1, parents: { name: 'Anak', gender: 'L' } }] };

    expect(() => normalizeSource(wrong)).toThrow();
  });
});
