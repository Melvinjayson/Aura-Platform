/**
 * Small RFC-4180-style CSV reader for ledger and bank exports.
 * No dependency: bank exports are often Windows-1252/CRLF and the failure mode of a permissive
 * parser is silently shifted columns, which is worse than a clear error.
 */

export class CsvError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CsvError';
  }
}

export function parseCsv(text: string): string[][] {
  const input = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let fieldStarted = false;

  const endField = (): void => {
    row.push(field);
    field = '';
    fieldStarted = false;
  };
  const endRow = (): void => {
    endField();
    rows.push(row);
    row = [];
  };

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]!;

    if (quoted) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      if (fieldStarted) throw new CsvError('Quote inside an unquoted field');
      quoted = true;
      fieldStarted = true;
      continue;
    }
    if (ch === ',') {
      endField();
      continue;
    }
    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && input[i + 1] === '\n') i += 1;
      endRow();
      continue;
    }
    field += ch;
    fieldStarted = true;
  }

  if (quoted) throw new CsvError('Unclosed quoted field');
  if (fieldStarted || field.length > 0 || row.length > 0) endRow();

  return rows;
}

/** First row is the header; rejects duplicates and blank names so column mapping is unambiguous. */
export function parseCsvRecords(text: string): Array<Record<string, string>> {
  const rows = parseCsv(text);
  if (rows.length === 0) throw new CsvError('CSV has no header row');

  const header = rows[0]!.map((name) => name.trim());
  if (header.some((name) => name.length === 0)) throw new CsvError('CSV header has a blank column');
  if (new Set(header).size !== header.length) throw new CsvError('CSV header has duplicate columns');

  return rows.slice(1).map((cells, index) => {
    if (cells.length !== header.length) {
      throw new CsvError(
        `Row ${index + 2} has ${cells.length} columns, expected ${header.length}`,
      );
    }
    const record: Record<string, string> = {};
    header.forEach((name, column) => {
      record[name] = cells[column]!.trim();
    });
    return record;
  });
}
