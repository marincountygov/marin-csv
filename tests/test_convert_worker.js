'use strict';
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const assert=require('node:assert/strict');
const ROOT=path.join(__dirname,'..');
const context={Blob,File,TextEncoder,TextDecoder,ReadableStream,WritableStream,TransformStream,
  CompressionStream,DecompressionStream,Uint8Array,Uint16Array,Uint32Array,DataView,URL,
  Response,Promise,Date,Map,Set,Array,Object,String,Math,Number,BigInt,Error,Symbol,
  setTimeout,clearTimeout,structuredClone,crypto:globalThis.crypto,
  postMessage(msg){this.messages.push(msg)},messages:[]};
context.self=context;context.globalThis=context;
const sandbox=vm.createContext(context);
context.importScripts=(...scripts)=>{
  const current=context.currentScript || 'assets/convert-worker.js';
  for(const relative of scripts){
    const resolved=path.normalize(path.join(path.dirname(current),relative));
    const file=path.join(ROOT,resolved);
    context.currentScript=resolved;
    vm.runInContext(fs.readFileSync(file,'utf8'),sandbox,{filename:file});
    context.currentScript=current;
  }
};
vm.runInContext(fs.readFileSync(path.join(ROOT,'assets/convert-worker.js'),'utf8'),sandbox,{filename:'convert-worker.js'});
const source=[
  new File(['id,value,date,formula,quoted,notes,unicode,underscore\r\n0000123,1E20,12/18/2026,"=SUM(1,2)","with, comma","line 1\r\nline 2",Élève,_x0041_\r\n'], 'accounts.csv'),
  new File(['id,identifier\n000009,999999999999999999999\n'], 'accounts.CSV'),
  new File(['name;code\n"A;B";0004\n'], 'semicolon.csv'),
  new File(['good,bad\n"unclosed,xxx\n'], 'invalid.csv'),
  new File([''], 'empty.csv'),
  new File([Buffer.from('h\tv\r\nZ\t0001\r\n', 'utf16le').subarray(0)], 'utf16.csv')
];
// Force an explicit UTF-16 BOM for last fixture.
source[5] = new File([Buffer.from([0xff,0xfe]),Buffer.from('h\tv\r\nZ\t0001\r\n','utf16le')],'utf16.csv');
// Exercise multiple streaming XML chunks, not just small single-chunk worksheets.
source.push(new File(['id,description\n', ...Array.from({length: 3000}, (_, i) => `${String(i).padStart(6, '0')},Sample text ${i}\n`)], 'streamed.csv'));
const awaited= new Promise((resolve,reject)=>{
 const orig=context.postMessage.bind(context);
 const timeout = setTimeout(()=>reject(new Error('Timeout waiting for conversion')),30000);
 context.postMessage=(m)=>{
   orig(m);
   if(m.type==='complete') { clearTimeout(timeout); resolve(m); }
   if(m.type==='fatal') { clearTimeout(timeout); reject(new Error(m.message)); }
 };
});
context.onmessage({data:{type:'convert',files:source,delimiterMode:'auto'}});
awaited.then(async(result)=>{
 console.log(result.results.map(x=>`${x.name}: ${x.status}${x.message?' '+x.message:''}`).join('\n'));
 assert.equal(result.successCount,6);
 assert.equal(result.errorCount,1);
 assert(result.blob instanceof Blob);
 if(process.env.CSV_XLSX_TEST_ZIP) fs.writeFileSync(process.env.CSV_XLSX_TEST_ZIP,Buffer.from(await result.blob.arrayBuffer()));
 console.log('Saved final ZIP: '+result.blob.size+' bytes');
}).catch((e)=>{console.error(e);process.exitCode=1});
