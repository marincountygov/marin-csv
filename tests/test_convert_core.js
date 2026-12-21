'use strict';
const assert = require('node:assert/strict');
const C = require('../assets/convert-csv-core.js');
const X = require('../assets/convert-xlsx-core.js');
const rows = (parts, sep = ',') => {
  const parser = new C.CsvParser(sep);
  return [...parts.flatMap((part) => [...parser.push(part)]), ...parser.finish()];
};
function mustFail(fn, text) { assert.throws(fn, (err) => err instanceof C.CsvError && err.message.includes(text)); }

assert.deepEqual(rows(['name,id\r\nAda,0001\r\nLin,0002\r\n']), [
  ['name', 'id'], ['Ada','0001'], ['Lin','0002']
]);
assert.deepEqual(rows(['"hello, wor','ld","line 1\r','\nline 2","he said ""hi"""\n']), [
  ['hello, world','line 1\r\nline 2','he said "hi"']
]);
assert.deepEqual(rows(['a,b\n\n"",\n']), [['a','b'], [''],['','']]);
assert.deepEqual(rows(['']), []);
assert.deepEqual(rows(['""']), [['']]);
assert.deepEqual(rows(['a,']), [['a','']]);
assert.deepEqual(rows(['a\r','\nb']), [['a'], ['b']]);
assert.deepEqual(rows(['a\r\nb']), [['a'], ['b']]);
assert.deepEqual(rows(['a\nb\r']), [['a'], ['b']]);
assert.deepEqual(rows(['a;b\nc;d'], ';'), [['a','b'],['c','d']]);
assert.deepEqual(rows(['a\tb\nc\td'], '\t'), [['a','b'],['c','d']]);
assert.deepEqual(rows(['a|b\nc|d'], '|'), [['a','b'],['c','d']]);
assert.deepEqual(rows(['=SUM(A1:A2),@1,+1,-1,000001,1E20,2026-12-18']), [
  ['=SUM(A1:A2)','@1','+1','-1','000001','1E20','2026-12-18']
]);
assert.equal(C.detectDelimiter('foo,bar\n1,2\n3,4'), ',');
assert.equal(C.detectDelimiter('foo;bar\n"a;b";c\n3;4'), ';');
assert.equal(C.detectDelimiter('foo\tbar\n1\t2'), '\t');
assert.equal(C.detectDelimiter('foo|bar\n1|2'), '|');
assert.equal(C.detectDelimiter('one_column\nnext'), ',');
mustFail(() => rows(['a,"b']), 'Unclosed quoted');
mustFail(() => rows(['abc"def']), 'Unexpected quote');
mustFail(() => rows(['"abc"zzz']), 'Unexpected character following');
mustFail(() => rows(['x'.repeat(32768)]), '32,767');
mustFail(() => rows(['a,'.repeat(16384)]), '16,384');
assert.equal(X.columnRef(1), 'A');
assert.equal(X.columnRef(26), 'Z');
assert.equal(X.columnRef(27), 'AA');
assert.equal(X.columnRef(16384), 'XFD');
assert.equal(X.excelText(' 00042 & <date> '), ' 00042 &amp; &lt;date&gt; ');
assert.equal(X.excelText('=HYPERLINK("a","b")'), '=HYPERLINK(&quot;a&quot;,&quot;b&quot;)');
assert.equal(X.excelText('line\r\nnext\tcell'), 'line&#13;&#10;next&#9;cell');
assert.equal(X.excelText('literal _x0041_'), 'literal _x005F_x0041_');
assert.equal(X.excelText('\u0001'), '_x0001_');
assert.equal(C.detectEncoding(new Uint8Array([0xff,0xfe,0x61,0x00])), 'utf-16le');
assert.equal(C.detectEncoding(new Uint8Array([0xfe,0xff,0x00,0x61])), 'utf-16be');
assert.equal(C.detectEncoding(new Uint8Array([0xef,0xbb,0xbf])), 'utf-8');
console.log('CSV parser and XLSX string writer tests: PASS');
