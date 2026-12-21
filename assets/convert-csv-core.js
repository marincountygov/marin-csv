/* CSV parser for Marin CSV to Excel. No runtime dependencies or data normalization. */
(function (root) {
  'use strict';

  const MAX_ROWS = 1048576;
  const MAX_COLUMNS = 16384;
  const MAX_CELL_UNITS = 32767;
  const MAX_ROW_UNITS = 8 * 1024 * 1024;
  const DELIMITERS = {comma: ',', tab: '\t', semicolon: ';', pipe: '|'};

  class CsvError extends Error {
    constructor(message) { super(message); this.name = 'CsvError'; }
  }

  class CsvParser {
    constructor(delimiter) {
      if (!Object.values(DELIMITERS).includes(delimiter)) throw new CsvError('Invalid CSV delimiter.');
      this.delimiter = delimiter;
      this.state = 'start';
      this.field = '';
      this.fields = [];
      this.rowStarted = false;
      this.skipLF = false;
      this.rows = 0;
      this.maxColumns = 0;
      this.rowUnits = 0;
    }

    append(char) {
      this.field += char;
      this.rowUnits += char.length;
      if (this.field.length > MAX_CELL_UNITS) {
        throw new CsvError(`Row ${this.rows + 1}, column ${this.fields.length + 1} exceeds Excel's 32,767-character cell limit.`);
      }
      if (this.rowUnits > MAX_ROW_UNITS) {
        throw new CsvError(`Row ${this.rows + 1} exceeds this app's 8 MiB processing safety limit.`);
      }
    }

    endField() {
      this.fields.push(this.field);
      if (this.fields.length > MAX_COLUMNS) {
        throw new CsvError(`Row ${this.rows + 1} exceeds Excel's 16,384-column limit.`);
      }
      this.field = '';
      this.state = 'start';
      this.rowStarted = true;
    }

    endRow() {
      this.endField();
      this.rows += 1;
      if (this.rows > MAX_ROWS) {
        throw new CsvError(`CSV exceeds Excel's ${MAX_ROWS.toLocaleString('en-US')}-row worksheet limit.`);
      }
      const completed = this.fields;
      this.maxColumns = Math.max(this.maxColumns, completed.length);
      this.fields = [];
      this.rowUnits = 0;
      this.rowStarted = false;
      return completed;
    }

    *push(text) {
      for (let i = 0; i < text.length; i += 1) {
        const c = text[i];
        if (this.skipLF) {
          this.skipLF = false;
          if (c === '\n') continue;
        }
        if (this.state === 'quoted') {
          if (c === '"') this.state = 'afterQuote';
          else this.append(c);
          continue;
        }
        if (this.state === 'afterQuote') {
          if (c === '"') { this.append('"'); this.state = 'quoted'; continue; }
          if (c === this.delimiter) { this.endField(); continue; }
          if (c === '\r' || c === '\n') {
            if (c === '\r') this.skipLF = true;
            yield this.endRow();
            continue;
          }
          throw new CsvError(`Unexpected character following a quoted value at row ${this.rows + 1}, column ${this.fields.length + 1}.`);
        }
        if (c === this.delimiter) { this.endField(); continue; }
        if (c === '\r' || c === '\n') {
          if (c === '\r') this.skipLF = true;
          yield this.endRow();
          continue;
        }
        if (c === '"') {
          if (this.state !== 'start') {
            throw new CsvError(`Unexpected quote inside an unquoted value at row ${this.rows + 1}, column ${this.fields.length + 1}.`);
          }
          this.state = 'quoted';
          this.rowStarted = true;
          continue;
        }
        this.state = 'unquoted';
        this.rowStarted = true;
        this.append(c);
      }
    }

    *finish() {
      if (this.state === 'quoted') {
        throw new CsvError(`Unclosed quoted value at row ${this.rows + 1}, column ${this.fields.length + 1}.`);
      }
      if (this.rowStarted) yield this.endRow();
    }
  }

  /** Select a delimiter by consistent columns across records, ignoring quoted separators. */
  function detectDelimiter(sample) {
    const scores = Object.values(DELIMITERS).map((delimiter, priority) => {
      const counts = [];
      let quoted = false;
      let fieldStart = true;
      let columns = 1;
      let hasChars = false;
      for (let i = 0; i < sample.length && counts.length < 30; i += 1) {
        const c = sample[i];
        if (c === '"') {
          if (quoted && sample[i + 1] === '"') { i += 1; continue; }
          if (quoted) { quoted = false; continue; }
          if (fieldStart) { quoted = true; hasChars = true; continue; }
        }
        if (quoted) continue;
        if (c === delimiter) { columns += 1; fieldStart = true; hasChars = true; continue; }
        if (c === '\r' || c === '\n') {
          if (hasChars) counts.push(columns);
          if (c === '\r' && sample[i + 1] === '\n') i += 1;
          columns = 1; fieldStart = true; hasChars = false;
        } else {
          fieldStart = false; hasChars = true;
        }
      }
      if (hasChars && counts.length < 30) counts.push(columns);
      const multi = counts.filter((n) => n > 1);
      if (!multi.length) return {delimiter, score: 0, priority};
      const frequencies = new Map();
      for (const n of counts) frequencies.set(n, (frequencies.get(n) || 0) + 1);
      const [width, frequency] = [...frequencies].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0];
      // Prefer consistent, multi-column records; penalize delimiters occurring in unrelated text.
      const score = width > 1 ? frequency * 100 + width * 2 - (counts.length - frequency) * 80 : 0;
      return {delimiter, score, priority};
    });
    scores.sort((a, b) => b.score - a.score || a.priority - b.priority);
    return scores[0].score > 0 ? scores[0].delimiter : ',';
  }

  function detectEncoding(bytes) {
    if (bytes.length >= 2 && bytes[0] === 0xFF && bytes[1] === 0xFE) return 'utf-16le';
    if (bytes.length >= 2 && bytes[0] === 0xFE && bytes[1] === 0xFF) return 'utf-16be';
    return 'utf-8';
  }

  function decodingError(encoding) {
    return new CsvError(`File is not valid ${encoding.toUpperCase()} text. Re-save it as UTF-8 CSV and retry. No replacement characters were introduced.`);
  }

  /** Decode in chunks, with fatal errors rather than Unicode replacement. */
  async function* decodedChunks(file, encoding, onProgress) {
    const reader = file.stream().getReader();
    // marin-shared-helpers: allow strict streaming decoding prevents silent Windows-1252 fallback and whole-file buffering.
    const decoder = new TextDecoder(encoding, {fatal: true});
    let processed = 0;
    try {
      while (true) {
        const {done, value} = await reader.read();
        if (done) break;
        processed += value.byteLength;
        let text;
        try { text = decoder.decode(value, {stream: true}); }
        catch { throw decodingError(encoding); }
        if (text) yield text;
        onProgress?.(processed, file.size);
      }
      let last;
      try { last = decoder.decode(); }
      catch { throw decodingError(encoding); }
      if (last) yield last;
      onProgress?.(file.size, file.size);
    } finally {
      reader.releaseLock();
    }
  }

  async function inputSettings(file, mode) {
    const bytes = new Uint8Array(await file.slice(0, 65536).arrayBuffer());
    const encoding = detectEncoding(bytes);
    // marin-shared-helpers: allow strict streaming decoding prevents silent Windows-1252 fallback and whole-file buffering.
    const decoder = new TextDecoder(encoding, {fatal: true});
    let sample;
    try { sample = decoder.decode(bytes, {stream: true}); }
    catch { throw decodingError(encoding); }
    const delimiter = mode === 'auto' ? detectDelimiter(sample) : DELIMITERS[mode];
    if (!delimiter) throw new CsvError('Invalid delimiter selection.');
    return {encoding, delimiter};
  }

  async function* parseFile(file, settings, onProgress) {
    const parser = new CsvParser(settings.delimiter);
    for await (const text of decodedChunks(file, settings.encoding, onProgress)) {
      yield* parser.push(text);
    }
    yield* parser.finish();
  }

  const api = {CsvParser, CsvError, MAX_ROWS, MAX_COLUMNS, MAX_CELL_UNITS,
    DELIMITERS, detectDelimiter, detectEncoding, inputSettings, parseFile};
  root.MarinCsvCore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : globalThis);
