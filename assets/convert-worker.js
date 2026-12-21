/* All CSV parsing, workbook generation, and ZIP assembly happens off the UI thread. */
'use strict';
importScripts('./convert-zip32.js', './convert-csv-core.js', './convert-xlsx-core.js');

const EXCEL_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const MAX_FILES = 500;
const MAX_FILE_BYTES = 200 * 1024 * 1024;
const MAX_TOTAL_BYTES = 750 * 1024 * 1024;

function safeWorkbookName(name, used) {
  const base = String(name || 'data.csv')
    .replace(/\.csv$/i, '')
    .replace(/[\\/:*?"<>|\u0000-\u001F\u007F]/g, '_')
    .replace(/[. ]+$/g, '')
    .slice(0, 150).replace(/[. ]+$/g, '') || 'data';
  let stem = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(base) ? `_${base}` : base;
  let candidate = `${stem}.xlsx`;
  let suffix = 2;
  while (used.has(candidate.toLocaleLowerCase('en-US'))) {
    candidate = `${stem} (${suffix++}).xlsx`;
  }
  used.add(candidate.toLocaleLowerCase('en-US'));
  return candidate;
}

async function makeWorkbook(file, mode, onProgress) {
  const settings = await MarinCsvCore.inputSettings(file, mode);
  const writer = new MarinZip32.Zip32(EXCEL_MIME);
  for (const [name, content] of Object.entries(MarinXlsxCore.STATIC_PARTS)) {
    await writer.add(name, content);
  }
  const stats = {rows: 0, maxColumns: 0};
  const rows = MarinCsvCore.parseFile(file, settings, onProgress);
  await writer.add('xl/worksheets/sheet1.xml', MarinXlsxCore.readableXml(rows, stats), {compress: true});
  return {blob: writer.finish(), stats, delimiter: settings.delimiter, encoding: settings.encoding};
}

let running = false;
self.onmessage = async (event) => {
  const message = event.data;
  if (message?.type !== 'convert' || running) return;
  running = true;
  const {files, delimiterMode} = message;
  try {
    if (!Array.isArray(files) || files.length === 0 || files.length > MAX_FILES) {
      throw new Error(`Choose between 1 and ${MAX_FILES} CSV files.`);
    }
    if (files.some((file) => !(file instanceof Blob) || file.size > MAX_FILE_BYTES)) {
      throw new Error('A file exceeds the 200 MiB per-file safety limit.');
    }
    if (files.reduce((sum, file) => sum + file.size, 0) > MAX_TOTAL_BYTES) {
      throw new Error('Files exceed the 750 MiB total safety limit.');
    }
    const archive = new MarinZip32.Zip32();
    const usedNames = new Set();
    const results = [];
    let complete = 0;
    let succeeded = 0;
    for (const file of files) {
      const id = complete;
      self.postMessage({type: 'file-start', id, name: file.name});
      let lastReport = 0;
      try {
        const {blob, stats, delimiter, encoding} = await makeWorkbook(file, delimiterMode, (bytes, total) => {
          const now = Date.now();
          if (bytes === total || now - lastReport > 150) {
            lastReport = now;
            self.postMessage({type: 'file-progress', id, bytes, total});
          }
        });
        const output = safeWorkbookName(file.name, usedNames);
        // XLSX is itself a ZIP. Storing it avoids redundant compression.
        await archive.add(output, blob);
        results.push({name: file.name, status: 'ok', output, rows: stats.rows,
          columns: stats.maxColumns, delimiter, encoding});
        succeeded += 1;
        self.postMessage({type: 'file-done', id, output, rows: stats.rows,
          columns: stats.maxColumns, delimiter, encoding});
      } catch (error) {
        // Never include partial or invalid XLSX files in the completed archive.
        const message = error instanceof Error ? error.message : String(error);
        results.push({name: file.name, status: 'error', message});
        self.postMessage({type: 'file-error', id, message});
      }
      complete += 1;
      self.postMessage({type: 'overall-progress', completed: complete, total: files.length});
    }
    if (succeeded === 0) {
      self.postMessage({type: 'complete', results, successCount: 0, errorCount: results.length});
      return;
    }
    self.postMessage({type: 'packaging'});
    self.postMessage({type: 'complete', blob: archive.finish(), results,
      successCount: succeeded, errorCount: results.length - succeeded});
  } catch (error) {
    self.postMessage({type: 'fatal', message: error instanceof Error ? error.message : String(error)});
  } finally {
    running = false;
  }
};
