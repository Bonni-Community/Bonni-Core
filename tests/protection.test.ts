import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {gzipSync} from 'node:zlib';
import {CountryIndex,canonicalAddress} from '../apps/backend/dist/core/http/country-index.js';
import {LoginProtection} from '../apps/backend/dist/core/http/login-protection.js';

const a='192.0.2.1',b='198.51.100.10',c='203.0.113.1';
async function sample(){
 let time=1000000;
 const dir=await mkdtemp(join(tmpdir(),'bonni-regions-'));
 const file=join(dir,'regions.csv.gz'),index=new CountryIndex();
 try{
   await writeFile(file,gzipSync('192.0.2.0,192.0.2.255,DE\n"198.51.100.0","198.51.100.255","FR"\n2001:db8::,2001:db8::ffff,FR\n'));
   await index.load(file);
 }finally{await rm(dir,{recursive:true,force:true})}
 assert.equal(index.state,'ready');
 const g=new LoginProtection(index,()=>time);
 const advance=(v:number)=>{time+=v};
 const finish=(ip:string,name:string,status:number)=>g.begin(ip,'login',name).finish(status);
 const retry=(ip:string,name:string)=>g.begin(ip,'login',name).retry;
 const learn=()=>{for(let i=0;i<5;i++){finish(a,'lokal',200);advance(61000)}};
 return {index,g,finish,advance,retry,learn};
}
test('Lokale Länderdaten prüfen IPv4, IPv6, private Adressen und fehlende Zuordnung',async()=>{
 const {index}=await sample();
 assert.equal(index.lookup(a),'DE');assert.equal(index.lookup('2001:db8::1'),'FR');
 assert.equal(index.lookup(c),undefined);assert.equal(index.lookup('192.168.10.3'),undefined);
 assert.equal(canonicalAddress('::ffff:c000:201'),a);
 assert.equal(canonicalAddress('kein host'),'unknown');
 await index.load('/nonexistent/bonni-test.csv');assert.equal(index.state,'error');assert.equal(index.lookup(a),undefined);
});
test('Fünf Fehler begrenzen nur Konto und IP. Die Frist verlängert sich durch Abweisung nicht.',async()=>{
 const {finish,g,retry,advance}=await sample();
 for(let i=0;i<5;i++)finish(a,'Konto',401);
 assert.equal(retry('::ffff:192.0.2.1',' konto '),120);assert.equal(retry(b,'Konto'),0);assert.equal(retry(a,'anders'),0);
 assert.equal(g.snapshot().active,1);advance(90000);finish(a,'Konto',401);assert.equal(retry(a,'Konto'),30);
 advance(30000);assert.equal(retry(a,'Konto'),0);
 assert.doesNotMatch(JSON.stringify(g.snapshot()),/192\.0|Konto|hash/i);
});
test('Erfolgreiche Anmeldung und Systemfehler lösen keine Anmeldesperre aus',async()=>{
 const {finish,retry}=await sample();
 for(let i=0;i<4;i++)finish(a,'name',401);
 finish(a,'name',200);
 for(const status of [500,503,409,429,400,401])finish(a,'name',status);
 assert.equal(retry(a,'name'),0);
});
test('Eine Herkunft mit vielen wechselnden Konten wird kurz gebremst',async()=>{
 const {finish,retry,advance}=await sample();
 for(let i=0;i<20;i++)finish(c,'konto'+i,401);
 assert.equal(retry(c,'neu'),60);assert.equal(retry(a,'neu'),0);advance(60001);assert.equal(retry(c,'neu'),0);
});
test('Länderspitze meldet nur Abweichung. Erst eigene Fehlversuche begrenzen eine einzelne Herkunft.',async()=>{
 const {g,advance,learn,finish,retry}=await sample();learn();
 for(let i=0;i<59;i++)g.observe(b);
 assert.equal(g.snapshot().incidents.length,0);g.observe(b);
 assert.equal(g.snapshot().incidents[0]?.code,'country');assert.equal(retry(b,'neu'),0);
 for(let i=0;i<3;i++)finish(b,'name'+i,401);
 assert.equal(retry(b,'neu'),60);assert.equal(retry('198.51.100.11','neu'),0);
 assert.equal(retry(a,'neu'),0);assert.equal(g.snapshot().incidents[0]?.code,'surge');
 advance(61000);assert.equal(retry(b,'neu'),0);advance(900000);assert.equal(g.snapshot().incidents.length,0);
});
test('Keine geografische Bewertung ohne Lernwerte, bei bekannter Herkunft oder langsamer Folge',async()=>{
 const {g,learn,advance}=await sample();
 for(let i=0;i<120;i++)g.observe(b);
 assert.equal(g.snapshot().incidents.length,0);
 learn();
 for(let i=0;i<120;i++){g.observe(a);g.observe(b);advance(2100)}
 assert.equal(g.snapshot().incidents.length,0);
});
