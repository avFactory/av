import http from 'node:http';
import {timingSafeEqual} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {fileURLToPath, pathToFileURL} from 'node:url';

// AV_API_BASE: داخل Docker يقرأ من التطبيق مباشرة على الشبكة الداخلية (http://app:3000/api/v1) فلا تخرج البيانات للإنترنت
const BASE=(process.env.AV_API_BASE||'https://avfactory.sa/api/v1').replace(/\/+$/,'');
const PUBLIC=new Map([['/',['index.html','text/html; charset=utf-8']],['/app.js',['app.js','text/javascript; charset=utf-8']],['/style.css',['style.css','text/css; charset=utf-8']]]);
const LIMIT=8*1024*1024;
const STATIC=new Map(await Promise.all([...PUBLIC].map(async ([url,[file,type]])=>[url,{data:await readFile(new URL('./public/'+file,import.meta.url)),type}])));
export function riyadhDay(date=new Date()){
  const p=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Riyadh',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(date);
  return ['year','month','day'].map(k=>p.find(x=>x.type===k).value).join('-');
}
function validDay(d){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(d))return false;
  try{return new Date(d+'T00:00:00Z').toISOString().slice(0,10)===d}catch{return false}
}
function err(status,code){return Object.assign(new Error(code),{status,code})}
function safeEqual(a,b){if(typeof a!=='string'||typeof b!=='string')return false;const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y)}
const pick=(o,keys)=>Object.fromEntries(keys.filter(k=>Object.hasOwn(o,k)).map(k=>[k,o[k]]));
const finite=(v)=>typeof v==='number'&&Number.isFinite(v);
const mg=(v)=>Math.round(v*1000);
const sum=(arr,k)=>arr.reduce((s,x)=>s+mg(x[k]),0)/1000;
const summaryKeys=['workers','machines','total','today_out','today_in','today_count'];
const partyKeys=['id','name','kind','code','task_name','active','balance','gross_balance','normal','task_loss','last_at','today','last_close_at','opening'];
const moveKeys=['id','no','party_id','party_name','party_kind','dir','weight','gross','karat','task','loss_pct','pieces','ref_id','lot','src_lot','created_at','voided_at','void_reason','by_name','to_name'];
function normalize(raw){
  if(!raw.summary||!summaryKeys.every(k=>finite(raw.summary[k]))||!Array.isArray(raw.parties)||!Array.isArray(raw.moves))throw err(502,'SCHEMA_MISMATCH');
  let parties=raw.parties.map(p=>{if(!p||p.id==null||typeof p.name!=='string'||!finite(p.balance)||!['worker','machine','supervisor'].includes(p.kind))throw err(502,'SCHEMA_MISMATCH');return pick(p,partyKeys)});
  let ids=new Set();let moves=raw.moves.map(m=>{if(!m||m.id==null||ids.has(String(m.id))||!finite(m.weight)||!['out','in','opening','adjust'].includes(m.dir)||typeof m.created_at!=='string'||!Number.isFinite(Date.parse(m.created_at)))throw err(502,'SCHEMA_MISMATCH');ids.add(String(m.id));return pick(m,moveKeys)});
  return {summary:pick(raw.summary,summaryKeys),parties,moves};
}
export function analyze(raw,selectedDay,today){
  const data=normalize(raw),{summary:s,parties:p,moves:m}=data;
  const accepted=m.filter(x=>!x.voided_at), byId=new Map(accepted.map(x=>[String(x.id),x]));
  const edgeCount=new Map();
  for(const x of accepted)if(x.dir==='out'&&x.ref_id!=null){let k=String(x.ref_id);edgeCount.set(k,(edgeCount.get(k)||0)+1)}
  const transfers=accepted.filter(x=>{
    const a=byId.get(String(x.ref_id));
    return x.dir==='out'&&x.ref_id!=null&&a?.dir==='in'&&edgeCount.get(String(x.ref_id))===1&&String(a.party_id)!==String(x.party_id)&&a.lot!=null&&String(a.lot)===String(x.lot)&&mg(a.weight)===mg(x.weight)&&a.karat===x.karat;
  }).map(x=>({from_id:byId.get(String(x.ref_id)).party_id,to_id:x.party_id,from_move_id:x.ref_id,to_move_id:x.id,lot:x.lot,karat:x.karat,weight:x.weight}));
  const rows=[{key:'workers',label:'عهد العمال',detail:sum(p.filter(x=>x.kind==='worker'),'balance'),reported:s.workers},{key:'machines',label:'عهد المكائن',detail:sum(p.filter(x=>x.kind==='machine'),'balance'),reported:s.machines}];
  const supervisors=p.filter(x=>x.kind==='supervisor');
  if(!supervisors.length)rows.push({key:'total',label:'إجمالي العمال والمكائن',detail:sum(p,'balance'),reported:s.total});
  if(selectedDay===today){
    rows.push({key:'out',label:'تسليم العهد اليوم',detail:sum(accepted.filter(x=>x.dir==='out'),'weight'),reported:s.today_out},
      {key:'in',label:'استلام العهد اليوم',detail:sum(accepted.filter(x=>x.dir==='in'),'weight'),reported:s.today_in});
  }
  const daily={out:sum(accepted.filter(x=>x.dir==='out'),'weight'),in:sum(accepted.filter(x=>x.dir==='in'),'weight'),count:accepted.length,voided:m.length-accepted.length};
  return {...data,daily,transfers,checks:rows.map(x=>({...x,ok:mg(x.detail)===mg(x.reported)})),supervisor_balance:sum(supervisors,'balance'),has_supervisors:supervisors.length>0};
}
async function readLimited(response){
  if(!response.ok){
    if([401,403].includes(response.status))throw err(503,'SOURCE_AUTH');
    if(response.status===429)throw err(503,'SOURCE_BUSY');
    throw err(502,'SOURCE_UNAVAILABLE')
  }
  if(!response.headers.get('content-type')?.toLowerCase().includes('json'))throw err(502,'SOURCE_FORMAT');
  const reader=response.body?.getReader();if(!reader)throw err(502,'SOURCE_FORMAT');
  const chunks=[];let n=0;
  try{while(true){let a=await reader.read();if(a.done)break;n+=a.value.byteLength;if(n>LIMIT){await reader.cancel();throw err(502,'SOURCE_TOO_LARGE')}chunks.push(a.value)}}finally{reader.releaseLock()}
  try{return JSON.parse(Buffer.concat(chunks).toString('utf8'))}catch{throw err(502,'SOURCE_FORMAT')}
}
function getUpstream(key,fetchImpl){
  if(!key||!/^avk_[A-Za-z0-9_-]+$/.test(key))throw err(503,'SOURCE_NOT_CONFIGURED');
  return async (route)=>{
    const controller=new AbortController();let timeout=setTimeout(()=>controller.abort(),12000);
    try{
      const response=await fetchImpl(BASE+route,{method:'GET',headers:{Authorization:'Bearer '+key,Accept:'application/json'},redirect:'error',signal:controller.signal,cache:'no-store'});
      return await readLimited(response)
    }catch(e){if(e.code&&e.status)throw e;throw err(502,'SOURCE_UNAVAILABLE')}
    finally{clearTimeout(timeout)}
  }
}
function headers(res){
  res.setHeader('Cache-Control','no-store, private');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('X-Frame-Options','DENY');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
}
function json(res,status,obj){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(obj))}
export function createServer({apiKey='',proxySecret='',fetchImpl=globalThis.fetch,clock=()=>new Date()}={}){
  if(typeof proxySecret!=='string'||proxySecret.length<32)throw Error('AV_PROXY_SHARED_SECRET must be >=32 characters');
  let busy=0,lastRequests=new Map();
  // Trust only an internal reverse proxy that authenticates an AV administrator and overwrites both headers.
  // The upstream API credential never leaves the server.
  return http.createServer(async(req,res)=>{
    headers(res);
    const proxy=req.headers['x-av-admin-proxy-secret'],user=req.headers['x-av-admin-id'];
    if(!safeEqual(proxy,proxySecret)||typeof user!=='string'||!user.trim()||user.length>200){json(res,403,{error:'ADMIN_AUTH_REQUIRED'});return}
    if(req.method!=='GET'){res.setHeader('Allow','GET');json(res,405,{error:'READ_ONLY'});return}
    let url;
    try{url=new URL(req.url,'http://localhost')}catch{json(res,400,{error:'INVALID_REQUEST'});return}
    const file=STATIC.get(url.pathname);
    if(file){res.writeHead(200,{'Content-Type':file.type});res.end(file.data);return}
    if(url.pathname!=='/api/custody'){json(res,404,{error:'NOT_FOUND'});return}
    const now=clock(),today=riyadhDay(now),day=url.searchParams.get('day')||today;
    if(!validDay(day)||day>today||[...url.searchParams.keys()].some(k=>k!=='day')||url.searchParams.getAll('day').length>1){json(res,400,{error:'INVALID_DAY'});return}
    // modest per-administrator throttling; no caching of customer/factory data.
    const ms=Date.now();for(const [k,v] of lastRequests)if(ms-v>60000)lastRequests.delete(k);
    if(busy>=5||ms-(lastRequests.get(user)||0)<2000){json(res,429,{error:'TOO_MANY_REQUESTS'});return}
    lastRequests.set(user,ms);busy++;
    try{
      const read=getUpstream(apiKey,fetchImpl);
      const [summary,parties,moves]=await Promise.all([read('/gold-desk/summary'),read('/gold-desk/parties'),read('/gold-desk/moves?day='+encodeURIComponent(day))]);
      const result=analyze({summary,parties,moves},day,today);
      json(res,200,{...result,day,today,retrieved_at:clock().toISOString(),source:'AV_FACTORY_API',snapshot_cutoff:null});
    }catch(e){json(res,e.status||502,{error:e.code||'SOURCE_UNAVAILABLE'})}
    finally{busy--}
  });
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const app=createServer({apiKey:process.env.AV_GOLD_API_KEY,proxySecret:process.env.AV_PROXY_SHARED_SECRET});
  const port=Number(process.env.PORT||8704);if(!Number.isInteger(port)||port<1024||port>65535)throw Error('Invalid PORT');
  app.listen(port,process.env.HOST||'127.0.0.1',()=>console.log('AV gold control: local listener ready; requires company admin gateway'));
}
