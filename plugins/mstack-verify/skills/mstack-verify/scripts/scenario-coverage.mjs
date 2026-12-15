#!/usr/bin/env node
// Validate Scenario coverage: v1 plan folders and detect legacy plans read-only.
//   node <skill-folder>/scripts/scenario-coverage.mjs [--planning] <plan-folder>
// Read-only, Node.js built-ins only.
// Prints JSON {mode, inventory, assignments, dropped, blocked, exclusions, missing, errors} to stdout.
// Exits 0 for valid v1 or legacy, 1 on gaps or invalid documents, 2 on usage or I/O errors.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const USAGE = 'usage: node <skill-folder>/scripts/scenario-coverage.mjs [--planning] <plan-folder>';

const cmpAscii = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// --- 3A snapshot parsing and validation functions (parity with mstack-write-specs/scripts/check-scenario-ids.mjs) ---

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

    for (const [reqKey, max] of doc.highestIssued) {
      const act = activeByReq.get(reqKey) ?? new Set();
      const ret = retiredByReq.get(reqKey) ?? new Set();
      let covered = 0;
      for (const n of act) if (n >= 1 && n <= max) covered++;
      for (const n of ret) if (n >= 1 && n <= max && !act.has(n)) covered++;
      if (covered < max) {
        const limit = Math.min(max, covered + 1);
        for (let m = 1; m <= limit; m++) {
          if (!act.has(m) && !ret.has(m)) {
            errs.push(`${doc.label}: missing scenario ${reqKey}-S${m} (neither active nor retired; Highest issued is ${max})`);
            break;
          }
        }
      }
    }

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

// --- Plan-folder scenario coverage parsing and validation ---

function stripFences(text) {
  const lines = text.split(/\r?\n/);
  const visible = [];
  let fence = null;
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
      visible.push({ line, lineNum });
    } else {
      const close = line.match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/);
      if (close && close[1][0] === fence.char && close[1].length >= fence.len) {
        fence = null;
        continue;
      }
    }
  }
  return { visible, unclosedFenceLine: fence ? fence.startLine : null };
}

function parsePlanStatus(raw) {
  const s = raw.trim();
  if (s === 'Draft') return { ok: true, kind: 'Draft', key: 'Draft' };
  const m = s.match(/^Approved[ \t]+(\d{4}-\d{2}-\d{2})(?:[ \t]+\(([^()\r\n]+)\))?$/);
  if (!m || !isValidDate(m[1])) return { ok: false, raw: s };
  return { ok: true, kind: 'Approved', date: m[1], key: `Approved ${m[1]}` };
}

function parsePlanFile(text) {
  const { visible, unclosedFenceLine } = stripFences(text);
  const coverageHeaders = [];
  const statusHeaders = [];
  const draftPlanningHeaders = [];
  const exclusionHeadings = [];
  const exclusionLines = [];
  const decisionLines = [];
  const phaseFileEntries = [];

  let seenH2 = false;
  let section = 'header';
  let sawPhasesHeader = false;
  let dependencyColumn = -1;
  let sawPhasesSep = false;

  for (const { line, lineNum } of visible) {
    const h2 = line.match(/^##[ \t]+(.+?)[ \t]*$/);
    if (h2) {
      seenH2 = true;
      const heading = h2[1].trim();
      if (/^Scenario exclusions(?:\b.*)?$/i.test(heading)) {
        const exact = line.match(/^## Scenario exclusions[ \t]*$/) !== null;
        exclusionHeadings.push({ heading, exact, lineNum });
        section = 'exclusions';
      } else if (heading === 'Phases') {
        section = 'phases';
        sawPhasesHeader = false;
        sawPhasesSep = false;
      } else if (heading === 'Decisions') {
        section = 'decisions';
      } else {
        section = 'other';
      }
      continue;
    }

    if (!seenH2) {
      const cov = line.match(/^Scenario coverage:[ \t]*(.*)$/);
      if (cov) {
        coverageHeaders.push({ value: cov[1].trim(), lineNum });
        continue;
      }
      const st = line.match(/^Status:[ \t]*(.*)$/);
      if (st) {
        statusHeaders.push({ value: st[1].trim(), lineNum });
        continue;
      }
      const dp = line.match(/^Draft planning:[ \t]*(.*)$/);
      if (dp) {
        draftPlanningHeaders.push({ value: dp[1].trim(), lineNum });
        continue;
      }
      continue;
    }

    if (section === 'phases') {
      const cells = splitTableRow(line);
      if (!cells) continue;
      if (!sawPhasesHeader) {
        if (cells.length >= 2 && cells[0] === 'Phase' && cells[1] === 'File') {
          sawPhasesHeader = true;
          dependencyColumn = cells.indexOf('Depends on');
        }
        continue;
      }
      if (!sawPhasesSep) {
        if (isSeparatorRow(cells, cells.length)) {
          sawPhasesSep = true;
        }
        continue;
      }
      if (cells.length >= 2 && cells[1]) {
        const filePath = cells[1].replace(/^`|`$/g, '').trim();
        phaseFileEntries.push({ phaseCol: cells[0], dependsOn: cells[dependencyColumn], filePath, lineNum });
      }
    } else if (section === 'exclusions') {
      exclusionLines.push({ line, lineNum });
    } else if (section === 'decisions') {
      decisionLines.push({ line, lineNum });
    }
  }

  return {
    unclosedFenceLine,
    coverageHeaders,
    statusHeaders,
    draftPlanningHeaders,
    exclusionHeadings,
    exclusionLines,
    decisionLines,
    phaseFileEntries,
  };
}

function parseExecuteFile(text) {
  const { visible, unclosedFenceLine } = stripFences(text);
  const sentinelLines = [];
  for (const { line, lineNum } of visible) {
    const m = line.match(/^Scenario coverage required:[ \t]*(.*)$/);
    if (m) sentinelLines.push({ value: m[1].trim(), lineNum });
  }
  return { unclosedFenceLine, sentinelLines };
}

function parsePhaseFile(text, relPath) {
  const { visible, unclosedFenceLine } = stripFences(text);
  const tasks = [];
  const errors = [];
  let current = null;
  let inMetadata = false;
  let phaseDependsOn = null;
  let beforeTasks = true;

  const flush = () => {
    if (current) tasks.push(current);
    current = null;
    inMetadata = false;
  };

  for (const { line, lineNum } of visible) {
    if (/^## Tasks\s*$|^### Task /.test(line)) beforeTasks = false;
    if (beforeTasks && line.startsWith('- Depends on:')) {
      phaseDependsOn = line.slice('- Depends on:'.length).trim();
    }
    const taskHead = line.match(/^### Task (\d+)\.(\d+):[ \t]+(\S.*)$/);
    if (taskHead) {
      flush();
      const rawPhase = taskHead[1];
      const rawNum = taskHead[2];
      const pParsed = parseCanonicalPositiveInt(rawPhase);
      const nParsed = parseCanonicalPositiveInt(rawNum);
      const phaseNum = pParsed.ok ? pParsed.value : Number(rawPhase);
      const taskNum = nParsed.ok ? nParsed.value : Number(rawNum);
      if (!pParsed.ok || !nParsed.ok) {
        errors.push(`${relPath}:${lineNum}: malformed task ID "${rawPhase}.${rawNum}" (expected canonical positive integers without leading zeros)`);
      }
      current = {
        id: `${rawPhase}.${rawNum}`,
        phaseNum,
        taskNum,
        canonicalIdOk: pParsed.ok && nParsed.ok,
        title: taskHead[3].trim(),
        relPath,
        lineNum,
        scenarioFields: [],
        satisfies: null,
        dependsOn: null,
      };
      inMetadata = true;
      continue;
    }

    if (!current) continue;

    if (/^#{1,6}[ \t]+/.test(line)) {
      if (/^#{1,6}[ \t]+Steps[ \t]*$/i.test(line)) {
        inMetadata = false;
      } else {
        flush();
      }
      continue;
    }
    if (/^Steps[ \t]*$/i.test(line) || /^\d+\.\s*\[[ x]\]/.test(line.trim())) {
      inMetadata = false;
      continue;
    }

    if (!inMetadata) continue;

    const sc = line.match(/^- Scenarios:[ \t]*(.*)$/);
    if (sc) {
      current.scenarioFields.push({ value: sc[1].trim(), lineNum });
      continue;
    }
    const sat = line.match(/^- Satisfies:[ \t]*(.*)$/);
    if (sat && current.satisfies === null) {
      current.satisfies = sat[1].trim();
      continue;
    }
    const dep = line.match(/^- Depends on:[ \t]*(.*)$/);
    if (dep && current.dependsOn === null) {
      current.dependsOn = dep[1].trim();
      continue;
    }
  }
  flush();

  return { unclosedFenceLine, tasks, phaseDependsOn, errors };
}

function parseProgressFile(text) {
  const { visible, unclosedFenceLine } = stripFences(text);
  const specLines = [];
  const statusLines = [];
  const rows = [];
  const logDispositions = new Map();
  const logErrors = [];

  let section = 'header';
  for (const { line, lineNum } of visible) {
    const h2 = line.match(/^##[ \t]+(.+?)[ \t]*$/);
    if (h2) {
      const heading = h2[1].trim();
      section = heading === 'Log' ? 'log' : 'other';
      continue;
    }

    if (section === 'header') {
      const sp = line.match(/^Spec:[ \t]*(.*)$/);
      if (sp) {
        specLines.push({ value: sp[1].trim(), lineNum });
        continue;
      }
      const st = line.match(/^Plan status:[ \t]*(.*)$/);
      if (st) {
        statusLines.push({ value: st[1].trim(), lineNum });
        continue;
      }
      const cells = splitTableRow(line);
      if (cells && cells.length === 6 && /^\d+\.\d+$/.test(cells[0])) {
        rows.push({
          id: cells[0],
          title: cells[1],
          phase: cells[2],
          state: cells[3],
          owner: cells[4],
          note: cells[5],
          lineNum,
        });
      }
      continue;
    }

    if (section === 'log') {
      const disp = line.match(/^- (\d{4}-\d{2}-\d{2}) (\d{2}):(\d{2}) (\d+\.\d+) (dropped|removed|reinstated)\. User decision:[ \t]+(.+?)[ \t]*$/);
      if (disp) {
        const [, date, hh, mm, taskId, kind, decision] = disp;
        const hNum = Number(hh);
        const mNum = Number(mm);
        if (!isValidDate(date) || hNum > 23 || mNum > 59) {
          logErrors.push(`progress.md:${lineNum}: invalid timestamp in ${kind} decision for task ${taskId}`);
        } else {
          if (!logDispositions.has(taskId)) logDispositions.set(taskId, []);
          logDispositions.get(taskId).push({ kind, date, time: `${hh}:${mm}`, decision, lineNum });
        }
        continue;
      }
      const badDisp = line.match(/^- (?:\S+[ \t]+){1,2}(\d+\.\d+)[ \t]+(dropped|removed|reinstated)\b/i);
      if (badDisp) {
        logErrors.push(`progress.md:${lineNum}: malformed disposition log line for task ${badDisp[1]} (expected "- YYYY-MM-DD HH:MM ${badDisp[1]} ${badDisp[2].toLowerCase()}. User decision: <reason>")`);
      }
    }
  }

  return { unclosedFenceLine, specLines, statusLines, rows, logDispositions, logErrors };
}

function resolveInFolder(realDir, relPath) {
  if (!relPath || isAbsolute(relPath)) return { ok: false, reason: 'path must be relative inside plan folder' };
  const normalized = relPath.replace(/\\/g, '/');
  const candidate = resolve(realDir, normalized);
  const rel = relative(realDir, candidate);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    return { ok: false, reason: 'path escapes plan folder' };
  }
  if (!existsSync(candidate)) {
    return { ok: false, reason: 'missing file' };
  }
  let realCandidate;
  try {
    realCandidate = realpathSync(candidate);
  } catch {
    return { ok: false, reason: 'unreadable path' };
  }
  const realRel = relative(realDir, realCandidate);
  if (!realRel || realRel.startsWith('..') || isAbsolute(realRel)) {
    return { ok: false, reason: 'symlink escapes plan folder' };
  }
  if (!statSync(realCandidate).isFile()) {
    return { ok: false, reason: 'not a regular file' };
  }
  return { ok: true, fullPath: realCandidate, relPath: normalized };
}

export function checkScenarioCoverage(dir, { planning = false } = {}) {
  const realDir = realpathSync(resolve(dir));
  const coreNames = ['spec.md', 'plan.md', 'progress.md', 'execute-plan.md'];
  const coreErrors = [];
  const coreRaw = {};
  for (const name of coreNames) {
    const p = join(realDir, name);
    if (!existsSync(p)) {
      coreErrors.push(`missing ${name}`);
    } else {
      coreRaw[name] = readFileSync(p);
    }
  }
  if (coreErrors.length > 0) {
    return {
      mode: 'v1',
      inventory: [],
      assignments: {},
      dropped: [],
      blocked: {},
      exclusions: [],
      missing: [],
      errors: coreErrors.sort(cmpAscii),
    };
  }

  const specText = coreRaw['spec.md'].toString('utf8');
  const planText = coreRaw['plan.md'].toString('utf8');
  const progressText = coreRaw['progress.md'].toString('utf8');
  const executeText = coreRaw['execute-plan.md'].toString('utf8');

  const planParsed = parsePlanFile(planText);
  const execParsed = parseExecuteFile(executeText);
  const progParsed = parseProgressFile(progressText);

  const listedPhases = [];
  const phasePathErrors = [];
  const seenPhasePaths = new Set();
  const seenPhaseNums = new Set();
  const listedPhaseNums = new Set();
  for (const entry of planParsed.phaseFileEntries) {
    const colParsed = parseCanonicalPositiveInt(entry.phaseCol);
    if (!colParsed.ok) {
      phasePathErrors.push(`plan.md:${entry.lineNum}: invalid Phase column "${entry.phaseCol}" (${colParsed.reason})`);
    } else if (seenPhaseNums.has(colParsed.value)) {
      phasePathErrors.push(`plan.md:${entry.lineNum}: duplicate Phase number ${colParsed.value} in ## Phases table`);
    } else {
      seenPhaseNums.add(colParsed.value);
      listedPhaseNums.add(colParsed.value);
    }

    const res = resolveInFolder(realDir, entry.filePath);
    if (!res.ok) {
      phasePathErrors.push(`plan.md:${entry.lineNum}: phase file "${entry.filePath}" invalid (${res.reason})`);
      continue;
    }
    if (seenPhasePaths.has(res.relPath)) {
      phasePathErrors.push(`plan.md:${entry.lineNum}: duplicate phase file "${res.relPath}"`);
      continue;
    }
    seenPhasePaths.add(res.relPath);

    const pathMatch = res.relPath.match(/^phases\/PHASE-(\d{2,})-[a-z0-9-]+\.md$/);
    let filePhaseNum = null;
    if (!pathMatch) {
      phasePathErrors.push(`plan.md:${entry.lineNum}: phase file "${res.relPath}" must match phases/PHASE-NN-<slug>.md`);
    } else {
      const stripped = pathMatch[1].replace(/^0+/, '');
      const fParsed = parseCanonicalPositiveInt(stripped);
      const expectedPad = fParsed.ok ? String(fParsed.value).padStart(2, '0') : null;
      if (!fParsed.ok || pathMatch[1] !== expectedPad) {
        phasePathErrors.push(`plan.md:${entry.lineNum}: phase file "${res.relPath}" has invalid phase number "${pathMatch[1]}"`);
      } else {
        filePhaseNum = fParsed.value;
        if (colParsed.ok && filePhaseNum !== colParsed.value) {
          phasePathErrors.push(`plan.md:${entry.lineNum}: phase table number ${colParsed.value} does not match phase file "${res.relPath}" (phase ${filePhaseNum})`);
        }
      }
    }

    const phaseText = readFileSync(res.fullPath, 'utf8');
    listedPhases.push({
      relPath: res.relPath,
      dependsOn: entry.dependsOn,
      tablePhaseNum: colParsed.ok ? colParsed.value : null,
      filePhaseNum,
      parsed: parsePhaseFile(phaseText, res.relPath),
    });
  }

  const anyTaskScenarioField = listedPhases.some((ph) =>
    ph.parsed.tasks.some((t) => t.scenarioFields.length > 0),
  );
  const hasSignal =
    planParsed.coverageHeaders.length > 0 ||
    execParsed.sentinelLines.length > 0 ||
    planParsed.exclusionHeadings.length > 0 ||
    anyTaskScenarioField;

  if (!hasSignal) {
    return {
      mode: 'legacy',
      inventory: [],
      assignments: {},
      dropped: [],
      blocked: {},
      exclusions: [],
      missing: [],
      errors: [],
    };
  }

  const errors = [];

  if (planParsed.unclosedFenceLine !== null) {
    errors.push(`plan.md: unclosed fence starting at line ${planParsed.unclosedFenceLine}`);
  }
  if (execParsed.unclosedFenceLine !== null) {
    errors.push(`execute-plan.md: unclosed fence starting at line ${execParsed.unclosedFenceLine}`);
  }
  if (progParsed.unclosedFenceLine !== null) {
    errors.push(`progress.md: unclosed fence starting at line ${progParsed.unclosedFenceLine}`);
  }
  errors.push(...progParsed.logErrors);
  for (const ph of listedPhases) {
    if (ph.parsed.unclosedFenceLine !== null) {
      errors.push(`${ph.relPath}: unclosed fence starting at line ${ph.parsed.unclosedFenceLine}`);
    }
    errors.push(...ph.parsed.errors);
  }
  errors.push(...phasePathErrors);

  // 1. Validate the four v1 signals
  if (planParsed.coverageHeaders.length === 0) {
    errors.push('plan.md: missing "Scenario coverage: v1" header before first ## section');
  } else if (planParsed.coverageHeaders.length > 1) {
    errors.push('plan.md: duplicate Scenario coverage header');
  } else if (planParsed.coverageHeaders[0].value !== 'v1') {
    errors.push(`plan.md:${planParsed.coverageHeaders[0].lineNum}: unsupported Scenario coverage "${planParsed.coverageHeaders[0].value}"`);
  }

  if (execParsed.sentinelLines.length === 0) {
    errors.push('execute-plan.md: missing "Scenario coverage required: v1" sentinel');
  } else if (execParsed.sentinelLines.length > 1) {
    errors.push('execute-plan.md: duplicate Scenario coverage required sentinel');
  } else if (execParsed.sentinelLines[0].value !== 'v1') {
    errors.push(`execute-plan.md:${execParsed.sentinelLines[0].lineNum}: unsupported Scenario coverage required "${execParsed.sentinelLines[0].value}"`);
  }

  const exclusionDataRows = [];
  if (planParsed.exclusionHeadings.length === 0) {
    errors.push('plan.md: missing "## Scenario exclusions" section');
  } else if (planParsed.exclusionHeadings.length > 1) {
    errors.push('plan.md: duplicate ## Scenario exclusions section');
  } else {
    const eh = planParsed.exclusionHeadings[0];
    if (!eh.exact) {
      errors.push(`plan.md:${eh.lineNum}: unsupported exclusions heading "## ${eh.heading}" (expected "## Scenario exclusions")`);
    } else {
      const nonEmpty = planParsed.exclusionLines.filter((l) => l.line.trim().length > 0);
      if (nonEmpty.length < 2) {
        errors.push('plan.md: ## Scenario exclusions must include header "| ID | Date | Reason | Approval |" and separator row');
      } else {
        const hdr = splitTableRow(nonEmpty[0].line);
        const sep = splitTableRow(nonEmpty[1].line);
        const hdrOk = hdr && hdr.length === 4 && hdr[0] === 'ID' && hdr[1] === 'Date' && hdr[2] === 'Reason' && hdr[3] === 'Approval';
        const sepOk = isSeparatorRow(sep, 4);
        if (!hdrOk) {
          errors.push(`plan.md:${nonEmpty[0].lineNum}: malformed ## Scenario exclusions table header`);
        }
        if (!sepOk) {
          errors.push(`plan.md:${nonEmpty[1].lineNum}: malformed ## Scenario exclusions table separator`);
        }
        if (hdrOk && sepOk) {
          for (const rowLine of nonEmpty.slice(2)) {
            const cells = splitTableRow(rowLine.line);
            if (!cells || cells.length !== 4) {
              errors.push(`plan.md:${rowLine.lineNum}: malformed ## Scenario exclusions row (expected 4 columns)`);
            } else {
              exclusionDataRows.push({ cells, lineNum: rowLine.lineNum });
            }
          }
        }
      }
    }
  }

  // 2. Validate spec.md with 3A snapshot parser/validator
  const specDoc = parseDocument(specText, 'spec.md');
  const specState = classifyAndValidate(specDoc, false);
  let activeScenarios = new Map();
  let retiredScenarios = new Map();
  if (specState.mode === 'invalid') {
    errors.push(...specState.errors);
  } else if (specState.mode !== 'v1') {
    errors.push('spec.md: scenario-aware plan requires a complete Scenario format: v1 specification');
  } else {
    activeScenarios = specDoc.activeScenarios;
    retiredScenarios = specDoc.retired;
  }

  // 3. Validate spec/plan/progress statuses and Draft planning consent
  let specStatusKind = null;
  if (specDoc.statusHeaders.length === 0) {
    errors.push('spec.md: missing Status header');
  } else if (specDoc.statusHeaders.length > 1) {
    errors.push('spec.md: duplicate Status header');
  } else {
    const st = specDoc.statusHeaders[0];
    if (!st.inHeader) {
      errors.push(`spec.md:${st.lineNum}: Status header must appear before the first ## section`);
    } else if (st.value === 'Draft') {
      specStatusKind = 'Draft';
    } else if (isApprovedStatusValue(st.value)) {
      specStatusKind = 'Approved';
    } else {
      errors.push(`spec.md:${st.lineNum}: invalid Status "${st.value}"`);
    }
  }

  let planStatusParsed = null;
  if (planParsed.statusHeaders.length === 0) {
    errors.push('plan.md: missing Status header');
  } else if (planParsed.statusHeaders.length > 1) {
    errors.push('plan.md: duplicate Status header');
  } else {
    const p = parsePlanStatus(planParsed.statusHeaders[0].value);
    if (!p.ok) {
      errors.push(`plan.md:${planParsed.statusHeaders[0].lineNum}: invalid Status "${p.raw}"`);
    } else {
      planStatusParsed = p;
    }
  }

  let progressStatusParsed = null;
  if (progParsed.statusLines.length === 0) {
    errors.push('progress.md: missing Plan status header');
  } else if (progParsed.statusLines.length > 1) {
    errors.push('progress.md: duplicate Plan status header');
  } else {
    const p = parsePlanStatus(progParsed.statusLines[0].value);
    if (!p.ok) {
      errors.push(`progress.md:${progParsed.statusLines[0].lineNum}: invalid Plan status "${p.raw}"`);
    } else {
      progressStatusParsed = p;
    }
  }

  if (planStatusParsed && progressStatusParsed && planStatusParsed.key !== progressStatusParsed.key) {
    errors.push(`progress.md: Plan status "${progressStatusParsed.key}" differs from plan.md Status "${planStatusParsed.key}"`);
  }

  let hasValidDraftPlanning = false;
  if (planParsed.draftPlanningHeaders.length > 1) {
    errors.push('plan.md: duplicate Draft planning header');
  } else if (planParsed.draftPlanningHeaders.length === 1) {
    const dp = planParsed.draftPlanningHeaders[0];
    const m = dp.value.match(/^approved[ \t]+(\d{4}-\d{2}-\d{2})$/);
    if (!m || !isValidDate(m[1])) {
      errors.push(`plan.md:${dp.lineNum}: Draft planning header must be "Draft planning: approved YYYY-MM-DD"`);
    } else {
      hasValidDraftPlanning = true;
    }
  }

  if (!planning) {
    if (specStatusKind === 'Draft') {
      errors.push('spec.md: Draft specification cannot be executed; approve spec and plan first');
    }
    if (planStatusParsed && planStatusParsed.kind === 'Draft') {
      errors.push('plan.md: Draft plan cannot be executed; approve plan first');
    }
    if (progressStatusParsed && progressStatusParsed.kind === 'Draft') {
      errors.push('progress.md: Draft plan status cannot be executed; approve plan first');
    }
  } else {
    if (specStatusKind === 'Draft') {
      if (!planStatusParsed || planStatusParsed.kind !== 'Draft' || !progressStatusParsed || progressStatusParsed.kind !== 'Draft') {
        errors.push('spec.md: Draft specification can only be planned with a Draft plan');
      }
      if (!hasValidDraftPlanning) {
        errors.push('plan.md: Draft specification requires "Draft planning: approved YYYY-MM-DD" in plan.md header');
      }
    }
  }

  // 4. Validate spec.md sha256 against progress.md Spec line
  const specSha = createHash('sha256').update(coreRaw['spec.md']).digest('hex').slice(0, 12);
  if (progParsed.specLines.length === 0) {
    errors.push(`progress.md: missing Spec line (expected sha256 ${specSha})`);
  } else if (progParsed.specLines.length > 1) {
    errors.push('progress.md: duplicate Spec line');
  } else {
    const m = progParsed.specLines[0].value.match(/sha256[ \t]+([0-9a-f]{12})(?![0-9a-f])/);
    if (!m || m[1] !== specSha) {
      errors.push(`progress.md: Spec sha256 ${m ? m[1] : '(none)'} does not match spec.md (${specSha})`);
    }
  }

  // 5. Collect all task definitions from listed phase files and reconcile with progress.md dispositions
  const allTasks = new Map();
  const taskScenarios = new Map();
  const taskDeps = new Map();
  const invalidDepTasks = new Set();

  for (const ph of listedPhases) {
    const expectedPhaseNum = ph.filePhaseNum ?? ph.tablePhaseNum;
    for (const task of ph.parsed.tasks) {
      if (expectedPhaseNum !== null && task.phaseNum !== expectedPhaseNum) {
        errors.push(`${task.relPath}:${task.lineNum}: task ${task.id} phase prefix ${task.phaseNum} does not match phase ${expectedPhaseNum} (${ph.relPath})`);
      }
      if (allTasks.has(task.id)) {
        errors.push(`${task.relPath}:${task.lineNum}: duplicate task ID ${task.id}`);
        continue;
      }
      allTasks.set(task.id, task);

      // Parse and validate - Depends on: tokens
      const deps = [];
      if (task.dependsOn !== null && task.dependsOn !== '' && !/^none$/i.test(task.dependsOn)) {
        const depParts = task.dependsOn.split(',').map((s) => s.trim());
        let hasBadDep = false;
        for (const dp of depParts) {
          if (!/^[1-9]\d*\.[1-9]\d*$/.test(dp)) {
            errors.push(`${task.relPath} task ${task.id}: malformed dependency "${dp}" (expected "none" or canonical task IDs like 1.1)`);
            hasBadDep = true;
            continue;
          }
          if (dp === task.id) {
            errors.push(`${task.relPath} task ${task.id}: task cannot depend on itself`);
            hasBadDep = true;
            continue;
          }
          deps.push(dp);
        }
        if (hasBadDep) invalidDepTasks.add(task.id);
      }
      taskDeps.set(task.id, deps);

      if (task.scenarioFields.length === 0) {
        errors.push(`${task.relPath} task ${task.id}: missing "- Scenarios:" metadata field`);
        continue;
      }
      if (task.scenarioFields.length > 1) {
        errors.push(`${task.relPath} task ${task.id}: duplicate "- Scenarios:" metadata field`);
        continue;
      }

      const rawVal = task.scenarioFields[0].value;
      if (rawVal === 'none (support)') {
        taskScenarios.set(task.id, []);
        continue;
      }
      if (!rawVal) {
        errors.push(`${task.relPath} task ${task.id}: empty "- Scenarios:" field`);
        continue;
      }

      const satisfiesReqs = new Set(
        [...(task.satisfies ?? '').matchAll(/(?<![A-Za-z0-9_])R([1-9]\d*)(?![A-Za-z0-9_])/g)].map((m) => `R${m[1]}`),
      );

      const parts = rawVal.split(',').map((s) => s.trim());
      const seenInTask = new Set();
      const validIds = [];
      for (const part of parts) {
        const parsedId = parseScenarioId(part);
        if (!parsedId.ok) {
          errors.push(`${task.relPath} task ${task.id}: invalid scenario entry "${part}": ${parsedId.reason}`);
          continue;
        }
        if (seenInTask.has(parsedId.id)) {
          errors.push(`${task.relPath} task ${task.id}: duplicate scenario ID ${parsedId.id}`);
          continue;
        }
        seenInTask.add(parsedId.id);

        if (specState.mode === 'v1') {
          if (retiredScenarios.has(parsedId.id)) {
            errors.push(`${task.relPath} task ${task.id}: mapped scenario ${parsedId.id} is retired`);
            continue;
          }
          if (!activeScenarios.has(parsedId.id)) {
            errors.push(`${task.relPath} task ${task.id}: mapped scenario ${parsedId.id} is not an active scenario in spec.md`);
            continue;
          }
        }

        const ownerReq = `R${parsedId.reqNum}`;
        if (!satisfiesReqs.has(ownerReq)) {
          errors.push(`${task.relPath} task ${task.id}: mapped scenario ${parsedId.id} requires owning requirement ${ownerReq} in Satisfies`);
          continue;
        }

        if (specState.mode === 'v1') {
          validIds.push(parsedId.id);
        }
      }
      taskScenarios.set(task.id, validIds);
    }
  }

  // Reconcile progress.md rows, phase column, states, leading dropped/removed notes and ## Log decisions (including reinstatement)
  const VALID_STATES = new Set(['Open', 'In progress', 'Closed']);
  const progressById = new Map();
  const disposedIds = new Set();

  for (const row of progParsed.rows) {
    if (progressById.has(row.id)) {
      errors.push(`progress.md:${row.lineNum}: duplicate row for task ${row.id}`);
      continue;
    }
    progressById.set(row.id, row);

    const idParts = row.id.split('.');
    const idPhase = parseCanonicalPositiveInt(idParts[0]);
    const idNum = parseCanonicalPositiveInt(idParts[1] ?? '');
    if (!idPhase.ok || !idNum.ok) {
      errors.push(`progress.md:${row.lineNum}: malformed task ID "${row.id}"`);
    }
    const rowPhase = parseCanonicalPositiveInt(row.phase);
    if (!rowPhase.ok) {
      errors.push(`progress.md:${row.lineNum}: task ${row.id} has invalid Phase "${row.phase}" (${rowPhase.reason})`);
    } else if (idPhase.ok && rowPhase.value !== idPhase.value) {
      errors.push(`progress.md:${row.lineNum}: task ${row.id} Phase column ${rowPhase.value} does not match task phase prefix ${idPhase.value}`);
    }

    if (!VALID_STATES.has(row.state)) {
      errors.push(`progress.md:${row.lineNum}: task ${row.id} has invalid state "${row.state}" (must be Open, In progress or Closed)`);
    }

    const trimmedNote = row.note.trim();
    const dropNote = trimmedNote.match(/^dropped:[ \t]+(.+)$/i);
    const remNote = trimmedNote.match(/^removed:[ \t]+(.+)$/i);
    const malformedDispNote = !dropNote && !remNote && /^(dropped|removed)(?:\b|:)/i.test(trimmedNote);
    const logEntries = progParsed.logDispositions.get(row.id) ?? [];

    let everRemoved = false;
    let latestKind = null;
    for (const entry of logEntries) {
      if (entry.kind === 'removed') {
        everRemoved = true;
        latestKind = 'removed';
      } else if (entry.kind === 'dropped') {
        if (everRemoved) {
          errors.push(`progress.md:${entry.lineNum}: removed task ${row.id} cannot be changed to dropped (removed task IDs are never reused)`);
        } else {
          latestKind = 'dropped';
        }
      } else if (entry.kind === 'reinstated') {
        if (everRemoved) {
          errors.push(`progress.md:${entry.lineNum}: removed task ${row.id} cannot be reinstated (removed task IDs are never reused)`);
        } else if (latestKind !== 'dropped') {
          errors.push(`progress.md:${entry.lineNum}: task ${row.id} cannot be reinstated because it is not currently dropped`);
        } else {
          latestKind = 'reinstated';
        }
      }
    }

    if (everRemoved) {
      disposedIds.add(row.id);
      if (row.state !== 'Open') {
        errors.push(`progress.md:${row.lineNum}: removed task ${row.id} must have State Open (got "${row.state}")`);
      }
      if (!remNote) {
        errors.push(`progress.md:${row.lineNum}: ## Log records task ${row.id} as removed, but progress row Note lacks "removed: <reason>"`);
      }
      if (allTasks.has(row.id)) {
        errors.push(`progress.md:${row.lineNum}: removed task ${row.id} still has a task definition in listed phase files (removed task IDs are never reused)`);
      }
    } else if (dropNote) {
      disposedIds.add(row.id);
      if (row.state !== 'Open') {
        errors.push(`progress.md:${row.lineNum}: dropped task ${row.id} must have State Open (got "${row.state}")`);
      }
      if (latestKind === 'reinstated') {
        errors.push(`progress.md:${row.lineNum}: task ${row.id} was reinstated in ## Log, clear its dropped Note`);
      } else if (latestKind !== 'dropped') {
        errors.push(`progress.md:${row.lineNum}: dropped task ${row.id} has no matching dropped user decision in ## Log`);
      }
      if (!allTasks.has(row.id)) {
        errors.push(`progress.md:${row.lineNum}: dropped task ${row.id} is missing its task definition in listed phase files (use removed when deleting a task)`);
      }
    } else if (remNote) {
      disposedIds.add(row.id);
      if (row.state !== 'Open') {
        errors.push(`progress.md:${row.lineNum}: removed task ${row.id} must have State Open (got "${row.state}")`);
      }
      errors.push(`progress.md:${row.lineNum}: removed task ${row.id} has no matching removed user decision in ## Log`);
      if (allTasks.has(row.id)) {
        errors.push(`progress.md:${row.lineNum}: removed task ${row.id} still has a task definition in listed phase files`);
      }
    } else if (malformedDispNote) {
      disposedIds.add(row.id);
      errors.push(`progress.md:${row.lineNum}: task ${row.id} Note "${row.note}" must be "dropped: <reason>" or "removed: <reason>"`);
      if (row.state !== 'Open') {
        errors.push(`progress.md:${row.lineNum}: disposed task ${row.id} must have State Open (got "${row.state}")`);
      }
    } else {
      if (latestKind === 'dropped') {
        disposedIds.add(row.id);
        errors.push(`progress.md:${row.lineNum}: ## Log records task ${row.id} as dropped, but progress row Note lacks "dropped: <reason>"`);
      }
      if (!allTasks.has(row.id)) {
        errors.push(`progress.md:${row.lineNum}: row ${row.id} has no task definition in listed phase files and is not marked removed`);
      }
    }
  }

  for (const [taskId, entries] of progParsed.logDispositions) {
    if (!progressById.has(taskId)) {
      disposedIds.add(taskId);
      errors.push(`progress.md:${entries[0].lineNum}: ## Log records disposition for task ${taskId}, which has no row in progress.md`);
    }
  }

  for (const [taskId, task] of allTasks) {
    if (!progressById.has(taskId)) {
      errors.push(`progress.md: missing row for task ${taskId} (${task.relPath})`);
    }
  }

  // Phase closure requires every prerequisite task, including rows retained
  // only in progress.md. Follow either declaration so a stale copy cannot
  // silently drop an edge. The task traversal below handles transitive edges.
  const phaseTasks = new Map();
  for (const id of new Set([...allTasks.keys(), ...disposedIds])) {
    const phase = id.split('.')[0];
    if (!phaseTasks.has(phase)) phaseTasks.set(phase, []);
    phaseTasks.get(phase).push(id);
  }
  for (const ph of listedPhases) {
    const prerequisites = new Set();
    for (const value of [ph.dependsOn, ph.parsed.phaseDependsOn]) {
      if (!value || /^none$/i.test(value)) continue;
      for (const id of value.split(',').map((part) => part.trim())) prerequisites.add(id);
    }
    for (const id of prerequisites) {
      if (!phaseTasks.has(id) || id === String(ph.tablePhaseNum)) {
        errors.push(`${ph.relPath}: invalid or missing prerequisite phase "${id}"`);
        continue;
      }
      for (const task of ph.parsed.tasks) {
        if (allTasks.get(task.id) !== task) continue; // Already reported a duplicate definition.
        const deps = taskDeps.get(task.id);
        for (const prerequisite of phaseTasks.get(id)) deps.push(prerequisite);
      }
    }
  }

  // Check dependency blocking: a dropped or removed task never unblocks tasks that depend on it.
  // Missing or malformed dependency definitions are always errors; disposed-blocked tasks are reported
  // separately in `blocked` and only raise an error when their scenarios remain uncovered and unexcluded.
  const blockedMap = new Map();
  for (const [taskId, task] of allTasks) {
    if (disposedIds.has(taskId)) continue;
    const row = progressById.get(taskId);
    if (!row || row.state === 'Closed') continue;

    const visited = new Set([taskId]);
    const queue = [...(taskDeps.get(taskId) ?? [])];
    const blockingDisposed = new Set();
    const missingDepDefs = new Set();
    while (queue.length > 0) {
      const dep = queue.shift();
      if (visited.has(dep)) continue;
      visited.add(dep);
      if (disposedIds.has(dep)) {
        blockingDisposed.add(dep);
        continue;
      }
      const depTask = allTasks.get(dep);
      if (!depTask) {
        missingDepDefs.add(dep);
        continue;
      }
      for (const nd of taskDeps.get(dep) ?? []) queue.push(nd);
    }
    if (missingDepDefs.size > 0) {
      invalidDepTasks.add(taskId);
      const list = [...missingDepDefs].sort(cmpAscii).join(', ');
      errors.push(`${task.relPath} task ${taskId}: missing dependency definition ${list}`);
    }
    if (blockingDisposed.size > 0) {
      blockedMap.set(taskId, [...blockingDisposed].sort(cmpAscii));
    }
  }

  const assignmentMap = new Map();
  for (const [taskId, ids] of taskScenarios) {
    if (disposedIds.has(taskId)) continue;
    if (!progressById.has(taskId)) continue;
    if (blockedMap.has(taskId)) continue;
    if (invalidDepTasks.has(taskId)) continue;
    for (const id of ids) {
      if (!assignmentMap.has(id)) assignmentMap.set(id, []);
      assignmentMap.get(id).push(taskId);
    }
  }

  // 6. Validate explicit exclusions against ## Decisions (outside fences) and retained assignments
  const decisionsById = new Map();
  for (const { line, lineNum } of planParsed.decisionLines) {
    const dm = line.match(/^- (P[1-9]\d*)\.[ \t]+(.+?)[ \t]*$/);
    if (!dm) continue;
    const decId = dm[1];
    if (!decisionsById.has(decId)) decisionsById.set(decId, []);
    decisionsById.get(decId).push({ text: dm[2], lineNum });
  }

  const approvalCounts = new Map();
  for (const row of exclusionDataRows) {
    const app = row.cells[3];
    if (/^P[1-9]\d*$/.test(app)) {
      approvalCounts.set(app, (approvalCounts.get(app) ?? 0) + 1);
    }
  }

  const seenExcludedScenario = new Set();
  const exclusions = [];
  const excludedIds = new Set();
  for (const { cells, lineNum } of exclusionDataRows) {
    const [idCell, dateCell, reasonCell, approvalCell] = cells;
    let rowValid = true;

    const idParsed = parseScenarioId(idCell);
    if (!idParsed.ok) {
      errors.push(`plan.md:${lineNum}: exclusion has invalid scenario ID "${idCell}": ${idParsed.reason}`);
      rowValid = false;
    } else {
      if (seenExcludedScenario.has(idParsed.id)) {
        errors.push(`plan.md:${lineNum}: duplicate exclusion for scenario ${idParsed.id}`);
        rowValid = false;
      }
      seenExcludedScenario.add(idParsed.id);
      if (specState.mode === 'v1') {
        if (retiredScenarios.has(idParsed.id)) {
          errors.push(`plan.md:${lineNum}: stale exclusion for retired scenario ${idParsed.id}`);
          rowValid = false;
        } else if (!activeScenarios.has(idParsed.id)) {
          errors.push(`plan.md:${lineNum}: stale exclusion for unknown scenario ${idParsed.id}`);
          rowValid = false;
        }
      }
      if (assignmentMap.has(idParsed.id)) {
        const assignedTasks = [...new Set(assignmentMap.get(idParsed.id))].sort(cmpAscii).join(', ');
        errors.push(`plan.md:${lineNum}: exclusion for ${idParsed.id} conflicts with retained task assignment (${assignedTasks})`);
        rowValid = false;
      }
    }

    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateCell) || !isValidDate(dateCell)) {
      errors.push(`plan.md:${lineNum}: exclusion has invalid date "${dateCell}" (expected canonical YYYY-MM-DD)`);
      rowValid = false;
    }

    if (!reasonCell || reasonCell === '-') {
      errors.push(`plan.md:${lineNum}: exclusion for ${idParsed.ok ? idParsed.id : idCell} has blank reason`);
      rowValid = false;
    }

    if (!/^P[1-9]\d*$/.test(approvalCell)) {
      errors.push(`plan.md:${lineNum}: exclusion approval "${approvalCell}" must be a canonical decision ID like P7`);
      rowValid = false;
    } else {
      if ((approvalCounts.get(approvalCell) ?? 0) > 1) {
        errors.push(`plan.md:${lineNum}: duplicate exclusion approval reference ${approvalCell}`);
        rowValid = false;
      }
      const decs = decisionsById.get(approvalCell) ?? [];
      if (decs.length === 0) {
        errors.push(`plan.md:${lineNum}: exclusion approval ${approvalCell} not found in ## Decisions outside fences`);
        rowValid = false;
      } else if (decs.length > 1) {
        errors.push(`plan.md:${lineNum}: duplicate decision ${approvalCell} in ## Decisions`);
        rowValid = false;
      } else if (idParsed.ok && /^\d{4}-\d{2}-\d{2}$/.test(dateCell) && isValidDate(dateCell)) {
        const decText = decs[0].text.trim();
        const expected = `User approved exclusion of ${idParsed.id} on ${dateCell}.`;
        if (decText !== expected) {
          errors.push(`plan.md:${lineNum}: decision ${approvalCell} text must be exactly "${expected}"`);
          rowValid = false;
        }
      }
    }

    if (rowValid && idParsed.ok) {
      exclusions.push({
        id: idParsed.id,
        date: dateCell,
        reason: reasonCell,
        approval: approvalCell,
      });
      excludedIds.add(idParsed.id);
    }
  }

  // Raise an error for a disposed-blocked task only when any of its mapped scenarios is neither covered elsewhere nor validly excluded
  for (const [taskId, blockingDeps] of blockedMap) {
    const task = allTasks.get(taskId);
    const uncovered = (taskScenarios.get(taskId) ?? [])
      .filter((id) => !assignmentMap.has(id) && !excludedIds.has(id))
      .sort(cmpAscii);
    if (uncovered.length > 0) {
      errors.push(`${task.relPath} task ${taskId}: blocked by dropped/removed dependency ${blockingDeps.join(', ')} (uncovered scenarios: ${uncovered.join(', ')})`);
    }
  }

  exclusions.sort((a, b) => cmpAscii(a.id, b.id) || cmpAscii(a.approval, b.approval) || cmpAscii(a.date, b.date));

  const inventory = [...activeScenarios.keys()].sort(cmpAscii);
  const assignments = {};
  for (const id of [...assignmentMap.keys()].sort(cmpAscii)) {
    assignments[id] = [...new Set(assignmentMap.get(id))].sort(cmpAscii);
  }
  const dropped = [...disposedIds].sort(cmpAscii);
  const blocked = {};
  for (const taskId of [...blockedMap.keys()].sort(cmpAscii)) {
    blocked[taskId] = blockedMap.get(taskId);
  }
  const missing = inventory.filter((id) => (!assignments[id] || assignments[id].length === 0) && !excludedIds.has(id)).sort(cmpAscii);

  return {
    mode: 'v1',
    inventory,
    assignments,
    dropped,
    blocked,
    exclusions,
    missing,
    errors: errors.sort(cmpAscii),
  };
}

function parseCliArgs(argv) {
  let planning = false;
  const positional = [];
  for (const arg of argv) {
    if (arg === '--planning') {
      if (planning || positional.length > 0) {
        return { error: `invalid position or duplicate --planning flag\n${USAGE}` };
      }
      planning = true;
    } else if (arg.startsWith('-')) {
      return { error: `unknown option: ${arg}\n${USAGE}` };
    } else {
      positional.push(arg);
    }
  }
  if (positional.length !== 1) {
    return { error: USAGE };
  }
  return { planning, dir: positional[0] };
}

function isMain() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1]));
  } catch {
    return fileURLToPath(import.meta.url) === resolve(process.argv[1]);
  }
}

function runCli() {
  const parsed = parseCliArgs(process.argv.slice(2));
  if (parsed.error) {
    console.error(parsed.error);
    process.exitCode = 2;
    return;
  }
  if (!existsSync(parsed.dir)) {
    console.error(`cannot open plan folder: ${parsed.dir}`);
    process.exitCode = 2;
    return;
  }
  let stat;
  try {
    stat = statSync(parsed.dir);
  } catch (err) {
    console.error(`cannot stat plan folder ${parsed.dir}: ${err.message}`);
    process.exitCode = 2;
    return;
  }
  if (!stat.isDirectory()) {
    console.error(`not a directory: ${parsed.dir}`);
    process.exitCode = 2;
    return;
  }

  const result = checkScenarioCoverage(parsed.dir, { planning: parsed.planning });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  if (result.mode === 'legacy') {
    process.exitCode = 0;
    return;
  }
  process.exitCode = (result.missing.length > 0 || result.errors.length > 0) ? 1 : 0;
}

if (isMain()) {
  runCli();
}
