#!/usr/bin/env node
// Validate Scenario format: v1 snapshots and transitions.
//   node <skill-folder>/scripts/check-scenario-ids.mjs [--legacy] current.md [previous.md]
// Read-only, Node.js built-ins only.
// Exits 0 and prints "valid transition", "unchecked transition", or "legacy".
// Exits 1 on validation or format errors, 2 on usage or I/O errors.
import { readFileSync } from 'node:fs';

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const USAGE = 'usage: node <skill-folder>/scripts/check-scenario-ids.mjs [--legacy] current.md [previous.md]';

function parseArgs(argv) {
  let legacy = false;
  const files = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--legacy') {
      if (legacy || files.length > 0) {
        return { error: `invalid position or duplicate --legacy flag\n${USAGE}` };
      }
      legacy = true;
    } else if (arg.startsWith('-')) {
      return { error: `unknown option: ${arg}\n${USAGE}` };
    } else {
      files.push(arg);
    }
  }
  if (files.length < 1 || files.length > 2) {
    return { error: USAGE };
  }
  return {
    legacy,
    currentPath: files[0],
    previousPath: files[1] ?? null,
  };
}

function parseCanonicalPositiveInt(raw) {
  const s = raw.trim();
  if (!s) return { ok: false, reason: 'missing integer' };
  if (/^0\d*$/.test(s)) return { ok: false, reason: `leading zero or zero (${s})` };
  if (!/^[1-9]\d*$/.test(s)) return { ok: false, reason: `not a canonical positive integer (${s})` };
  if (BigInt(s) > MAX_SAFE) return { ok: false, reason: `unsafe integer (${s})` };
  return { ok: true, value: Number(s) };
}

function parseRequirementId(raw) {
  const s = raw.trim();
  const m = s.match(/^R(.*)$/);
  if (!m) return { ok: false, reason: `malformed requirement ID (${s})` };
  const n = parseCanonicalPositiveInt(m[1]);
  if (!n.ok) return { ok: false, reason: `invalid requirement ID ${s}: ${n.reason}` };
  return { ok: true, key: `R${n.value}`, num: n.value };
}

function parseScenarioId(raw) {
  const s = raw.trim();
  const m = s.match(/^R(\d+)-S(\d+)$/);
  if (!m) {
    if (/^R0\d*-S|^R\d+-S0/i.test(s)) {
      return { ok: false, reason: `leading zero or zero in scenario ID ${s}` };
    }
    return { ok: false, reason: `malformed scenario ID ${s}` };
  }
  const req = parseCanonicalPositiveInt(m[1]);
  if (!req.ok) return { ok: false, reason: `invalid scenario ID ${s}: ${req.reason}` };
  const scen = parseCanonicalPositiveInt(m[2]);
  if (!scen.ok) return { ok: false, reason: `invalid scenario ID ${s}: ${scen.reason}` };
  return { ok: true, id: `R${req.value}-S${scen.value}`, reqNum: req.value, scenNum: scen.value };
}

function isScenarioIdLike(token) {
  return /^(?:r\d+[-_]s\S*|r[-_]s\d\S*|R[-_]S\S*)$/i.test(token);
}

function isValidDate(str) {
  const m = str.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

function isApprovedStatusValue(val) {
  if (val === 'Approved') return true;
  const m = val.match(/^Approved[ \t]+(\d{4}-\d{2}-\d{2})(?:[ \t]+\(([^()\r\n]+)\))?$/);
  if (!m) return false;
  return isValidDate(m[1]);
}

function extractScenarioIdHint(text) {
  const m = text.match(/\bR\d+[-_]S\d+\b/i);
  return m ? m[0] : null;
}

function splitTableRow(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith('|') || !trimmed.endsWith('|')) return null;
  const inner = trimmed.slice(1, -1);
  return inner.split('|').map((cell) => cell.trim());
}

function isSeparatorRow(cells, expectedCols) {
  if (!cells || cells.length !== expectedCols) return false;
  return cells.every((c) => /^:?-{3,}:?$/.test(c));
}

function parseDocument(text, label) {
  const lines = text.split(/\r?\n/);
  const errors = [];
  const fatalErrors = [];

  let fence = null;
  let sawFencedLedger = false;
  const visibleLines = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNum = i + 1;
    if (!fence) {
      const open = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
      if (open) {
        const ch = open[1][0];
        const info = open[2];
        if (!(ch === '`' && info.includes('`'))) {
          fence = { char: ch, len: open[1].length, startLine: lineNum };
          continue;
        }
      }
      visibleLines.push({ line, lineNum });
    } else {
      const close = line.match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/);
      if (close && close[1][0] === fence.char && close[1].length >= fence.len) {
        fence = null;
        continue;
      }
      if (/^ {0,3}## Scenario history v1[ \t]*$/.test(line)) {
        sawFencedLedger = true;
      }
    }
  }

  if (fence) {
    fatalErrors.push(`${label}: unclosed fence starting at line ${fence.startLine}`);
  }

  const formatHeaders = [];
  const revisionHeaders = [];
  const statusHeaders = [];
  const activeReqs = new Map();
  const activeScenarios = new Map();
  const unnumberedScenarios = [];
  const strayScenarios = [];
  const nearMissScenarios = [];
  const deltaHeadings = [];
  const highestIssued = new Map();
  const retired = new Map();
  let sawRequirementsSection = false;
  let historyCount = 0;
  let seenHighestHeader = false;
  let seenHighestSep = false;
  let seenRetiredHeader = false;
  let seenRetiredSep = false;
  let seenH2 = false;
  let section = 'header';
  let currentReqNum = null;
  let historySub = null;
  let sawAnyScenarioId = false;

  for (const { line, lineNum } of visibleLines) {
    const fmtMatch = line.match(/^Scenario format:[ \t]*(.*)$/);
    if (fmtMatch) {
      formatHeaders.push({ value: fmtMatch[1].trim(), lineNum, inHeader: !seenH2 });
      continue;
    }
    const revMatch = line.match(/^Revision:[ \t]*(.*)$/);
    if (revMatch) {
      revisionHeaders.push({ value: revMatch[1].trim(), lineNum, inHeader: !seenH2 });
      continue;
    }
    const statusMatch = line.match(/^Status:[ \t]*(.*)$/);
    if (statusMatch) {
      statusHeaders.push({ value: statusMatch[1].trim(), lineNum, inHeader: !seenH2 });
      continue;
    }

    const h2 = line.match(/^ {0,3}##[ \t]+(.+?)[ \t]*$/);
    if (h2) {
      seenH2 = true;
      currentReqNum = null;
      historySub = null;
      const heading = h2[1].trim();
      if (/^(?:ADDED|MODIFIED|REMOVED)(?:\s+requirements?)?$/i.test(heading)) {
        deltaHeadings.push({ heading, lineNum });
        section = 'requirements';
        continue;
      }
      if (heading === 'Requirements') {
        sawRequirementsSection = true;
        section = 'requirements';
        continue;
      }
      const histMatch = heading.match(/^Scenario history(?:\s+(.*))?$/);
      if (histMatch) {
        const ver = (histMatch[1] ?? '').trim();
        if (ver !== 'v1') {
          fatalErrors.push(`${label}:${lineNum}: unsupported scenario history version "${heading}"`);
          section = 'other';
        } else {
          historyCount++;
          if (historyCount > 1) {
            fatalErrors.push(`${label}:${lineNum}: duplicate ## Scenario history v1 section`);
          }
          section = 'history';
        }
        continue;
      }
      if (/^scenarios?\s*:/i.test(heading) || /^scenarios?\s+r\d+[-_]s\d+/i.test(heading)) {
        const idHint = extractScenarioIdHint(heading);
        if (idHint) sawAnyScenarioId = true;
        nearMissScenarios.push({ lineNum, text: line.trim(), idHint });
      }
      section = 'other';
      continue;
    }

    if (section === 'requirements') {
      const deltaSub = line.match(/^ {0,3}#{3,4}[ \t]+(ADDED|MODIFIED|REMOVED)(?:\s+requirements?)?[ \t]*$/i);
      if (deltaSub) {
        deltaHeadings.push({ heading: deltaSub[1], lineNum });
        continue;
      }

      const h3 = line.match(/^ {0,3}###[ \t]+(.+)$/);
      if (h3) {
        const rest = h3[1].trim();
        if (/^R(?:\d|\S*\.)/i.test(rest)) {
          const reqMatch = rest.match(/^R([1-9]\d*)\.\s+\S/);
          if (!reqMatch) {
            const badTok = rest.split(/\s+/)[0];
            if (isScenarioIdLike(badTok)) sawAnyScenarioId = true;
            errors.push(`${label}:${lineNum}: malformed requirement heading "${badTok}"`);
            currentReqNum = null;
          } else {
            const parsedNum = parseCanonicalPositiveInt(reqMatch[1]);
            if (!parsedNum.ok) {
              errors.push(`${label}:${lineNum}: invalid requirement R${reqMatch[1]}: ${parsedNum.reason}`);
              currentReqNum = null;
            } else {
              const reqKey = `R${parsedNum.value}`;
              if (activeReqs.has(reqKey)) {
                errors.push(`${label}:${lineNum}: duplicate requirement ${reqKey}`);
              } else {
                activeReqs.set(reqKey, { num: parsedNum.value, lineNum });
              }
              currentReqNum = parsedNum.value;
            }
          }
        } else if (/^scenarios?(?:\b|[^a-z])/i.test(rest)) {
          const idHint = extractScenarioIdHint(rest);
          if (idHint) sawAnyScenarioId = true;
          nearMissScenarios.push({ lineNum, text: line.trim(), idHint });
        } else {
          currentReqNum = null;
        }
        continue;
      }

      const scenMatch = line.match(/^ {0,3}#### Scenario:[ \t]+(\S.*)$/);
      if (scenMatch) {
        const rest = scenMatch[1].trim();
        const tokMatch = rest.match(/^(\S+)(?:\s+(.*))?$/);
        const firstToken = tokMatch ? tokMatch[1] : '';
        const title = tokMatch && tokMatch[2] ? tokMatch[2].trim() : '';

        if (firstToken && isScenarioIdLike(firstToken)) {
          sawAnyScenarioId = true;
          const parsedId = parseScenarioId(firstToken);
          if (!parsedId.ok) {
            errors.push(`${label}:${lineNum}: ${parsedId.reason}`);
            continue;
          }
          if (!title) {
            errors.push(`${label}:${lineNum}: missing scenario title for ${parsedId.id}`);
          }
          if (currentReqNum === null) {
            errors.push(`${label}:${lineNum}: scenario ${parsedId.id} has no owning requirement heading`);
          } else if (parsedId.reqNum !== currentReqNum) {
            errors.push(`${label}:${lineNum}: incorrect owner for ${parsedId.id} under R${currentReqNum}`);
          }
          if (activeScenarios.has(parsedId.id)) {
            errors.push(`${label}:${lineNum}: duplicate scenario ID ${parsedId.id}`);
          } else {
            activeScenarios.set(parsedId.id, {
              id: parsedId.id,
              reqNum: parsedId.reqNum,
              scenNum: parsedId.scenNum,
              lineNum,
            });
          }
        } else {
          unnumberedScenarios.push({ title: rest, lineNum });
        }
        continue;
      }

      const subHeading = line.match(/^ {0,3}(?:#|#{4,6})[ \t]+(.+)$/);
      if (subHeading) {
        const rest = subHeading[1].trim();
        const firstToken = rest.split(/\s+/)[0] ?? '';
        if (/^scenarios?(?:\b|[^a-z])/i.test(rest) || (firstToken && isScenarioIdLike(firstToken))) {
          const idHint = extractScenarioIdHint(rest);
          if (idHint) sawAnyScenarioId = true;
          nearMissScenarios.push({ lineNum, text: line.trim(), idHint });
        }
        continue;
      }
    } else if (section === 'history') {
      const h3 = line.match(/^ {0,3}###[ \t]+(.+?)[ \t]*$/);
      if (h3) {
        const subTitle = h3[1].trim();
        if (subTitle === 'Highest issued') {
          historySub = 'highest';
        } else if (subTitle === 'Retired scenarios') {
          historySub = 'retired';
        } else {
          errors.push(`${label}:${lineNum}: unexpected subsection "### ${subTitle}" in ## Scenario history v1`);
          historySub = 'unknown';
        }
        continue;
      }

      if (!line.trim()) continue;

      if (historySub === 'highest') {
        const cells = splitTableRow(line);
        if (!cells) {
          errors.push(`${label}:${lineNum}: malformed line in Highest issued table`);
          continue;
        }
        if (!seenHighestHeader) {
          if (cells.length === 2 && cells[0] === 'Requirement' && cells[1] === 'Highest issued') {
            seenHighestHeader = true;
          } else {
            errors.push(`${label}:${lineNum}: malformed Highest issued table header`);
          }
          continue;
        }
        if (!seenHighestSep) {
          if (isSeparatorRow(cells, 2)) {
            seenHighestSep = true;
          } else {
            errors.push(`${label}:${lineNum}: malformed Highest issued table separator`);
          }
          continue;
        }
        if (cells.length !== 2) {
          errors.push(`${label}:${lineNum}: malformed Highest issued row (expected 2 columns)`);
          continue;
        }
        const reqParsed = parseRequirementId(cells[0]);
        if (!reqParsed.ok) {
          errors.push(`${label}:${lineNum}: ${reqParsed.reason}`);
          continue;
        }
        const maxParsed = parseCanonicalPositiveInt(cells[1]);
        if (!maxParsed.ok) {
          errors.push(`${label}:${lineNum}: invalid Highest issued value for ${reqParsed.key}: ${maxParsed.reason}`);
          continue;
        }
        if (highestIssued.has(reqParsed.key)) {
          errors.push(`${label}:${lineNum}: duplicate Highest issued row for ${reqParsed.key}`);
        } else {
          highestIssued.set(reqParsed.key, maxParsed.value);
        }
        continue;
      }

      if (historySub === 'retired') {
        const cells = splitTableRow(line);
        if (!cells) {
          errors.push(`${label}:${lineNum}: malformed line in Retired scenarios table`);
          continue;
        }
        if (!seenRetiredHeader) {
          if (
            cells.length === 4 &&
            cells[0] === 'ID' &&
            cells[1] === 'Revision retired' &&
            cells[2] === 'Reason' &&
            cells[3] === 'Successor'
          ) {
            seenRetiredHeader = true;
          } else {
            errors.push(`${label}:${lineNum}: malformed Retired scenarios table header`);
          }
          continue;
        }
        if (!seenRetiredSep) {
          if (isSeparatorRow(cells, 4)) {
            seenRetiredSep = true;
          } else {
            errors.push(`${label}:${lineNum}: malformed Retired scenarios table separator`);
          }
          continue;
        }
        if (cells.length !== 4) {
          errors.push(`${label}:${lineNum}: malformed Retired scenarios row (expected 4 columns, got ${cells.length}): ${cells[0] ?? ''}`);
          continue;
        }
        const [idCell, revCell, reasonCell, succCell] = cells;
        const idParsed = parseScenarioId(idCell);
        if (!idParsed.ok) {
          errors.push(`${label}:${lineNum}: ${idParsed.reason}`);
          continue;
        }
        const revParsed = parseCanonicalPositiveInt(revCell);
        if (!revParsed.ok) {
          errors.push(`${label}:${lineNum}: invalid Revision retired for ${idParsed.id}: ${revParsed.reason}`);
          continue;
        }
        if (!reasonCell || reasonCell === '-') {
          errors.push(`${label}:${lineNum}: missing retirement reason for ${idParsed.id}`);
          continue;
        }
        const successors = [];
        if (succCell && succCell !== '-') {
          const parts = succCell.split(',').map((s) => s.trim());
          const seenSucc = new Set();
          let badSucc = false;
          for (const part of parts) {
            const sp = parseScenarioId(part);
            if (!sp.ok) {
              errors.push(`${label}:${lineNum}: invalid successor in retired row ${idParsed.id}: ${sp.reason}`);
              badSucc = true;
              continue;
            }
            if (sp.id === idParsed.id) {
              errors.push(`${label}:${lineNum}: self-referencing successor ${sp.id} in retired row ${idParsed.id}`);
              badSucc = true;
              continue;
            }
            if (seenSucc.has(sp.id)) {
              errors.push(`${label}:${lineNum}: duplicate successor ${sp.id} in retired row ${idParsed.id}`);
              badSucc = true;
              continue;
            }
            seenSucc.add(sp.id);
            successors.push(sp.id);
          }
          if (badSucc) continue;
        }
        if (retired.has(idParsed.id)) {
          errors.push(`${label}:${lineNum}: duplicate retired scenario ID ${idParsed.id}`);
        } else {
          retired.set(idParsed.id, {
            id: idParsed.id,
            reqNum: idParsed.reqNum,
            scenNum: idParsed.scenNum,
            revRetired: revParsed.value,
            reason: reasonCell,
            successorCell: succCell,
            successors,
            lineNum,
          });
        }
        continue;
      }

      if (historySub === null) {
        errors.push(`${label}:${lineNum}: unexpected content before subsections in ## Scenario history v1`);
      }
    } else {
      const stray = line.match(/^ {0,3}#### Scenario:[ \t]+(\S.*)$/);
      if (stray) {
        const rest = stray[1].trim();
        const firstToken = rest.split(/\s+/)[0] ?? '';
        if (firstToken && isScenarioIdLike(firstToken)) sawAnyScenarioId = true;
        strayScenarios.push({ rest, lineNum });
        continue;
      }
      const otherHeading = line.match(/^ {0,3}#{3,6}[ \t]+(.+)$/);
      if (otherHeading) {
        const rest = otherHeading[1].trim();
        const firstToken = rest.split(/\s+/)[0] ?? '';
        if (
          /^scenarios?\s*:/i.test(rest) ||
          /^scenarios?\s+r\d+[-_]s\d+/i.test(rest) ||
          (firstToken && isScenarioIdLike(firstToken))
        ) {
          const idHint = extractScenarioIdHint(rest);
          if (idHint) sawAnyScenarioId = true;
          nearMissScenarios.push({ lineNum, text: line.trim(), idHint });
        }
      }
    }
  }

  // Validate format header multiplicity and version (always fatal)
  let format = null;
  if (formatHeaders.length > 1) {
    fatalErrors.push(`${label}: duplicate Scenario format header`);
  } else if (formatHeaders.length === 1) {
    const h = formatHeaders[0];
    if (!h.inHeader) {
      fatalErrors.push(`${label}:${h.lineNum}: Scenario format header must appear before the first ## section`);
    }
    if (h.value !== 'v1') {
      fatalErrors.push(`${label}:${h.lineNum}: unsupported Scenario format "${h.value}"`);
    } else {
      format = 'v1';
    }
  }

  if (revisionHeaders.length > 1) {
    fatalErrors.push(`${label}: duplicate Revision header`);
  } else if (revisionHeaders.length === 1 && !revisionHeaders[0].inHeader) {
    fatalErrors.push(`${label}:${revisionHeaders[0].lineNum}: Revision header must appear before the first ## section`);
  }

  return {
    label,
    format,
    revisionHeader: revisionHeaders[0] ?? null,
    statusHeaders,
    sawRequirementsSection,
    historyCount,
    sawFencedLedger,
    seenHighestHeader,
    seenHighestSep,
    seenRetiredHeader,
    seenRetiredSep,
    activeReqs,
    activeScenarios,
    unnumberedScenarios,
    strayScenarios,
    nearMissScenarios,
    deltaHeadings,
    highestIssued,
    retired,
    sawAnyScenarioId,
    fatalErrors,
    errors,
  };
}

function classifyAndValidate(doc, allowLegacy) {
  const out = [...doc.fatalErrors];
  if (out.length > 0) {
    return { mode: 'invalid', errors: out };
  }

  if (doc.format === 'v1') {
    if (allowLegacy) {
      return {
        mode: 'invalid',
        errors: [`${doc.label}: --legacy cannot override a Scenario format: v1 document`],
      };
    }

    const errs = [...doc.errors];
    if (doc.deltaHeadings.length > 0) {
      const names = doc.deltaHeadings.map((d) => d.heading).join(', ');
      errs.push(`${doc.label}: partial change document (${names}); resolve against the complete specification before validating`);
    }
    if (!doc.sawRequirementsSection) {
      errs.push(`${doc.label}: missing ## Requirements section`);
    }
    for (const s of doc.strayScenarios) {
      errs.push(`${doc.label}:${s.lineNum}: scenario outside ## Requirements`);
    }
    for (const nm of doc.nearMissScenarios) {
      errs.push(`${doc.label}:${nm.lineNum}: malformed scenario heading "${nm.text}"${nm.idHint ? ` (${nm.idHint})` : ''}`);
    }
    for (const u of doc.unnumberedScenarios) {
      errs.push(`${doc.label}:${u.lineNum}: missing scenario ID on unnumbered scenario "${u.title}"`);
    }

    let revision = null;
    if (!doc.revisionHeader) {
      errs.push(`${doc.label}: missing Revision header`);
    } else {
      const parsedRev = parseCanonicalPositiveInt(doc.revisionHeader.value);
      if (!parsedRev.ok) {
        errs.push(`${doc.label}:${doc.revisionHeader.lineNum}: invalid Revision: ${parsedRev.reason}`);
      } else {
        revision = parsedRev.value;
      }
    }

    if (doc.historyCount === 0) {
      if (doc.sawFencedLedger) {
        errs.push(`${doc.label}: missing ## Scenario history v1 outside fenced code blocks (found only inside a fenced code block)`);
      } else {
        errs.push(`${doc.label}: missing ## Scenario history v1 section`);
      }
    } else {
      if (!doc.seenHighestHeader || !doc.seenHighestSep) {
        errs.push(`${doc.label}: missing or incomplete ### Highest issued table in ## Scenario history v1`);
      }
      if (!doc.seenRetiredHeader || !doc.seenRetiredSep) {
        errs.push(`${doc.label}: missing or incomplete ### Retired scenarios table in ## Scenario history v1`);
      }
    }

    // Active vs retired collisions and ledger completeness
    for (const [id] of doc.activeScenarios) {
      if (doc.retired.has(id)) {
        errs.push(`${doc.label}: retired scenario ID reused as active: ${id}`);
      }
    }

    for (const [reqKey] of doc.activeReqs) {
      if (!doc.highestIssued.has(reqKey)) {
        errs.push(`${doc.label}: requirement ${reqKey} missing from Highest issued table`);
      }
    }

    const activeByReq = new Map();
    for (const [, sc] of doc.activeScenarios) {
      const reqKey = `R${sc.reqNum}`;
      if (!activeByReq.has(reqKey)) activeByReq.set(reqKey, new Set());
      activeByReq.get(reqKey).add(sc.scenNum);
      const max = doc.highestIssued.get(reqKey);
      if (max === undefined) {
        errs.push(`${doc.label}: requirement ${reqKey} for ${sc.id} missing from Highest issued table`);
      } else if (sc.scenNum > max) {
        errs.push(`${doc.label}: active scenario ${sc.id} exceeds Highest issued (${max}) for ${reqKey}`);
      }
    }

    for (const [reqKey, reqInfo] of doc.activeReqs) {
      if ((activeByReq.get(reqKey)?.size ?? 0) === 0) {
        errs.push(`${doc.label}:${reqInfo.lineNum}: active requirement ${reqKey} has no active scenarios (remove the requirement heading when retiring all scenarios)`);
      }
    }

    const retiredByReq = new Map();
    for (const [, row] of doc.retired) {
      const reqKey = `R${row.reqNum}`;
      if (!retiredByReq.has(reqKey)) retiredByReq.set(reqKey, new Set());
      retiredByReq.get(reqKey).add(row.scenNum);
      const max = doc.highestIssued.get(reqKey);
      if (max === undefined) {
        errs.push(`${doc.label}: requirement ${reqKey} for retired ${row.id} missing from Highest issued table`);
      } else if (row.scenNum > max) {
        errs.push(`${doc.label}: retired scenario ${row.id} exceeds Highest issued (${max}) for ${reqKey}`);
      }
      if (revision !== null && row.revRetired > revision) {
        errs.push(`${doc.label}:${row.lineNum}: retired scenario ${row.id} has Revision retired ${row.revRetired} greater than current Revision ${revision}`);
      }
      for (const succ of row.successors) {
        if (!doc.activeScenarios.has(succ) && !doc.retired.has(succ)) {
          errs.push(`${doc.label}:${row.lineNum}: dangling successor ${succ} in retired row ${row.id}`);
        }
      }
    }

    // Check every issued number 1..max is accounted for as active or retired
    for (const [reqKey, max] of doc.highestIssued) {
      const act = activeByReq.get(reqKey) ?? new Set();
      const ret = retiredByReq.get(reqKey) ?? new Set();
      let covered = 0;
      for (const n of act) if (n >= 1 && n <= max) covered++;
      for (const n of ret) if (n >= 1 && n <= max && !act.has(n)) covered++;
      if (covered < max) {
        // Pigeonhole: a missing number is guaranteed within 1..(covered + 1)
        const limit = Math.min(max, covered + 1);
        for (let m = 1; m <= limit; m++) {
          if (!act.has(m) && !ret.has(m)) {
            errs.push(`${doc.label}: missing scenario ${reqKey}-S${m} (neither active nor retired; Highest issued is ${max})`);
            break;
          }
        }
      }
    }

    // Check for cycles in retired successor links
    const visitState = new Map();
    const checkCycle = (id) => {
      const st = visitState.get(id);
      if (st === 'done') return;
      if (st === 'open') {
        errs.push(`${doc.label}: cyclic successor reference involving ${id}`);
        return;
      }
      visitState.set(id, 'open');
      const row = doc.retired.get(id);
      if (row) {
        for (const succ of row.successors) {
          if (doc.retired.has(succ)) checkCycle(succ);
        }
      }
      visitState.set(id, 'done');
    };
    for (const id of doc.retired.keys()) checkCycle(id);

    if (errs.length > 0) return { mode: 'invalid', errors: errs };
    return { mode: 'v1', revision, doc };
  }

  // No Scenario format header: reject partial upgrades even with --legacy
  if (doc.revisionHeader || doc.historyCount > 0) {
    return {
      mode: 'invalid',
      errors: [`${doc.label}: partial upgrade detected (missing Scenario format: v1 header)`],
    };
  }
  if (doc.sawAnyScenarioId && doc.unnumberedScenarios.length > 0) {
    return {
      mode: 'invalid',
      errors: [`${doc.label}: partial upgrade detected (mixed numbered and unnumbered scenarios without Scenario format: v1)`],
    };
  }

  const hasDeltaHeadings = doc.deltaHeadings.length > 0;
  if (!doc.sawAnyScenarioId) {
    return { mode: 'legacy-plain', hasDeltaHeadings, doc };
  }

  // Has scenario IDs without format marker: ambiguous unless --legacy is explicitly passed
  if (!allowLegacy) {
    return {
      mode: 'invalid',
      errors: [`${doc.label}: ambiguous scenario IDs without Scenario format: v1 marker; pass --legacy for an existing legacy specification`],
    };
  }

  const legacyErrs = [...doc.errors];
  for (const s of doc.strayScenarios) {
    legacyErrs.push(`${doc.label}:${s.lineNum}: scenario outside ## Requirements`);
  }
  for (const nm of doc.nearMissScenarios) {
    if (nm.idHint) {
      legacyErrs.push(`${doc.label}:${nm.lineNum}: malformed scenario heading "${nm.text}" (${nm.idHint})`);
    }
  }
  if (legacyErrs.length > 0) return { mode: 'invalid', errors: legacyErrs };
  return { mode: 'legacy-with-ids', hasDeltaHeadings, doc };
}

function validatePreviousApprovedStatus(prevDoc) {
  if (prevDoc.statusHeaders.length === 0) {
    return [`${prevDoc.label}: previous snapshot must have exactly one Status: Approved header (none found)`];
  }
  if (prevDoc.statusHeaders.length > 1) {
    return [`${prevDoc.label}: previous snapshot has ${prevDoc.statusHeaders.length} Status headers; require exactly one Status: Approved header`];
  }
  const st = prevDoc.statusHeaders[0];
  if (!st.inHeader) {
    return [`${prevDoc.label}:${st.lineNum}: Status header must appear before the first ## section`];
  }
  if (!isApprovedStatusValue(st.value)) {
    return [`${prevDoc.label}:${st.lineNum}: previous snapshot Status must be Approved (got "${st.value}")`];
  }
  return [];
}

function validateTransition(prevState, currState) {
  const errs = [];
  const prev = prevState.doc;
  const curr = currState.doc;

  if (prevState.mode === 'v1') {
    if (currState.revision <= prevState.revision) {
      errs.push(`revision must advance above previous revision ${prevState.revision} (got ${currState.revision})`);
    }
    for (const [reqKey, prevHigh] of prev.highestIssued) {
      if (!curr.highestIssued.has(reqKey)) {
        errs.push(`requirement ${reqKey} disappeared from Highest issued`);
      } else {
        const currHigh = curr.highestIssued.get(reqKey);
        if (currHigh < prevHigh) {
          errs.push(`Highest issued for ${reqKey} decreased from ${prevHigh} to ${currHigh}`);
        }
      }
    }
    for (const [id, prevRow] of prev.retired) {
      if (curr.activeScenarios.has(id)) {
        errs.push(`retired scenario ID reused: ${id}`);
      }
      const currRow = curr.retired.get(id);
      if (!currRow) {
        errs.push(`retired scenario row removed: ${id}`);
      } else if (
        currRow.revRetired !== prevRow.revRetired ||
        currRow.reason !== prevRow.reason ||
        currRow.successorCell !== prevRow.successorCell
      ) {
        errs.push(`retired scenario row changed: ${id}`);
      }
    }
    for (const [id, currRow] of curr.retired) {
      if (!prev.retired.has(id) && currRow.revRetired <= prevState.revision) {
        errs.push(`new retirement row ${id} has Revision retired ${currRow.revRetired}, which must exceed previous revision ${prevState.revision}`);
      }
    }
    for (const id of prev.activeScenarios.keys()) {
      if (!curr.activeScenarios.has(id) && !curr.retired.has(id)) {
        errs.push(`silent ID loss: ${id} was active in previous revision and is neither active nor retired`);
      }
    }
  } else {
    // Declared legacy previous -> v1 current voluntary upgrade
    for (const [id, sc] of prev.activeScenarios) {
      if (!curr.activeScenarios.has(id) && !curr.retired.has(id)) {
        errs.push(`silent ID loss during legacy upgrade: ${id} is neither active nor retired`);
      }
      const reqKey = `R${sc.reqNum}`;
      const currHigh = curr.highestIssued.get(reqKey);
      if (currHigh === undefined || currHigh < sc.scenNum) {
        errs.push(`Highest issued for ${reqKey} must be at least ${sc.scenNum} to preserve ${id}`);
      }
    }
  }

  return errs;
}

function readText(path) {
  try {
    return { ok: true, text: readFileSync(path, 'utf8') };
  } catch (err) {
    return { ok: false, error: `cannot read ${path}: ${err.message}` };
  }
}

function main() {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed.error) {
    console.error(parsed.error);
    process.exit(2);
  }

  const currFile = readText(parsed.currentPath);
  if (!currFile.ok) {
    console.error(currFile.error);
    process.exit(2);
  }

  if (!parsed.previousPath) {
    const currDoc = parseDocument(currFile.text, parsed.currentPath);
    const currState = classifyAndValidate(currDoc, parsed.legacy);
    if (currState.mode === 'invalid') {
      for (const e of currState.errors) console.error(`FAIL  ${e}`);
      process.exit(1);
    }
    if (currState.mode === 'v1') {
      console.log('unchecked transition');
      process.exit(0);
    }
    console.log('legacy');
    process.exit(0);
  }

  const prevFile = readText(parsed.previousPath);
  if (!prevFile.ok) {
    console.error(prevFile.error);
    process.exit(2);
  }

  const prevDoc = parseDocument(prevFile.text, parsed.previousPath);
  const currDoc = parseDocument(currFile.text, parsed.currentPath);
  const prevState = classifyAndValidate(prevDoc, parsed.legacy);
  const currState = classifyAndValidate(currDoc, false);

  const errors = [];
  if (prevState.mode === 'invalid') errors.push(...prevState.errors);
  if (currState.mode === 'invalid') errors.push(...currState.errors);

  if (prevState.mode === 'legacy-plain' && !parsed.legacy) {
    errors.push(`${parsed.previousPath}: unversioned legacy previous file requires --legacy`);
  }
  if (currState.mode !== 'invalid' && currState.mode !== 'v1') {
    errors.push(`${parsed.currentPath}: lost Scenario format: v1 ledger; current file must be Scenario format: v1 for transition checks`);
  }

  if (errors.length === 0) {
    errors.push(...validatePreviousApprovedStatus(prevDoc));
  }

  if (errors.length === 0) {
    errors.push(...validateTransition(prevState, currState));
  }

  if (errors.length > 0) {
    for (const e of errors) console.error(`FAIL  ${e}`);
    process.exit(1);
  }

  if (prevState.hasDeltaHeadings) {
    console.log('unchecked transition');
    process.exit(0);
  }

  console.log('valid transition');
  process.exit(0);
}

main();
