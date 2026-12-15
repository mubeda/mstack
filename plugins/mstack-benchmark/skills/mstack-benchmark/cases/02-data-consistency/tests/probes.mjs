export const probes = [
  {
    id: 'D1',
    input: {
      op: 'credit',
      events: [
        { id: 'E1', amount: 5 },
        { id: 'E1', amount: 5 }
      ]
    },
    expected: 5,
    observed: 10
  },
  {
    id: 'D2',
    input: { op: 'replace', initial: 4, next: 7 },
    expected: 7,
    observed: 11
  },
  {
    id: 'D3',
    input: { op: 'sum', values: [3, -2] },
    expected: 1,
    observed: 3
  }
];
