import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {analyze} from '../server.mjs';
const fixture=JSON.parse(await readFile(new URL('fixture.json',import.meta.url),'utf8'));
const source=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
const data={...analyze(fixture,'2026-12-31','2026-12-31'),day:'2026-12-31',today:'2026-12-31',retrieved_at:'2026-12-31T11:31:59Z'};
function harness(response){
 const elements={};const document={querySelectorAll(){return []},getElementById(id){return elements[id]??={textContent:'',innerHTML:'',value:'',options:[],checked:true,addEventListener(){},className:''}}};
 const ctx=vm.createContext({document,fetch:async()=>response,Intl,Date,Number,Map,Set,Array,String,Error,window:{scrollTo(){}}});
 vm.runInContext(source,ctx);
 return {elements,ctx};
}
test('client renders server response and filters by barcode and karat',async()=>{
 const {elements:e,ctx}=harness({ok:true,json:async()=>data});await new Promise(r=>setImmediate(r));
 assert.match(e.cards.innerHTML,/70\.000/);assert.match(e.parties.innerHTML,/عامل تجريبي 1/);assert.match(e.movementTable.innerHTML,/10003/);assert.match(e.transfers.innerHTML,/49\.900/);
 e.moveSearch.value='000001';vm.runInContext('filters()',ctx);assert(!e.movementTable.innerHTML.includes('10003'));assert(e.movementTable.innerHTML.includes('10002'));
 e.moveSearch.value='';e.karat.value='21';vm.runInContext('filters()',ctx);assert(e.movementTable.innerHTML.includes('10003'));assert(!e.movementTable.innerHTML.includes('10002'));
});
test('client never displays fake balances when the API fails',async()=>{
 const {elements:e}=harness({ok:false,json:async()=>({error:'SOURCE_AUTH'})});await new Promise(r=>setImmediate(r));
 assert.equal(e.status.textContent,'غير متصل');assert.match(e.cards.innerHTML,/لا توجد بيانات معتمدة/);assert(!e.cards.innerHTML.includes('70.000'));
});
