/**
 * csv.js -- a small RFC 4180 reader and writer for the `table` capability.
 *
 * PURE: strings in, strings out, no filesystem. That is what lets every quoting
 * rule be tested as a string without a temp folder, and what keeps the atomic
 * write and the lock in `supervisor/automation-table.js`, where they belong.
 *
 * WHY NOT A LIBRARY. The dialect is one page long, the tables are small, and the
 * value of owning it is the refusals: a ragged row, an unterminated quote or a
 * duplicate column name THROWS naming the line, because a parser that shrugs
 * turns a hand-edited table into silently shifted columns.
 *
 * THE RULES
 *   - Fields are text. There are no types, so `007` stays `007`.
 *   - A field with a comma, a quote, CR or LF is quoted; a quote inside is doubled.
 *   - The reader takes CRLF or LF between records and preserves whatever newline
 *     sits INSIDE quotes. The writer ends records with CRLF (the RFC's own, and
 *     what Excel writes).
 *   - The first record is the header and is required. Names are non-empty and unique.
 *   - Every record has exactly as many fields as the header.
 *   - A leading UTF-8 BOM (Excel's "CSV UTF-8") is stripped on read. The writer
 *     does not emit one, so a file this module wrote is plain UTF-8.
 *   - A blank line is skipped. Not ambiguous with an empty one-column value,
 *     because the writer quotes that as `""`.
 *
 * Cell text is never sanitised: a value starting with `=` is written as is, so a
 * spreadsheet program that opens the file may treat it as a formula. Changing
 * the data to prevent that would break every lookup on it.
 */

const BOM = '\uFEFF';

/** @returns {{ columns: string[], rows: Array<Record<string, string>> }} */
export function parseCsv(text) {
  if (typeof text !== 'string') throw new Error(`parseCsv needs a string, got ${typeof text}`);
  const records = readRecords(text.startsWith(BOM) ? text.slice(1) : text);
  if (records.length === 0) throw new Error('CSV has no header row (the file is empty)');

  const columns = records[0].fields;
  const seen = new Set();
  for (const name of columns) {
    if (name === '') throw new Error(`CSV header (line ${records[0].line}) has an empty column name`);
    if (seen.has(name)) throw new Error(`CSV header (line ${records[0].line}) has a duplicate column "${name}"`);
    seen.add(name);
  }

  const rows = records.slice(1).map((record) => {
    if (record.fields.length !== columns.length) {
      throw new Error(
        `CSV line ${record.line} has ${record.fields.length} field(s), the header has ${columns.length}`,
      );
    }
    return Object.fromEntries(columns.map((name, i) => [name, record.fields[i]]));
  });
  return { columns, rows };
}

/**
 * Split text into records of fields, skipping blank lines. Each record carries the
 * line number it STARTED on, for messages.
 */
function readRecords(text) {
  const records = [];
  let fields = [];
  let field = '';
  let inQuotes = false;
  let quoted = false; // this field was opened with a quote (so "" is a value, not nothing)
  let sawContent = false; // this record has any character at all
  let line = 1;
  let startLine = 1;

  const endField = () => { fields.push(field); field = ''; quoted = false; };
  const endRecord = () => {
    if (sawContent) {
      endField();
      records.push({ fields, line: startLine });
    }
    fields = [];
    field = '';
    quoted = false;
    sawContent = false;
  };

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 1; } else { inQuotes = false; }
      } else {
        if (ch === '\n') line += 1;
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      if (field !== '' || quoted) {
        throw new Error(`CSV line ${line}: a quote in the middle of a field (quote the whole field, and double any quote inside it)`);
      }
      if (!sawContent) startLine = line;
      inQuotes = true; quoted = true; sawContent = true;
    } else if (ch === ',') {
      if (!sawContent) startLine = line;
      sawContent = true;
      endField();
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      endRecord();
      line += 1;
      startLine = line;
    } else {
      if (quoted) throw new Error(`CSV line ${line}: text after a closing quote`);
      if (!sawContent) startLine = line;
      sawContent = true;
      field += ch;
    }
  }
  if (inQuotes) throw new Error(`CSV line ${startLine}: unterminated quote`);
  endRecord();
  return records;
}

/**
 * @param {string[]} columns
 * @param {Array<Record<string, string>>} rows - every value a string; a key the
 *   header lacks is refused rather than dropped, and a missing key is an empty field
 */
export function stringifyCsv(columns, rows) {
  if (!Array.isArray(columns) || columns.length === 0) throw new Error('a CSV needs a header with at least one column');
  const seen = new Set();
  for (const name of columns) {
    if (typeof name !== 'string' || name === '') throw new Error('a CSV column name must be a non-empty string');
    if (seen.has(name)) throw new Error(`duplicate column "${name}"`);
    seen.add(name);
  }
  const oneColumn = columns.length === 1;
  const lines = [columns.map((c) => cell(c, false)).join(',')];
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (!seen.has(key)) throw new Error(`row has column "${key}", which the header lacks (${columns.join(', ')})`);
    }
    lines.push(columns.map((name) => {
      const value = row[name] ?? '';
      if (typeof value !== 'string') {
        throw new Error(`column "${name}" must be a string, got ${value === null ? 'null' : typeof value}`);
      }
      return cell(value, oneColumn);
    }).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}

/** Quote when the text needs it; `forceIfEmpty` keeps an empty one-column value from becoming a blank line. */
function cell(value, forceIfEmpty) {
  if (value === '' && forceIfEmpty) return '""';
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}
