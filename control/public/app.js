'use strict';
const $=id=>document.getElementById(id);
let state=null;
const esc=x=>String(x??'—').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const f=x=>typeof x==='number'&&Number.isFinite(x)?x.toLocaleString('en-US',{minimumFractionDigits:3,maximumFractionDigits:3}):'—';
const code=v=>v==null?'خامات':String(v).padStart(6,'0');
const kind=k=>({worker:'عامل',machine:'مكينة',supervisor:'مشرف'})[k]||k;
const dir=d=>({out:'تسليم للعهدة',in:'استلام من العهدة',opening:'رصيد افتتاحي',adjust:'تسوية جرد'})[d]||d;
const fmtTime=v=>v&&Number.isFinite(Date.parse(v))?new Intl.DateTimeFormat('ar-SA',{timeZone:'Asia/Riyadh',calendar:'gregory',dateStyle:'short',timeStyle:'medium'}).format(new Date(v)):'—';
const table=(hs,rs)=>rs.length?'<table><thead><tr>'+hs.map(x=>'<th>'+esc(x)+'</th>').join('')+'</tr></thead><tbody>'+rs.map(r=>'<tr>'+r.map(x=>'<td>'+esc(x)+'</td>').join('')+'</tr>').join('')+'</tbody></table>':'<div class="empty">لا توجد نتائج</div>';
const status=(label,type)=>{for(const id of ['status','sourceStatus']){$(id).textContent=label;$(id).className='badge '+type}};
function clear(label){state=null;for(const id of ['cards','daily','quickAudit','parties','movementTable','checkTable','transfers'])$(id).innerHTML='<div class="empty">'+esc(label)+'</div>'; $('stamp').textContent='لا توجد بيانات معتمدة';}
function metric(label,value){return '<div class="metric"><span>'+esc(label)+'</span><b>'+esc(value)+'</b></div>';}
function filters(){if(!state)return;
const q=$('partySearch').value.trim().toLowerCase();
$('parties').innerHTML=table(['الاسم','النوع','القسم','رصيد الذهب (جم)','الوزن القائم (جم)','العجز المسموح','آخر حركة (الرياض)'],state.parties.filter(p=>[p.name,p.code,p.task_name].join(' ').toLowerCase().includes(q)).map(p=>[p.name,kind(p.kind),p.task_name,f(p.balance),f(p.gross_balance),f(p.normal),fmtTime(p.last_at)]));
const x=$('moveSearch').value.trim().toLowerCase(),k=$('karat').value,d=$('direction').value;
const tr=new Set(state.transfers.map(m=>String(m.to_move_id)));
const moves=state.moves.filter(m=>($('voids').checked||!m.voided_at)&&(!k||String(m.karat)===k)&&(!d||m.dir===d)&&[m.no,m.id,code(m.lot),m.party_name,m.to_name].join(' ').toLowerCase().includes(x));
$('movementTable').innerHTML=table(['رقم المستند','الباركود','العهدة','الحركة','عيار','ذهب (جم)','قائم (جم)','المرجع','المسجل','الوقت','الحالة'],moves.map(m=>[m.no,code(m.lot),m.party_name,dir(m.dir),m.karat??'—',f(m.weight),f(m.gross),m.ref_id,m.by_name,fmtTime(m.created_at),m.voided_at?'ملغاة: '+(m.void_reason||'—'):tr.has(String(m.id))?'تحويل داخلي مرتبط':'مسجلة']));
}
function render(data){state=data;const s=data.summary;
$('day').value=data.day;$('day').max=data.today;
$('stamp').textContent='تم الاسترجاع '+fmtTime(data.retrieved_at)+' (وقت القراءة؛ لا يثبت وقت الجرد)';
$('cards').innerHTML=[['ذهب عند العمال',s.workers],['ذهب عند المكائن',s.machines],['إجمالي العهد وفق المصدر',s.total],['عهد المشرفين المسجلة',data.supervisor_balance]].map(([l,n],i)=>'<div class="card '+(i===2?'emphasis':'')+'"><small>'+esc(l)+'</small><div class="value">'+f(n)+' <span class="unit">جم</span></div></div>').join('');
$('daily').innerHTML=metric('تاريخ الحركات',data.day)+metric('تسليم للعهد',f(data.daily.out)+' جم')+metric('استلام من العهد',f(data.daily.in)+' جم')+metric('حركات غير ملغاة',data.daily.count)+metric('حركات ملغاة',data.daily.voided);
const matched=data.checks.every(x=>x.ok);
$('quickAudit').innerHTML=metric('مطابقة حسابية',matched?'متطابقة في الفحوص المتاحة':'تحتاج مراجعة')+metric('تحويلات مرتبطة',data.transfers.length)+metric('المطابقة الفيزيائية','لم تُعتمد')+metric('Suntech','غير متصل');
$('checkTable').innerHTML=table(['الاختبار','التفاصيل (جم)','ملخص النظام (جم)','النتيجة'],data.checks.map(c=>[c.label,f(c.detail),f(c.reported),c.ok?'متطابق':'فرق يحتاج مراجعة']));
const names=new Map(data.parties.map(p=>[String(p.id),p.name]));
$('transfers').innerHTML=table(['باركود','من','إلى','العيار','وزن الذهب (جم)','مرجع الاستلام','مرجع التسليم'],data.transfers.map(t=>[code(t.lot),names.get(String(t.from_id))??t.from_id,names.get(String(t.to_id))??t.to_id,t.karat,f(t.weight),t.from_move_id,t.to_move_id]));
$('notice').className='notice';$('notice').textContent='بيانات مسترجعة من نظام AV. الأرصدة حالية، والحركات للتاريخ المختار. لا تمثل وحدها إجمالي الذهب الموجود في المصنع.'+(data.has_supervisors?' توجد عهد مشرفين؛ يجب تأكيد طريقة إدراجها في إجمالي المصدر.':'')+(data.day!==data.today?' الملخص اليومي الحالي لا يُقارَن بحركات يوم سابق.':'')+(!matched?' توجد فروقات تحتاج مراجعة.':'');
let k=$('karat'),old=k.value;k.innerHTML='<option value="">كل العيارات</option>'+[...new Set(data.moves.map(m=>m.karat).filter(x=>x!=null))].sort().map(n=>'<option>'+esc(n)+'</option>').join('');if([...k.options].some(o=>o.value===old))k.value=old;
status('متصل • قراءة فقط','');filters();}
const errors={ADMIN_AUTH_REQUIRED:'لا يوجد تصريح إداري صالح.',SOURCE_NOT_CONFIGURED:'لم يضبط مسؤول النظام مفتاح القراءة بعد.',SOURCE_AUTH:'مفتاح المصدر غير صالح أو لا يملك الصلاحية.',SOURCE_BUSY:'المصدر مشغول، أعد المحاولة لاحقاً.',SOURCE_UNAVAILABLE:'تعذر الوصول للمصدر الآن.',SOURCE_FORMAT:'صيغة الرد غير متوقعة.',SCHEMA_MISMATCH:'تغيرت بنية بيانات المصدر أو يوجد رقم حركة مكرر؛ يلزم المراجعة.',TOO_MANY_REQUESTS:'يرجى الانتظار قليلاً ثم إعادة التحديث.',INVALID_DAY:'تاريخ غير صالح.'};
async function refresh(){
  $('refresh').disabled=true;status('قيد التحديث','pending');clear('جارٍ الاسترجاع…');
  try{const q=$('day').value;const r=await fetch('api/custody'+(q?'?day='+encodeURIComponent(q):''),{cache:'no-store'});const data=await r.json();if(!r.ok)throw Error(errors[data.error]||'تعذر الاتصال.');render(data)}
  catch(e){status('غير متصل','error');clear('لا توجد بيانات معتمدة');$('notice').className='notice error';$('notice').textContent=e.message+' لن يتم عرض أصفار أو بيانات تجريبية بدلاً من المصدر.'}
  finally{$('refresh').disabled=false}
}
const titles={overview:'نظرة عامة على الذهب',custody:'العهد والمواقع',moves:'حركة الذهب',audit:'المطابقة والتنبيهات',sources:'مصادر البيانات'};
document.querySelectorAll('nav button').forEach(b=>b.onclick=()=>{document.querySelectorAll('.view').forEach(v=>v.classList.toggle('active',v.id===b.dataset.target));document.querySelectorAll('nav button').forEach(x=>x.classList.toggle('active',x===b));$('title').textContent=titles[b.dataset.target];window.scrollTo(0,0)});
for(const id of ['partySearch','moveSearch','karat','direction','voids'])$(id).addEventListener(id.endsWith('Search')?'input':'change',filters);
$('refresh').onclick=refresh;$('day').onchange=refresh;refresh();
