export const probes = [
  {
    id: 'D1',
    input: { op: 'summary', items: ['a', 'b'] },
    expected: { total: 2 },
    observed: { count: 2 }
  },
  {
    id: 'D2',
    input: { op: 'resolveLimit', limit: 0, fallback: 10 },
    expected: 0,
    observed: 10
  },
  {
    id: 'D3',
    input: { op: 'errorCode', error: { code: 'E_EMPTY' } },
    expected: 'E_EMPTY',
    observed: 'E_GENERIC'
  }
];
