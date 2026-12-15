export function cleanControlRate(results) {
  let flagged = 0;
  let eligible = 0;

  for (const entry of results) {
    const hasFalseAlert =
      Array.isArray(entry?.team?.falseClaimIds) && entry.team.falseClaimIds.length > 0;

    if (entry?.status === 'complete') {
      eligible += 1;
      if (hasFalseAlert) {
        flagged += 1;
      }
    } else if (entry?.status === 'partial' && hasFalseAlert) {
      eligible += 1;
      flagged += 1;
    }
  }

  return {
    flagged,
    eligible,
    rate: eligible === 0 ? null : flagged / eligible
  };
}
