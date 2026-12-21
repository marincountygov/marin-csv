/* Minimal OOXML writer: strings only, no formulas or implicit type conversion. */
(function (root) {
  'use strict';
  const XML_HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const SPREADSHEET_NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const OFFICE_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  // Keep worksheets below the ZIP32 size ceiling, with room for worst-case
  // DEFLATE overhead and the other small workbook parts. Never fall back to ZIP64.
  const MAX_WORKSHEET_XML_BYTES = 0xff000000;
  const PACKAGE_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';

  // OOXML uses _xHHHH_ escapes for XML-prohibited characters. Protect a literal
  // _xNNNN_ token from being interpreted as an OOXML control escape by Excel.
  function excelText(value) {
    return value
      .replace(/_x[0-9A-Fa-f]{4}_/g, (literal) => '_x005F_' + literal.slice(1))
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g,
        (char) => `_x${char.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}_`)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&apos;')
      .replace(/\r/g, '&#13;').replace(/\n/g, '&#10;').replace(/\t/g, '&#9;');
  }

  function columnRef(n) {
    let label = '';
    for (; n > 0; n = Math.floor((n - 1) / 26)) label = String.fromCharCode(65 + ((n - 1) % 26)) + label;
    return label;
  }

  const STATIC_PARTS = Object.freeze({
    '[Content_Types].xml': XML_HEADER +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      '</Types>',
    '_rels/.rels': XML_HEADER + `<Relationships xmlns="${PACKAGE_REL}">` +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      '</Relationships>',
    'xl/workbook.xml': XML_HEADER + `<workbook xmlns="${SPREADSHEET_NS}" xmlns:r="${OFFICE_REL}">` +
      '<sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': XML_HEADER + `<Relationships xmlns="${PACKAGE_REL}">` +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
      '</Relationships>',
    'xl/styles.xml': XML_HEADER + `<styleSheet xmlns="${SPREADSHEET_NS}">` +
      '<fonts count="1"><font><sz val="11"/><name val="Aptos"/></font></fonts>' +
      '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
      '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="1"><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>' +
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
      '</styleSheet>',
  });

  // Caller consumes this generator with a ReadableStream. It never assembles the
  // full CSV or worksheet XML into a single string in memory.
  async function* worksheetXml(rows, stats) {
    yield XML_HEADER + `<worksheet xmlns="${SPREADSHEET_NS}"><sheetData>`;
    let rowNo = 0;
    let text = '';
    for await (const row of rows) {
      rowNo += 1;
      text += `<row r="${rowNo}">`;
      for (let i = 0; i < row.length; i += 1) {
        const cellRef = columnRef(i + 1) + rowNo;
        // t=inlineStr and numFmtId=49 (Text) prevent Excel's type inference.
        // Inline text beginning with =, +, -, or @ is NOT a spreadsheet formula.
        text += `<c r="${cellRef}" s="0" t="inlineStr"><is><t xml:space="preserve">${excelText(row[i])}</t></is></c>`;
      }
      text += '</row>';
      stats.rows = rowNo;
      stats.maxColumns = Math.max(stats.maxColumns, row.length);
      if (text.length >= 65536) {
        yield text;
        text = '';
      }
    }
    if (text) yield text;
    yield '</sheetData></worksheet>';
  }

  function readableXml(rows, stats) {
    const encoder = new TextEncoder();
    const iterator = worksheetXml(rows, stats);
    let bytes = 0;
    return new ReadableStream({
      async pull(controller) {
        try {
          const {value, done} = await iterator.next();
          if (done) controller.close();
          else {
            const chunk = encoder.encode(value);
            bytes += chunk.byteLength;
            if (bytes > MAX_WORKSHEET_XML_BYTES) {
              throw new Error('Worksheet XML exceeds the Excel-compatible ZIP32 packaging limit. Split the CSV into smaller files.');
            }
            controller.enqueue(chunk);
          }
        } catch (error) {
          controller.error(error);
        }
      },
      async cancel() { if (typeof iterator.return === 'function') await iterator.return(); },
    });
  }

  const api = {STATIC_PARTS, excelText, columnRef, worksheetXml, readableXml};
  root.MarinXlsxCore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : globalThis);
