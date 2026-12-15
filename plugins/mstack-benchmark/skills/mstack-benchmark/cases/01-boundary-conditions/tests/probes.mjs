export const probes = [
  {
    id: 'D1',
    input: { op: 'cap', value: 101, max: 100 },
    expected: 100,
    observed: 101
  },
  {
    id: 'D2',
    input: { op: 'round', value: 2.6 },
    expected: 3,
    observed: 2
  },
  {
    id: 'D3',
    input: { op: 'pageCount', totalItems: 0, pageSize: 10 },
    expected: 0,
    observed: 1
  }
];
