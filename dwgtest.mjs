import { readFileSync, writeFileSync } from 'node:fs';
import { LibreDwg } from '@mlightcad/libredwg-web';
const t0 = Date.now();
const lib = await LibreDwg.create();
console.log('init ms', Date.now()-t0);
for (const f of ['samples_test/example_2000.dwg','samples_test/example_2018.dwg']) {
  const buf = readFileSync(f);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset+buf.byteLength);
  const t = Date.now();
  try {
    const out = lib.dwg_write_dxf(ab);
    if (!out) { console.log(f, 'NULL'); continue; }
    const txt = Buffer.from(out).toString('utf8');
    console.log(f, 'dxf bytes', out.byteLength, 'ms', Date.now()-t, 'head:', JSON.stringify(txt.slice(0,80)));
    writeFileSync('/tmp/'+f.split('/').pop()+'.dxf', txt);
  } catch(e) { console.log(f, 'ERR', e.message); }
}
