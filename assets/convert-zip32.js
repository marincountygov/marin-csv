/* App-owned ZIP32 writer. No ZIP64, data descriptors, or external dependencies. */
(function (root) {
  'use strict';
  const LIMIT = 0xfffffffe; // 0xffffffff is reserved for ZIP64.
  const MAX_ARCHIVE = 2 * 1024 * 1024 * 1024;
  const enc = new TextEncoder();
  const table = Uint32Array.from({length: 256}, (_, index) => {
    let n = index;
    for (let i = 0; i < 8; i++) n = (n >>> 1) ^ ((n & 1) ? 0xedb88320 : 0);
    return n >>> 0;
  });
  function crcUpdate(crc, bytes) {
    for (const byte of bytes) crc = (crc >>> 8) ^ table[(crc ^ byte) & 255];
    return crc >>> 0;
  }
  function header(size, signature) {
    const bytes = new Uint8Array(size);
    const view = new DataView(bytes.buffer);
    view.setUint32(0, signature, true);
    return {bytes, u16: (i, n) => view.setUint16(i, n, true), u32: (i, n) => view.setUint32(i, n, true)};
  }
  function compression() {
    try { return new CompressionStream('deflate-raw'); }
    catch { return null; } // ZIP method 0 is valid, including inside XLSX.
  }
  class Zip32 {
    constructor(mime = 'application/zip') {
      this.mime = mime; this.parts = []; this.directory = []; this.offset = 0; this.directorySize = 0; this.names = new Set(); this.closed = false;
    }
    async add(name, content, {compress = false} = {}) {
      if (this.closed || this.directory.length >= 65534) throw new Error('ZIP entry limit exceeded.');
      if (this.names.has(name)) throw new Error('Duplicate ZIP entry.');
      const filename = enc.encode(name);
      if (!filename.length || filename.length > 65535) throw new Error('Invalid ZIP filename.');
      const source = typeof content === 'string' ? new Blob([content]).stream() : content instanceof Blob ? content.stream() : content;
      const codec = compress ? compression() : null;
      let size = 0, crc = 0xffffffff;
      const meter = new TransformStream({transform(chunk, controller) {
        size += chunk.byteLength;
        if (size > LIMIT) throw new Error('Entry exceeds the ZIP32 size limit. Split the CSV.');
        crc = crcUpdate(crc, chunk); controller.enqueue(chunk);
      }});
      const stream = source.pipeThrough(meter);
      const output = codec ? stream.pipeThrough(codec) : stream;
      const reader = output.getReader();
      let compressedSize = 0;
      const chunks = [];
      try {
        for (;;) {
          const {done, value} = await reader.read();
          if (done) break;
          compressedSize += value.byteLength;
          if (compressedSize > MAX_ARCHIVE || compressedSize + this.offset > MAX_ARCHIVE) throw new Error('ZIP exceeds the 2 GiB output safety limit. Convert smaller batches.');
          chunks.push(value);
        }
      } catch (error) { await reader.cancel(error).catch(() => {}); throw error; }
      finally { reader.releaseLock(); }
      crc = (crc ^ 0xffffffff) >>> 0;
      const flag = 0x800, method = codec ? 8 : 0, version = 20;
      const date = 0x21; // 1980-01-01, reproducible and valid DOS date.
      const local = header(30, 0x04034b50), central = header(46, 0x02014b50);
      local.u16(4, version); local.u16(6, flag); local.u16(8, method); local.u16(12, date);
      local.u32(14, crc); local.u32(18, compressedSize); local.u32(22, size); local.u16(26, filename.length);
      central.u16(4, version); central.u16(6, version); central.u16(8, flag); central.u16(10, method); central.u16(14, date);
      central.u32(16, crc); central.u32(20, compressedSize); central.u32(24, size); central.u16(28, filename.length); central.u32(42, this.offset);
      const next = this.offset + 30 + filename.length + compressedSize;
      const directorySize = this.directorySize + 46 + filename.length;
      if (next + directorySize + 22 > MAX_ARCHIVE) throw new Error('ZIP exceeds the 2 GiB output safety limit. Convert smaller batches.');
      // Commit only after the entire entry is validated, so a failed CSV never contributes a partial workbook.
      this.parts.push(local.bytes, filename, new Blob(chunks));
      this.directory.push(central.bytes, filename); this.offset = next; this.directorySize = directorySize;
      this.names.add(name);
    }
    finish() {
      if (this.closed) throw new Error('ZIP already closed.');
      this.closed = true;
      const end = header(22, 0x06054b50), count = this.names.size;
      end.u16(8, count); end.u16(10, count); end.u32(12, this.directorySize); end.u32(16, this.offset);
      return new Blob([...this.parts, ...this.directory, end.bytes], {type: this.mime});
    }
  }
  root.MarinZip32 = {Zip32, crcUpdate};
  if (typeof module !== 'undefined' && module.exports) module.exports = root.MarinZip32;
})(typeof self !== 'undefined' ? self : globalThis);
