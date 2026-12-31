import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createServer,analyze,riyadhDay} from '../server.mjs';
const fixture=JSON.parse(await readFile(new URL('fixture.json',import.meta.url),'utf8'));
const key='avk_TEST_ONLY_NOT_A_REAL_KEY',secret='TEST_ONLY_PROXY_SECRET_DO_NOT_USE_123456';
const today='2026-12-31',clock=()=>new Date('2026-12-31T11:31:59Z');
const auth=(user='admin-test')=>({'x-av-admin-proxy-secret':secret,'x-av-admin-id':user});
test('Riyadh day handles midnight correctly',()=>assert.equal(riyadhDay(new Date('2026-12-31T21:00:00Z')),'2027-01-01'));
test('fixture balances, today moves and explicit linked internal transfer',()=>{
 const a=analyze(fixture,today,today);
 assert.equal(a.summary.total,70);assert.equal(a.daily.out,119.9);assert.equal(a.daily.in,49.9);assert.equal(a.daily.count,4);assert(a.checks.every(c=>c.ok));assert.equal(a.transfers.length,1);assert.equal(a.transfers[0].weight,49.9);assert.equal(a.transfers[0].from_move_id,2);
});
test('historical day is not compared to today movements',()=>assert(!analyze(fixture,'2026-12-30',today).checks.some(c=>c.key==='out'||c.key==='in')));
test('voided referenced move prevents linking and is excluded',()=>{
 const x=structuredClone(fixture);x.moves.find(m=>m.id===2).voided_at='2026-12-31T11:30:00Z';const a=analyze(x,today,today);assert.equal(a.transfers.length,0);assert.equal(a.daily.in,0);assert.equal(a.daily.voided,1);assert(!a.checks.every(c=>c.ok));
});
test('duplicate IDs fail closed rather than double count',()=>assert.throws(()=>analyze({...fixture,moves:[...fixture.moves,fixture.moves[0]]},today,today),/SCHEMA_MISMATCH/));
test('weight and barcode without explicit reference never match',()=>{
 const x=structuredClone(fixture);x.moves.find(m=>m.id===3).ref_id=null;assert.equal(analyze(x,today,today).transfers.length,0)
});
test('multiple outgoing edges not automatically matched',()=>{const x=structuredClone(fixture);x.moves.push({...x.moves.find(m=>m.id===3),id:55});assert.equal(analyze(x,today,today).transfers.length,0)});
test('proxy protection, readonly source, source failure, no fallback or secret leakage',async()=>{
 let calls=[],mode='good';
 const stub=async(url,opt)=>{
   calls.push(url);assert.equal(opt.headers.Authorization,'Bearer '+key);assert.equal(opt.method,'GET');assert.equal(opt.redirect,'error');assert(url.startsWith('https://avfactory.sa/api/v1/gold-desk/'));
   if(mode==='denied')return new Response('forbidden',{status:403});
   const type=url.includes('/summary')?'summary':url.includes('/parties')?'parties':'moves';
   return new Response(JSON.stringify(fixture[type]),{headers:{'Content-Type':'application/json'}});
 };
 const app=createServer({apiKey:key,proxySecret:secret,fetchImpl:stub,clock});
 await new Promise((resolve,reject)=>app.listen(0,'127.0.0.1',resolve).once('error',reject));
 const base='http://127.0.0.1:'+app.address().port;
 try{
  assert.equal((await fetch(base+'/')).status,403);assert.equal((await fetch(base+'/api/custody')).status,403);
  assert.equal((await fetch(base+'/api/custody',{headers:{...auth(),'x-av-admin-proxy-secret':'wrong'}})).status,403);
  assert.equal((await fetch(base+'/api/custody',{headers:auth(),method:'POST'})).status,405);
  assert.equal((await fetch(base+'/api/custody?day=2026-02-31',{headers:auth()})).status,400);
  assert.equal((await fetch(base+'/api/custody?day=2027-01-01',{headers:auth()})).status,400);
  assert.equal((await fetch(base+'/private.env',{headers:auth()})).status,404);
  const page=await fetch(base+'/',{headers:auth()});assert.equal(page.status,200);assert.match(await page.text(),/رقابة الذهب/);
  assert.equal(calls.length,0);
  const r=await fetch(base+'/api/custody?day='+today,{headers:auth()});assert.equal(r.status,200);assert.match(r.headers.get('cache-control'),/no-store/);
  const body=await r.text();assert(!body.includes(key));assert(!body.includes(secret));const obj=JSON.parse(body);assert.equal(obj.summary.total,70);assert.equal(obj.transfers.length,1);assert.equal(calls.length,3);
  assert.equal((await fetch(base+'/api/custody?day='+today,{headers:auth()})).status,429);
  mode='denied';const fail=await fetch(base+'/api/custody?day='+today,{headers:auth('second')});assert.equal(fail.status,503);assert.deepEqual(await fail.json(),{error:'SOURCE_AUTH'});
 }finally{await new Promise(resolve=>app.close(resolve))}
});
test('no configured API key does not call upstream',async()=>{
 const app=createServer({proxySecret:secret,clock,fetchImpl:()=>{throw Error('should not fetch')}});
 await new Promise(resolve=>app.listen(0,'127.0.0.1',resolve));
 try{const r=await fetch('http://127.0.0.1:'+app.address().port+'/api/custody',{headers:auth()});assert.equal(r.status,503);assert.deepEqual(await r.json(),{error:'SOURCE_NOT_CONFIGURED'})}finally{await new Promise(resolve=>app.close(resolve))}
});
