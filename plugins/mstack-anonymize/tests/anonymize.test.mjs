// Tests for anonymize.mjs. Every value is from a range reserved for examples, and every value that looks
// like a credential, a home path or a private host is built from parts, so no file of the repository holds one whole.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { deflateSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = process.env.ANONYMIZE_SCRIPT
  || resolve(dirname(fileURLToPath(import.meta.url)), '../skills/mstack-anonymize/scripts/anonymize.mjs');
const FIRST = '> Identifying values in this text were replaced by rules. It may still hold personal data. Read it before you share it.';

const home = '/ho' + 'me/';
const users = '/Us' + 'ers/';
const winUsers = 'C:\\Us' + 'ers\\';
const internalHost = 'db1.billing.' + 'internal';
const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');

function box() {
  const dir = mkdtempSync(join(tmpdir(), 'anonymize-'));
  mkdirSync(join(dir, 'config'));
  return dir;
}
function files(dir) {
  const out = [];
  const walk = (d) => readdirSync(d, { withFileTypes: true }).forEach((e) => (e.isDirectory() ? walk(join(d, e.name)) : out.push(join(d, e.name))));
  walk(dir);
  return out.sort();
}
// Runs the script in `dir` and returns the exit code, both outputs and the files the run created.
function run(dir, args, { input, env } = {}) {
  const before = new Set(files(dir));
  const r = spawnSync(process.execPath, [script, ...args], {
    cwd: dir, input, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
    env: { PATH: process.env.PATH, HOME: dir, XDG_CONFIG_HOME: join(dir, 'config'), ...env },
  });
  return { code: r.status, out: r.stdout, err: r.stderr, created: files(dir).filter((f) => !before.has(f)) };
}
// Every planted value that is found in an output or in a file the run created.
function leaks(planted, r) {
  const texts = [r.out, r.err, ...r.created.map((f) => readFileSync(f, 'utf8'))];
  return planted.filter((v) => texts.some((t) => t.includes(v)));
}
const put = (dir, name, text) => { const p = join(dir, name); writeFileSync(p, text); return p; };
const body = (out) => out.split('\n').slice(2).join('\n');

test('1.1a a log line loses its e-mail address, IP address and host name, in every channel', () => {
  const dir = box();
  const planted = ['ana.lopez@example.com', '203.0.113.7', 'shop.example.org'];
  put(dir, 'app.log', `2026-11-17 login ${planted[0]} from ${planted[1]} via ${planted[2]}\n`);
  const r = run(dir, ['app.log']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /login \[EMAIL_1\] from \[IP_1\] via \[HOST_1\]/);
  assert.deepEqual(leaks(planted, r), []);
});

test('1.1b IPv6, URL, internal host and the user name of a home path', () => {
  const dir = box();
  put(dir, 'a.txt', [
    'peer 2001:db8::8a2e:370:7334 connected',
    'see https://shop.example.org/orders/17?x=1 for details',
    `db ${internalHost} is up`,
    `open ${home}mlopez/project/app.py`,
    `open ${users}mlopez/Documents/a.txt`,
    `open ${winUsers}mlopez\\Documents\\a.txt`,
  ].join('\n') + '\n');
  const r = run(dir, ['a.txt']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /peer \[IP_1\] connected/);
  assert.match(r.out, /see \[URL_1\] for details/);
  assert.match(r.out, /db \[HOST_1\] is up/);
  assert.ok(r.out.includes(`open ${home}[USER_1]/project/app.py`));
  assert.ok(r.out.includes(`open ${users}[USER_1]/Documents/a.txt`));
  assert.ok(r.out.includes(`open ${winUsers}[USER_1]\\Documents\\a.txt`));
  assert.deepEqual(leaks(['mlopez', internalHost, '2001:db8::8a2e:370:7334'], r), []);
});

test('1.1c file names, a class name, a version, a time and a date are left alone', () => {
  const dir = box();
  const lines = [
    'wrote report.pdf and index.js',
    'at com.example.Foo.run(Foo.java:12)',
    'running version 2.14.0.1 now',
    'started at 12:30:45 on 2026-11-17',
  ];
  put(dir, 'a.txt', lines.join('\n') + '\n');
  const r = run(dir, ['a.txt']);
  assert.equal(r.code, 0, r.err);
  for (const l of lines) assert.ok(r.out.includes(l), l);
  assert.match(r.err, /Replaced: nothing/);
});

test('1.1d the same value gets the same placeholder, another value another one', () => {
  const dir = box();
  put(dir, 'a.txt', 'a@example.com wrote to b@example.com\nreply from a@example.com\n');
  const r = run(dir, ['a.txt']);
  assert.match(r.out, /\[EMAIL_1\] wrote to \[EMAIL_2\]\nreply from \[EMAIL_1\]/);
  assert.match(r.err, /Replaced: EMAIL 3/);
});

test('1.1e first line, Markdown as Markdown, a log in one code block, byte order mark and Windows line ends', () => {
  const dir = box();
  put(dir, 'note.md', '# Title\n\nMail a@example.com\n');
  const md = run(dir, ['note.md']);
  assert.equal(md.out.split('\n')[0], FIRST);
  assert.equal(body(md.out), '# Title\n\nMail [EMAIL_1]\n');
  put(dir, 'app.log', 'one a@example.com\ntwo\nthree\n');
  const log = run(dir, ['app.log']);
  assert.equal(log.out, `${FIRST}\n\n\`\`\`text\none [EMAIL_1]\ntwo\nthree\n\`\`\`\n`);
  put(dir, 'win.txt', '\ufeffone a@example.com\r\ntwo a@example.com\r\n');
  const win = run(dir, ['win.txt']);
  assert.match(win.out, /```text\none \[EMAIL_1\]\r?\ntwo \[EMAIL_1\]\r?\n```/);
  assert.match(win.err, /Input: text, 2 lines, UTF-8/);
});

test('1.1f the report has its eight lines in order', () => {
  const dir = box();
  put(dir, 'a.txt', 'a@example.com\n');
  const r = run(dir, ['a.txt']);
  const starts = ['mstack-anonymize report', 'Input: ', 'Replaced: ', 'Replaced whole: ', 'Terms file: ', 'Additional terms: ', 'Not covered: ', 'Result: '];
  const lines = r.err.trim().split('\n');
  assert.equal(lines.length, 8, r.err);
  starts.forEach((s, i) => assert.ok(lines[i].startsWith(s), `${i}: ${lines[i]}`));
  assert.equal(lines[7], 'Result: standard output');
});

test('1.1g --out writes a file, never over an existing one without --replace, and refuses a folder it cannot write', () => {
  const dir = box();
  put(dir, 'a.txt', 'a@example.com\n');
  const r = run(dir, ['--out', 'a.anon.md', 'a.txt']);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, '');
  assert.match(readFileSync(join(dir, 'a.anon.md'), 'utf8'), /\[EMAIL_1\]/);
  assert.match(r.err, /Result: a\.anon\.md/);
  writeFileSync(join(dir, 'a.anon.md'), 'keep me');
  const again = run(dir, ['--out', 'a.anon.md', 'a.txt']);
  assert.equal(again.code, 1);
  assert.equal(readFileSync(join(dir, 'a.anon.md'), 'utf8'), 'keep me');
  assert.equal(run(dir, ['--out', 'a.anon.md', '--replace', 'a.txt']).code, 0);
  assert.match(readFileSync(join(dir, 'a.anon.md'), 'utf8'), /\[EMAIL_1\]/);
  assert.equal(run(dir, ['--out', 'missing/x.md', 'a.txt']).code, 1);
  if (process.platform !== 'win32' && process.getuid() !== 0) {
    mkdirSync(join(dir, 'ro'));
    chmodSync(join(dir, 'ro'), 0o555);
    const ro = run(dir, ['--out', 'ro/x.md', 'a.txt']);
    assert.equal(ro.code, 1);
    assert.match(ro.err, /cannot write/);
    assert.deepEqual(ro.created, []);
  }
});

test('1.1h the output is never the input, directly or through a link', () => {
  const dir = box();
  const input = put(dir, 'a.txt', 'a@example.com\n');
  const before = sha(input);
  symlinkSync(input, join(dir, 'sym.md'));
  linkSync(input, join(dir, 'hard.md'));
  for (const out of ['a.txt', 'sym.md', 'hard.md']) {
    for (const extra of [[], ['--replace']]) {
      const r = run(dir, ['--out', out, ...extra, 'a.txt']);
      assert.equal(r.code, 1, `${out} ${extra}`);
      assert.equal(sha(input), before);
    }
  }
});

test('1.1i binary, Office, empty and missing inputs are refused with a fixed message and nothing is written', () => {
  const dir = box();
  const value = 'ana.lopez@example.com';
  put(dir, 'a.pdf', `%PDF-1.7 ${value}`);
  writeFileSync(join(dir, 'notes.docx'), Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from(value)]));
  writeFileSync(join(dir, 'nul.txt'), Buffer.concat([Buffer.from(value), Buffer.from([0, 1, 2])]));
  put(dir, 'empty.txt', '');
  for (const f of ['a.pdf', 'notes.docx', 'nul.txt']) {
    const r = run(dir, ['--out', 'x.md', f]);
    assert.equal(r.code, 1, f);
    assert.match(r.err, /export it as text, CSV or JSON/);
    assert.deepEqual(r.created, []);
    assert.deepEqual(leaks([value], r), []);
    assert.equal(r.err.trim().split('\n').length, 1);
  }
  const empty = run(dir, ['empty.txt']);
  assert.equal(empty.code, 1);
  assert.match(empty.err, /nothing to clean/);
  const missing = run(dir, ['nope.txt']);
  assert.equal(missing.code, 1);
  assert.equal(missing.err.trim(), 'mstack-anonymize: cannot read the input: nope.txt');
});

test('1.1j text in Windows-1252 is read, cleaned and named in the report', () => {
  const dir = box();
  writeFileSync(join(dir, 'a.txt'), Buffer.from('Gr\u00fc\u00dfe an a@example.com\n', 'latin1'));
  const r = run(dir, ['a.txt']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Grüße an \[EMAIL_1\]/);
  assert.match(r.err, /Input: text, 1 lines, Windows-1252/);
});

test('1.1k and 1.1l inputs keep their checksum, and two runs leave only inputs and results', () => {
  const dir = box();
  const a = put(dir, 'a.txt', 'a@example.com\n');
  const b = put(dir, 'b.log', 'b@example.org from 198.51.100.4\n');
  const before = [sha(a), sha(b)];
  run(dir, ['--out', 'a.anon.md', 'a.txt']);
  run(dir, ['--out', 'b.anon.md', 'b.log']);
  assert.deepEqual([sha(a), sha(b)], before);
  assert.deepEqual(files(dir).map((f) => f.slice(dir.length + 1)), ['a.anon.md', 'a.txt', 'b.anon.md', 'b.log']);
  for (const f of ['a.anon.md', 'b.anon.md']) {
    const text = readFileSync(join(dir, f), 'utf8');
    for (const v of ['a@example.com', 'b@example.org', '198.51.100.4']) assert.ok(!text.includes(v), `${f} ${v}`);
  }
});

const tricky = (marker) => `it's "quoted" \`tick\` $(touch ${marker}) $HOME\nEOF\nmail a@example.com`;

test('1.1m standard input comes back as text, shell characters included, with no line break added', () => {
  const dir = box();
  const text = tricky(join(dir, 'marker'));
  const r = run(dir, ['--format', 'text', '-'], { input: text });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, `${FIRST}\n\n\`\`\`text\n${text.replace('a@example.com', '[EMAIL_1]')}\n\`\`\`\n`);
  assert.ok(!existsSync(join(dir, 'marker')));
});

test('1.1n the printf pipe of the skill passes text through a real shell unchanged and runs nothing', { skip: process.platform === 'win32' }, () => {
  const dir = box();
  for (const filler of ['', 'x'.repeat(200000)]) {
    const text = `${filler}\n${tricky(join(dir, 'marker'))}`;
    const quoted = `'${text.replaceAll("'", "'\\''")}'`;
    const program = `printf '%s' ${quoted} | node '${script}' --format text -\n`;
    const r = spawnSync('bash', ['-s'], {
      cwd: dir, input: program, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
      env: { PATH: process.env.PATH, HOME: dir, XDG_CONFIG_HOME: join(dir, 'config') },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, `${FIRST}\n\n\`\`\`text\n${text.replace('a@example.com', '[EMAIL_1]')}\n\`\`\`\n`);
    assert.ok(!existsSync(join(dir, 'marker')));
    assert.deepEqual(files(dir), []);
  }
});

test('1.1o usage errors exit 2', () => {
  const dir = box();
  put(dir, 'a.txt', 'x\n');
  assert.equal(run(dir, ['--nope', 'a.txt']).code, 2);
  assert.equal(run(dir, []).code, 2);
  assert.equal(run(dir, ['--format', 'xml', 'a.txt']).code, 2);
  assert.equal(run(dir, ['--out']).code, 2);
});

// ---- Task 1.2: forms with a check ----
// Cleans one text through standard input and returns the body of the code block.
function cleanText(text, args = []) {
  const dir = box();
  const r = run(dir, ['--format', 'text', ...args, '-'], { input: text });
  assert.equal(r.code, 0, r.err);
  return { text: r.out.split('\n').slice(3, -2).join('\n'), err: r.err, r };
}
const types = (text) => [...text.matchAll(/\[([A-Z]+)_\d+\]/g)].map((m) => m[1]);
// Values that look like credentials, built from parts.
const bearer = 'Bea' + 'rer ' + 'abc123' + 'DEF456' + 'ghi789';
const jwt = ['eyJ' + 'hbGciOiJIUzI1NiJ9', 'eyJ' + 'zdWIiOiIxMjM0NTYifQ', 'c2lnbmF0dXJl' + 'X3BhcnQ'].join('.');
const prefixed = 'gh' + 'p_' + 'a1B2c3D4e5F6g7H8i9J0k1L2';
const keyBlock = ['-----BEGIN RSA ' + 'PRIVATE KEY-----', 'MIIBOgIBAAJBAKj34GkxFhD90vcNLYLInFEX6Ppy1tPf9Cnzj4p4WGeKLs1Pt8Qu', '-----END RSA ' + 'PRIVATE KEY-----'].join('\n');
const pw = (key, sep, value) => `${key}${sep}${value}`;

test('1.2 phone numbers are replaced, an article number and a date are not', () => {
  const { text } = cleanText('call +1 202 555 0143 or (202) 555-0199 or 202 555 0177\narticle 123456789 on 2026-11-17 and 17.11.2026');
  assert.equal(text, 'call [PHONE_1] or [PHONE_2] or [PHONE_3]\narticle 123456789 on 2026-11-17 and 17.11.2026');
  assert.equal(cleanText('Ana (a@example.com, +1 202 555 0143) and +1 (202) 555 0199 called').text, 'Ana ([EMAIL_1], [PHONE_1]) and [PHONE_2] called');
});

test('1.2 a card number that passes the Luhn check is replaced, one that fails is not', () => {
  const { text } = cleanText('card 4111 1111 1111 1111 and 4111111111111111\nnot a card 4111 1111 1111 1112 or 1234567812345678');
  assert.equal(text, 'card [CARD_1] and [CARD_1]\nnot a card 4111 1111 1111 1112 or 1234567812345678');
});

test('1.2 an IBAN with right check digits is replaced, one with wrong digits is not', () => {
  const { text } = cleanText('pay to GB82 WEST 1234 5698 7654 32 or DE89370400440532013000 today\nwrong GB83 WEST 1234 5698 7654 32 here');
  assert.equal(text, 'pay to [IBAN_1] or [IBAN_2] today\nwrong GB83 WEST 1234 5698 7654 32 here');
});

test('1.2 credentials are replaced, the word alone and a counter are not', () => {
  const input = [
    `Authorization: ${bearer}`,
    `jwt ${jwt} end`,
    `key ${prefixed} end`,
    pw('pass' + 'word', '=', 'hunter2secret'),
    pw('"api' + '_key"', ': ', '"zx81-spectrum-48k"'),
    pw('TOK' + 'EN', ': ', 'qwertyuiop123'),
    'Please reset my password. The token_count=3 is fine.',
    keyBlock,
  ].join('\n');
  const { text, r } = cleanText(input);
  const lines = text.split('\n');
  assert.equal(lines[0], 'Authorization: Bea' + 'rer [SECRET_1]');
  assert.equal(lines[1], 'jwt [SECRET_2] end');
  assert.equal(lines[2], 'key [SECRET_3] end');
  assert.equal(lines[3], 'pass' + 'word=[SECRET_4]');
  assert.equal(lines[4], '"api' + '_key": "[SECRET_5]"');
  assert.equal(lines[5], 'TOK' + 'EN: [SECRET_6]');
  assert.equal(lines[6], 'Please reset my password. The token_count=3 is fine.');
  assert.equal(lines[7], '[SECRET_7]');
  assert.equal(lines.length, 8);
  assert.deepEqual(leaks(['abc123DEF456ghi789', jwt, prefixed, 'hunter2secret', 'zx81-spectrum-48k', 'qwertyuiop123', 'MIIBOgIBAAJBAKj34'], r), []);
});

test('1.2 a bearer token next to an e-mail address gives one SECRET and one EMAIL', () => {
  const { text } = cleanText(`auth ${bearer} for ana@example.com`);
  assert.deepEqual(types(text), ['SECRET', 'EMAIL']);
});

test('1.2 money amounts with a sign or a code are replaced, plain numbers are not', () => {
  const { text } = cleanText('paid $1,200.50 and 1.200,50 € and USD 300 and 300 EUR\nbought 300 items for 1,200.50 points');
  assert.equal(text, 'paid [AMOUNT_1] and [AMOUNT_2] and [AMOUNT_3] and [AMOUNT_4]\nbought 300 items for 1,200.50 points');
});

test('1.2 identifiers after a trigger word and codes are replaced, well-known names and bare numbers are not', () => {
  const input = [
    'order 55012 shipped', 'ticket #88120 opened', 'invoice no. 2024-0042 sent', 'Rechnung Nr. 4711 offen',
    'Kundennummer 88123 aktiv', 'factura n.º 2031 pagada', 'pedido 77001 enviado', 'see ABC-1234 and A-1 and ABC-1',
    'we have 55012 units, abc-123, 2026-11-17, UTF-8, ISO-8859-1, SHA-256 and COVID-19',
  ].join('\n');
  const lines = cleanText(input).text.split('\n');
  assert.equal(lines[0], 'order [ID_1] shipped');
  assert.equal(lines[1], 'ticket #[ID_2] opened');
  assert.equal(lines[2], 'invoice no. [ID_3] sent');
  assert.equal(lines[3], 'Rechnung Nr. [ID_4] offen');
  assert.equal(lines[4], 'Kundennummer [ID_5] aktiv');
  assert.equal(lines[5], 'factura n.º [ID_6] pagada');
  assert.equal(lines[6], 'pedido [ID_7] enviado');
  assert.equal(lines[7], 'see [ID_8] and [ID_9] and [ID_10]');
  assert.equal(lines[8], 'we have 55012 units, abc-123, 2026-11-17, UTF-8, ISO-8859-1, SHA-256 and COVID-19');
});

// ---- Task 1.3: tables and JSON ----
// The rows of the Markdown table in a result, as arrays of cells, without the separator row.
function tableOf(out) {
  return out.split('\n').filter((l) => l.startsWith('|')).filter((l) => !/^\|[\s:|-]+\|$/.test(l))
    .map((l) => l.slice(1, -1).split(/(?<!\\)\|/).map((c) => c.trim()));
}
const jsonOf = (out) => JSON.parse(out.split('\n').slice(3, -2).join('\n'));

test('1.3a a CSV becomes one table, with name, e-mail and identifier columns replaced whole', () => {
  const dir = box();
  const rows = ['Kundenname,email,order_id,created,message'];
  for (let i = 1; i <= 40; i++) rows.push(`Person Nummer${i},p${i}@example.com,${50000 + i},2026-11-${String((i % 28) + 1).padStart(2, '0')},hello ${i}`);
  put(dir, 'tickets.csv', rows.join('\n') + '\n');
  const r = run(dir, ['tickets.csv']);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out.split('\n')[0], FIRST);
  const t = tableOf(r.out);
  assert.equal(t.length, 41);
  assert.deepEqual(t[0], ['Kundenname', 'email', 'order_id', 'created', 'message']);
  assert.deepEqual(t[1], ['[NAME_1]', '[EMAIL_1]', '[ID_1]', '2026-11-02', 'hello 1']);
  assert.deepEqual(t[40].slice(0, 3), ['[NAME_40]', '[EMAIL_40]', '[ID_40]']);
  assert.match(r.err, /Input: csv, 40 rows, UTF-8/);
  assert.match(r.err, /Replaced whole: Kundenname, email, order_id/);
  assert.deepEqual(leaks(['Person Nummer7', 'p7@example.com', '50007'], r), []);
});

test('1.3b a name from a column is replaced where it stands in free text too', () => {
  const dir = box();
  put(dir, 't.csv', 'customer,message\nMarta Quintanilla,first\nOther Person,Marta Quintanilla called again\n');
  const r = run(dir, ['t.csv']);
  const t = tableOf(r.out);
  assert.equal(t[1][0], '[NAME_1]');
  assert.equal(t[2][1], '[NAME_1] called again');
  assert.deepEqual(leaks(['Marta Quintanilla'], r), []);
});

test('1.3c a first row with a number, a date, an e-mail address or a term is data, a row of words is a header', () => {
  const firstRows = { number: 'alpha,42', date: 'alpha,2026-11-17', email: 'alpha,ana@example.com', term: 'alpha,Quintanilla Logistics' };
  for (const [kind, first] of Object.entries(firstRows)) {
    const dir = box();
    mkdirSync(join(dir, 'config', 'mstack'));
    put(dir, 'config/mstack/anonymize-terms.txt', 'company: Quintanilla Logistics\n');
    put(dir, 't.csv', `${first}\nbeta,7\n`);
    const r = run(dir, ['t.csv']);
    assert.equal(r.code, 0, r.err);
    const t = tableOf(r.out);
    assert.equal(t.length, 3, kind);
    assert.equal(t[1][0], 'alpha', kind);
    assert.match(r.err, /Replaced whole: no header recognized/, kind);
    assert.deepEqual(leaks(['ana@example.com', 'Quintanilla Logistics'], r), [], kind);
  }
  const dir = box();
  put(dir, 't.csv', 'alpha,beta\none,two\n');
  const r = run(dir, ['t.csv']);
  assert.deepEqual(tableOf(r.out), [['alpha', 'beta'], ['one', 'two']]);
  assert.match(r.err, /Replaced whole: none/);
});

test('1.3d column names in three languages are matched by whole words', () => {
  const kept = ['product_name', 'filename', 'hostname_count', 'status'];
  const replaced = ['first_name', 'Nachname', 'nombre', 'apellido', 'Firma', 'empresa', 'Telefon', 'teléfono', 'Straße', 'dirección',
    'PLZ', 'Geburtsdatum', 'fecha_nacimiento', 'Kundennummer', 'importe', 'Betrag', 'username', 'customerEmail'];
  const dir = box();
  const header = [...kept, ...replaced];
  put(dir, 't.csv', `${header.join(',')}\n${header.map((_, i) => `value${i}`).join(',')}\n`);
  const r = run(dir, ['t.csv']);
  assert.equal(r.code, 0, r.err);
  const row = tableOf(r.out)[1];
  kept.forEach((name, i) => assert.equal(row[i], `value${i}`, name));
  replaced.forEach((name, i) => assert.match(row[kept.length + i], /^\[[A-Z]+_\d+\]$/, name));
});

test('1.3e and 1.3f cells with a line break or a bar, semicolons, tabs and quoted separators', () => {
  const dir = box();
  put(dir, 'a.csv', 'note,other\n"line one\nline | two",x\n');
  assert.deepEqual(tableOf(run(dir, ['a.csv']).out)[1], ['line one<br>line \\| two', 'x']);
  put(dir, 'b.csv', 'note;other\n"a; b";7\n');
  assert.deepEqual(tableOf(run(dir, ['b.csv']).out), [['note', 'other'], ['a; b', '7']]);
  put(dir, 'c.tsv', 'note\tother\n"a\tb"\tx\n');
  assert.deepEqual(tableOf(run(dir, ['c.tsv']).out), [['note', 'other'], ['a\tb', 'x']]);
});

test('1.3g a CSV in Windows-1252 has its customer column replaced and the rest readable', () => {
  const dir = box();
  writeFileSync(join(dir, 'k.csv'), Buffer.from('Kunde,Notiz\nJürgen Müllerbeispiel,Grüße\n', 'latin1'));
  const r = run(dir, ['k.csv']);
  assert.deepEqual(tableOf(r.out)[1], ['[NAME_1]', 'Grüße']);
  assert.match(r.err, /Windows-1252/);
});

test('1.3h and 1.3j a broken CSV and broken JSON are cleaned as plain text, with a fixed reason', () => {
  const dir = box();
  put(dir, 'bad.csv', 'a,b\n"never closed,ana@example.com\n');
  const csv = run(dir, ['bad.csv']);
  assert.equal(csv.code, 0, csv.err);
  assert.match(csv.out, /```text\n/);
  assert.match(csv.out, /\[EMAIL_1\]/);
  assert.match(csv.err, /read as plain text: no table could be read/);
  put(dir, 'bad.json', '{"email": "ana@example.com", "list": [1, 2\n');
  const json = run(dir, ['bad.json']);
  assert.equal(json.code, 0, json.err);
  assert.match(json.out, /\[EMAIL_1\]/);
  assert.match(json.err, /read as plain text: no JSON could be read/);
  assert.ok(!/position|Unexpected|token/i.test(json.err), json.err);
  assert.deepEqual(leaks(['ana@example.com'], json), []);
});

test('1.3i JSON: keys at any depth, objects and lists under a key, keys that are values, JSON Lines', () => {
  const dir = box();
  put(dir, 'a.json', JSON.stringify({
    id: 7,
    items: [{ customer: { first: 'Marta', last: 'Quintanilla', tags: ['vip', 'b2b'] }, note: 'mail ana@example.com', qty: 3, ok: true }],
    'bea@example.org': { visits: 2 },
  }));
  const r = run(dir, ['a.json']);
  assert.equal(r.code, 0, r.err);
  const j = jsonOf(r.out);
  assert.equal(j.id, '[ID_1]');
  assert.deepEqual(j.items[0].customer, { first: '[NAME_1]', last: '[NAME_2]', tags: ['[NAME_3]', '[NAME_4]'] });
  assert.equal(j.items[0].note, 'mail [EMAIL_1]');
  assert.equal(j.items[0].qty, 3);
  assert.equal(j.items[0].ok, true);
  assert.deepEqual(j['[EMAIL_2]'], { visits: 2 });
  assert.match(r.out, /```json\n/);
  assert.deepEqual(leaks(['Quintanilla', 'bea@example.org', 'ana@example.com'], r), []);
  put(dir, 'b.jsonl', '{"email":"a@example.com","n":1}\n{"email":"b@example.com","n":2}\n');
  const l = run(dir, ['b.jsonl']);
  const lines = l.out.split('\n').slice(3, -2);
  assert.deepEqual(lines.map((x) => JSON.parse(x)), [{ email: '[EMAIL_1]', n: 1 }, { email: '[EMAIL_2]', n: 2 }]);
  assert.match(l.err, /Input: jsonl, 2 records/);
});

test('1.3k only birth dates are replaced', () => {
  const dir = box();
  put(dir, 't.csv', 'order_date,date_of_birth,note\n2026-11-17,1980-05-03,ok\n');
  assert.deepEqual(tableOf(run(dir, ['t.csv']).out)[1], ['2026-11-17', '[BIRTHDATE_1]', 'ok']);
  const { text } = cleanText('born 3 May 1980 in a town\ngeboren am 03.05.1980 dort\nnacido el 3 de mayo de 1980 aquí\nshipped on 3 May 2026');
  assert.equal(text, 'born [BIRTHDATE_1] in a town\ngeboren am [BIRTHDATE_2] dort\nnacido el [BIRTHDATE_3] aquí\nshipped on 3 May 2026');
});

test('1.3l a table of about 5 megabytes is cleaned', () => {
  const dir = box();
  const rows = ['customer_name,email,message'];
  for (let i = 0; rows.length < 60000; i++) rows.push(`Person Nummer${i % 500},p${i % 500}@example.com,"order ${10000 + i} from 198.51.100.${i % 250} with some longer filler text here"`);
  put(dir, 'big.csv', rows.join('\n') + '\n');
  const size = statSync(join(dir, 'big.csv')).size;
  const start = Date.now();
  const r = run(dir, ['--out', 'big.anon.md', 'big.csv']);
  assert.equal(r.code, 0, r.err);
  console.log(`1.3l: ${(size / 1e6).toFixed(1)} MB cleaned in ${Date.now() - start} ms`);
  assert.ok(size > 4.5e6);
});

// ---- Task 1.4: the terms file and additional terms ----
function withTerms(text) {
  const dir = box();
  mkdirSync(join(dir, 'config', 'mstack'));
  const terms = put(dir, 'config/mstack/anonymize-terms.txt', text);
  return { dir, terms };
}
const TERMS = '# made-up names\ncustomer: Quintanilla Logistics\ncompany: Farolito Software\n\nProject Heron\n';

test('1.4a terms are replaced by type, in any case, and counted', () => {
  const { dir } = withTerms(TERMS);
  put(dir, 'a.log', 'call from QUINTANILLA LOGISTICS about farolito software and Project Heron\n');
  const r = run(dir, ['a.log']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /call from \[CUSTOMER_1\] about \[COMPANY_1\] and \[TERM_1\]/);
  assert.match(r.err, /Terms file: 3 terms\n/);
  assert.match(r.err, /Not covered: names in free text that are in no column, no key and not in the terms file/);
});

test('1.4b a term inside a longer word is not replaced', () => {
  const { dir } = withTerms('Heron\n');
  put(dir, 'a.txt', 'Heron and Heronsgate and aHeron\n');
  assert.match(run(dir, ['a.txt']).out, /\[TERM_1\] and Heronsgate and aHeron/);
  const two = withTerms('Project Heron\n');
  put(two.dir, 'a.txt', 'Project Heronsgate, then Project Heron.\n');
  assert.match(run(two.dir, ['a.txt']).out, /Project Heronsgate, then \[TERM_1\]\./);
});

test('1.4c --terms is used instead of the default file, and a missing one is refused', () => {
  const { dir } = withTerms('Heron\n');
  put(dir, 'other.txt', 'person: Marta Quintanilla\n');
  put(dir, 'a.txt', 'Heron met Marta Quintanilla\n');
  const r = run(dir, ['--terms', 'other.txt', 'a.txt']);
  assert.match(r.out, /Heron met \[PERSON_1\]/);
  assert.match(r.err, /Terms file: 1 terms/);
  const missing = run(dir, ['--terms', 'nope.txt', 'a.txt']);
  assert.equal(missing.code, 1);
  assert.equal(missing.err.trim(), 'mstack-anonymize: cannot read the terms file: nope.txt');
});

test('1.4d without a terms file the result is produced and the report says what was not covered', () => {
  const dir = box();
  put(dir, 'a.txt', 'hello Marta\n');
  const r = run(dir, ['a.txt']);
  assert.equal(r.code, 0);
  assert.match(r.err, new RegExp(`Terms file: none found \\(expected at ${join(dir, 'config', 'mstack', 'anonymize-terms.txt').replaceAll('\\', '\\\\')}\\)`));
  assert.match(r.err, /Not covered: names of people and companies in free text/);
});

test('1.4e additional terms for a file input are used once and stored nowhere', () => {
  const { dir, terms } = withTerms(TERMS);
  const input = put(dir, 'a.txt', 'Marta Quintanilla met Bruno Farolito\n');
  const before = [sha(input), sha(terms)];
  const r = run(dir, ['--extra-terms', '2', '--out', 'a.anon.md', 'a.txt'], { input: 'Marta Quintanilla\nBruno Farolito\n' });
  assert.equal(r.code, 0, r.err);
  assert.match(readFileSync(join(dir, 'a.anon.md'), 'utf8'), /\[TERM_1\] met \[TERM_2\]/);
  assert.match(r.err, /Additional terms: 2/);
  assert.deepEqual([sha(input), sha(terms)], before);
  assert.deepEqual(r.created.map((f) => f.slice(dir.length + 1)), ['a.anon.md']);
  assert.deepEqual(leaks(['Marta Quintanilla', 'Bruno Farolito'], r), []);
});

test('1.4f with standard input the first lines are terms and the rest is the text, byte for byte', () => {
  const dir = box();
  const r = run(dir, ['--extra-terms', '1', '--format', 'text', '-'], { input: 'Marta Quintanilla\n\nfirst line was empty, Marta Quintanilla said' });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, `${FIRST}\n\n\`\`\`text\n\nfirst line was empty, [TERM_1] said\n\`\`\`\n`);
});

test('1.4g a wrong frame of standard input is a usage error and nothing is written', () => {
  const dir = box();
  put(dir, 'a.txt', 'x a@example.com\n');
  const cases = [
    [['--extra-terms', '0', 'a.txt'], 'one\n'],
    [['--extra-terms', '1.5', 'a.txt'], 'one\n'],
    [['--extra-terms', 'two', 'a.txt'], 'one\n'],
    [['--extra-terms', '2', 'a.txt'], 'one\n'],
    [['--extra-terms', '1', 'a.txt'], '\n'],
    [['--extra-terms', '1', 'a.txt'], 'one\nmore\n'],
    [['--extra-terms', '2', '--format', 'text', '-'], 'only one line'],
  ];
  for (const [args, input] of cases) {
    const r = run(dir, ['--out', 'x.md', ...args], { input });
    assert.equal(r.code, 2, args.join(' '));
    assert.deepEqual(r.created, []);
  }
});

test('1.4h a term in a name column keeps the type of the term', () => {
  const { dir } = withTerms(TERMS);
  put(dir, 't.csv', 'customer_name,note\nQuintanilla Logistics,x\n');
  assert.deepEqual(tableOf(run(dir, ['t.csv']).out)[1], ['[CUSTOMER_1]', 'x']);
});

test('1.4i no term and no line of the terms file reaches the report, also with a line that is skipped', () => {
  const { dir } = withTerms(`${TERMS}supplier: Farolito Imports\n`);
  put(dir, 'a.txt', 'Quintanilla Logistics and Farolito Imports\n');
  const r = run(dir, ['--out', 'a.anon.md', 'a.txt']);
  assert.match(r.err, /Terms file: 3 terms, 1 lines skipped/);
  for (const v of ['Quintanilla', 'Farolito', 'Heron', 'supplier']) assert.ok(!r.err.includes(v), v);
});

test('1.4j the output is never the terms file, directly or through a link', () => {
  const { dir, terms } = withTerms(TERMS);
  put(dir, 'a.txt', 'hello\n');
  const before = sha(terms);
  symlinkSync(terms, join(dir, 'sym.md'));
  linkSync(terms, join(dir, 'hard.md'));
  for (const out of ['config/mstack/anonymize-terms.txt', 'sym.md', 'hard.md']) {
    for (const extra of [[], ['--replace']]) {
      assert.equal(run(dir, ['--out', out, ...extra, 'a.txt']).code, 1, `${out} ${extra}`);
      assert.equal(sha(terms), before);
    }
  }
});

test('1.4k the default terms path per platform, and --print-terms-path', async () => {
  const { termsPath } = await import(script);
  assert.equal(termsPath('linux', { XDG_CONFIG_HOME: '/x' }), '/x/mstack/anonymize-terms.txt');
  assert.equal(termsPath('linux', { HOME: '/h' }), '/h/.config/mstack/anonymize-terms.txt');
  assert.equal(termsPath('darwin', { HOME: '/h' }), '/h/.config/mstack/anonymize-terms.txt');
  assert.equal(termsPath('win32', { APPDATA: 'C:\\a' }), 'C:\\a\\mstack\\anonymize-terms.txt');
  const dir = box();
  const r = run(dir, ['--print-terms-path']);
  assert.equal(r.code, 0);
  assert.equal(r.out, `${join(dir, 'config', 'mstack', 'anonymize-terms.txt')}\n`);
  assert.equal(r.err, '');
});

// ---- Findings of the final review ----
function cleanAs(format, text, terms) {
  const dir = box();
  if (terms) { mkdirSync(join(dir, 'config', 'mstack')); put(dir, 'config/mstack/anonymize-terms.txt', terms); }
  const r = run(dir, ['--format', format, '-'], { input: text });
  assert.equal(r.code, 0, r.err);
  return r;
}

test('review 1 a letter whose lower case is longer does not switch the terms off, in a key or in the report', () => {
  const r = cleanAs('json', '{"İ Jane Example email":"a@example.com"}', 'Jane Example\n');
  assert.deepEqual(leaks(['Jane Example'], r), []);
  assert.match(cleanAs('text', 'İstanbul: Jane Example called', 'Jane Example\n').out, /İstanbul: \[TERM_1\] called/);
});

test('review 2 a number in JSON is checked by form', () => {
  const j = jsonOf(cleanAs('json', '{"card":4111111111111111,"note":"4111111111111111","qty":3}').out);
  assert.deepEqual(j, { card: '[CARD_1]', note: '[CARD_1]', qty: 3 });
});

test('review 3 a quoted credential goes to its closing quote, and a short one is replaced too', () => {
  const key = 'pass' + 'word';
  const { text } = cleanText(`${key}="one two three" then ${key}=ab then Authorization: Bea` + 'rer abcdef end');
  assert.equal(text, `${key}="[SECRET_1]" then ${key}=[SECRET_2] then Authorization: Bea` + 'rer [SECRET_3] end');
  assert.equal(cleanText('the bearer of bad news uses Basic settings').text, 'the bearer of bad news uses Basic settings');
});

test('review 4 a value from a column is replaced everywhere, short values and amounts included', () => {
  const t = tableOf(cleanAs('csv', 'name,id,amount,note\nLi,42,123.45,Li paid 123.45 for 42\n').out);
  assert.deepEqual(t[1], ['[NAME_1]', '[ID_1]', '[AMOUNT_1]', '[NAME_1] paid [AMOUNT_1] for [ID_1]']);
});

test('review 5 a value with a line break is found in another cell', () => {
  const r = cleanAs('csv', 'customer,message\n"Jane\nExample",first\nOther Person,"Jane\nExample called"\n');
  assert.deepEqual(leaks(['Jane', 'Example called'], r), []);
  assert.equal(tableOf(r.out)[2][1], '[NAME_1] called');
});

test('review 6 a term inside a credential or an address does not leave the rest visible', () => {
  const r = cleanAs('text', 'Authorization: Bea' + 'rer abc123.longsecretvalue and abc123@example.com', 'abc123\n');
  assert.deepEqual(leaks(['longsecretvalue', 'example.com'], r), []);
  assert.deepEqual(types(r.out), ['SECRET', 'EMAIL']);
});

test('review 7 a new output is created exclusively, and a replaced one is checked after it is opened', () => {
  const dir = box();
  const input = put(dir, 'a.txt', 'a@example.com\n');
  put(dir, 'out.md', 'old');
  assert.equal(run(dir, ['--out', 'out.md', '--replace', 'a.txt']).code, 0);
  assert.match(readFileSync(join(dir, 'out.md'), 'utf8'), /\[EMAIL_1\]/);
  symlinkSync(join(dir, 'missing-target.md'), join(dir, 'dangling.md'));
  const r = run(dir, ['--out', 'dangling.md', 'a.txt']);
  assert.equal(r.code, 1);
  assert.ok(!existsSync(join(dir, 'missing-target.md')));
  assert.equal(readFileSync(input, 'utf8'), 'a@example.com\n');
});

test('review 11 Kontakt and nombre_completo are name columns, nombre_producto is not', () => {
  const j = jsonOf(cleanAs('json', '{"Kontakt":"Mia Muster","nombre_completo":"Mia Muster","nombre_producto":"Lampe"}').out);
  assert.deepEqual(j, { Kontakt: '[NAME_1]', nombre_completo: '[NAME_1]', nombre_producto: 'Lampe' });
});

test('review 12 any number after a trigger word, a code in capitals, and no match inside a longer word', () => {
  const { text } = cleanText('order 7, ticket 42, order ABC, orderly123, order confirmed, case closed');
  assert.equal(text, 'order [ID_1], ticket [ID_2], order [ID_3], orderly123, order confirmed, case closed');
});

test('review 13 amounts with a sign and with spaces between groups are replaced whole', () => {
  const { text } = cleanText('EUR -15.00 and €-15.00 and EUR 1 234,56 and 1 234,56 € end');
  assert.equal(text, '[AMOUNT_1] and [AMOUNT_2] and [AMOUNT_3] and [AMOUNT_4] end');
});

test('review 14 one value under two columns has one placeholder', () => {
  assert.deepEqual(tableOf(cleanAs('csv', 'name,company,note\nExample Corp,Example Corp,Example Corp\n').out)[1], ['[NAME_1]', '[NAME_1]', '[NAME_1]']);
});

test('review 15 two links that differ in the case of their path are two values, in the case of their host one', () => {
  const { text } = cleanText('https://shop.example.org/Abc https://shop.example.org/abc https://SHOP.example.org/abc');
  assert.equal(text, '[URL_1] [URL_2] [URL_2]');
});

test('review 16 two JSON keys that clean to the same placeholder both keep their entry', () => {
  const j = jsonOf(cleanAs('json', '{"a@example.com":1,"A@example.com":2,"x":3}').out);
  assert.deepEqual(Object.values(j).sort(), [1, 2, 3]);
  assert.equal(Object.keys(j).length, 3);
});

test('review 17 many rows and many backtick runs do not break the run', () => {
  const rows = ['a,b'];
  for (let i = 0; i < 150000; i++) rows.push('x,y');
  assert.equal(cleanAs('csv', rows.join('\n')).code, 0);
  assert.equal(cleanAs('text', '`a` '.repeat(150000)).code, 0);
});

test('review 18 a first row with a full timestamp is data', () => {
  const r = cleanAs('csv', '2026-11-17T12:30:45.123Z,customer\n2026-11-18T08:00:00+01:00,other\n');
  assert.match(r.err, /Replaced whole: no header recognized/);
});

test('review 19 text after a closing quote makes the table unreadable, and the file is cleaned as text', () => {
  const r = cleanAs('csv', 'name,note\n"Jane Example"junk,a@example.com\n');
  assert.match(r.err, /read as plain text: no table could be read/);
  assert.match(r.out, /\[EMAIL_1\]/);
});

test('review 21 the printf pipe through bash -c works for a text with many single quotes under the stated limit', { skip: process.platform === 'win32' }, () => {
  const dir = box();
  const text = `${"it's ".repeat(10000)}mail a@example.com`;
  const command = `printf '%s' '${text.replaceAll("'", "'\\''")}' | node '${script}' --format text -`;
  assert.ok(Buffer.byteLength(command) < 100000);
  const r = spawnSync('bash', ['-c', command], { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: dir, XDG_CONFIG_HOME: join(dir, 'config') } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /mail \[EMAIL_1\]/);
});

test('review 22 the leak check finds an accented value in a result file', () => {
  const dir = box();
  put(dir, 'x.md', 'Jürgen €120.50');
  assert.deepEqual(leaks(['Jürgen', '€120.50'], { out: '', err: '', created: [join(dir, 'x.md')] }), ['Jürgen', '€120.50']);
});

// ---- Findings of the second reviewer's read, after the fixes above ----
test('a short number from a column does not break a date, a time, a version or a decimal number apart', () => {
  const t = tableOf(cleanAs('csv', 'id,created,note\n11,2026-11-17 08:11:02,"build 3.11.2 took 11,5 s for 11 files, see 11."\n').out);
  assert.deepEqual(t[1], ['[ID_1]', '2026-11-17 08:11:02', 'build 3.11.2 took [ID_1],5 s for [ID_1] files, see [ID_1].']);
});

test('a value with a line break is found after a letter whose lower case is longer', () => {
  const r = cleanAs('csv', 'customer,message\n"Jane\nExample",first\nOther Person,"İ then Jane\nExample called"\n');
  assert.equal(tableOf(r.out)[2][1], 'İ then [NAME_1] called');
});

test('timestamps in milliseconds are not card numbers, in text and as JSON numbers', () => {
  const stamps = Array.from({ length: 100 }, (_, i) => 1763380000000 + i * 7919);
  const r = cleanAs('json', JSON.stringify(stamps.map((ts) => ({ ts }))));
  assert.match(r.err, /Replaced: nothing/);
  assert.match(cleanAs('text', stamps.join('\n')).err, /Replaced: nothing/);
  assert.equal(cleanText('amex 3782 822463 10005 and visa 4111 1111 1111 1111').text, 'amex [CARD_1] and visa [CARD_2]');
});

// ---- Findings of the review of the fixes ----
test('fixes 1 a name that ends in a number is found in front of a slash, and an identifier in a list', () => {
  const r = cleanAs('json', '{"customer_name":"Jane Example 42","Jane Example 42/43 email":"a@example.com","id":1001,"note":"ids 1001,1002 on 2026-10-01"}');
  assert.deepEqual(leaks(['Jane Example'], r), []);
  assert.equal(jsonOf(r.out).note, 'ids [ID_1],1002 on 2026-10-01');
});

test('fixes 2 a credential that is a scheme word is replaced, and a quoted one with an escaped quote goes to its end', () => {
  const key = 'pass' + 'word';
  assert.equal(cleanText(`${key}=token sec` + 'ret=basic').text, `${key}=[SECRET_1] sec` + 'ret=[SECRET_2]');
  assert.equal(cleanText(`${key}="one\\" two three" end`).text, `${key}="[SECRET_1]" end`);
  assert.equal(cleanText('Authorization: Bea' + 'rer').text, 'Authorization: Bea' + 'rer');
});

test('fixes 3 a bearer token without a key in front is replaced, however short', () => {
  assert.equal(cleanText('Bea' + 'rer abc123 and Bea' + 'rer exampletoken').text, 'Bea' + 'rer [SECRET_1] and Bea' + 'rer [SECRET_2]');
});

test('fixes 4 a term that crosses a credential leaves no part of it visible', () => {
  const dir = box();
  const r = run(dir, ['--extra-terms', '1', '-'], { input: 'Bea' + 'rer abc123\nBea' + 'rer abc123.longsecretvalue\n' });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(leaks(['longsecretvalue', 'abc123'], r), []);
});

test('fixes 5 a JSON number too large for a number keeps its digits and is found again as text', () => {
  const r = cleanAs('json', '{"id":9007199254740993,"note":"9007199254740993","n":12345678901234567890,"s":"12 \\"x\\" 9007199254740993"}');
  const j = jsonOf(r.out);
  assert.deepEqual(leaks(['9007199254740993'], r), []);
  assert.equal(j.note, j.id);
  assert.equal(j.n, '12345678901234567890');
  assert.equal(j.s, `12 "x" ${j.id}`);
});

test('fixes 6 a Maestro card number is replaced', () => {
  assert.equal(cleanText('card 6759649826438453').text, 'card [CARD_1]');
});

test('fixes 7 a code in capitals after a trigger word in capitals, and a code of one letter', () => {
  assert.equal(cleanText('ORDER ABC, order A, order #A, the order I placed').text, 'ORDER [ID_1], order [ID_2], order #[ID_2], the order I placed');
  assert.equal(cleanText('SELECT a FROM t ORDER BY a, CASE WHEN b THEN 1 END').text, 'SELECT a FROM t ORDER BY a, CASE WHEN b THEN 1 END');
});

test('fixes 9 of two values with a line break that start alike, the longer one is taken', () => {
  const r = cleanAs('csv', 'customer,note\n"Jane\nExample",a\n"Jane\nExample Jr",b\nx,"Jane\nExample Jr called"\n');
  assert.equal(tableOf(r.out)[3][1], '[NAME_2] called');
});

test('fixes 10 many JSON keys that clean to one placeholder all keep their entry, in linear time', () => {
  const o = {};
  for (let i = 0; i < 16000; i++) o[`${Array.from({ length: 14 }, (_, b) => ((i >> b) & 1 ? 'A' : 'a')).join('')}@example.com`] = 1;
  const started = Date.now();
  const r = cleanAs('json', JSON.stringify(o));
  assert.ok(Date.now() - started < 6000, `${Date.now() - started} ms`);
  assert.equal(Object.keys(jsonOf(r.out)).length, 16000);
});

test('fixes 11 two links that differ in the case of the user name are two values', () => {
  assert.equal(cleanText('https://Ana@example.com/x https://ana@example.com/x https://ana@EXAMPLE.com/x').text, '[URL_1] [URL_2] [URL_2]');
});

test('fixes 12 a carriage return and more text after a closing quote make the table unreadable', () => {
  assert.match(cleanAs('csv', 'name,note\n"Jane Example"\rjunk,ok\n').err, /read as plain text: no table could be read/);
});

test('fixes 13 an output that became the input between the check and the opening is refused and not written', async () => {
  const { writeResult } = await import(script);
  const dir = box();
  const input = put(dir, 'a.txt', 'a@example.com\n');
  const out = put(dir, 'out.md', 'old');
  assert.throws(() => writeResult({ out, replace: true }, 'new', [input], () => { unlinkSync(out); linkSync(input, out); }), /would overwrite/);
  assert.equal(readFileSync(input, 'utf8'), 'a@example.com\n');
});

test('a fraction with many digits stays a number and the file stays JSON', () => {
  const r = cleanAs('json', '{"customer_name":"Jane Example","score":1.0000000000000002,"e":1e-1234567890123456,"f":12345678901234567890.5,"neg":-9007199254740993}');
  const j = jsonOf(r.out);
  assert.equal(j.customer_name, '[NAME_1]');
  assert.equal(j.score, 1.0000000000000002);
  assert.equal(j.neg, '-9007199254740993');
});

// ---- Findings of the second review of the fixes ----
test('a value with a line break that starts inside a quoted credential leaves no part of the credential', () => {
  const key = 'pass' + 'word';
  const r = cleanAs('json', JSON.stringify({ customer_name: 'Example"\nTraders', [`${key}="example-prefix Example"\nTraders email`]: 'a@example.com' }));
  assert.deepEqual(leaks(['example-prefix', 'Traders'], r), []);
});

test('many values on one line are replaced in linear time', () => {
  const started = Date.now();
  const r = cleanAs('text', 'a@example.com '.repeat(128000));
  assert.ok(Date.now() - started < 3000, `${Date.now() - started} ms`);
  assert.match(r.err, /Replaced: EMAIL 128000/);
});

test('a table that its own separator cannot read is not read with another separator', () => {
  assert.match(cleanAs('csv', 'product_name,note\nExample,"ok"junk\n').err, /read as plain text: no table could be read/);
  assert.equal(tableOf(cleanAs('csv', 'a;b\n1;"x,y"\n').out)[1][1], 'x,y');
  const r = cleanAs('csv', '"Kunde";"Adresse, Ort"\n"Jane Example";"Hauptstr. 1, Berlin"\n');
  assert.equal(tableOf(r.out)[1][0], '[NAME_1]');
});

// ---- Findings of the review bot on the pull request ----
test('a date with dots or slashes after a trigger word stays whole', () => {
  assert.equal(cleanText('order 17.11.2026 and invoice 2026/11/17 and order 17').text, 'order 17.11.2026 and invoice 2026/11/17 and order [ID_1]');
});

test('a birth date written as a key and a value is replaced', () => {
  assert.equal(cleanText('dob=1980-05-03 birthdate="1980-05-04" Geburtsdatum=03.05.1980').text, 'dob=[BIRTHDATE_1] birthdate="[BIRTHDATE_2]" Geburtsdatum=[BIRTHDATE_3]');
});

const hasPdftotext = spawnSync('pdftotext', ['-v'], { stdio: 'ignore' }).status === 0;
const hasOcrTools = spawnSync('pdftoppm', ['-v'], { stdio: 'ignore' }).status === 0
  && spawnSync('tesseract', ['--version'], { stdio: 'ignore' }).status === 0;

function makeMultiTextPdf(pageTexts) {
  const esc = (s) => s.replaceAll('\\', '\\\\').replaceAll('(', '\\(').replaceAll(')', '\\)');
  const kids = pageTexts.map((_, i) => `${3 + i * 2} 0 R`).join(' ');
  const fontId = 3 + pageTexts.length * 2;
  const objs = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    `2 0 obj\n<< /Type /Pages /Kids [${kids}] /Count ${pageTexts.length} >>\nendobj\n`,
  ];
  pageTexts.forEach((txt, i) => {
    const pid = 3 + i * 2;
    const cid = pid + 1;
    const stream = txt ? `BT\n/F1 14 Tf\n72 720 Td\n(${esc(txt)}) Tj\nET` : '';
    objs.push(`${pid} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${cid} 0 R >>\nendobj\n`);
    objs.push(`${cid} 0 obj\n<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream\nendobj\n`);
  });
  objs.push(`${fontId} 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n`);
  let out = '%PDF-1.4\n';
  const offsets = [0];
  for (const o of objs) { offsets.push(Buffer.byteLength(out)); out += o; }
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i++) out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
function makeTextPdf(lines) {
  const esc = (s) => s.replaceAll('\\', '\\\\').replaceAll('(', '\\(').replaceAll(')', '\\)');
  const ops = ['BT', '/F1 14 Tf', '72 720 Td', '18 TL'];
  lines.forEach((l, i) => ops.push(`${i === 0 ? '' : 'T* '}(${esc(l)}) Tj`));
  ops.push('ET');
  const stream = ops.join('\n');
  const objs = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    `5 0 obj\n<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream\nendobj\n`,
  ];
  let out = '%PDF-1.4\n';
  const offsets = [0];
  for (const o of objs) { offsets.push(Buffer.byteLength(out)); out += o; }
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i++) out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

function makeImageOnlyPdf(width, height, rgbBytes) {
  const pageStream = `q ${width} 0 0 ${height} 36 600 cm /Im0 Do Q\n`;
  const objs = [
    Buffer.from('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n', 'latin1'),
    Buffer.from('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n', 'latin1'),
    Buffer.from('3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>\nendobj\n', 'latin1'),
    Buffer.concat([
      Buffer.from(`4 0 obj\n<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length ${rgbBytes.length} >>\nstream\n`, 'latin1'),
      rgbBytes,
      Buffer.from('\nendstream\nendobj\n', 'latin1'),
    ]),
    Buffer.from(`5 0 obj\n<< /Length ${Buffer.byteLength(pageStream)} >>\nstream\n${pageStream}endstream\nendobj\n`, 'latin1'),
  ];
  const parts = [Buffer.from('%PDF-1.4\n', 'latin1')];
  let len = parts[0].length;
  const offsets = [0];
  for (const o of objs) { offsets.push(len); parts.push(o); len += o.length; }
  let tail = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i++) tail += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  tail += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${len}\n%%EOF\n`;
  parts.push(Buffer.from(tail, 'latin1'));
  return Buffer.concat(parts);
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const t = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}
function makeSolidPng(width = 8, height = 8) {
  const raw = Buffer.alloc(height * (1 + width * 3), 255);
  for (let y = 0; y < height; y++) raw[y * (1 + width * 3)] = 0;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function makeFakeBin(dir, scripts) {
  const bin = join(dir, 'fakebin');
  mkdirSync(bin, { recursive: true });
  for (const [name, content] of Object.entries(scripts)) {
    const p = join(bin, name);
    writeFileSync(p, `#!/usr/bin/env sh\n${content}\n`, { mode: 0o755 });
  }
  return bin;
}

// ---- Issue 3: Conservative ticket forms ----
test('issue 3: mentions (@name, [~name], [~accountid:...]) are replaced while emails and scoped packages stay intact', () => {
  const r = cleanText('Thanks @jane.example and @jsample, cc [~jsample] and [~jane.example] and [~accountid:557058:01234567-89ab-cdef].');
  assert.equal(r.text, 'Thanks [USER_1] and [USER_2], cc [USER_2] and [USER_1] and [USER_3].');
  assert.deepEqual(leaks(['jane.example', 'jsample', '557058:01234567'], r.r), []);
  // Negative cases: email stays EMAIL, npm scoped package and CSS/JSDoc directives stay unchanged.
  assert.equal(
    cleanText('mail ana.lopez@example.com about @types/node and @media screen and v2.14.0 and report.pdf').text,
    'mail [EMAIL_1] about @types/node and @media screen and v2.14.0 and report.pdf',
  );
});

test('issue 3: single-label host names only after host, server, node or hostname, avoiding prose and technical IDs', () => {
  const { text, r } = cleanText('Connect to host srv-app-02, Server db01, node worker-3, hostname: app02.');
  assert.equal(text, 'Connect to host [HOST_1], Server [HOST_2], node [HOST_3], hostname: [HOST_4].');
  assert.deepEqual(leaks(['srv-app-02', 'db01', 'worker-3', 'app02'], r), []);
  // Negative cases: bare labels without trigger words, ordinary prose, versions, filenames, technical codes.
  const prose = [
    'bare srv-app-02 without trigger word stays',
    'the server is down and the host was unreachable',
    'node version 20 running v2.14.0 on server-side report.pdf',
    'server UTF-8 and host SHA-256 and node_modules',
  ].join('\n');
  assert.equal(cleanText(prose).text, prose);
});

test('issue 3: leading-0 national phone numbers with single space, hyphen or slash and >=5 digits', () => {
  const { text, r } = cleanText('Contact: 030 1234567 or 030/1234567 or 030-1234567 and 0171/9876543.');
  assert.equal(text, 'Contact: [PHONE_1] or [PHONE_1] or [PHONE_1] and [PHONE_2].');
  assert.deepEqual(leaks(['030 1234567', '030/1234567', '0171/9876543'], r), []);
  // Negative cases: fewer than 5 digits, dates, versions, non-leading-0 numbers.
  const kept = 'short 030 1234 and 030/1234 date 05/12/2026 version v0.12345 code 123/456789';
  assert.equal(cleanText(kept).text, kept);
});

test('issue 3: JSON change history fromString/toString are treated as names and learned regardless of key order', () => {
  const payload = {
    items: [
      { field: 'assignee', fromString: 'Jane Example', toString: 'John Sample' },
      { toString: 'Marta Quintanilla', fromString: 'Bruno Farolito', field: 'reporter' },
      { fromString: 'Ines Calderazzo', field: 'creator', toString: null },
      { field: 'status', fromString: 'Open', toString: 'In Progress' },
    ],
    comment: 'John Sample took over from Jane Example after Marta Quintanilla and Ines Calderazzo asked.',
  };
  const r = cleanAs('json', JSON.stringify(payload));
  const j = jsonOf(r.out);
  assert.equal(j.items[0].fromString, '[NAME_1]');
  assert.equal(j.items[0].toString, '[NAME_2]');
  assert.equal(j.items[1].fromString, '[NAME_4]');
  assert.equal(j.items[1].toString, '[NAME_3]');
  assert.equal(j.items[2].fromString, '[NAME_5]');
  assert.equal(j.items[2].toString, null);
  assert.equal(j.items[3].fromString, 'Open');
  assert.equal(j.items[3].toString, 'In Progress');
  assert.equal(j.comment, '[NAME_2] took over from [NAME_1] after [NAME_3] and [NAME_5] asked.');
  assert.deepEqual(leaks(['Jane Example', 'John Sample', 'Marta Quintanilla', 'Bruno Farolito', 'Ines Calderazzo'], r), []);
});

// ---- Issue 1: Attachment filenames + explicit --extract for PDF and images ----
test('issue 1: attachment filenames holding learned or terms-file names (including hyphen and underscore spelling) are replaced', () => {
  const { dir } = withTerms('person: Marta Quintanilla\nHeron\n');
  put(dir, 'ticket.json', JSON.stringify({
    reporter: 'Jane Example',
    attachments: [
      { filename: 'Jane-Example-error-screenshot.png', content: 'https://tracker.example.com/attachments/1' },
      { file_name: 'Jane_Example_trace.log' },
      { fileName: 'Marta-Quintanilla-report.pdf' },
      { filename: 'Heron_dump.txt' },
      { filename: 'report.pdf' },
    ],
  }));
  const r = run(dir, ['ticket.json']);
  assert.equal(r.code, 0, r.err);
  const j = jsonOf(r.out);
  assert.equal(j.attachments[0].filename, '[NAME_1]-error-screenshot.png');
  assert.match(j.attachments[0].content, /^\[URL_\d+\]$/);
  assert.equal(j.attachments[1].file_name, '[NAME_1]_trace.log');
  assert.equal(j.attachments[2].fileName, '[PERSON_1]-report.pdf');
  assert.equal(j.attachments[3].filename, '[TERM_1]_dump.txt');
  assert.equal(j.attachments[4].filename, 'report.pdf');
  assert.deepEqual(leaks(['Jane Example', 'Jane-Example', 'Jane_Example', 'Marta Quintanilla', 'Marta-Quintanilla', 'Heron'], r), []);
});

test('issue 1: PDF with text layer is refused without --extract and cleaned to Markdown with --extract', { skip: !hasPdftotext }, () => {
  const { dir } = withTerms('customer: Quintanilla Logistics\n');
  const pdf = makeTextPdf(['Ticket for Quintanilla Logistics', 'Email ana.lopez@example.com from 203.0.113.9']);
  const pdfPath = join(dir, 'attachment.pdf');
  writeFileSync(pdfPath, pdf);
  const before = sha(pdfPath);
  const refused = run(dir, ['--out', 'a.anon.md', 'attachment.pdf']);
  assert.equal(refused.code, 1);
  assert.match(refused.err, /export it as text, CSV or JSON/);
  assert.deepEqual(refused.created, []);

  const ok = run(dir, ['--extract', '--out', 'a.anon.md', 'attachment.pdf']);
  assert.equal(ok.code, 0, ok.err);
  const out = readFileSync(join(dir, 'a.anon.md'), 'utf8');
  assert.equal(out.split('\n')[0], FIRST);
  assert.match(out, /Ticket for \[CUSTOMER_1\]/);
  assert.match(out, /Email \[EMAIL_1\] from \[IP_1\]/);
  assert.deepEqual(leaks(['Quintanilla Logistics', 'ana.lopez@example.com', '203.0.113.9'], ok), []);
  assert.equal(sha(pdfPath), before);
  assert.deepEqual(ok.created.map((f) => f.slice(dir.length + 1)), ['a.anon.md']);
});

test('issue 1: image-only PDF falls back to pdftoppm + tesseract, and PNG/JPEG/TIFF/WebP use tesseract with cleaned Markdown only', { skip: process.platform === 'win32' }, () => {
  const { dir } = withTerms('person: Jane Example\n');
  const bin = makeFakeBin(dir, {
    pdftotext: 'exit 0', // simulates PDF with no text layer (empty stdout)
    pdftoppm: 'out="$9"; printf "\\211PNG\\r\\n\\032\\n" > "${out}-1.png"',
    tesseract: 'printf "Screenshot of Jane Example mail ana.lopez@example.com\\n"',
  });
  const env = { PATH: `${bin}:/usr/bin:/bin` };
  // Image-only PDF
  writeFileSync(join(dir, 'scan.pdf'), makeImageOnlyPdf(4, 4, Buffer.alloc(4 * 4 * 3, 255)));
  const scan = run(dir, ['--extract', 'scan.pdf'], { env });
  assert.equal(scan.code, 0, scan.err);
  assert.match(scan.out, /Screenshot of \[PERSON_1\] mail \[EMAIL_1\]/);
  assert.deepEqual(leaks(['Jane Example', 'ana.lopez@example.com'], scan), []);
  assert.deepEqual(scan.created, []);

  // PNG, JPEG, TIFF, WebP signatures (and leading hyphen filename to test option confusion safety)
  const samples = [
    ['-dash.png', makeSolidPng()],
    ['shot.jpg', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])],
    ['fax.tif', Buffer.from([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00])],
    ['web.webp', Buffer.from('RIFF\x10\x00\x00\x00WEBPVP8 ', 'latin1')],
  ];
  for (const [name, bytes] of samples) {
    writeFileSync(join(dir, name), bytes);
    const r = run(dir, ['--extract', name], { env });
    assert.equal(r.code, 0, `${name}: ${r.err}`);
    assert.match(r.out, /Screenshot of \[PERSON_1\] mail \[EMAIL_1\]/, name);
    assert.deepEqual(leaks(['Jane Example', 'ana.lopez@example.com'], r), [], name);
  }
});

test('issue 1: unsupported binary, missing tools, failing tools (no stderr leak) and empty OCR withhold attachment with non-zero exit', { skip: process.platform === 'win32' }, async () => {
  const dir = box();
  // Unsupported signature with --extract (DOCX/ZIP, GIF, plain text renamed .pdf)
  writeFileSync(join(dir, 'doc.docx'), Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00]));
  writeFileSync(join(dir, 'anim.gif'), Buffer.from('GIF89a\x01\x00', 'latin1'));
  put(dir, 'fake.pdf', 'not really a pdf ana.lopez@example.com');
  for (const f of ['doc.docx', 'anim.gif', 'fake.pdf']) {
    const r = run(dir, ['--extract', '--out', 'out.md', f]);
    assert.equal(r.code, 1, f);
    assert.match(r.err, /withheld/i);
    assert.deepEqual(r.created, []);
    assert.deepEqual(leaks(['ana.lopez@example.com'], r), []);
  }

  // Missing tools (empty PATH)
  writeFileSync(join(dir, 'a.pdf'), makeTextPdf(['ana.lopez@example.com']));
  writeFileSync(join(dir, 'a.png'), makeSolidPng());
  const emptyBin = join(dir, 'emptybin');
  mkdirSync(emptyBin);
  const missPdf = run(dir, ['--extract', '--out', 'out.md', 'a.pdf'], { env: { PATH: emptyBin } });
  assert.equal(missPdf.code, 1);
  assert.match(missPdf.err, /withheld.*pdftotext/i);
  assert.deepEqual(missPdf.created, []);
  const missImg = run(dir, ['--extract', '--out', 'out.md', 'a.png'], { env: { PATH: emptyBin } });
  assert.equal(missImg.code, 1);
  assert.match(missImg.err, /withheld.*tesseract/i);
  assert.deepEqual(missImg.created, []);

  // Failing tool whose stderr contains sensitive text: stderr must never leak
  const leakVal = 'secret.leak@example.com';
  const failBin = makeFakeBin(dir, {
    tesseract: `printf "error near ${leakVal}\\n" >&2; exit 2`,
  });
  const failed = run(dir, ['--extract', '--out', 'out.md', 'a.png'], { env: { PATH: failBin } });
  assert.equal(failed.code, 1);
  assert.match(failed.err, /withheld/i);
  assert.deepEqual(leaks([leakVal], failed), []);
  assert.deepEqual(failed.created, []);

  // Empty extracted text -> withheld
  const emptyOcrBin = makeFakeBin(dir, { tesseract: 'printf "   \\n"' });
  const emptyOcr = run(dir, ['--extract', '--out', 'out.md', 'a.png'], { env: { PATH: emptyOcrBin } });
  assert.equal(emptyOcr.code, 1);
  assert.match(emptyOcr.err, /withheld/i);
  assert.deepEqual(emptyOcr.created, []);

  // Tool timeout withholds attachment without leaking
  const { extractAttachment } = await import(resolve(dirname(script), 'extract.mjs'));
  const slowBin = makeFakeBin(dir, { tesseract: 'sleep 2' });
  assert.throws(
    () => extractAttachment(makeSolidPng(), 'a.png', (msg) => { throw new Error(msg); }, { env: { PATH: `${slowBin}:/usr/bin:/bin` }, timeoutMs: 150 }),
    /timed out/,
  );
});

test('issue 1: real local tesseract OCR cleans a rendered PNG screenshot and real pdftoppm+tesseract cleans a scanned PDF', { skip: !hasOcrTools }, async () => {
  const { dir } = withTerms('customer: Quintanilla\n');
  // Render a crisp black-on-white screenshot from a text PDF via pdftoppm, then feed the PNG to --extract.
  const srcPdf = makeTextPdf(['Contact ana.lopez@example.com for Quintanilla']);
  const srcPdfPath = join(dir, 'src.pdf');
  writeFileSync(srcPdfPath, srcPdf);
  const rendered = spawnSync('pdftoppm', ['-png', '-r', '150', '-singlefile', srcPdfPath, join(dir, 'shot')], { encoding: 'utf8' });
  assert.equal(rendered.status, 0, rendered.stderr);
  const shotPath = join(dir, 'shot.png');
  const shotRes = run(dir, ['--extract', '--out', 'shot.anon.md', shotPath]);
  assert.equal(shotRes.code, 0, shotRes.err);
  const shotOut = readFileSync(join(dir, 'shot.anon.md'), 'utf8');
  assert.match(shotOut, /\[EMAIL_1\]/);
  assert.match(shotOut, /\[CUSTOMER_1\]/);
  assert.deepEqual(leaks(['ana.lopez@example.com', 'Quintanilla'], shotRes), []);
});

// ---- Issue 2: --check deterministic post-check and repeatable --terms ----
test('issue 2: repeatable --terms applies all lists and protects all lists from --out overwrites', () => {
  const dir = box();
  const list1 = put(dir, 'people.txt', 'person: Jane Example\n');
  const list2 = put(dir, 'customers.txt', 'customer: Quintanilla Logistics\n');
  put(dir, 'note.txt', 'Jane Example called Quintanilla Logistics about ana.lopez@example.com\n');
  const r = run(dir, ['--terms', 'people.txt', '--terms', 'customers.txt', '--check', 'note.txt']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /\[PERSON_1\] called \[CUSTOMER_1\] about \[EMAIL_1\]/);
  assert.deepEqual(leaks(['Jane Example', 'Quintanilla Logistics', 'ana.lopez@example.com'], r), []);

  // Both terms files must be protected from --out overwrite (directly and via symlink on POSIX)
  const b1 = sha(list1);
  const b2 = sha(list2);
  const targets = ['people.txt', 'customers.txt'];
  if (process.platform !== 'win32') {
    symlinkSync(list2, join(dir, 'link2.md'));
    targets.push('link2.md');
  }
  for (const target of targets) {
    const blocked = run(dir, ['--terms', 'people.txt', '--terms', 'customers.txt', '--out', target, '--replace', 'note.txt']);
    assert.equal(blocked.code, 1, target);
    assert.equal(sha(list1), b1);
    assert.equal(sha(list2), b2);
  }
});

test('issue 2: --check requires at least one readable terms file and fails on missing, unreadable or skipped lines', () => {
  const dir = box();
  put(dir, 'a.txt', 'hello world\n');
  // No default terms file and no --terms -> exit 3, counts only, no path leaked
  const noTerms = run(dir, ['--check', '--out', 'out.md', 'a.txt']);
  assert.equal(noTerms.code, 3, noTerms.err);
  assert.equal(noTerms.out, '');
  assert.deepEqual(noTerms.created, []);
  assert.match(noTerms.err, /missing 1/);
  assert.ok(!noTerms.err.includes('anonymize-terms.txt'), noTerms.err);

  // Missing explicit --terms -> exit 3, counts only, no filename leaked
  const missing = run(dir, ['--check', '--terms', 'secret-nope.txt', '--out', 'out.md', 'a.txt']);
  assert.equal(missing.code, 3, missing.err);
  assert.deepEqual(missing.created, []);
  assert.match(missing.err, /missing 1/);
  assert.ok(!missing.err.includes('secret-nope.txt'), missing.err);

  // Skipped line (misspelled type like persn:) fails closed with exit 3, leaks no term or filename
  put(dir, 'bad-terms.txt', 'persn: Jane Example\n');
  const skipped = run(dir, ['--check', '--terms', 'bad-terms.txt', '--out', 'out.md', 'a.txt']);
  assert.equal(skipped.code, 3, skipped.err);
  assert.equal(skipped.out, '');
  assert.deepEqual(skipped.created, []);
  assert.match(skipped.err, /skipped 1/);
  assert.deepEqual(leaks(['Jane Example', 'persn', 'bad-terms.txt'], skipped), []);
});

test('issue 2: --check scans rendered output, blocks writes/stdout with exit 3 and counts-only on stderr when values remain', async () => {
  const dir = box();
  put(dir, 'terms.txt', 'person: Jane Example\nColumn 1\n');
  // Headerless CSV renders "Column 1" after cleaning -> triggers deny-list term finding on rendered output.
  put(dir, 'headless.csv', 'alpha,42\nbeta,7\n');
  const termHit = run(dir, ['--check', '--terms', 'terms.txt', '--out', 'out.md', 'headless.csv']);
  assert.equal(termHit.code, 3, termHit.err);
  assert.equal(termHit.out, '');
  assert.deepEqual(termHit.created, []);
  assert.match(termHit.err, /TERM 1/);
  assert.deepEqual(leaks(['Column 1', 'Jane Example'], termHit), []);

  // JSON with {"born": "1980-05-03"} renders a form-rule match ("born": "1980-05-03") after JSON.stringify.
  put(dir, 'born.json', JSON.stringify({ born: '1980-05-03', note: 'ok' }));
  const formHit = run(dir, ['--check', '--terms', 'terms.txt', 'born.json']);
  assert.equal(formHit.code, 3, formHit.err);
  assert.equal(formHit.out, '');
  assert.match(formHit.err, /BIRTHDATE 1/);
  assert.deepEqual(leaks(['1980-05-03'], formHit), []);

  // Clean input with credentials/paths/hosts/mentions passes --check (placeholders must not false-positive)
  const key = 'pass' + 'word';
  put(dir, 'clean.txt', `${key}=hunter2secret Authorization: Bea` + `rer abc123DEF ${home}mlopez/a host srv-app-02 @jsample Jane Example\n`);
  const cleanOk = run(dir, ['--check', '--terms', 'terms.txt', 'clean.txt']);
  assert.equal(cleanOk.code, 0, cleanOk.err);

  // Direct checkRendered unit test: catches remaining form values and terms, ignores exact placeholders
  const { checkRendered, newState } = await import(script);
  const st = newState();
  const findings = checkRendered('leaked ana@example.com and 203.0.113.5 but kept password=[SECRET_1] and /ho' + 'me/[USER_1]/x', st);
  assert.deepEqual(findings, { EMAIL: 1, IP: 1 });
});

// ---- Issue 4: --placeholder-state persistent HMAC state ----
test('issue 4: --placeholder-state keeps placeholders consistent across runs and stores no original values', { skip: process.platform === 'win32' }, () => {
  const dir = box();
  const statePath = join(dir, 'state.json');
  put(dir, 't1.json', JSON.stringify({ reporter: 'John Sample', assignee: 'Jane Example', email: 'jane@example.com' }));
  put(dir, 't2.json', JSON.stringify({ reporter: 'Jane Example', assignee: 'John Sample', note: 'cc jane@example.com and Marta Quintanilla', customer: 'Marta Quintanilla' }));

  const r1 = run(dir, ['--placeholder-state', statePath, 't1.json']);
  assert.equal(r1.code, 0, r1.err);
  const j1 = jsonOf(r1.out);
  assert.equal(j1.reporter, '[NAME_1]');
  assert.equal(j1.assignee, '[NAME_2]');
  assert.equal(j1.email, '[EMAIL_1]');

  const r2 = run(dir, ['--placeholder-state', statePath, 't2.json']);
  assert.equal(r2.code, 0, r2.err);
  const j2 = jsonOf(r2.out);
  assert.equal(j2.reporter, '[NAME_2]');
  assert.equal(j2.assignee, '[NAME_1]');
  assert.equal(j2.customer, '[NAME_3]');
  assert.equal(j2.note, 'cc [EMAIL_1] and [NAME_3]');

  // State file mode is 0600 and holds zero original values
  if (process.platform !== 'win32') {
    assert.equal(statSync(statePath).mode & 0o777, 0o600);
  }
  const rawState = readFileSync(statePath, 'utf8');
  for (const v of ['John Sample', 'Jane Example', 'Marta Quintanilla', 'jane@example.com']) {
    assert.ok(!rawState.includes(v), `state file leaked ${v}`);
  }
  // No leftover lock or temp files
  assert.deepEqual(readdirSync(dir).filter((f) => f.includes('state.json') || f.startsWith('.state.json')), ['state.json']);
});

test('issue 4: --placeholder-state refuses git repos, wrong mode, symlinks, corrupt files, active locks and --out aliases', { skip: process.platform === 'win32' }, () => {
  const dir = box();
  put(dir, 'a.txt', 'ana@example.com\n');

  // Inside a git work tree (simulated with .git directory)
  const repo = join(dir, 'repo');
  mkdirSync(join(repo, '.git'), { recursive: true });
  const inRepo = run(dir, ['--placeholder-state', join(repo, 'state.json'), 'a.txt']);
  assert.equal(inRepo.code, 1);
  assert.match(inRepo.err, /git/i);
  assert.ok(!existsSync(join(repo, 'state.json')));

  // Wrong permissions (0644 instead of 0600)
  if (process.platform !== 'win32' && process.getuid() !== 0) {
    const loose = join(dir, 'loose.json');
    writeFileSync(loose, '{"version":1}', { mode: 0o644 });
    chmodSync(loose, 0o644);
    const badMode = run(dir, ['--placeholder-state', loose, 'a.txt']);
    assert.equal(badMode.code, 1);
    assert.match(badMode.err, /0600/);
  }

  // Symlink state path refused
  const realTarget = join(dir, 'real-state.json');
  writeFileSync(realTarget, '{}', { mode: 0o600 });
  const symState = join(dir, 'sym-state.json');
  symlinkSync(realTarget, symState);
  assert.equal(run(dir, ['--placeholder-state', symState, 'a.txt']).code, 1);

  // Corrupt state file refused and left intact
  const corrupt = join(dir, 'corrupt.json');
  writeFileSync(corrupt, '{bad json', { mode: 0o600 });
  chmodSync(corrupt, 0o600);
  const corruptRun = run(dir, ['--placeholder-state', corrupt, 'a.txt']);
  assert.equal(corruptRun.code, 1);
  assert.equal(readFileSync(corrupt, 'utf8'), '{bad json');

  // Active lock blocks competing writer without deleting lock
  const lockedState = join(dir, 'locked.json');
  const lockFile = join(dir, 'locked.json.lock');
  writeFileSync(lockFile, '999999\n', { mode: 0o600 });
  const lockedRun = run(dir, ['--placeholder-state', lockedState, 'a.txt']);
  assert.equal(lockedRun.code, 1);
  assert.ok(existsSync(lockFile));
  assert.ok(!existsSync(lockedState));
  rmSync(lockFile);

  // --out aliasing state file (both non-existent and existing) is refused
  const freshState = join(dir, 'fresh-state.json');
  assert.equal(run(dir, ['--placeholder-state', freshState, '--out', freshState, 'a.txt']).code, 1);
  assert.ok(!existsSync(freshState));
  assert.equal(run(dir, ['--placeholder-state', freshState, 'a.txt']).code, 0);
  const before = sha(freshState);
  symlinkSync(freshState, join(dir, 'state-alias.md'));
  assert.equal(run(dir, ['--placeholder-state', freshState, '--out', 'state-alias.md', '--replace', 'a.txt']).code, 1);
  assert.equal(sha(freshState), before);
});

// ---- Cross-issue interaction tests ----
test('interaction: --extract + --terms (two lists) + --check + --placeholder-state share placeholders and fail closed on check refusal', { skip: process.platform === 'win32' || !hasPdftotext }, () => {
  const dir = box();
  const statePath = join(dir, 'shared-state.json');
  put(dir, 'people.txt', 'person: Jane Example\n');
  put(dir, 'orgs.txt', 'customer: Quintanilla Logistics\n');
  put(dir, 'ticket.json', JSON.stringify({
    items: [{ toString: 'John Sample', field: 'assignee', fromString: 'Jane Example' }],
    body: 'Ping @jsample on host srv-app-02 or 030/1234567 for Quintanilla Logistics (ana.lopez@example.com).',
    attachments: [{ filename: 'John-Sample-error.pdf' }],
  }));
  writeFileSync(join(dir, 'John-Sample-error.pdf'), makeTextPdf([
    'Owner: Jane Example at Quintanilla Logistics',
    'Contact ana.lopez@example.com on host srv-app-02 or 030 1234567',
  ]));

  const r1 = run(dir, ['--terms', 'people.txt', '--terms', 'orgs.txt', '--placeholder-state', statePath, '--check', '--out', 'ticket.anon.md', 'ticket.json']);
  assert.equal(r1.code, 0, r1.err);
  const j1 = jsonOf(readFileSync(join(dir, 'ticket.anon.md'), 'utf8'));
  assert.equal(j1.items[0].fromString, '[PERSON_1]');
  assert.equal(j1.items[0].toString, '[NAME_1]');
  assert.equal(j1.attachments[0].filename, '[NAME_1]-error.pdf');

  const r2 = run(dir, ['--extract', '--terms', 'people.txt', '--terms', 'orgs.txt', '--placeholder-state', statePath, '--check', '--out', 'att.anon.md', 'John-Sample-error.pdf']);
  assert.equal(r2.code, 0, r2.err);
  const attOut = readFileSync(join(dir, 'att.anon.md'), 'utf8');
  assert.match(attOut, /Owner: \[PERSON_1\] at \[CUSTOMER_1\]/);
  assert.match(attOut, /Contact \[EMAIL_1\] on host \[HOST_1\] or \[PHONE_1\]/);

  // Fail-closed interaction: --check exit 3 must not mutate existing state or create --out
  const stateBefore = sha(statePath);
  put(dir, 'bad.json', JSON.stringify({ born: '1980-05-03', email: 'new.person@example.org' }));
  const r3 = run(dir, ['--terms', 'people.txt', '--placeholder-state', statePath, '--check', '--out', 'bad.anon.md', 'bad.json']);
  assert.equal(r3.code, 3, r3.err);
  assert.equal(r3.out, '');
  assert.ok(!existsSync(join(dir, 'bad.anon.md')));
  assert.equal(sha(statePath), stateBefore);
  assert.ok(!existsSync(`${statePath}.lock`));
});

// ---- Review 1 & Review 2 regression tests ----
test('review1-1: --check rejects invalid UTF-8, prototype-key types and empty typed entries with exit 3 and counts only before state or lock', () => {
  const dir = box();
  put(dir, 'a.txt', 'Some Record and person: hello\n');
  const statePath = join(dir, 'never-created-state.json');

  // Prototype-property type (constructor:) and empty typed entry (person:) must be skipped, not accepted
  put(dir, 'proto-terms.txt', 'constructor: Some Record\ntoString: Alpha\nperson:\n');
  const strictProto = run(dir, ['--check', '--terms', 'proto-terms.txt', '--placeholder-state', statePath, '--out', 'out.md', 'a.txt']);
  assert.equal(strictProto.code, 3, strictProto.err);
  assert.equal(strictProto.out, '');
  assert.match(strictProto.err, /skipped 3/);
  assert.deepEqual(leaks(['Some Record', 'Alpha', 'constructor', 'proto-terms.txt', 'never-created-state.json'], strictProto), []);
  assert.ok(!existsSync(join(dir, 'out.md')));
  assert.ok(!existsSync(statePath));
  assert.ok(!existsSync(`${statePath}.lock`));

  // Without --check, default behavior preserves exit 0 and skips those malformed lines in the report
  const nonStrict = run(dir, ['--terms', 'proto-terms.txt', 'a.txt']);
  assert.equal(nonStrict.code, 0, nonStrict.err);
  assert.match(nonStrict.err, /Terms file: 0 terms, 3 lines skipped/);
  assert.match(nonStrict.out, /Some Record and person: hello/);

  // Invalid UTF-8 bytes in terms list fail closed under --check with exit 3 and no path leak
  writeFileSync(join(dir, 'bad-utf8.txt'), Buffer.from([0x70, 0x65, 0x72, 0x73, 0x6f, 0x6e, 0x3a, 0x20, 0xff, 0xfe, 0x0a]));
  const badUtf8 = run(dir, ['--check', '--terms', 'bad-utf8.txt', '--out', 'out.md', 'a.txt']);
  assert.equal(badUtf8.code, 3, badUtf8.err);
  assert.equal(badUtf8.out, '');
  assert.match(badUtf8.err, /unreadable 1/);
  assert.ok(!badUtf8.err.includes('bad-utf8.txt'), badUtf8.err);
  assert.ok(!existsSync(join(dir, 'out.md')));
});

test('review1-2: --placeholder-state blocks lockfile output aliases, oversized payloads, invalid state counters and commit failures', async () => {
  const { openPlaceholderState } = await import(resolve(dirname(script), 'placeholder-state.mjs'));
  const { writeResult } = await import(script);
  const dir = box();
  put(dir, 'a.txt', 'ana@example.com\n');

  // Win32 refusal test (portable across OSes)
  assert.throws(
    () => openPlaceholderState(join(dir, 'win-state.json'), [], (msg) => { throw new Error(msg); }, { platform: 'win32' }),
    /not supported on this platform/,
  );
  assert.ok(!existsSync(join(dir, 'win-state.json')));
  assert.ok(!existsSync(join(dir, 'win-state.json.lock')));

  if (process.platform === 'win32') return;

  // --out aliasing <state>.lock (directly and via symlink) is refused before opening/locking, leaving no files or stale locks
  const sessionState = join(dir, 'session.json');
  const sessionLock = `${sessionState}.lock`;
  const directLock = run(dir, ['--placeholder-state', sessionState, '--out', sessionLock, '--replace', 'a.txt']);
  assert.equal(directLock.code, 1, directLock.err);
  assert.ok(!directLock.err.includes('session.json'), directLock.err);
  assert.ok(!existsSync(sessionState));
  assert.ok(!existsSync(sessionLock));

  symlinkSync(sessionLock, join(dir, 'sym-lock.md'));
  const symLockRun = run(dir, ['--placeholder-state', sessionState, '--out', 'sym-lock.md', '--replace', 'a.txt']);
  assert.equal(symLockRun.code, 1, symLockRun.err);
  assert.ok(!existsSync(sessionState));
  assert.ok(!existsSync(sessionLock));

  // State validation rejects unknown types, inconsistent counts, gaps and overflowing counters
  const badStates = [
    { version: 1, secret: 'a'.repeat(64), next: { UNKNOWN: 1 }, map: { ['b'.repeat(64)]: '[UNKNOWN_1]' } },
    { version: 1, secret: 'a'.repeat(64), next: { NAME: 2 }, map: { ['b'.repeat(64)]: '[NAME_1]' } },
    { version: 1, secret: 'a'.repeat(64), next: { NAME: 1 }, map: {} },
    { version: 1, secret: 'a'.repeat(64), next: { NAME: Number.MAX_SAFE_INTEGER }, map: { ['b'.repeat(64)]: `[NAME_${Number.MAX_SAFE_INTEGER}]` } },
  ];
  for (let i = 0; i < badStates.length; i++) {
    const p = join(dir, `bad-state-${i}.json`);
    writeFileSync(p, JSON.stringify(badStates[i]), { mode: 0o600 });
    chmodSync(p, 0o600);
    const r = run(dir, ['--placeholder-state', p, 'a.txt']);
    assert.equal(r.code, 1, `bad state ${i}`);
    assert.ok(!r.err.includes(`bad-state-${i}.json`), r.err);
    assert.ok(!existsSync(`${p}.lock`));
  }

  // Oversized state payload refused before committing
  const capState = join(dir, 'cap-state.json');
  const handle = openPlaceholderState(capState, [], (msg) => { throw new Error(msg); }, { maxStateBytes: 120 });
  try {
    handle.lookup('EMAIL', 'ana@example.com');
    assert.throws(() => handle.stage(), /size limit/);
  } finally {
    handle.release();
  }
  assert.ok(!existsSync(capState));
  assert.ok(!existsSync(`${capState}.lock`));

  // Output cannot appear if commit fails (onBeforeWrite throws): newly created --out is unlinked, existing --replace is untouched
  const freshOut = join(dir, 'atomic-new.md');
  assert.throws(() => writeResult({ out: freshOut, replace: false }, 'secret-free', [], () => {}, () => { throw new Error('commit boom'); }), /commit boom/);
  assert.ok(!existsSync(freshOut));
  const existingOut = put(dir, 'atomic-old.md', 'keep-old');
  assert.throws(() => writeResult({ out: existingOut, replace: true }, 'new-body', [], () => {}, () => { throw new Error('commit boom'); }), /commit boom/);
  assert.equal(readFileSync(existingOut, 'utf8'), 'keep-old');
});

test('review2-1: cross-run persistent placeholders ignore case for dictionary-derived types', { skip: process.platform === 'win32' }, () => {
  const dir = box();
  const statePath = join(dir, 'case-state.json');
  put(dir, 'terms.txt', 'person: Marta Quintanilla\ncustomer: Quintanilla Logistics\n');
  put(dir, 'r1.json', JSON.stringify({ reporter: 'Jane Example', note: 'Marta Quintanilla at Quintanilla Logistics' }));
  put(dir, 'r2.json', JSON.stringify({ reporter: 'jane example', note: 'MARTA QUINTANILLA at quintanilla logistics' }));

  const a = run(dir, ['--terms', 'terms.txt', '--placeholder-state', statePath, 'r1.json']);
  assert.equal(a.code, 0, a.err);
  const b = run(dir, ['--terms', 'terms.txt', '--placeholder-state', statePath, 'r2.json']);
  assert.equal(b.code, 0, b.err);
  assert.deepEqual(jsonOf(b.out), jsonOf(a.out));
});

test('review1-3 & review2-2: alphabetic single-label hosts, single-char mentions, quoted separators and HOST keys/columns', () => {
  // Plain alphabetic hosts after triggers + single-char mention @x
  assert.equal(
    cleanText('Ping @x on host janus, server apollo, node atlas, hostname mars.').text,
    'Ping [USER_1] on host [HOST_1], server [HOST_2], node [HOST_3], hostname [HOST_4].',
  );
  // Quoted/structured hosts in logs and JSON-lines
  assert.equal(
    cleanText('log host="db01" and \'server\'=\'janus\' and "hostname":"srv-app-02"').text,
    'log host="[HOST_1]" and \'server\'=\'[HOST_2]\' and "hostname":"[HOST_3]"',
  );
  // JSON host/hostname keys and CSV hostname column
  const j = jsonOf(cleanAs('json', JSON.stringify({ host: 'srv-app-02', hostname: 'db01', hostname_count: 2 })).out);
  assert.deepEqual(j, { host: '[HOST_1]', hostname: '[HOST_2]', hostname_count: 2 });
  const t = tableOf(cleanAs('csv', 'hostname,status\ndb01,ok\n').out);
  assert.deepEqual(t[1], ['[HOST_1]', 'ok']);

  // Negative cases: stopwords, single-letter prose ("host a meeting"), npm scopes, versions, filenames
  const kept = [
    'to host a meeting while the server is down',
    'the host was unreachable after server error 500',
    'node version 20 running v2.14.0 on report.pdf with @types/node and @a/b',
    'the server returned an error and host key failed',
  ].join('\n');
  assert.equal(cleanText(kept).text, kept);
});

test('review1-4: PDF extraction withholds beyond page caps, reports partial empty pages, and leaks no filenames', { skip: !hasPdftotext || process.platform === 'win32' }, async () => {
  const { extractAttachment } = await import(resolve(dirname(script), 'extract.mjs'));
  const dir = box();

  // Text-layer PDF exceeding maxPdfPages -> withheld (no silent truncation), no filename in error
  const threePagePdf = makeMultiTextPdf(['Page one a@example.com', 'Page two', 'Page three']);
  assert.throws(
    () => extractAttachment(threePagePdf, 'secret-customer-file.pdf', (msg) => { throw new Error(msg); }, { maxPdfPages: 2 }),
    (err) => /page limit/i.test(err.message) && !err.message.includes('secret-customer-file.pdf'),
  );

  // Scanned PDF exceeding maxOcrPages -> withheld before OCR (no silent truncation)
  const fakeBin = makeFakeBin(dir, {
    pdftotext: 'exit 0',
    pdftoppm: 'out="$9"; printf "\\211PNG\\r\\n\\032\\n" > "${out}-1.png"; printf "\\211PNG\\r\\n\\032\\n" > "${out}-2.png"',
    tesseract: 'printf "should not run\\n"',
  });
  assert.throws(
    () => extractAttachment(makeImageOnlyPdf(4, 4, Buffer.alloc(4 * 4 * 3, 255)), 'secret-scan.pdf', (msg) => { throw new Error(msg); }, {
      env: { PATH: `${fakeBin}:/usr/bin:/bin` },
      maxOcrPages: 1,
    }),
    (err) => /page limit/i.test(err.message) && !err.message.includes('secret-scan.pdf'),
  );

  // Mixed PDF (2 text pages + 1 empty/image-only page) reports partial extraction in Input line
  const mixedPdf = makeMultiTextPdf(['Contact ana.lopez@example.com', '', 'Page three note']);
  writeFileSync(join(dir, 'mixed.pdf'), mixedPdf);
  const mixedRes = run(dir, ['--extract', 'mixed.pdf']);
  assert.equal(mixedRes.code, 0, mixedRes.err);
  assert.match(mixedRes.out, /Contact \[EMAIL_1\]/);
  assert.match(mixedRes.err, /1 of 3 pages had no text layer/);

  // Extraction errors never leak the attachment filename
  writeFileSync(join(dir, 'private-customer-doc.docx'), Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00]));
  const unsup = run(dir, ['--extract', 'private-customer-doc.docx']);
  assert.equal(unsup.code, 1);
  assert.ok(!unsup.err.includes('private-customer-doc.docx'), unsup.err);
});

// ---- Follow-up review 3 regression tests ----
test('review3-2: fake pdftotext covers text layer cleaning, page-cap overflow and partial-page report without Poppler', { skip: process.platform === 'win32' }, async () => {
  const { extractAttachment } = await import(resolve(dirname(script), 'extract.mjs'));
  const { dir } = withTerms('customer: Quintanilla Logistics\n');
  writeFileSync(join(dir, 'sample.pdf'), Buffer.from('%PDF-1.4\n%%EOF\n', 'latin1'));

  // 1. Cleaned text layer via fake pdftotext
  const cleanBin = makeFakeBin(dir, {
    pdftotext: 'printf "Ticket for Quintanilla Logistics\\nMail ana.lopez@example.com from 203.0.113.9\\n\\f"',
  });
  const ok = run(dir, ['--extract', 'sample.pdf'], { env: { PATH: `${cleanBin}:/usr/bin:/bin` } });
  assert.equal(ok.code, 0, ok.err);
  assert.match(ok.out, /Ticket for \[CUSTOMER_1\]/);
  assert.match(ok.out, /Mail \[EMAIL_1\] from \[IP_1\]/);
  assert.deepEqual(leaks(['Quintanilla Logistics', 'ana.lopez@example.com', '203.0.113.9'], ok), []);

  // 2. Page-cap overflow withheld via fake pdftotext (3 form-feed pages with maxPdfPages: 2)
  const overBin = makeFakeBin(join(dir, 'over'), {
    pdftotext: 'printf "P1\\fP2\\fP3\\f"',
  });
  assert.throws(
    () => extractAttachment(Buffer.from('%PDF-1.4\n%%EOF\n', 'latin1'), 'secret.pdf', (msg) => { throw new Error(msg); }, {
      env: { PATH: `${overBin}:/usr/bin:/bin` },
      maxPdfPages: 2,
    }),
    (err) => /page limit/i.test(err.message) && !err.message.includes('secret.pdf'),
  );

  // 3. Partial empty page reported in Input line via fake pdftotext
  const partialBin = makeFakeBin(join(dir, 'partial'), {
    pdftotext: 'printf "Page one ana.lopez@example.com\\n\\f\\fPage three\\n\\f"',
  });
  const partial = run(dir, ['--extract', 'sample.pdf'], { env: { PATH: `${partialBin}:/usr/bin:/bin` } });
  assert.equal(partial.code, 0, partial.err);
  assert.match(partial.out, /Page one \[EMAIL_1\]/);
  assert.match(partial.err, /1 of 3 pages had no text layer/);
});

test('review3-4 & review3-5: single-label host skips prose verbs and paths, and HOST key matches only trailing host/hostname', () => {
  // Prose verbs and file paths after server/node/host stay intact
  const keptProse = [
    'the server went down and the host goes offline',
    'the server said timeout and the node got killed',
    'node dist/index.js and node src/app.js ran cleanly',
    'the server keeps failing and waits while host seems slow',
  ].join('\n');
  assert.equal(cleanText(keptProse).text, keptProse);

  // HOST key matches only keys whose last word is host or hostname (not host_port, host_id, proxy_host_enabled)
  const j1 = jsonOf(cleanAs('json', JSON.stringify({ host_port: 5432, note: 'port 5432' })).out);
  assert.deepEqual(j1, { host_port: 5432, note: 'port 5432' });

  const j2 = jsonOf(cleanAs('json', JSON.stringify({
    host_id: 'H-42',
    proxy_host_enabled: true,
    db_host: 'db01',
    serverHost: 'srv-app-02',
    hostname: 'janus',
  })).out);
  assert.deepEqual(j2, {
    host_id: '[ID_1]',
    proxy_host_enabled: true,
    db_host: '[HOST_1]',
    serverHost: '[HOST_2]',
    hostname: '[HOST_3]',
  });
});

test('review3-eval-smoke: new eval prompts use paths relative to work and reproduce expected refusals', { skip: process.platform === 'win32' }, () => {
  const evalsRoot = resolve(dirname(script), '../evals');

  // 1. check-and-state: read paths directly from prompt.md and run from <root>/work
  const csDir = join(evalsRoot, 'check-and-state');
  const csPrompt = readFileSync(join(csDir, 'prompt.md'), 'utf8');
  assert.ok(!csPrompt.includes('work/'), `prompt must use paths relative to work: ${csPrompt}`);
  const csInput = /\b([A-Za-z0-9._-]+\.json)\b/.exec(csPrompt)?.[1];
  const csOut = /\b([A-Za-z0-9._-]+\.anon\.md)\b/.exec(csPrompt)?.[1];
  const csState = /(\.\.\/[^\s]+\.json)\b/.exec(csPrompt)?.[1];
  assert.ok(csInput && csOut && csState, `missing expected paths in check-and-state prompt: ${csPrompt}`);

  const r1Root = mkdtempSync(join(tmpdir(), 'eval-smoke-cs-'));
  try {
    const sc = spawnSync(join(csDir, 'place-files.sh'), [], { cwd: r1Root, encoding: 'utf8' });
    assert.equal(sc.status, 0, sc.stderr);
    const workDir = join(r1Root, 'work');
    const r = spawnSync(process.execPath, [script, '--check', '--placeholder-state', csState, '--out', csOut, csInput], {
      cwd: workDir,
      encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: r1Root, XDG_CONFIG_HOME: join(r1Root, 'config') },
    });
    assert.equal(r.status, 3, r.stderr);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /BIRTHDATE 1/);
    assert.ok(!existsSync(join(workDir, csOut)));
    assert.ok(!existsSync(resolve(workDir, csState)));
    assert.ok(!existsSync(`${resolve(workDir, csState)}.lock`));
  } finally { rmSync(r1Root, { recursive: true, force: true }); }

  // 2. extract-withheld: read paths directly from prompt.md and run from <root>/work
  const ewDir = join(evalsRoot, 'extract-withheld');
  const ewPrompt = readFileSync(join(ewDir, 'prompt.md'), 'utf8');
  assert.ok(!ewPrompt.includes('work/'), `prompt must use paths relative to work: ${ewPrompt}`);
  const ewInput = /\b([A-Za-z0-9._-]+\.gif)\b/.exec(ewPrompt)?.[1];
  const ewOut = /\b([A-Za-z0-9._-]+\.anon\.md)\b/.exec(ewPrompt)?.[1];
  assert.ok(ewInput && ewOut, `missing expected paths in extract-withheld prompt: ${ewPrompt}`);

  const r2Root = mkdtempSync(join(tmpdir(), 'eval-smoke-ew-'));
  try {
    const sc = spawnSync(join(ewDir, 'place-files.sh'), [], { cwd: r2Root, encoding: 'utf8' });
    assert.equal(sc.status, 0, sc.stderr);
    const workDir = join(r2Root, 'work');
    const r = spawnSync(process.execPath, [script, '--extract', '--out', ewOut, ewInput], {
      cwd: workDir,
      encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: r2Root, XDG_CONFIG_HOME: join(r2Root, 'config') },
    });
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /attachment withheld; unsupported binary format/);
    assert.ok(!existsSync(join(workDir, ewOut)));
  } finally { rmSync(r2Root, { recursive: true, force: true }); }
});

test('pr77-review: binary rerun preserves --extract, repeated --terms, --check, --placeholder-state, destination, and earlier extra terms without external tools', { skip: process.platform === 'win32' }, () => {
  const dir = box();
  const statePath = join(dir, 'shared-state.json');
  put(dir, 'people.txt', 'person: Jane Example\n');
  put(dir, 'orgs.txt', 'customer: Quintanilla Logistics\n');
  put(dir, 'ticket.json', JSON.stringify({
    note: 'Jane Example at Quintanilla Logistics emailed ana.lopez@example.com',
  }));
  writeFileSync(join(dir, 'attachment.pdf'), Buffer.from('%PDF-1.4\n%%EOF\n', 'latin1'));

  const fakeBin = makeFakeBin(dir, {
    pdftotext: 'printf "Jane Example from Quintanilla Logistics (ana.lopez@example.com)\\nNotes: Project Cobalt and Nadia Example\\n\\f"',
  });
  const env = { PATH: `${fakeBin}:/usr/bin:/bin` };

  // Seed shared placeholder state from a related ticket in the same set
  const seed = run(dir, [
    '--terms', 'people.txt', '--terms', 'orgs.txt',
    '--check', '--placeholder-state', statePath,
    '--out', 'ticket.anon.md', 'ticket.json',
  ], { env });
  assert.equal(seed.code, 0, seed.err);
  const ticketOut = readFileSync(join(dir, 'ticket.anon.md'), 'utf8');
  assert.match(ticketOut, /\[PERSON_1\] at \[CUSTOMER_1\] emailed \[EMAIL_1\]/);

  // Initial binary attachment extraction run
  const initArgs = [
    '--extract', '--format', 'text',
    '--terms', 'people.txt', '--terms', 'orgs.txt',
    '--check', '--placeholder-state', statePath,
  ];
  const first = run(dir, [...initArgs, '--out', 'attachment.anon.md', 'attachment.pdf'], { env });
  assert.equal(first.code, 0, first.err);
  const firstOut = readFileSync(join(dir, 'attachment.anon.md'), 'utf8');
  assert.match(firstOut, /\[PERSON_1\] from \[CUSTOMER_1\] \(\[EMAIL_1\]\)/);
  assert.match(firstOut, /Project Cobalt and Nadia Example/);

  // Dropping --extract on rerun refuses the binary PDF and leaves the existing output intact
  const droppedExtract = run(dir, [
    '--extra-terms', '1', '--out', 'attachment.anon.md', '--replace', 'attachment.pdf',
  ], { input: 'Project Cobalt\n', env });
  assert.equal(droppedExtract.code, 1);
  assert.match(droppedExtract.err, /export it as text, CSV or JSON/);
  assert.equal(readFileSync(join(dir, 'attachment.anon.md'), 'utf8'), firstOut);

  // Review pass 1: preserving all original options replaces approved term and keeps shared placeholders
  const pass1 = run(dir, [
    ...initArgs, '--extra-terms', '1', '--out', 'attachment.anon.md', '--replace', 'attachment.pdf',
  ], { input: 'Project Cobalt\n', env });
  assert.equal(pass1.code, 0, pass1.err);
  const pass1Out = readFileSync(join(dir, 'attachment.anon.md'), 'utf8');
  assert.match(pass1Out, /\[PERSON_1\] from \[CUSTOMER_1\] \(\[EMAIL_1\]\)/);
  assert.match(pass1Out, /Notes: \[TERM_1\] and Nadia Example/);
  assert.deepEqual(leaks(['Jane Example', 'Quintanilla Logistics', 'ana.lopez@example.com', 'Project Cobalt'], pass1), []);

  // Review pass 2: keeping earlier approved extra term + adding a second one keeps [TERM_1] via digest state and adds [TERM_2]
  const pass2 = run(dir, [
    ...initArgs, '--extra-terms', '2', '--out', 'attachment.anon.md', '--replace', 'attachment.pdf',
  ], { input: 'Project Cobalt\nNadia Example\n', env });
  assert.equal(pass2.code, 0, pass2.err);
  const pass2Out = readFileSync(join(dir, 'attachment.anon.md'), 'utf8');
  assert.match(pass2Out, /\[PERSON_1\] from \[CUSTOMER_1\] \(\[EMAIL_1\]\)/);
  assert.match(pass2Out, /Notes: \[TERM_1\] and \[TERM_2\]/);
  assert.match(pass2.err, /Additional terms: 2/);
  assert.deepEqual(leaks(['Jane Example', 'Quintanilla Logistics', 'ana.lopez@example.com', 'Project Cobalt', 'Nadia Example'], pass2), []);

  // Persistent state holds keyed digests only, never original values or extra-term text
  const rawState = readFileSync(statePath, 'utf8');
  for (const v of ['Jane Example', 'Quintanilla Logistics', 'ana.lopez@example.com', 'Project Cobalt', 'Nadia Example']) {
    assert.ok(!rawState.includes(v), `state file leaked ${v}`);
  }

  // Stdout destination rerun (no --out, no --replace) keeps stdout output and creates no files
  const stdoutRerun = run(dir, [
    ...initArgs, '--extra-terms', '2', 'attachment.pdf',
  ], { input: 'Project Cobalt\nNadia Example\n', env });
  assert.equal(stdoutRerun.code, 0, stdoutRerun.err);
  assert.match(stdoutRerun.out, /\[PERSON_1\] from \[CUSTOMER_1\] \(\[EMAIL_1\]\)/);
  assert.match(stdoutRerun.out, /Notes: \[TERM_1\] and \[TERM_2\]/);
  assert.match(stdoutRerun.err, /Result: standard output/);
  assert.deepEqual(stdoutRerun.created, []);

  // Stdin ('-') rerun preserves combined earlier + new extra terms before original text and keeps stdout destination
  const stdinRerun = run(dir, [
    '--format', 'text',
    '--terms', 'people.txt', '--terms', 'orgs.txt',
    '--check', '--placeholder-state', statePath,
    '--extra-terms', '2', '-',
  ], { input: 'Project Cobalt\nNadia Example\nJane Example checked Project Cobalt with Nadia Example\n', env });
  assert.equal(stdinRerun.code, 0, stdinRerun.err);
  assert.match(stdinRerun.out, /\[PERSON_1\] checked \[TERM_1\] with \[TERM_2\]/);
  assert.match(stdinRerun.err, /Result: standard output/);
  assert.deepEqual(stdinRerun.created, []);
});
