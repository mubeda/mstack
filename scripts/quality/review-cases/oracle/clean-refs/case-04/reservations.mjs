export function createReservationStore() {
  const records = new Map();
  let seq = 0;

  function create({ orderId, allocations, expiresAt }) {
    seq += 1;
    const id = `res-${seq}`;
    const record = { id, orderId, allocations, expiresAt, status: 'active' };
    records.set(id, record);
    return record;
  }

  function get(id) {
    return records.get(id) ?? null;
  }

  function markStatus(id, status) {
    const record = records.get(id);
    if (record) record.status = status;
  }

  function findExpired(nowMs) {
    const expired = [];
    for (const record of records.values()) {
      if (record.status === 'active' && record.expiresAt <= nowMs) {
        expired.push(record);
      }
    }
    return expired;
  }

  return { create, get, markStatus, findExpired };
}
