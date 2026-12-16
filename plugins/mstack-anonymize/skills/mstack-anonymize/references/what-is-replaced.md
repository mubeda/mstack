# What is replaced, and what is not

Read this when the user asks what a result covers, what can still be in it, how to write the terms file, or whether the result is anonymous. The word lists themselves are in `scripts/anonymize.mjs`; this file describes them.

## Three ways a value is found

| Way | What it finds | Placeholder types |
|---|---|---|
| The terms file | Every term the user listed, as a whole word, in any case (including hyphen and underscore spelling in filenames) | `PERSON`, `CUSTOMER`, `COMPANY`, `TERM` |
| The name of a column or a JSON key | Every value under a name that means a person, a customer, a company, a host (a name ending in `host` or `hostname`), an e-mail address, a phone number, a postal address or a part of it, a birth date, an identifier or number, a user name, a credential or a money amount, plus `fromString` and `toString` in JSON change history items whose `field` is `assignee`, `reporter` or `creator` | `NAME`, `COMPANY`, `HOST`, `EMAIL`, `PHONE`, `ADDRESS`, `BIRTHDATE`, `ID`, `USER`, `SECRET`, `AMOUNT` |
| The form of the value, anywhere | E-mail addresses; user mentions (`@name` including single-character handles, `[~name]`, `[~accountid:...]`); phone numbers in international form, grouped by spaces or hyphens, or with a leading-0 prefix followed by a single space, hyphen or `/` and at least 5 digits; card numbers that pass the Luhn check and have the first digits and the length of a large card scheme (Visa, Mastercard, American Express, Diners, Discover, JCB, UnionPay, Maestro); IBANs with right check digits; IPv4 and IPv6 addresses; URLs; dotted host names and single-label host names after `host`, `server`, `node` or `hostname` (including quoted or `:`/`=` separators, excluding paths with `/` and a fixed prose stopword list; residual prose words outside that list can still match); the user name in a home path; credentials (key blocks, bearer tokens, web tokens, tokens with a known prefix, the value after a key such as password, token or API key); amounts with a currency sign or code, with a sign and with spaces between groups of three; a number, or a code with a digit or in capitals (one letter is enough; `I`, and `BY` and `WHEN` as in `ORDER BY` and `CASE WHEN`, are kept), after a word such as order, ticket, invoice, account or customer; a code of capital letters, a hyphen and digits; a date after a word that means born | `EMAIL`, `PHONE`, `CARD`, `IBAN`, `IP`, `URL`, `HOST`, `USER`, `SECRET`, `AMOUNT`, `ID`, `BIRTHDATE` |

- Column names, key names and trigger words are known in English, German and Spanish. A name is split into words and matched by whole words: `customer_name` and `customerEmail` match, `product_name`, `filename` and `email_status` do not.
- When two ways find the same value, the terms file wins, then the column or key, then the form.
- A value replaced because of its column or key (including `fromString` and `toString` in JSON person-history items regardless of key order) is also replaced, as a whole word, wherever else it stands in the same input, including hyphen and underscore forms in attachment filenames. That is how a customer's name in a free-text column or attachment filename is caught without a terms file. It holds for short values too: an identifier `42` is then also replaced where `42` is a quantity. A value that is only digits is not taken out of a longer number, so `11` leaves `2026-11-17`, `08:11:02` and `3.11.2` as they are. A comma does not make a longer number: in `11,5` the `11` is replaced, because a comma also separates the identifiers of a list.
- A match that holds a smaller one takes its place, so a term inside an e-mail address or a token does not leave the rest of it visible.
- A value keeps the type it got first, so the same value under two columns has one placeholder.
- The same value has the same placeholder everywhere in one result. By default two runs do not share placeholders, and no file links a placeholder to its original. With opt-in `--placeholder-state '<file>'`, separate runs share placeholders through HMAC-SHA256 digests with a local 32-byte secret stored in that file, with no original values and no reverse map.
- The first row of a table is taken as its header only when none of its cells is a number, a date or a value that would be replaced. Otherwise every row is data, the columns are called "Column 1", "Column 2", and no column is replaced whole.
- Conservative rules can produce false positives so identifying values are not missed: after `Bearer` the next word is always replaced, also in ordinary text ("Bearer token"), and a word in capitals after a trigger word is replaced even when it is no code ("ORDER CONFIRMED" in a heading written in capitals). For `@` mentions, only npm scoped packages (`@scope/pkg`) and a fixed list of CSS/JSDoc directives (such as `@media`, `@import`, `@param`, `@return`, `@override`) are kept; other `@` code annotations or decorators (such as `@Test`, `@Autowired` or `@pytest.fixture`) can still be replaced as `USER` mentions, and a real handle matching a kept directive word is not matched by form. For single-label host names after `host`, `server`, `node` or `hostname`, paths with `/`, version tokens, single-letter words and a fixed prose stopword list are skipped, but ordinary prose words outside that stopword list can still be replaced as `HOST` false positives.

## What stays in the result

- A name of a person or a company in free text that is in no named column or key and not in the terms file.
- Dates, except birth dates. Order dates and timestamps are kept.
- Numbers without a trigger word: quantities, measurements, bare numbers. A plain word after a trigger word stays too ("order confirmed").
- A token after the word `Basic` that stands alone, without an `Authorization` key in front, when it is shorter than 16 characters and holds no digit.
- File names without learned or terms-file names (such as `report.pdf`), version numbers (such as `v2.14.0` or `2.14.0.1`), npm scoped packages (such as `@types/node`), bare single-label host names without a trigger word, and well-known technical names that look like a code, such as `UTF-8` or `SHA-256`.
- A phone number written without any grouping, grouped by dots only, or having fewer than 5 digits after a leading-0 prefix separator.
- What only a reader can know: a job title that points at one person, a rare illness, a nickname, a description of a place.
- The path of the result file, as the user gave it. A file named after a customer keeps that name on disk.

A column whose name the script does not know is still cleaned by form and by terms, cell by cell.

## Opt-in modes and limits

- **Attachment extraction (`--extract`).** Off by default. Without `--extract`, PDF and image files are refused as before. With `--extract`, the script verifies a supported file signature (PDF, PNG, JPEG, TIFF, WebP), enforces size (50 MiB) and page limits (100 PDF text pages, 20 OCR pages), extracts text locally with `pdftotext` (falling back to `pdftoppm` and `tesseract` when a PDF has no text layer) or `tesseract` for images using argument arrays, no shell, timeouts and a private temporary folder, and writes cleaned Markdown only. Originals and image metadata are always withheld. Missing tools, tool failures, unsupported formats (such as Office files or GIFs), cap overflows or empty extracted text withhold the attachment and exit 1 without printing tool stderr or attachment filenames. Mixed PDFs that combine text pages and image-only pages are extracted via `pdftotext` only, and the report states how many pages had no text layer.
- **Deterministic post-check (`--check`).** Off by default. Requires at least one readable valid UTF-8 terms file (via repeatable `--terms` or the default path) with zero skipped or malformed lines. After reading any piped standard input (`-` or `--extra-terms`), missing, unreadable, invalid UTF-8 or skipped lists fail closed with exit 3 and counts only before any file input, output, state file or lock file is opened. After rendering, `--check` scans the rendered Markdown output for remaining form-rule matches and whole-word, case-insensitive deny-list terms while ignoring exact placeholder tokens. When `--placeholder-state` is active, a temporary lock is held while state is read and released on refusal, with no output, no stdout and no state change, printing counts per kind only to standard error and exiting 3.
- **Persistent placeholder state (`--placeholder-state '<file>'`).** Off by default. Uses HMAC-SHA256 with a 32-byte random secret kept in the same private file (16 MiB cap) to assign consistent placeholders across separate runs without storing original values or a reverse map. Dictionary-derived types (`NAME`, `PERSON`, `CUSTOMER`, `COMPANY`, `TERM`) are lowercased before hashing so mixed-case variants across runs keep one placeholder. Refused inside any Git work tree or repository and on platforms without POSIX owner and mode checks (including Windows). Requires current-user ownership and mode `0600`, creates new files exclusively, locks via sibling `<file>.lock`, replaces the state file via temp-file fsync and rename before writing output bytes, and rejects symlinks, hard links, corrupt or inconsistent state files, and output aliases against both the state file and its `.lock` file. An interrupted run can leave a stale `.lock` file that the user inspects and removes manually after confirming no run is active. Full OS power-loss durability (parent-directory and output-file fsync) is not guaranteed.
- **No measured framework benefit.** These options add deterministic local capabilities for ticket and attachment workflows. No measured framework improvement is claimed.

## The terms file

One file for the user, outside every repository: `anonymize-terms.txt` in the folder `mstack` of the user's configuration folder. `--print-terms-path` prints the full path. `--terms '<file>'` uses another file for one run and can be repeated to apply several deny lists together.

```text
# one term per line; a line that starts with # is a comment
customer: Lakeside Example Traders
company: Example Holdings
person: Jane Example
Project Bluebird
```

A term without a type gets the placeholder `TERM`. A line with a type the script does not know is skipped and counted in the report. The file holds real names, so it is the user's to write and to keep; the agent never opens it.

## Not anonymous in the legal sense

Replacing values with placeholders that stay the same for the same value is pseudonymisation. The European Data Protection Board's Guidelines 01/2025 on pseudonymisation treat such data as information on an identifiable person, as long as it can be attributed to a person with additional information. The Article 29 Working Party's Opinion 05/2014 says that pseudonymisation is not a method of anonymisation: it lowers the link to a person and is a useful security measure. So a result of this skill lowers what a model or a reader sees, and can still be personal data. Whether it may be shared is the user's decision, and for a legal answer the user asks whoever is responsible for data protection at their organization.
