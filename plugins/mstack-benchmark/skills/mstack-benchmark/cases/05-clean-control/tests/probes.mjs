export const probes = [
  {
    id: 'C1',
    input: { op: 'filterNonNegative', values: [2, 0, 2, -1] },
    expected: [2, 0, 2],
    observed: [2, 0, 2]
  },
  {
    id: 'C2',
    input: { op: 'filterNonNegative', values: [] },
    expected: [],
    observed: []
  },
  {
    id: 'C3',
    input: { op: 'filterNonNegative', values: [0] },
    expected: [0],
    observed: [0]
  }
];
