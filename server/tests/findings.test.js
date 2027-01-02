// خامات المصنع: إضافة رصيد، صرف للعامل كعهدة عامة، إضافتها على طلب عند الاستلام، وإرجاع غير المستخدم
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.DATABASE_URL = process.env.DATABASE_URL_TEST || 'postgres://goldadmin:goldadmin@localhost:5432/goldfactory_test';
process.env.ADMIN_PASSWORD = 'Admin#2026pass';
process.env.UPLOAD_DIR = process.env.UPLOAD_DIR || '/tmp/goldfactory-test-uploads';

const { pool } = await import('../src/db.js');
const { migrate } = await import('../src/migrate.js');
const { createApp } = await import('../src/app.js');
const { hashPassword } = await import('../src/lib/auth.js');

let server, base, cookie = '';
const call = async (method, path, body) => {
  const r = await fetch(base + '/api' + path, { method, headers: { cookie, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  return { status: r.status, data: await r.json() };
};
const n = (x) => Number(Number(x).toFixed(4));
const bal = async (type, ref, mat) => n((await pool.query('select coalesce(sum(balance),0) b from gold_balances where loc_type=$1 and loc_ref is not distinct from $2 and material_id=$3', [type, ref, mat])).rows[0].b);
// عجز الشهر المعلق في حساب العامل (لم يُثبَّت بإقفال الشهر)
// قبول العامل للعهدة (يدخل الذهب حسابه عند القبول فقط)
const ack = (id) => pool.query('update custodies set worker_ack_at=now() where id=$1', [id]);
const heldOf = async (w, mat) => n((await pool.query(`select coalesce(sum(st.actual_loss - coalesce(st.recovered_weight,0)),0) h from settlements st join custodies c on c.id=st.custody_id where c.worker_id=$1 and c.material_id=$2 and st.loss_held and st.loss_fixed_at is null and st.status <> 'reversed'`, [w, mat])).rows[0].h);

before(async () => {
  await pool.query('drop schema public cascade; create schema public;');
  await migrate({ log: false });
  await (await import('./_legacy.js')).grantLegacySupervisor(pool);
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  await call('POST', '/auth/login', { username: 'admin', password: 'Admin#2026pass' });
});
after(async () => { server?.close(); await pool.end(); });

test('خامات المصنع: سلسال 1 جم يُضاف على طلب 5 جم ويُستلم 6 جم بدون عجز', async () => {
  const mat = (await pool.query("select id from materials where metal='gold' and karat=21 and active")).rows[0].id;
  const w = (await pool.query("insert into users(username, password_hash, full_name, role_code, employee_no) values ('fw1',$1,'عامل الخامات','worker','F1') returning id", [hashPassword('Fw#2026xx')])).rows[0].id;
  // خامة: سلسال عيار 21، 10 قطع بوزن 10 جم
  const f = (await call('POST', '/findings', { name: 'سلسال كارتير 45سم', category: 'سلسلة', material_id: mat, unit_weight: '1' })).data;
  assert.ok(f.id, JSON.stringify(f));
  assert.equal((await call('POST', `/findings/${f.id}/in`, { pieces: 10, weight: '10', note: 'شراء' })).status, 200);
  let list = (await call('GET', '/findings')).data.findings.find((x) => x.id === f.id);
  assert.deepEqual([n(list.stock_weight), list.stock_pieces], [10, 10]);
  // صرف 3 سلاسل (3 جم) للعامل كعهدة عامة
  const iss = await call('POST', '/findings/issue', { worker_id: w, items: [{ finding_id: f.id, pieces: 3, weight: '3' }] });
  assert.equal(iss.status, 200, JSON.stringify(iss.data));
  const fc = iss.data.custodies[0].custody_id;
  assert.equal(await bal('findings', f.id, mat), 7, 'نقصت الخامات');
  assert.equal(await bal('worker', w, mat), 0, 'لا يدخل حساب العامل قبل قبوله');
  assert.equal(await bal('transit', w, mat), 3, 'بانتظار قبوله');
  await ack(fc);
  assert.equal(await bal('worker', w, mat), 3, 'أصبحت ذهباً لدى العامل بعد القبول');
  assert.equal(await bal('transit', w, mat), 0);
  assert.equal((await call('POST', '/findings/issue', { worker_id: w, items: [{ finding_id: f.id, pieces: 1, weight: '50' }] })).status, 400, 'لا صرف أكثر من الرصيد');
  // طلب: بعد الصب 5 جم يُسلّم للعامل لإضافة سلسال
  await call('POST', '/inventory/gold/in', { material_id: mat, weight: '100', note: 'رصيد' });
  const o = (await call('POST', '/orders', { title: 'تعليقة مع سلسال', product_type: 'تعليقة', karat: 21, quantity: 1, material_id: mat })).data;
  let d = (await call('GET', `/orders/${o.id}`)).data;
  for (let i = 0; i < 6 && !d.order.handles_gold; i++) { await call('POST', `/orders/${o.id}/advance`, { force: true, reason: 'اختبار' }); d = (await call('GET', `/orders/${o.id}`)).data; }
  await call('POST', `/admin/stages/${d.order.current_stage_id}/rate`, { rate_percent: '0', note: 'x' });
  const ic = (await call('POST', '/sup/issue', { worker_id: w, items: [{ order_id: o.id, weight: '5' }] })).data.custodies[0].id;
  await ack(ic);
  assert.equal(await bal('worker', w, mat), 8);
  // عهد الخامات لدى العامل لاختيارها عند الاستلام
  const wf = (await call('GET', `/findings/worker/${w}`)).data;
  assert.equal(wf.length, 1);
  assert.equal(n(wf[0].available), 3);
  // الاستلام: 6 جم مع إضافة سلسال 1 جم → لا عجز
  const pv = await call('POST', '/sup/receive', { worker_id: w, items: [{ custody_id: ic, returned_weight: '6', additions: [{ source_custody_id: fc, weight: '1', pieces: 1 }] }] });
  assert.equal(pv.status, 200, JSON.stringify(pv.data));
  const st = pv.data.results[0].settlement;
  assert.deepEqual([n(st.weight_issued), n(st.returned_weight), n(st.actual_loss), n(st.gain_weight)], [6, 6, 0, 0]);
  assert.equal(st.status, 'approved');
  assert.equal(await bal('worker', w, mat), 2, 'خُصم السلسال من عهدة الخامات (3−1)');
  const fcRow = (await pool.query('select weight_issued, weight_used, status from custodies where id=$1', [fc])).rows[0];
  assert.deepEqual([n(fcRow.weight_used), fcRow.status], [1, 'open']);
  d = (await call('GET', `/orders/${o.id}`)).data;
  assert.equal(n(d.goldFlow.findings_added), 1, 'وزن الخامة مضاف على الطلب');
  assert.equal(n(d.gold.find((g) => g.loc_type === 'order').balance), 96 + 6 - 96, 'رصيد الطلب 6 جم');
  // لا يُضاف أكثر من المتبقي
  const o2 = (await call('POST', '/orders', { title: 'طلب 2', product_type: 'تعليقة', karat: 21, quantity: 1, material_id: mat })).data;
  let d2 = (await call('GET', `/orders/${o2.id}`)).data;
  for (let i = 0; i < 6 && !d2.order.handles_gold; i++) { await call('POST', `/orders/${o2.id}/advance`, { force: true, reason: 'اختبار' }); d2 = (await call('GET', `/orders/${o2.id}`)).data; }
  const ic2 = (await call('POST', '/sup/issue', { worker_id: w, items: [{ order_id: o2.id, weight: '4' }] })).data.custodies[0].id;
  assert.equal((await call('POST', '/sup/receive', { worker_id: w, items: [{ custody_id: ic2, returned_weight: '7', additions: [{ source_custody_id: fc, weight: '3' }] }] })).status, 400, 'أكثر من المتبقي (2 جم)');
  const r2 = await call('POST', '/sup/receive', { worker_id: w, items: [{ custody_id: ic2, returned_weight: '6', additions: [{ source_custody_id: fc, weight: '2', pieces: 2 }] }] });
  assert.equal(r2.status, 200, JSON.stringify(r2.data));
  assert.equal((await pool.query('select status from custodies where id=$1', [fc])).rows[0].status, 'closed', 'استُهلكت الخامات بالكامل فأُغلقت العهدة');
  assert.equal(await bal('worker', w, mat), 0);
  // المطابقة سليمة
  const rec = (await call('GET', '/inventory/reconciliation')).data;
  assert.equal(rec.ok, true, JSON.stringify(rec.workerCheck));
  // تصحيح التسوية يعيد الخامات لعهدة العامل
  assert.equal((await call('POST', `/sup/settlements/${r2.data.results[0].settlement.id}/reverse`, { reason: 'خطأ' })).status, 200);
  const back = (await pool.query('select weight_used, status from custodies where id=$1', [fc])).rows[0];
  assert.deepEqual([n(back.weight_used), back.status], [1, 'open']);
  assert.equal((await call('GET', '/inventory/reconciliation')).data.ok, true);
  // إرجاع غير المستخدم من الخامات يعود لمخزون الخامات وليس للخزنة
  await call('POST', `/sup/receive`, { worker_id: w, items: [{ custody_id: ic2, returned_weight: '4' }] });
  const ret = await call('POST', '/sup/receive', { worker_id: w, items: [{ custody_id: fc, returned_weight: '2', pieces_returned: 2 }] });
  assert.equal(ret.status, 200, JSON.stringify(ret.data));
  assert.equal(await bal('findings', f.id, mat), 9, '7 + 2 مرتجع');
  list = (await call('GET', '/findings')).data.findings.find((x) => x.id === f.id);
  assert.deepEqual([n(list.stock_weight), list.stock_pieces, n(list.at_workers)], [9, 9, 0]);
  assert.equal((await call('GET', '/inventory/reconciliation')).data.ok, true);
});

test('تأكيد وزن الحجر والزركون: يُخصم من وزن الميزان بدون مخزون وبدون حركة ذهب', async () => {
  const mat = (await pool.query("select id from materials where metal='gold' and karat=21 and active")).rows[0].id;
  const w = (await pool.query("insert into users(username, password_hash, full_name, role_code, employee_no) values ('zw1',$1,'عامل التركيب','worker','Z1') returning id", [hashPassword('Zw#2026xx')])).rows[0].id;
  await call('POST', '/inventory/gold/in', { material_id: mat, weight: '50', note: 'رصيد' });
  const o = (await call('POST', '/orders', { title: 'خاتم زركون', product_type: 'خاتم', karat: 21, quantity: 1, material_id: mat, zircon_weight: '1' })).data;
  let d = (await call('GET', `/orders/${o.id}`)).data;
  for (let i = 0; i < 6 && !d.order.handles_gold; i++) { await call('POST', `/orders/${o.id}/advance`, { force: true, reason: 'اختبار' }); d = (await call('GET', `/orders/${o.id}`)).data; }
  await call('POST', `/admin/stages/${d.order.current_stage_id}/rate`, { rate_percent: '0', note: 'x' });
  const ic = (await call('POST', '/sup/issue', { worker_id: w, items: [{ order_id: o.id, weight: '5' }] })).data.custodies[0].id;
  const orderBal = await bal('order', o.id, mat);
  // العامل ركّب زركون 1 جم وحجر 0.5 جم
  const c = await call('POST', `/sup/orders/${o.id}/set-stones`, { zircon_weight: '1', stone_weight: '0.5', pearl_weight: '' });
  assert.equal(c.status, 200, JSON.stringify(c.data));
  assert.equal(n(c.data.confirmed_grams), 1.5);
  const lk = (await call('GET', `/sup/lookup?id=${o.id}`)).data;
  assert.deepEqual([n(lk.set_zircon_weight), n(lk.set_stone_weight), lk.set_pearl_weight, n(lk.stones.used)], [1, 0.5, null, 1.5]);
  assert.equal(await bal('order', o.id, mat), orderBal, 'لا حركة ذهب');
  // الاستلام: الميزان 6.5 جم = ذهب 5 + أحجار 1.5 → بدون عجز
  const r = await call('POST', '/sup/receive', { worker_id: w, items: [{ custody_id: ic, returned_weight: '6.5' }] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const st = r.data.results[0].settlement;
  assert.deepEqual([n(st.returned_weight), n(st.stones_weight), n(st.actual_loss)], [5, 1.5, 0]);
  assert.equal(await bal('worker', w, mat), 0);
});

test('الصور الداخلية: يرفعها فريق 3D فقط ولا تظهر للعميل', async () => {
  const mat = (await pool.query("select id from materials where metal='gold' and karat=21 and active")).rows[0].id;
  const o = (await call('POST', '/orders', { title: 'خاتم داخلي', product_type: 'خاتم', karat: 21, quantity: 1, material_id: mat })).data;
  const mkW = async (u, spec) => { await pool.query("insert into users(username, password_hash, full_name, role_code, employee_no, specialty) values ($1,$2,$1,'worker',$1,$3)", [u, hashPassword('Int#2026xx'), spec]); let ck = '';
    const go = async (m, p, body) => { const r = await fetch(base + '/api' + p, { method: m, headers: { cookie: ck, ...(body instanceof FormData ? {} : { 'content-type': 'application/json' }) }, body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined }); const sc = r.headers.get('set-cookie'); if (sc) ck = sc.split(';')[0]; return { status: r.status, data: await r.json() }; };
    await go('POST', '/auth/login', { username: u, password: 'Int#2026xx' }); return go; };
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const img = () => { const f = new FormData(); f.append('files', new Blob([PNG], { type: 'image/png' }), 'in.png'); return f; };
  const d3 = await mkW('int3d', 'طباعة الثري دي');
  const tw = await mkW('inttw', 'تشبيك');
  assert.equal((await d3('GET', '/auth/me')).data.is_3d, true);
  assert.equal((await tw('GET', '/auth/me')).data.is_3d, false);
  assert.equal((await tw('POST', `/w/orders/${o.id}/internal`, img())).status, 403, 'غير 3D ممنوع');
  assert.equal((await call('POST', `/orders/${o.id}/internal`, null)).status, 403, 'المدير ليس 3D');
  const up = await d3('POST', `/w/orders/${o.id}/internal`, img());
  assert.equal(up.status, 200, JSON.stringify(up.data));
  assert.equal((await d3('GET', `/w/orders/${o.id}`)).status, 200, '3D يصل لأي طلب');
  const f = (await pool.query("select id, kind, customer_visible from order_files where order_id=$1", [o.id])).rows;
  assert.deepEqual(f.map((x) => [x.kind, x.customer_visible]), [['internal', false]]);
  assert.equal((await call('POST', `/orders/${o.id}/design/send`, { file_ids: [f[0].id] })).status, 400, 'لا تُرسل للعميل');
});

test('مرحلة 3D: تحديد التصميم/الطباعة لكل قطعة ونقل الطلب كاملاً بدون المشرف', async () => {
  const mat = (await pool.query("select id from materials where metal='gold' and karat=21 and active")).rows[0].id;
  const mk = async (t) => (await call('POST', '/orders', { title: t, product_type: t, karat: 21, quantity: 2, material_id: mat })).data;
  const a = await mk('خاتم'), b = await mk('عقد');
  await pool.query("update orders set cart_ref='ORD-2026-555555' where id = any($1::int[])", [[a.id, b.id]]);
  const stageOf = async (id) => (await pool.query('select s.code from orders o join stages s on s.id=o.current_stage_id where o.id=$1', [id])).rows[0].code;
  const login = async (u, spec) => { await pool.query("insert into users(username, password_hash, full_name, role_code, employee_no, specialty) values ($1,$2,$1,'worker',$1,$3)", [u, hashPassword('D3d#2026xx'), spec]); let ck = '';
    const go = async (m, p, body) => { const r = await fetch(base + '/api' + p, { method: m, headers: { cookie: ck, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); const sc = r.headers.get('set-cookie'); if (sc) ck = sc.split(';')[0]; return { status: r.status, data: await r.json() }; };
    await go('POST', '/auth/login', { username: u, password: 'D3d#2026xx' }); return go; };
  const d3 = await login('d3q', 'طباعة الثري دي');
  const tw = await login('d3tw', 'تشبيك');
  // المشرف ينقل الطلب كاملاً حتى مرحلة 3D
  for (let i = 0; i < 4 && (await stageOf(a.id)) !== 'design3d'; i++) {
    const r = await call('POST', `/orders/${a.id}/group-advance`);
    assert.equal(r.status, 200, JSON.stringify(r.data));
  }
  assert.deepEqual([await stageOf(a.id), await stageOf(b.id)], ['design3d', 'design3d'], 'البنود انتقلت معاً');
  // طابور 3D
  const q = (await d3('GET', '/w/3d')).data;
  assert.ok(q.some((x) => x.id === a.id) && q.some((x) => x.id === b.id));
  assert.equal((await tw('GET', '/w/3d')).status, 403);
  assert.equal((await d3('POST', `/w/orders/${a.id}/3d`, { needs_design: true, needs_print: true })).status, 200);
  // التحديد وحده لا يفصل الطلب
  assert.equal((await d3('POST', `/w/orders/${b.id}/3d`, { needs_design: false, needs_print: false })).status, 200);
  const fl = (await pool.query('select needs_3d_design, needs_3d_print from orders where id=$1', [a.id])).rows[0];
  assert.deepEqual([fl.needs_3d_design, fl.needs_3d_print], [true, true]);
  assert.equal((await tw('POST', `/w/orders/${a.id}/group-advance`)).status, 403, 'غير 3D');
  // موظف 3D ينقل الطلب كاملاً بدون اعتماد المشرف
  const mv = await d3('POST', `/w/orders/${a.id}/group-advance`);
  assert.equal(mv.status, 200, JSON.stringify(mv.data));
  assert.equal(mv.data.moved.length, 2);
  assert.equal(await stageOf(a.id), await stageOf(b.id));
  assert.notEqual(await stageOf(a.id), 'design3d');
  // خارج مرحلة 3D لا يستطيع النقل
  assert.equal((await d3('POST', `/w/orders/${a.id}/group-advance`)).status, 403);
});

test('الطلب متعدد المنتجات قطعة واحدة: صرف بوزن واحد، استلام واحد، والبنود تنتقل معاً، ووزن نهائي للطلب', async () => {
  const mat = (await pool.query("select id from materials where metal='gold' and karat=21 and active")).rows[0].id;
  await call('POST', '/inventory/gold/in', { material_id: mat, weight: '100', note: 'رصيد' });
  const w = (await pool.query("insert into users(username, password_hash, full_name, role_code, employee_no) values ('gw1',$1,'عامل الطلب','worker','GW1') returning id", [hashPassword('Gw#2026xx')])).rows[0].id;
  const mk = async (t, q) => (await call('POST', '/orders', { title: t, product_type: t, karat: 21, quantity: q, material_id: mat })).data;
  const a = await mk('خاتم', 2), b = await mk('عقد', 3);
  await pool.query("update orders set cart_ref='ORD-2026-444444' where id = any($1::int[])", [[a.id, b.id]]);
  const stage = async (id) => (await pool.query('select s.code, s.handles_gold from orders o join stages s on s.id=o.current_stage_id where o.id=$1', [id])).rows[0];
  for (let i = 0; i < 8 && !(await stage(a.id)).handles_gold; i++) await call('POST', `/orders/${a.id}/group-advance`, { force: true });
  assert.ok((await stage(a.id)).handles_gold && (await stage(b.id)).handles_gold, 'وصل الطلب لمرحلة ذهب');
  const st = (await pool.query('select current_stage_id from orders where id=$1', [a.id])).rows[0].current_stage_id;
  await call('POST', `/admin/stages/${st}/rate`, { rate_percent: '0', note: 'x' });
  // ذهب مسجل سابقاً على البند الثاني يُدمج تلقائياً في الطلب
  assert.equal((await call('POST', `/orders/${b.id}/allocate`, { weight: '4' })).status, 200);
  assert.equal(await bal('order', a.id, mat), 4, 'التسجيل على أي بند يذهب للبند القائد');
  // قائمة بانتظار التسليم: الطلب مرة واحدة
  const waiting = (await call('GET', '/sup/awaiting-issue')).data.filter((x) => x.order_no === 'ORD-2026-444444');
  assert.equal(waiting.length, 1);
  assert.equal(waiting[0].quantity, 5);
  // المسح يعطي البند القائد ورصيد الطلب كاملاً
  const lk = (await call('GET', '/sup/lookup?code=ORD-2026-444444')).data;
  assert.deepEqual([lk.lead_id, Number(lk.group_balance), lk.group_qty], [a.id, 4, 5]);
  // صرف بوزن واحد (عن طريق البند الثاني) ← عهدة واحدة على البند القائد
  const iss = await call('POST', '/sup/issue', { worker_id: w, items: [{ order_id: b.id, weight: '10' }] });
  assert.equal(iss.status, 200, JSON.stringify(iss.data));
  assert.equal(iss.data.custodies.length, 1);
  const cus = iss.data.custodies[0];
  assert.deepEqual([cus.order_id, Number(cus.weight_issued), cus.pieces], [a.id, 10, 5]);
  await ack(cus.id);
  assert.equal(await bal('worker', w, mat), 10);
  assert.equal((await call('POST', '/sup/issue', { worker_id: w, items: [{ order_id: a.id, weight: '1' }, { order_id: b.id, weight: '1' }] })).status, 400, 'لا تكرار للطلب');
  // استلام بوزن واحد ← البندان ينتقلان معاً
  const rc = await call('POST', '/sup/receive', { worker_id: w, items: [{ custody_id: cus.id, returned_weight: '10' }] });
  assert.equal(rc.status, 200, JSON.stringify(rc.data));
  assert.equal((await stage(a.id)).code, (await stage(b.id)).code, 'البنود في نفس المرحلة');
  assert.notEqual((await pool.query('select current_stage_id from orders where id=$1', [b.id])).rows[0].current_stage_id, st, 'البند الثاني انتقل مع الطلب');
  // الوزن النهائي للطلب: وزن كل منتج، ومطابقة المجموع مع ذهب الطلب
  await pool.query("update orders set current_stage_id=(select id from stages where code='final_weight'), stage_seq=(select seq from route_stages rs join stages s on s.id=rs.stage_id where s.code='final_weight' and rs.route_id=orders.route_id) where id = any($1::int[])", [[a.id, b.id]]);
  assert.equal((await call('POST', `/orders/${b.id}/final-weight`, { weights: { [a.id]: '4', [b.id]: '5' } })).status, 400, 'فرق بدون سبب');
  const fw = await call('POST', `/orders/${b.id}/final-weight`, { weights: { [a.id]: '4', [b.id]: '6' } });
  assert.equal(fw.status, 200, JSON.stringify(fw.data));
  const fr = (await pool.query('select id, final_weight::float f from orders where id = any($1::int[]) order by id', [[a.id, b.id]])).rows.map((x) => x.f);
  assert.deepEqual(fr, [4, 6]);
});

test('النواقص وسحب الطلب من العامل', async () => {
  const mat = (await pool.query("select id from materials where metal='gold' and karat=21 and active")).rows[0].id;
  await call('POST', '/inventory/gold/in', { material_id: mat, weight: '200', note: 'رصيد' });
  const w = (await pool.query("insert into users(username, password_hash, full_name, role_code, employee_no) values ('sw1',$1,'عامل النواقص','worker','SW1') returning id", [hashPassword('Sw#2026xx')])).rows[0].id;
  const w2 = (await pool.query("insert into users(username, password_hash, full_name, role_code, employee_no) values ('sw2',$1,'عامل بديل','worker','SW2') returning id", [hashPassword('Sw#2026xx')])).rows[0].id;
  const cust = (await call('POST', '/admin/customers', { shop_name: 'محل النواقص' })).data.id;
  const mk = async (t) => (await call('POST', '/orders', { title: t, product_type: t, karat: 21, quantity: 10, material_id: mat, customer_id: cust })).data;
  const ring = await mk('خاتم'), chain = await mk('عقد سلسلة'), rob = await mk('عقد روبتشن');
  const REF = 'ORD-2026-333333';
  for (const [i, o] of [ring, chain, rob].entries()) await pool.query('update orders set cart_ref=$2, order_no=$3 where id=$1', [o.id, REF, `${REF}-${i + 1}`]);
  const stage = async (id) => (await pool.query('select o.order_no, o.stage_state, o.current_stage_id, o.cart_ref, o.quantity, s.handles_gold from orders o join stages s on s.id=o.current_stage_id where o.id=$1', [id])).rows[0];
  for (let i = 0; i < 8 && !(await stage(ring.id)).handles_gold; i++) await call('POST', `/orders/${ring.id}/group-advance`);
  const st = (await stage(ring.id)).current_stage_id;
  await call('POST', `/admin/stages/${st}/rate`, { rate_percent: '0', note: 'x' });
  // الطلب كامل لدى العامل بوزن 30
  const cus = (await call('POST', '/sup/issue', { worker_id: w, items: [{ order_id: ring.id, weight: '30' }] })).data.custodies[0];
  assert.equal(cus.pieces, 30);
  await ack(cus.id);
  // اتضح عدم توفر الروبتشن: سحب 10 عقود روبتشن (8 جم) من العامل إلى النواقص
  assert.equal((await call('POST', `/orders/${rob.id}/shortage`, { kind: 'chain', weight: '8' })).status, 400, 'البيان إلزامي');
  const sh = await call('POST', `/orders/${rob.id}/shortage`, { kind: 'chain', weight: '8', reason: 'لا يوجد روبتشن 45 سم' });
  assert.equal(sh.status, 200, JSON.stringify(sh.data));
  const robNow = await stage(rob.id);
  assert.equal(robNow.stage_state, 'shortage');
  assert.notEqual(robNow.cart_ref, REF, 'طلب جديد برقم جديد');
  assert.equal(robNow.order_no, sh.data.order_no);
  assert.equal(await bal('order', rob.id, mat), 8, 'ذهب القطع الناقصة على الطلب الجديد');
  assert.equal(await bal('worker', w, mat), 22, 'خُصم من العامل');
  const c1 = (await pool.query('select weight_issued::float i, weight_used::float u, pieces from custodies where id=$1', [cus.id])).rows[0];
  assert.deepEqual([c1.i - c1.u, c1.pieces], [22, 20]);
  // الطلب الأصلي: صنفان، والملصق الجديد للنواقص
  const lk = (await call('GET', `/sup/lookup?code=${REF}`)).data;
  assert.equal(lk.group.length, 2);
  const lab = (await call('GET', `/orders/labels?ids=${rob.id}`)).data[0];
  assert.equal(lab.order_no, robNow.cart_ref);
  // لا يُسلَّم ولا ينتقل وهو في النواقص
  assert.equal((await call('POST', `/orders/${rob.id}/advance`)).status, 409);
  assert.equal((await call('POST', '/sup/issue', { worker_id: w2, items: [{ order_id: rob.id, weight: '8' }] })).status, 409);
  assert.ok((await call('GET', '/sup/shortages')).data.rows.some((x) => x.id === rob.id));
  // استلام باقي الطلب بدون عجز، والطلب الأصلي يكمل
  const rc = await call('POST', '/sup/receive', { worker_id: w, items: [{ custody_id: cus.id, returned_weight: '22' }] });
  assert.equal(Number(rc.data.results[0].settlement.actual_loss), 0);
  assert.notEqual((await stage(ring.id)).current_stage_id, st, 'الأصلي انتقل');
  assert.equal((await stage(rob.id)).current_stage_id, st, 'النواقص بقيت في مرحلتها');
  // العميل يرى القطع في النواقص
  const { hashPassword: hp } = await import('../src/lib/auth.js');
  await pool.query("insert into users(username, password_hash, full_name, role_code, customer_id, must_change_password) values ('shcust',$1,'م','customer',$2,false)", [hp('Sh#2026cust'), cust]);
  await pool.query("update customers set status='approved' where id=$1", [cust]);
  let ck = '';
  const cu = async (m, p, b) => { const r = await fetch(base + '/api' + p, { method: m, headers: { cookie: ck, 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }); const sc = r.headers.get('set-cookie'); if (sc) ck = sc.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await cu('POST', '/auth/login', { username: 'shcust', password: 'Sh#2026cust' });
  const mine = (await cu('GET', '/store/orders')).data;
  assert.equal(mine.find((x) => x.id === rob.id).status, 'shortage');
  assert.equal(mine.find((x) => x.id === ring.id).status, 'in_production');
  // توفرت النواقص: استئناف
  assert.equal((await call('POST', `/orders/${rob.id}/shortage/resume`)).status, 200);
  assert.equal((await stage(rob.id)).stage_state, 'waiting');
  // جزء من الكمية + البند القائد: 4 خواتم من 10 للنواقص (والطلب لدى عامل)
  const cus2 = (await call('POST', '/sup/issue', { worker_id: w2, items: [{ order_id: ring.id, weight: '20' }] })).data.custodies[0];
  const p = await call('POST', `/orders/${ring.id}/shortage`, { kind: 'diamond', quantity: 4, weight: '3', reason: 'ألماس 1.5 مم غير متوفر' });
  assert.equal(p.status, 200, JSON.stringify(p.data));
  assert.equal((await stage(ring.id)).quantity, 6);
  assert.equal((await stage(p.data.order_id)).quantity, 4);
  assert.equal(await bal('worker', w2, mat), 0, 'لم يقبل بعد: لا يمس حسابه');
  assert.equal(await bal('transit', w2, mat), 17, 'السحب من الذهب بانتظار قبوله');
  // سحب الطلب من العامل (غائب): وزن وسبب، والطلب يبقى في مرحلته بدون عامل
  const before = (await stage(ring.id)).current_stage_id;
  assert.equal((await call('POST', `/sup/custody/${cus2.id}/withdraw`, { returned_weight: '17' })).status, 400, 'السبب إلزامي');
  const wd = await call('POST', `/sup/custody/${cus2.id}/withdraw`, { returned_weight: '17', reason: 'العامل غائب' });
  assert.equal(wd.status, 200, JSON.stringify(wd.data));
  assert.equal(await bal('worker', w2, mat), 0);
  assert.equal(await bal('transit', w2, mat), 0, 'السحب أنهى الانتظار');
  assert.equal((await stage(ring.id)).current_stage_id, before, 'لم ينتقل');
  assert.equal((await pool.query('select assigned_worker_id from orders where id=$1', [ring.id])).rows[0].assigned_worker_id, null);
});

test('النواقص: نقل البند القائد كاملاً ينقل ذهب وعهدة الطلب للبند التالي', async () => {
  const mat = (await pool.query("select id from materials where metal='gold' and karat=21 and active")).rows[0].id;
  const w = (await pool.query("insert into users(username, password_hash, full_name, role_code, employee_no) values ('lw1',$1,'عامل','worker','LW1') returning id", [hashPassword('Lw#2026xx')])).rows[0].id;
  const mk = async (t) => (await call('POST', '/orders', { title: t, product_type: t, karat: 21, quantity: 5, material_id: mat })).data;
  const a = await mk('خاتم'), b = await mk('حلق');
  await pool.query("update orders set cart_ref='ORD-2026-222222' where id = any($1::int[])", [[a.id, b.id]]);
  for (let i = 0; i < 8 && !(await pool.query('select s.handles_gold h from orders o join stages s on s.id=o.current_stage_id where o.id=$1', [a.id])).rows[0].h; i++) await call('POST', `/orders/${a.id}/group-advance`);
  await call('POST', `/orders/${a.id}/allocate`, { weight: '2' });
  const cus = (await call('POST', '/sup/issue', { worker_id: w, items: [{ order_id: a.id, weight: '10' }] })).data.custodies[0];
  assert.equal(cus.order_id, a.id);
  const r = await call('POST', `/orders/${a.id}/shortage`, { kind: 'stones', weight: '4', reason: 'زركون غير متوفر' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal((await pool.query('select order_id from custodies where id=$1', [cus.id])).rows[0].order_id, b.id, 'العهدة انتقلت للبند التالي');
  assert.equal(await bal('order', a.id, mat), 4);
  const rc = await call('POST', '/sup/receive', { worker_id: w, items: [{ custody_id: cus.id, returned_weight: '6' }] });
  assert.equal(Number(rc.data.results[0].settlement.actual_loss), 0);
});

test('تحويل الطلب من عامل لعامل المرحلة التالية: الثاني يؤكد الوزن ويقبل، والفرق عجز على الأول', async () => {
  const mat = (await pool.query("select id from materials where metal='gold' and karat=21 and active")).rows[0].id;
  await call('POST', '/inventory/gold/in', { material_id: mat, weight: '50', note: 'رصيد' });
  const mkW = async (u, spec) => { const id = (await pool.query("insert into users(username, password_hash, full_name, role_code, employee_no, specialty) values ($1,$2,$1,'worker',$1,$3) returning id", [u, hashPassword('Tr#2026xx'), spec])).rows[0].id; let ck = '';
    const go = async (m, p, body) => { const r = await fetch(base + '/api' + p, { method: m, headers: { cookie: ck, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); const sc = r.headers.get('set-cookie'); if (sc) ck = sc.split(';')[0]; return { status: r.status, data: await r.json() }; };
    await go('POST', '/auth/login', { username: u, password: 'Tr#2026xx' }); return { id, go }; };
  const A = await mkW('trA', 'تشبيك'), B = await mkW('trB', 'تركيب');
  const o = (await call('POST', '/orders', { title: 'خاتم تحويل', product_type: 'خاتم', karat: 21, quantity: 2, material_id: mat })).data;
  const stageOf = async () => (await pool.query('select o.current_stage_id id, s.handles_gold h, s.name from orders o join stages s on s.id=o.current_stage_id where o.id=$1', [o.id])).rows[0];
  for (let i = 0; i < 8 && !(await stageOf()).h; i++) await call('POST', `/orders/${o.id}/advance`, { force: true, reason: 'اختبار' });
  const st1 = (await stageOf()).id;
  await call('POST', `/admin/stages/${st1}/rate`, { rate_percent: '2', note: 'x' }); // عجز طبيعي مسموح 2%
  const cus = (await call('POST', '/sup/issue', { worker_id: A.id, items: [{ order_id: o.id, weight: '10' }] })).data.custodies[0];
  await A.go('POST', `/w/custody/${cus.id}/ack`);
  // العامل لا يحوّل بنفسه: التحويل عن طريق المشرف فقط
  assert.equal((await A.go('POST', `/w/custody/${cus.id}/transfer`, { to_worker_id: B.id, weight: '9.5' })).status, 403, 'العامل لا يحوّل');
  // المشرف يزن 9.5 ويحوّل: يُنفذ فوراً بدون قبول الثاني
  const tr = await call('POST', `/sup/custody/${cus.id}/transfer`, { to_worker_id: B.id, weight: '9.5' });
  assert.equal(tr.status, 200, JSON.stringify(tr.data));
  assert.equal((await pool.query('select status from custody_transfers where id=$1', [tr.data.id])).rows[0].status, 'accepted', 'لا انتظار قبول');
  assert.equal((await B.go('GET', '/w/transfers')).data.incoming.length, 0);
  const ac = { data: tr.data.auto };
  const stl = ac.data.settlement;
  // العجز 0.5 على العامل الأول: الطبيعي حسب نسبة مهنته (التشبيك 0.1%) والباقي غير طبيعي
  assert.deepEqual([Number(stl.weight_issued), Number(stl.returned_weight), Number(stl.actual_loss)], [10, 9.5, 0.5]);
  assert.ok(Number(stl.normal_loss) > 0 && Math.abs(Number(stl.normal_loss) + Number(stl.abnormal_loss) - 0.5) < 1e-9, 'طبيعي + غير طبيعي = 0.5');
  assert.equal((await pool.query('select custody_id from settlements where id=$1', [stl.id])).rows[0].custody_id, cus.id, 'التسوية على عهدة الأول');
  assert.equal(await bal('worker', A.id, mat), await heldOf(A.id, mat), 'العجز يبقى في حساب العامل حتى إقفال الشهر');
  assert.equal(await bal('worker', B.id, mat), 9.5);
  assert.notEqual((await stageOf()).id, st1, 'انتقل للمرحلة التالية');
  const nc = (await pool.query('select worker_id, weight_issued::float w, worker_ack_at, work_state, stage_id from custodies where id=$1', [ac.data.custody_id])).rows[0];
  assert.deepEqual([nc.worker_id, nc.w, !!nc.worker_ack_at, nc.work_state, nc.stage_id], [B.id, 9.5, true, 'in_progress', (await stageOf()).id]);
  // وزن أكبر من المسلَّم: بدون عهدة عامة لدى المرسل يتوقف التحويل برسالة واضحة ولا يتغير شيء
  const over = await call('POST', `/sup/custody/${ac.data.custody_id}/transfer`, { to_worker_id: A.id, weight: '11' });
  assert.equal(over.status, 409);
  assert.match(over.data.error, /العهدة العامة|عهدته العامة/);
  assert.equal(await bal('worker', B.id, mat), 9.5);
  // للمرسل عهدة عامة 3 جم: الزيادة 1.5 تُخصم منها ويستمر التحويل
  const gen = await call('POST', '/inventory/gold/to-worker', { worker_id: B.id, material_id: mat, weight: '3', purpose: 'ذهب إضافات' });
  assert.equal(gen.status, 200, JSON.stringify(gen.data));
  await B.go('POST', `/w/custody/${gen.data.custody_id}/ack`);
  const ok = await call('POST', `/sup/custody/${ac.data.custody_id}/transfer`, { to_worker_id: A.id, weight: '11' });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(Number(ok.data.auto.settlement.actual_loss), 0, 'لا عجز: 9.5 + 1.5 من العهدة العامة = 11');
  const g = (await pool.query("select (weight_issued - weight_used)::float left from custodies where worker_id=$1 and kind='general' and status='open'", [B.id])).rows[0];
  assert.equal(g.left, 1.5, 'خُصمت الزيادة من العهدة العامة');
  assert.equal(await bal('worker', B.id, mat), 1.5);
  assert.equal(+(await bal('worker', A.id, mat) - await heldOf(A.id, mat)).toFixed(4), 11, 'عهدته + عجزه المعلق');
  // المصادر المتاحة للإضافة تشمل العهدة العامة
  assert.ok((await call('GET', `/findings/worker/${B.id}`)).data.some((x) => x.general));
});

test('مرحلة الجودة يديرها عاملها: تسليم تلقائي، قبول بوزن الميزان، وزن نهائي وانتهيت ← الفوترة بدون المشرف', async () => {
  const mat = (await pool.query("select id from materials where metal='gold' and karat=21 and active")).rows[0].id;
  await call('POST', '/inventory/gold/in', { material_id: mat, weight: '50', note: 'رصيد' });
  const id = (await pool.query("insert into users(username, password_hash, full_name, role_code, employee_no, specialty) values ('walidqc',$1,'وليد','worker','QC1','الجودة') returning id", [hashPassword('Qc#2026xx')])).rows[0].id;
  let ck = '';
  const W = async (m, p, body) => { const r = await fetch(base + '/api' + p, { method: m, headers: { cookie: ck, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); const sc = r.headers.get('set-cookie'); if (sc) ck = sc.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await W('POST', '/auth/login', { username: 'walidqc', password: 'Qc#2026xx' });
  const qc = (await pool.query("select id from stages where code='qc'")).rows[0].id;
  const s = (await call('GET', '/admin/stages')).data.find((x) => x.id === qc);
  assert.equal((await call('PUT', `/admin/stages/${qc}`, { ...s, worker_closes: true, worker_ids: [id] })).status, 200);
  await call('POST', `/admin/stages/${qc}/rate`, { rate_percent: '1', note: 'x' });

  const o = (await call('POST', '/orders', { title: 'خاتم جودة', product_type: 'خاتم', karat: 21, quantity: 1, material_id: mat })).data;
  const cur = async () => (await pool.query('select o.current_stage_id id, s.code, s.kind, o.final_weight from orders o join stages s on s.id=o.current_stage_id where o.id=$1', [o.id])).rows[0];
  for (let i = 0; i < 6 && !['casting', 'prep'].includes((await cur()).code); i++) await call('POST', `/orders/${o.id}/advance`, { force: true, reason: 'اختبار' });
  assert.equal((await call('POST', `/orders/${o.id}/allocate`, { weight: '10' })).status, 200);
  // من الغسيل للجودة (تجاوز المراحل للاختبار)
  for (let i = 0; i < 12 && (await cur()).code !== 'qc'; i++) await call('POST', `/orders/${o.id}/advance`, { force: true, reason: 'اختبار' });
  assert.equal((await cur()).code, 'qc');
  const tasks = (await W('GET', '/w/tasks')).data.custodies;
  const c = tasks.find((x) => x.order_id === o.id);
  assert.ok(c, 'سُلِّم تلقائياً لوليد');
  assert.equal(c.worker_closes, true);
  assert.equal(Number(c.weight_issued), 10);
  assert.equal(await bal('worker', id, mat), 0, 'قبل القبول لا يدخل حسابه');
  assert.equal(await bal('transit', id, mat), 10);
  // القبول بوزن الميزان
  assert.equal((await W('POST', `/w/custody/${c.id}/ack`, {})).status, 400, 'الوزن إلزامي');
  assert.equal((await W('POST', `/w/custody/${c.id}/ack`, { weight: '9.5' })).status, 400, 'وزن مختلف ← يرفض ويبلغ المشرف');
  assert.equal((await W('POST', `/w/custody/${c.id}/ack`, { weight: '10' })).status, 200);
  assert.equal(await bal('worker', id, mat), 10, 'دخل حسابه بالقبول');
  assert.equal(await bal('transit', id, mat), 0);
  await W('POST', `/w/custody/${c.id}/start`, {});
  assert.equal((await W('POST', `/w/custody/${c.id}/finish`, {})).status, 400, 'الوزن النهائي إلزامي');
  const fin = await W('POST', `/w/custody/${c.id}/finish`, { weight: '9.95' });
  assert.equal(fin.status, 200, JSON.stringify(fin.data));
  const after = await cur();
  assert.equal(after.kind, 'invoicing', 'انتقل للفوترة بدون اعتماد المشرف');
  assert.equal(Number(after.final_weight), 9.95);
  assert.equal(await bal('worker', id, mat), await heldOf(id, mat), 'العجز يبقى في حساب العامل حتى إقفال الشهر');
  assert.equal(await bal('order', o.id, mat), 9.95);
  const stl = (await pool.query('select actual_loss::float l, status from settlements where custody_id=$1', [c.id])).rows[0];
  assert.deepEqual([stl.l, stl.status], [0.05, 'approved'], 'العجز على عامل الجودة');
  assert.ok((await pool.query("select 1 from notifications where title like $1", [`%جاهز للفوترة%`])).rowCount, 'إشعار المحاسب');
  await call('PUT', `/admin/stages/${qc}`, { ...s, worker_closes: false });
});

test('استلام جزء من عهدة العامل للمشرف: يعود لمكانه، تبقى العهدة بالباقي، والعجز على المتبقي فقط', async () => {
  const mat = (await pool.query("select id from materials where metal='gold' and karat=21 and active")).rows[0].id;
  await call('POST', '/inventory/gold/in', { material_id: mat, weight: '100', note: 'رصيد' });
  const w = (await pool.query("insert into users(username, password_hash, full_name, role_code, employee_no) values ('prw',$1,'عامل جزئي','worker','PR1') returning id", [hashPassword('Pr#2026xx')])).rows[0].id;
  // عهدة طلب
  const o = (await call('POST', '/orders', { title: 'خاتم جزئي', product_type: 'خاتم', karat: 21, quantity: 1, material_id: mat })).data;
  for (let i = 0; i < 8 && !(await pool.query('select s.handles_gold h from orders o join stages s on s.id=o.current_stage_id where o.id=$1', [o.id])).rows[0].h; i++) await call('POST', `/orders/${o.id}/advance`, { force: true, reason: 'x' });
  const st = (await pool.query('select current_stage_id from orders where id=$1', [o.id])).rows[0].current_stage_id;
  await call('POST', `/admin/stages/${st}/rate`, { rate_percent: '0', note: 'x' });
  const cus = (await call('POST', '/sup/issue', { worker_id: w, items: [{ order_id: o.id, weight: '10' }] })).data.custodies[0];
  await ack(cus.id);
  assert.equal((await call('POST', `/sup/custody/${cus.id}/partial-return`, { weight: '10' })).status, 400, 'الكل ← استلام كامل');
  assert.equal((await call('POST', `/sup/custody/${cus.id}/partial-return`, { weight: '0' })).status, 400);
  const pr = await call('POST', `/sup/custody/${cus.id}/partial-return`, { weight: '3', note: 'ذهب زائد' });
  assert.equal(pr.status, 200, JSON.stringify(pr.data));
  assert.equal(await bal('worker', w, mat), 7);
  assert.equal(await bal('order', o.id, mat), 3, 'رجع لرصيد الطلب');
  const prof = (await call('GET', `/sup/workers/${w}`)).data.custodies.find((c) => c.id === cus.id);
  assert.equal(Number(prof.weight_issued), 7, 'المعروض = المتبقي');
  // الاستلام الكامل لاحقاً: العجز على المتبقي (7) فقط
  const rc = await call('POST', '/sup/receive', { worker_id: w, items: [{ custody_id: cus.id, returned_weight: '6.9', advance: false }] });
  assert.equal(rc.status, 200, JSON.stringify(rc.data));
  const stl = rc.data.results[0].settlement;
  assert.deepEqual([Number(stl.weight_issued), Number(stl.returned_weight), Number(stl.actual_loss)], [7, 6.9, 0.1]);
  assert.equal(await bal('worker', w, mat), await heldOf(w, mat), 'العجز يبقى في حساب العامل حتى إقفال الشهر');
  assert.equal(await bal('order', o.id, mat), 9.9);
  // عهدة عامة: الجزء يعود للخزنة
  const v0 = await bal('vault', null, mat);
  const g = await call('POST', '/inventory/gold/to-worker', { worker_id: w, material_id: mat, weight: '5', purpose: 'لحام', loss_rate_percent: '0' });
  assert.equal(g.status, 200, JSON.stringify(g.data));
  const gc = (await pool.query("select id from custodies where worker_id=$1 and kind='general' and status='open'", [w])).rows[0].id;
  assert.equal((await call('POST', `/sup/custody/${gc}/partial-return`, { weight: '2' })).status, 200);
  assert.equal(await bal('vault', null, mat), v0 - 3);
  assert.equal(+(await bal('worker', w, mat) - await heldOf(w, mat)).toFixed(4), 0, 'لم يقبل العهدة العامة بعد');
  assert.equal(await bal('transit', w, mat), 3, 'الجزء خرج من الانتظار لا من حسابه');
  // حركة مسجلة في الدفتر
  assert.ok((await pool.query("select 1 from gold_ledger where kind='partial_return' and custody_id=$1", [gc])).rowCount);
});

test('العامل يسلّم جزءاً من عهدته للمشرف من صفحته: طلب ← المشرف يزن ويؤكد أو يرفض', async () => {
  const mat = (await pool.query("select id from materials where metal='gold' and karat=21 and active")).rows[0].id;
  await call('POST', '/inventory/gold/in', { material_id: mat, weight: '50', note: 'رصيد' });
  const id = (await pool.query("insert into users(username, password_hash, full_name, role_code, employee_no) values ('rqw',$1,'عامل يسلم جزء','worker','RQ1') returning id", [hashPassword('Rq#2026xx')])).rows[0].id;
  let ck = '';
  const W = async (m, p, body) => { const r = await fetch(base + '/api' + p, { method: m, headers: { cookie: ck, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); const sc = r.headers.get('set-cookie'); if (sc) ck = sc.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await W('POST', '/auth/login', { username: 'rqw', password: 'Rq#2026xx' });
  await call('POST', '/inventory/gold/to-worker', { worker_id: id, material_id: mat, weight: '8', purpose: 'لحام', loss_rate_percent: '0' });
  const c = (await W('GET', '/w/tasks')).data.custodies[0];
  assert.equal((await W('POST', `/w/custody/${c.id}/return-request`, { weight: '2' })).status, 409, 'يقبل العهدة أولاً');
  await W('POST', `/w/custody/${c.id}/ack`, {});
  assert.equal((await W('POST', `/w/custody/${c.id}/return-request`, { weight: '8' })).status, 400, 'الكل ← إنهاء المرحلة');
  const rq = await W('POST', `/w/custody/${c.id}/return-request`, { weight: '3', note: 'زائد' });
  assert.equal(rq.status, 200, JSON.stringify(rq.data));
  assert.equal((await W('POST', `/w/custody/${c.id}/return-request`, { weight: '1' })).status, 409, 'طلب واحد معلق');
  assert.equal((await W('GET', '/w/tasks')).data.custodies[0].return_request.id, rq.data.id);
  assert.equal(await bal('worker', id, mat), 8, 'لا يتحرك الذهب قبل تأكيد المشرف');
  const list = (await call('GET', `/sup/return-requests?worker=${id}`)).data;
  assert.deepEqual(list.map((x) => [x.id, Number(x.weight), Number(x.remaining)]), [[rq.data.id, 3, 8]]);
  // المشرف يزن 2.95 ويؤكد
  const v0 = await bal('vault', null, mat);
  const ac = await call('POST', `/sup/return-requests/${rq.data.id}/accept`, { weight: '2.95' });
  assert.equal(ac.status, 200, JSON.stringify(ac.data));
  assert.equal(await bal('worker', id, mat), 5.05);
  assert.equal(await bal('vault', null, mat), v0 + 2.95);
  assert.equal(Number((await W('GET', '/w/tasks')).data.custodies[0].weight_issued), 5.05, 'العامل يرى المتبقي');
  assert.equal((await call('POST', `/sup/return-requests/${rq.data.id}/accept`, {})).status, 409, 'لا تأكيد مرتين');
  // رفض طلب ثانٍ، وإلغاء ثالث من العامل
  const rq2 = (await W('POST', `/w/custody/${c.id}/return-request`, { weight: '1' })).data;
  assert.equal((await call('POST', `/sup/return-requests/${rq2.id}/reject`, {})).status, 400, 'السبب إلزامي');
  assert.equal((await call('POST', `/sup/return-requests/${rq2.id}/reject`, { reason: 'لم يصل الذهب' })).status, 200);
  const rq3 = (await W('POST', `/w/custody/${c.id}/return-request`, { weight: '1' })).data;
  assert.equal((await W('POST', `/w/return-requests/${rq3.id}/cancel`)).status, 200);
  assert.equal(await bal('worker', id, mat), 5.05);
  assert.equal((await call('GET', `/sup/return-requests?worker=${id}`)).data.length, 0);
});

test('تعديل العهدة المفتوحة للمدير فقط: قبل وبعد قبول العامل، والفرق بحركة موثقة، والاستلام والإلغاء بعد التعديل', async () => {
  const mat = (await pool.query("select id from materials where metal='gold' and karat=21 and active")).rows[0].id;
  await call('POST', '/inventory/gold/in', { material_id: mat, weight: '100', note: 'رصيد' });
  const w = (await pool.query("insert into users(username, password_hash, full_name, role_code, employee_no) values ('edw',$1,'عامل تعديل','worker','ED1') returning id", [hashPassword('Ed#2026xx')])).rows[0].id;
  let wk = '';
  const W = async (m, p, body) => { const r = await fetch(base + '/api' + p, { method: m, headers: { cookie: wk, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); const sc = r.headers.get('set-cookie'); if (sc) wk = sc.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await W('POST', '/auth/login', { username: 'edw', password: 'Ed#2026xx' });
  // مشرف (غير مدير)
  await pool.query("insert into users(username, password_hash, full_name, role_code, must_change_password) values ('edsup',$1,'مشرف','supervisor',false)", [hashPassword('Sup#2026edit')]);
  let sk = '';
  const SUP = async (m, p, body) => { const r = await fetch(base + '/api' + p, { method: m, headers: { cookie: sk, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); const sc = r.headers.get('set-cookie'); if (sc) sk = sc.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await SUP('POST', '/auth/login', { username: 'edsup', password: 'Sup#2026edit' });

  const o = (await call('POST', '/orders', { title: 'خاتم تعديل', product_type: 'خاتم', karat: 21, quantity: 1, material_id: mat })).data;
  for (let i = 0; i < 8 && !(await pool.query('select s.handles_gold h from orders o join stages s on s.id=o.current_stage_id where o.id=$1', [o.id])).rows[0].h; i++) await call('POST', `/orders/${o.id}/advance`, { force: true, reason: 'x' });
  const st = (await pool.query('select current_stage_id from orders where id=$1', [o.id])).rows[0].current_stage_id;
  await call('POST', `/admin/stages/${st}/rate`, { rate_percent: '0', note: 'x' });
  const cus = (await call('POST', '/sup/issue', { worker_id: w, items: [{ order_id: o.id, weight: '10' }] })).data.custodies[0];
  assert.equal((await SUP('PUT', `/sup/custodies/${cus.id}`, { gross_weight: '12', reason: 'x' })).status, 403, 'المشرف لا يعدّل');
  assert.equal((await call('PUT', `/sup/custodies/${cus.id}`, { gross_weight: '12' })).status, 400, 'السبب إلزامي');
  // قبل القبول: زيادة إلى 12 (الطلب رصيده 0 ← من الخزنة)
  const v0 = await bal('vault', null, mat);
  const e1 = await call('PUT', `/sup/custodies/${cus.id}`, { gross_weight: '12', reason: 'خطأ وزن' });
  assert.equal(e1.status, 200, JSON.stringify(e1.data));
  assert.equal(await bal('worker', w, mat), 0, 'قبل القبول لا شيء في حسابه');
  assert.equal(await bal('transit', w, mat), 12, 'المعدّل بانتظار قبوله');
  assert.equal(await bal('vault', null, mat), v0 - 2);
  assert.equal(Number((await W('GET', '/w/tasks')).data.custodies.find((c) => c.id === cus.id).weight_issued), 12, 'العامل يرى الوزن الجديد');
  // بعد القبول: إنقاص إلى 11.5 (الفرق يعود لرصيد الطلب)
  await W('POST', `/w/custody/${cus.id}/ack`, {});
  const e2 = await call('PUT', `/sup/custodies/${cus.id}`, { gross_weight: '11.5', reason: 'تصحيح' });
  assert.equal(e2.status, 200, JSON.stringify(e2.data));
  assert.equal(await bal('worker', w, mat), 11.5);
  assert.equal(await bal('order', o.id, mat), 0.5);
  assert.equal((await pool.query("select count(*)::int n from gold_ledger where custody_id=$1 and kind='custody_adjust'", [cus.id])).rows[0].n, 2);
  // الاستلام يحسب العجز على الوزن المعدّل
  const rc = await call('POST', '/sup/receive', { worker_id: w, items: [{ custody_id: cus.id, returned_weight: '11.4', advance: false }] });
  assert.equal(rc.status, 200, JSON.stringify(rc.data));
  assert.deepEqual([Number(rc.data.results[0].settlement.weight_issued), Number(rc.data.results[0].settlement.actual_loss)], [11.5, 0.1]);
  assert.equal((await call('PUT', `/sup/custodies/${cus.id}`, { gross_weight: '5', reason: 'x' })).status, 409, 'بعد الاستلام لا تعديل');
  // عهدة عامة: تعديل ثم إلغاء التسليم يعيد كل شيء للخزنة
  const v1 = await bal('vault', null, mat);
  await call('POST', '/inventory/gold/to-worker', { worker_id: w, material_id: mat, weight: '4', purpose: 'لحام', loss_rate_percent: '0' });
  const gc = (await pool.query("select id from custodies where worker_id=$1 and kind='general' and status='open'", [w])).rows[0].id;
  assert.equal((await call('PUT', `/sup/custodies/${gc}`, { gross_weight: '6', reason: 'زيادة' })).status, 200);
  assert.equal(await bal('vault', null, mat), v1 - 6);
  assert.equal((await call('POST', `/sup/custodies/${gc}/reverse`, { reason: 'خطأ' })).status, 200);
  assert.equal(await bal('vault', null, mat), v1, 'الإلغاء يشمل التعديل');
  assert.equal(await bal('worker', w, mat), await heldOf(w, mat), 'العجز يبقى في حساب العامل حتى إقفال الشهر');
});

test('المكائن: التسليم والتحويل إليها يُسجل فوراً بدون قبول، والمشرف يستلم منها', async () => {
  const mat = (await pool.query("select id from materials where metal='gold' and karat=21 and active")).rows[0].id;
  await call('POST', '/inventory/gold/in', { material_id: mat, weight: '100', note: 'رصيد' });
  const m = (await pool.query("insert into users(username, password_hash, full_name, role_code, kind, employee_no) values ('mcpol',$1,'ماكينة البوليش','worker','machine','M1') returning id", [hashPassword('Mc#2026xx')])).rows[0].id;
  const w = (await pool.query("insert into users(username, password_hash, full_name, role_code, employee_no) values ('mcw',$1,'عامل قبل المكينة','worker','MW1') returning id", [hashPassword('Mw#2026xx')])).rows[0].id;
  let wk = '';
  const W = async (mt, p, body) => { const r = await fetch(base + '/api' + p, { method: mt, headers: { cookie: wk, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); const sc = r.headers.get('set-cookie'); if (sc) wk = sc.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await W('POST', '/auth/login', { username: 'mcw', password: 'Mw#2026xx' });
  const mkOrder = async (t) => {
    const o = (await call('POST', '/orders', { title: t, product_type: 'خاتم', karat: 21, quantity: 1, material_id: mat })).data;
    for (let i = 0; i < 8 && !(await pool.query('select s.handles_gold h from orders o join stages s on s.id=o.current_stage_id where o.id=$1', [o.id])).rows[0].h; i++) await call('POST', `/orders/${o.id}/advance`, { force: true, reason: 'x' });
    await call('POST', `/admin/stages/${(await pool.query('select current_stage_id s from orders where id=$1', [o.id])).rows[0].s}/rate`, { rate_percent: '0', note: 'x' });
    return o;
  };
  // تسليم مباشر لمكينة: مسجل فوراً
  const o1 = await mkOrder('خاتم مكينة');
  const c1 = (await call('POST', '/sup/issue', { worker_id: m, items: [{ order_id: o1.id, weight: '10' }] })).data.custodies[0];
  const r1 = (await pool.query('select worker_ack_at, work_state from custodies where id=$1', [c1.id])).rows[0];
  assert.ok(r1.worker_ack_at, 'بدون قبول'); assert.equal(r1.work_state, 'in_progress');
  // عهدة عامة لمكينة
  await call('POST', '/inventory/gold/to-worker', { worker_id: m, material_id: mat, weight: '3', purpose: 'تشغيل', loss_rate_percent: '0' });
  assert.ok((await pool.query("select worker_ack_at from custodies where worker_id=$1 and kind='general'", [m])).rows[0].worker_ack_at);
  // تحويل من عامل لمكينة: العامل لا يحوّل، والمشرف يحوّل ويُسجل فوراً
  const o2 = await mkOrder('خاتم تحويل لمكينة');
  const c2 = (await call('POST', '/sup/issue', { worker_id: w, items: [{ order_id: o2.id, weight: '8' }] })).data.custodies[0];
  await W('POST', `/w/custody/${c2.id}/ack`, {});
  assert.ok(!(await W('GET', '/w/workers')).data.some((x) => x.id === m), 'المكائن لا تظهر للعامل');
  assert.equal((await W('POST', `/w/custody/${c2.id}/transfer`, { to_worker_id: m, weight: '8' })).status, 403);
  const tr = await call('POST', `/sup/custody/${c2.id}/transfer`, { to_worker_id: m, weight: '7.9' });
  assert.equal(tr.status, 200, JSON.stringify(tr.data));
  assert.ok(tr.data.auto?.ok, 'اكتمل فوراً');
  const nc = (await pool.query("select id, worker_id, weight_issued::float w, worker_ack_at from custodies where worker_id=$1 and order_id=$2 and status='open'", [m, o2.id])).rows[0];
  assert.deepEqual([nc.worker_id, nc.w, !!nc.worker_ack_at], [m, 7.9, true]);
  assert.equal((await pool.query("select status from custody_transfers where id=$1", [tr.data.id])).rows[0].status, 'accepted');
  assert.equal(await bal('worker', w, mat), await heldOf(w, mat), 'العجز يبقى في حساب العامل حتى إقفال الشهر');
  assert.equal(Number((await pool.query('select actual_loss from settlements where custody_id=$1', [c2.id])).rows[0].actual_loss), 0.1, 'الفرق عجز على العامل');
  // الاستلام من المكينة
  const rc = await call('POST', '/sup/receive', { worker_id: m, items: [{ custody_id: nc.id, returned_weight: '7.9', advance: false }] });
  assert.equal(rc.status, 200, JSON.stringify(rc.data));
  assert.equal(await bal('worker', m, mat), 13, '10 + 3 باقية على المكينة');
});

test('تصحيح تسوية خاطئة: يلغي العجز غير الطبيعي ويعيد الذهب لعهدة العامل، ثم استلام صحيح', async () => {
  const mat = (await pool.query("select id from materials where metal='gold' and karat=21 and active")).rows[0].id;
  await call('POST', '/inventory/gold/in', { material_id: mat, weight: '400', note: 'رصيد' });
  const w = (await pool.query("insert into users(username, password_hash, full_name, role_code, employee_no) values ('fixw',$1,'عامل تصحيح','worker','FX1') returning id", [hashPassword('Fx#2026xx')])).rows[0].id;
  const o = (await call('POST', '/orders', { title: 'طقم تصحيح', product_type: 'خاتم', karat: 21, quantity: 1, material_id: mat })).data;
  for (let i = 0; i < 8 && !(await pool.query('select s.handles_gold h from orders o join stages s on s.id=o.current_stage_id where o.id=$1', [o.id])).rows[0].h; i++) await call('POST', `/orders/${o.id}/advance`, { force: true, reason: 'x' });
  const c = (await call('POST', '/sup/issue', { worker_id: w, items: [{ order_id: o.id, weight: '300' }] })).data.custodies[0];
  // خطأ إدخال: 0.91 بدل 299.91
  const noNote = await call('POST', '/sup/receive', { worker_id: w, items: [{ custody_id: c.id, returned_weight: '0.91' }] });
  assert.equal(noNote.status, 400, 'عجز كبير بدون ملاحظة يُرفض');
  assert.match(noNote.data.error, /عجز كبير/);
  const bad = await call('POST', '/sup/receive', { worker_id: w, items: [{ custody_id: c.id, returned_weight: '0.91', reason: 'كتبتها خطأ' }] });
  assert.equal(bad.status, 200, JSON.stringify(bad.data));
  assert.equal(bad.data.results[0].settlement.status, 'pending_review', 'يُحال لمراجعة العجز بدل الاعتماد');
  const prof = async () => (await call('GET', `/sup/workers/${w}`)).data;
  const stId = (await prof()).custodies.find((x) => x.id === c.id).settlement_id;
  const rv = await call('POST', `/sup/settlements/${stId}/reverse`, { reason: 'خطأ في إدخال الوزن' });
  assert.equal(rv.status, 200, JSON.stringify(rv.data));
  const p2 = await prof();
  assert.equal(Number(p2.totals.abnormal_loss_total), 0, 'أُلغي العجز');
  assert.equal(await bal('worker', w, mat), 300, 'الذهب عاد للعامل');
  assert.equal(p2.custodies.find((x) => x.id === c.id).status, 'open');
  const ok = await call('POST', '/sup/receive', { worker_id: w, items: [{ custody_id: c.id, returned_weight: '299.91', advance: false }] });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.ok(Number((await prof()).totals.abnormal_loss_total) < 0.1);
});

test('تحويل العهدة لعامل آخر: نفس المرحلة (إعادة إسناد) والعهدة العامة، والخامات لا تُحوّل', async () => {
  const mat = (await pool.query("select id from materials where metal='gold' and karat=21 and active")).rows[0].id;
  await call('POST', '/inventory/gold/in', { material_id: mat, weight: '100', note: 'رصيد' });
  const mkW = async (u) => { const id = (await pool.query("insert into users(username, password_hash, full_name, role_code, employee_no) values ($1,$2,$1,'worker',$1) returning id", [u, hashPassword('Ss#2026xx')])).rows[0].id; let ck = '';
    const go = async (m, p, body) => { const r = await fetch(base + '/api' + p, { method: m, headers: { cookie: ck, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); const sc = r.headers.get('set-cookie'); if (sc) ck = sc.split(';')[0]; return { status: r.status, data: await r.json() }; };
    await go('POST', '/auth/login', { username: u, password: 'Ss#2026xx' }); return { id, go }; };
  const A = await mkW('ssA'), B = await mkW('ssB');
  // طلب: نفس المرحلة
  const o = (await call('POST', '/orders', { title: 'خاتم إعادة إسناد', product_type: 'خاتم', karat: 21, quantity: 1, material_id: mat })).data;
  for (let i = 0; i < 8 && !(await pool.query('select s.handles_gold h from orders o join stages s on s.id=o.current_stage_id where o.id=$1', [o.id])).rows[0].h; i++) await call('POST', `/orders/${o.id}/advance`, { force: true, reason: 'x' });
  const st = (await pool.query('select current_stage_id s from orders where id=$1', [o.id])).rows[0].s;
  await call('POST', `/admin/stages/${st}/rate`, { rate_percent: '0', note: 'x' });
  const c = (await call('POST', '/sup/issue', { worker_id: A.id, items: [{ order_id: o.id, weight: '10' }] })).data.custodies[0];
  await A.go('POST', `/w/custody/${c.id}/ack`, {});
  const tr = await call('POST', `/sup/custody/${c.id}/transfer`, { to_worker_id: B.id, weight: '10', mode: 'same_stage' });
  assert.equal(tr.status, 200, JSON.stringify(tr.data));
  const ac = { data: tr.data.auto };
  assert.equal((await pool.query('select current_stage_id s from orders where id=$1', [o.id])).rows[0].s, st, 'الطلب بقي في مرحلته');
  const nc = (await pool.query("select stage_id, worker_ack_at from custodies where id=$1", [ac.data.custody_id])).rows[0];
  assert.deepEqual([nc.stage_id, !!nc.worker_ack_at], [st, true]);
  assert.equal(await bal('worker', B.id, mat), 10);
  // عهدة عامة: تُحوّل وتظهر للمستلم، والفرق عجز على المرسل
  await call('POST', '/inventory/gold/to-worker', { worker_id: A.id, material_id: mat, weight: '6', purpose: 'لحام', loss_rate_percent: '0' });
  const gc = (await pool.query("select id from custodies where worker_id=$1 and kind='general' and status='open'", [A.id])).rows[0].id;
  await A.go('POST', `/w/custody/${gc}/ack`, {});
  assert.equal((await call('POST', `/sup/custody/${gc}/transfer`, { to_worker_id: B.id, weight: '6.5' })).status, 409, 'لا يُحوّل أكثر من العهدة العامة');
  const tg = await call('POST', `/sup/custody/${gc}/transfer`, { to_worker_id: B.id, weight: '5.9' });
  assert.equal(tg.status, 200, JSON.stringify(tg.data));
  const ag = { data: tg.data.auto };
  const g2 = (await pool.query("select purpose, weight_issued::float w, worker_ack_at from custodies where id=$1", [ag.data.custody_id])).rows[0];
  assert.deepEqual([g2.purpose, g2.w, !!g2.worker_ack_at], ['لحام', 5.9, true]);
  assert.equal(await bal('worker', A.id, mat), await heldOf(A.id, mat), 'العجز يبقى في حساب العامل حتى إقفال الشهر');
  assert.equal(await bal('worker', B.id, mat), 15.9);
  assert.equal(Number((await pool.query('select actual_loss from settlements where custody_id=$1', [gc])).rows[0].actual_loss), 0.1);
  // الخامات لا تُحوّل
  const f = (await call('POST', '/findings', { name: 'قفل تحويل', category: 'قفل', material_id: mat })).data;
  await call('POST', `/findings/${f.id}/in`, { source: 'vault', weight: '2', pieces: '2' });
  await call('POST', '/findings/issue', { worker_id: A.id, items: [{ finding_id: f.id, pieces: 1, weight: '1' }] });
  const fc = (await pool.query('select id from custodies where finding_id=$1 and worker_id=$2', [f.id, A.id])).rows[0].id;
  assert.equal((await call('POST', `/sup/custody/${fc}/transfer`, { to_worker_id: B.id, weight: '1' })).status, 400);
});

test('تحويل جزء من العهدة لعامل آخر: ينتقل الجزء فقط ويبقى الباقي لدى المرسل بلا عجز، وتحويل الكل بوزن ناقص كثيراً يُمنع', async () => {
  const mat = (await pool.query("select id from materials where metal='gold' and karat=18 and active")).rows[0].id;
  await call('POST', '/inventory/gold/in', { material_id: mat, weight: '200', note: 'رصيد' });
  const mkW = async (u) => { const id = (await pool.query("insert into users(username, password_hash, full_name, role_code, employee_no) values ($1,$2,$1,'worker',$1) returning id", [u, hashPassword('Ss#2026xx')])).rows[0].id; let ck = '';
    const go = async (m, p, body) => { const r = await fetch(base + '/api' + p, { method: m, headers: { cookie: ck, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); const sc = r.headers.get('set-cookie'); if (sc) ck = sc.split(';')[0]; return { status: r.status, data: await r.json() }; };
    await go('POST', '/auth/login', { username: u, password: 'Ss#2026xx' }); return { id, go }; };
  const A = await mkW('ptA'), B = await mkW('ptB');
  // عهدة عامة 20 جم: تحويل 3.24 جزءاً
  await call('POST', '/inventory/gold/to-worker', { worker_id: A.id, material_id: mat, weight: '20', purpose: 'لحام', loss_rate_percent: '0' });
  const gc = (await pool.query("select id from custodies where worker_id=$1 and kind='general' and status='open'", [A.id])).rows[0].id;
  await A.go('POST', `/w/custody/${gc}/ack`, {});
  const full = await call('POST', `/sup/custody/${gc}/transfer`, { to_worker_id: B.id, weight: '3.24' });
  assert.equal(full.status, 400, 'تحويل الكل بوزن أقل بكثير من العهدة يُمنع (كان يُحسب الباقي عجزاً)');
  assert.match(full.data.error, /جزء من العهدة/);
  assert.equal((await call('POST', `/sup/custody/${gc}/transfer`, { to_worker_id: B.id, weight: '20', portion: 'part' })).status, 400, 'الجزء أقل من الكل');
  const tr = await call('POST', `/sup/custody/${gc}/transfer`, { to_worker_id: B.id, weight: '3.24', portion: 'part' });
  assert.equal(tr.status, 200, JSON.stringify(tr.data));
  assert.equal(tr.data.portion, 'part');
  const ac = { data: tr.data.auto };
  const g1 = (await pool.query('select status, (weight_issued-weight_used)::float r from custodies where id=$1', [gc])).rows[0];
  assert.deepEqual([g1.status, g1.r], ['open', 16.76], 'الباقي يبقى مفتوحاً لدى المرسل');
  assert.equal((await pool.query('select count(*)::int n from settlements where custody_id=$1', [gc])).rows[0].n, 0, 'لا تسوية ولا عجز');
  assert.equal(await bal('worker', A.id, mat), 16.76);
  assert.equal(await bal('worker', B.id, mat), 3.24);
  const g2 = (await pool.query("select kind, purpose, weight_issued::float w, worker_ack_at from custodies where id=$1", [ac.data.custody_id])).rows[0];
  assert.deepEqual([g2.kind, g2.purpose, g2.w, !!g2.worker_ack_at], ['general', 'لحام', 3.24, true]);
  // عهدة طلب: الجزء يبقى في نفس المرحلة حتى لو طُلبت التالية
  const o = (await call('POST', '/orders', { title: 'خاتم جزء', product_type: 'خاتم', karat: 18, quantity: 1, material_id: mat })).data;
  for (let i = 0; i < 8 && !(await pool.query('select s.handles_gold h from orders o join stages s on s.id=o.current_stage_id where o.id=$1', [o.id])).rows[0].h; i++) await call('POST', `/orders/${o.id}/advance`, { force: true, reason: 'x' });
  const st = (await pool.query('select current_stage_id s from orders where id=$1', [o.id])).rows[0].s;
  const c = (await call('POST', '/sup/issue', { worker_id: A.id, items: [{ order_id: o.id, weight: '10' }] })).data.custodies[0];
  await A.go('POST', `/w/custody/${c.id}/ack`, {});
  const t2 = await call('POST', `/sup/custody/${c.id}/transfer`, { to_worker_id: B.id, weight: '4', portion: 'part', mode: 'next_stage' });
  assert.equal(t2.status, 200, JSON.stringify(t2.data));
  const a2 = { data: t2.data.auto };
  assert.equal((await pool.query('select current_stage_id s from orders where id=$1', [o.id])).rows[0].s, st, 'الطلب بقي في مرحلته');
  const c1 = (await pool.query('select status, (weight_issued-weight_used)::float r from custodies where id=$1', [c.id])).rows[0];
  assert.deepEqual([c1.status, c1.r], ['open', 6]);
  const c2 = (await pool.query('select order_id, stage_id, weight_issued::float w from custodies where id=$1', [a2.data.custody_id])).rows[0];
  assert.deepEqual([c2.order_id, c2.stage_id, c2.w], [o.id, st, 4]);
  assert.equal(await bal('worker', A.id, mat), 22.76);
  assert.equal(await bal('worker', B.id, mat), 7.24);
});

test('قبول أحد المشرفين يُعمَّم على باقي المشرفين: الإشعار يُعلَّم بمن عالجه عند الجميع', async () => {
  const mat = (await pool.query("select id from materials where metal='gold' and karat=21 and active")).rows[0].id;
  await call('POST', '/inventory/gold/in', { material_id: mat, weight: '50', note: 'رصيد' });
  const mk = async (u, role, kind = null) => {
    const id = (await pool.query("insert into users(username, password_hash, full_name, role_code, employee_no, must_change_password) values ($1,$2,$1,$3,$1,false) returning id", [u, hashPassword('Nt#2026xx'), role])).rows[0].id;
    let ck = ''; const go = async (m, p, body) => { const r = await fetch(base + '/api' + p, { method: m, headers: { cookie: ck, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); const sc = r.headers.get('set-cookie'); if (sc) ck = sc.split(';')[0]; return { status: r.status, data: await r.json() }; };
    await go('POST', '/auth/login', { username: u, password: 'Nt#2026xx' }); void kind; return { id, go };
  };
  const S1 = await mk('ntsup1', 'supervisor'), S2 = await mk('ntsup2', 'supervisor'), Wk = await mk('ntwrk', 'worker');
  await call('POST', '/inventory/gold/to-worker', { worker_id: Wk.id, material_id: mat, weight: '10', purpose: 'لحام', loss_rate_percent: '0' });
  const c = (await Wk.go('GET', '/w/tasks')).data.custodies[0];
  await Wk.go('POST', `/w/custody/${c.id}/ack`, {});
  const rq = (await Wk.go('POST', `/w/custody/${c.id}/return-request`, { weight: '2' })).data;
  const notif = async (S) => (await S.go('GET', '/notifications')).data.find((n) => n.ref === `return_request:${rq.id}`);
  const n1 = await notif(S1), n2 = await notif(S2);
  assert.ok(n1 && n2 && !n2.read_at && !n2.resolved_at, 'وصل للمشرفَين');
  // المشرف الأول يؤكد ← يُعلَّم عند الثاني
  assert.equal((await S1.go('POST', `/sup/return-requests/${rq.id}/accept`, { weight: '2' })).status, 200);
  const n2b = await notif(S2);
  assert.ok(n2b.resolved_at && n2b.read_at, 'عولج ومقروء عند الثاني');
  assert.match(n2b.resolved_note, /ntsup1/);
  assert.equal((await S2.go('GET', '/sup/return-requests')).data.filter((x) => x.id === rq.id).length, 0, 'اختفى من قائمة الثاني');
  assert.equal((await S2.go('POST', `/sup/return-requests/${rq.id}/accept`, {})).status, 409);
  // إنهاء المرحلة ← الاستلام يعالج الإشعار عند الجميع
  await Wk.go('POST', `/w/custody/${c.id}/start`, {});
  await Wk.go('POST', `/w/custody/${c.id}/finish`, {});
  assert.ok(!(await S2.go('GET', '/notifications')).data.find((n) => n.ref === `custody_finish:${c.id}`).resolved_at);
  assert.equal((await S1.go('POST', '/sup/receive', { worker_id: Wk.id, items: [{ custody_id: c.id, returned_weight: '8' }] })).status, 200);
  const fin = (await S2.go('GET', '/notifications')).data.find((n) => n.ref === `custody_finish:${c.id}`);
  assert.ok(fin.resolved_at); assert.match(fin.resolved_note, /استلمه ntsup1/);
});

test('ترتيب العمال والمكائن ثابت حسب الرقم في التسليم والاستلام والمتابعة (لا يتغير مع العهد)', async () => {
  const mk = (u, no, kind = 'person') => pool.query("insert into users(username, password_hash, full_name, role_code, employee_no, kind) values ($1,$2,$1,'worker',$3,$4) returning id", [u, hashPassword('Ss#2026xx'), no, kind]);
  await mk('ord10', '9010'); await mk('ord2', '9002'); await mk('ordM', 'M9005', 'machine');
  const nos = (await call('GET', '/sup/workers')).data.map((w) => w.employee_no).filter((n) => ['9010', '9002', 'M9005'].includes(n));
  assert.deepEqual(nos, ['9002', 'M9005', '9010'], 'ترتيب رقمي (2 قبل 10) والمكينة في مكان رقمها');
  const all = (await call('GET', '/sup/workers')).data.map((w) => w.id);
  const mat = (await pool.query("select id from materials where metal='gold' and karat=18 and active")).rows[0].id;
  await call('POST', '/inventory/gold/in', { material_id: mat, weight: '5', note: 'رصيد' });
  const last = all[all.length - 1];
  await call('POST', '/inventory/gold/to-worker', { worker_id: last, material_id: mat, weight: '1', purpose: 'x', loss_rate_percent: '0' });
  assert.deepEqual((await call('GET', '/sup/workers')).data.map((w) => w.id), all, 'العهدة لا تغير مكان العامل');
});

test('نقل الطلب لمرحلة تتطلب تسليم واستلام: رسالة توضيحية ثم الموافقة تنقله بنفس وزن الذهب', async () => {
  const mat = (await pool.query("select id from materials where metal='gold' and karat=18 and active")).rows[0].id;
  await call('POST', '/inventory/gold/in', { material_id: mat, weight: '50', note: 'رصيد' });
  const o = (await call('POST', '/orders', { title: 'نقل بنفس الوزن', product_type: 'خاتم', karat: 18, quantity: 1, material_id: mat })).data;
  for (let i = 0; i < 8 && !(await pool.query('select s.handles_gold h from orders o join stages s on s.id=o.current_stage_id where o.id=$1', [o.id])).rows[0].h; i++) await call('POST', `/orders/${o.id}/advance`, { force: true, reason: 'x' });
  const st = (await pool.query('select current_stage_id s from orders where id=$1', [o.id])).rows[0].s;
  await pool.query('update stages set requires_weight=true where id=$1', [st]);
  const before = await bal('order', o.id, mat);
  const r1 = await call('POST', `/orders/${o.id}/advance`, {});
  assert.equal(r1.status, 409);
  assert.equal(r1.data.details?.needs_gold, true, 'الخادم يطلب التأكيد');
  const r2 = await call('POST', `/orders/${o.id}/advance`, { skip_gold: true });
  assert.equal(r2.status, 200, JSON.stringify(r2.data));
  assert.notEqual((await pool.query('select current_stage_id s from orders where id=$1', [o.id])).rows[0].s, st, 'انتقل للمرحلة التالية');
  assert.equal(await bal('order', o.id, mat), before, 'بنفس وزن الذهب');
  const log = (await pool.query("select note as reason from order_stage_log where order_id=$1 and stage_id=$2 and event='completed' order by id desc limit 1", [o.id, st])).rows[0];
  assert.match(log.reason, /بنفس وزن الذهب/);
});

test('إلغاء ذهب مستلم من العميل سُجّل بالخطأ: حركة عكسية للمدير بسبب، ثم تسجيل الوزن الصحيح', async () => {
  const mat = (await pool.query("select id from materials where metal='gold' and karat=18 and active")).rows[0].id;
  const cust = (await pool.query('select id from customers limit 1')).rows[0]?.id;
  const o = (await call('POST', '/orders', { title: 'ذهب العميل', product_type: 'خاتم', karat: 18, quantity: 1, material_id: mat, ...(cust ? { customer_id: cust } : {}) })).data;
  for (let i = 0; i < 3 && (await pool.query('select status from orders where id=$1', [o.id])).rows[0].status !== 'in_production'; i++) await call('POST', `/orders/${o.id}/advance`, { force: true, reason: 'x' });
  await pool.query("update orders set status='in_production' where id=$1 and status not in ('in_production')", [o.id]);
  assert.equal((await call('POST', `/orders/${o.id}/allocate`, { source: 'customer', weight: '50', note: 'خطأ' })).status, 200);
  const d = (await call('GET', `/orders/${o.id}`)).data;
  assert.equal(d.customerGold.length, 1);
  const mv = d.customerGold[0].id;
  assert.equal((await call('POST', `/orders/${o.id}/customer-gold/${mv}/reverse`, {})).status, 400, 'السبب إلزامي');
  assert.equal((await call('POST', `/orders/${o.id}/customer-gold/${mv}/reverse`, { reason: 'الوزن الصحيح 5' })).status, 200);
  assert.equal((await call('POST', `/orders/${o.id}/customer-gold/${mv}/reverse`, { reason: 'x' })).status, 409, 'لا يُلغى مرتين');
  assert.equal(await bal('order', o.id, mat), 0);
  await call('POST', `/orders/${o.id}/allocate`, { source: 'customer', weight: '5' });
  assert.equal(await bal('order', o.id, mat), 5);
  assert.equal((await call('GET', `/orders/${o.id}`)).data.customerGold.length, 1);
});

test('طلب متعدد المنتجات من شاشتنا: رقم واحد وبنود، بيانات مشتركة، ومنتج واحد يبقى طلباً عادياً', async () => {
  const r = await call('POST', '/orders/multi', { due_date: '2030-01-15', items: [
    { title: 'خاتم متعدد', product_type: 'خاتم', karat: '18', quantity: '2', approx_weight: '4' },
    { title: 'حلق متعدد', product_type: 'حلق', karat: '21', quantity: '1' }] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.orders.length, 2);
  const rows = (await pool.query('select order_no, cart_ref, status, title, quantity, to_char(due_date, \'YYYY-MM-DD\') d from orders where id = any($1::int[]) order by id', [r.data.orders.map((o) => o.id)])).rows;
  assert.deepEqual(rows.map((x) => x.order_no), [`${r.data.cart_ref}-1`, `${r.data.cart_ref}-2`]);
  assert.ok(rows.every((x) => x.cart_ref === r.data.cart_ref && x.status === 'in_production' && x.d === '2030-01-15'));
  assert.deepEqual(rows.map((x) => [x.title, x.quantity]), [['خاتم متعدد', 2], ['حلق متعدد', 1]]);
  const d = (await call('GET', `/orders/${r.data.orders[1].id}`)).data;
  assert.equal(d.siblings.length, 2, 'البنود تظهر معاً في صفحة الطلب');
  const one = await call('POST', '/orders/multi', { items: [{ title: 'منتج واحد', product_type: 'خاتم', karat: '21' }] });
  assert.equal(one.data.cart_ref, null);
  assert.equal((await pool.query('select cart_ref from orders where id=$1', [one.data.orders[0].id])).rows[0].cart_ref, null);
  const bad = await call('POST', '/orders/multi', { items: [{ title: 'سليم', karat: '21' }, { title: 'خطأ', karat: '21', quantity: '0' }] });
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /^المنتج 2:/);
  assert.equal((await pool.query("select count(*)::int n from orders where title='سليم'")).rows[0].n, 0, 'لا يُنشأ شيء عند خطأ في أي منتج');
  assert.equal((await call('POST', '/orders/multi', { items: [] })).status, 400);
});

test('مدير المبيعات: يضيف للسلة ويختار العميل والفرع، والطلب يُسجل باسم العميل ويصله إشعار', async () => {
  const cust = (await pool.query("insert into customers(shop_name, owner_name, phone, status) values ('محل المبيعات','أبو علي','0551112222','approved') returning id")).rows[0].id;
  const br = (await pool.query("insert into customer_branches(customer_id, name) values ($1,'فرع العليا') returning id", [cust])).rows[0].id;
  const cu = (await pool.query("insert into users(username, password_hash, full_name, role_code, customer_id) values ('sales_cust',$1,'محل المبيعات','customer',$2) returning id", [hashPassword('Ss#2026xx'), cust])).rows[0].id;
  const other = (await pool.query("insert into customers(shop_name, status) values ('محل غير معتمد','pending') returning id")).rows[0].id;
  const p = (await pool.query("insert into products(sku, name, product_type, karats, colors, approx_weight, active) values ('SLS-1','خاتم مبيعات','خاتم','{21}','{yellow}',3,true) returning id")).rows[0].id;
  const pOnly = (await pool.query("insert into products(sku, name, product_type, karats, colors, approx_weight, active, allowed_customer_ids) values ('SLS-2','خاص بعميل آخر','خاتم','{21}','{yellow}',3,true,$1) returning id", [[other]])).rows[0].id;
  // حساب مدير المبيعات
  await pool.query("insert into users(username, password_hash, full_name, role_code) values ('sales1',$1,'سالم المبيعات','sales_manager')", [hashPassword('Ss#2026xx')]);
  let ck = '';
  const S = async (m, path, body) => { const r = await fetch(base + '/api' + path, { method: m, headers: { cookie: ck, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); const sc = r.headers.get('set-cookie'); if (sc) ck = sc.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await S('POST', '/auth/login', { username: 'sales1', password: 'Ss#2026xx' });
  const list = (await S('GET', '/sales/customers')).data;
  const row = list.find((c) => c.id === cust);
  assert.ok(row && row.branches.some((b) => b.id === br), 'العملاء المعتمدون مع فروعهم');
  assert.ok(!list.some((c) => c.id === other), 'غير المعتمد لا يظهر');
  const items = [{ product_id: p, karat: 21, color: 'yellow', quantity: 5 }];
  assert.equal((await S('POST', '/sales/orders', { customer_id: other, items })).status, 400, 'عميل غير معتمد');
  assert.equal((await S('POST', '/sales/orders', { customer_id: cust, items: [{ product_id: pOnly, karat: 21, quantity: 5 }] })).status, 400, 'منتج غير مسموح لهذا العميل');
  assert.equal((await S('POST', '/store/orders', { items })).status, 403, 'لا يطلب كعميل مباشرة');
  const r = await S('POST', '/sales/orders', { customer_id: cust, branch_id: br, items });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const o = (await pool.query('select customer_id, branch_id, created_by, status, source from orders where id=$1', [r.data.orders[0].id])).rows[0];
  const seller = (await pool.query("select id from users where username='sales1'")).rows[0].id;
  assert.deepEqual([o.customer_id, o.branch_id, o.created_by, o.status, o.source], [cust, br, seller, 'pending_review', 'store_catalog']);
  const n = (await pool.query("select title from notifications where user_id=$1 order by id desc limit 1", [cu])).rows[0];
  assert.match(n.title, /سالم المبيعات/);
  // موظف بدون الصلاحية
  ck = '';
  await pool.query("insert into users(username, password_hash, full_name, role_code) values ('sup_nosales',$1,'مشرف','supervisor')", [hashPassword('Ss#2026xx')]);
  await S('POST', '/auth/login', { username: 'sup_nosales', password: 'Ss#2026xx' });
  assert.equal((await S('GET', '/sales/customers')).status, 403);
});

test('المطابقة اليومية تحت الصب: القائم − الأكياس − المعالق − العلب − وزن آخر = الباقي، بأوزان قابلة للتعديل', async () => {
  const r = await call('POST', '/casting/daily', { gross: '100', bags: '4', spoons: '2', boxes_weight: '10.5', other_weight: '1', other_note: 'ورق' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(Number(r.data.net), +(100 - 4 * 0.383 - 2 * 0.75 - 10.5 - 1).toFixed(3));
  const r2 = await call('POST', '/casting/daily', { gross: '50', bags: '2', bag_weight: '0.4', spoons: '1', spoon_weight: '0.8' });
  assert.equal(Number(r2.data.net), +(50 - 0.8 - 0.8).toFixed(3));
  const d = (await call('GET', '/casting/daily')).data;
  assert.equal(d.rows.length, 2);
  assert.deepEqual([Number(d.defaults.bag_weight), Number(d.defaults.spoon_weight)], [0.4, 0.8], 'آخر وزن مستخدم يصبح الافتراضي');
  assert.equal((await call('POST', '/casting/daily', { gross: '1', bags: '10' })).status, 400, 'الخصومات أكبر من القائم');
  assert.equal((await call('POST', '/casting/daily', { gross: '' })).status, 400);
  assert.equal((await call('POST', '/casting/daily', { gross: '5', bags: '1.5' })).status, 400, 'عدد الأكياس صحيح');
  assert.equal((await call('DELETE', `/casting/daily/${r.data.id}`)).status, 200);
  assert.equal((await call('GET', '/casting/daily')).data.rows.length, 1);
});

test('تخفيض ذهب الطلب المسجل بالزيادة: يرجع للخزنة بسبب إلزامي ولا يتجاوز رصيد الطلب', async () => {
  const mat = (await pool.query("select id from materials where metal='gold' and karat=18 and active")).rows[0].id;
  await call('POST', '/inventory/gold/in', { material_id: mat, weight: '200', note: 'رصيد' });
  const o = (await call('POST', '/orders', { title: 'تخفيض', product_type: 'خاتم', karat: 18, material_id: mat })).data;
  await call('POST', `/orders/${o.id}/allocate`, { source: 'vault', weight: '99.44' });
  const v0 = await bal('vault', null, mat);
  assert.equal((await call('POST', `/orders/${o.id}/deallocate`, { weight: '50' })).status, 400, 'السبب إلزامي');
  assert.equal((await call('POST', `/orders/${o.id}/deallocate`, { weight: '100', note: 'x' })).status, 400, 'أكثر من رصيد الطلب');
  assert.equal((await call('POST', `/orders/${o.id}/deallocate`, { weight: '89.44', note: 'سُجل أكثر من الفعلي' })).status, 200);
  assert.equal(await bal('order', o.id, mat), 10);
  assert.equal(await bal('vault', null, mat), v0 + 89.44);
  const log = (await pool.query("select note from order_stage_log where order_id=$1 and event='note' order by id desc limit 1", [o.id])).rows[0].note;
  assert.match(log, /تخفيض ذهب الطلب 89.44/);
});

test('العجز يبقى في حساب العامل حتى إقفال الشهر: الزيادة تُسحب من عهده الأخرى ثم من عجزه المعلق، والإقفال يثبّت العجز عليه', async () => {
  const mat = (await pool.query("select id from materials where metal='gold' and karat=21 and active")).rows[0].id;
  await call('POST', '/inventory/gold/in', { material_id: mat, weight: '500', note: 'رصيد' });
  const w = (await pool.query("insert into users(username, password_hash, full_name, role_code, employee_no) values ('heldW',$1,'عامل المعلق','worker','HW1') returning id", [hashPassword('Ss#2026xx')])).rows[0].id;
  const mk = async (t) => {
    const o = (await call('POST', '/orders', { title: t, product_type: 'خاتم', karat: 21, material_id: mat })).data;
    for (let i = 0; i < 8 && !(await pool.query('select s.handles_gold h from orders o join stages s on s.id=o.current_stage_id where o.id=$1', [o.id])).rows[0].h; i++) await call('POST', `/orders/${o.id}/advance`, { force: true, reason: 'x' });
    await call('POST', `/admin/stages/${(await pool.query('select current_stage_id s from orders where id=$1', [o.id])).rows[0].s}/rate`, { rate_percent: '0', note: 'x' });
    return (await call('POST', '/sup/issue', { worker_id: w, items: [{ order_id: o.id, weight: '10' }] })).data.custodies[0];
  };
  const recon = async () => (await call('GET', '/inventory/reconciliation')).data.ok;
  // 1) عجز 1 جم: يبقى في رصيد العامل
  const c1 = await mk('معلق 1');
  const r1 = await call('POST', '/sup/receive', { worker_id: w, items: [{ custody_id: c1.id, returned_weight: '9' }] });
  assert.equal(r1.status, 200, JSON.stringify(r1.data));
  assert.equal(r1.data.results[0].settlement.status, 'approved');
  assert.equal(await bal('worker', w, mat), 1, 'العجز لم يخرج من حسابه');
  assert.equal(await bal('loss_abnormal', null, mat) >= 0, true);
  assert.equal(await recon(), true, 'المطابقة سليمة مع العجز المعلق');
  // 2) زيادة 0.4 بدون عهدة أخرى: تُغطى من عجزه المعلق بلا مراجعة
  const c2 = await mk('معلق 2');
  const r2 = await call('POST', '/sup/receive', { worker_id: w, items: [{ custody_id: c2.id, returned_weight: '10.4' }] });
  assert.equal(r2.status, 200, JSON.stringify(r2.data));
  assert.equal(r2.data.results[0].settlement.status, 'approved', 'لا مراجعة');
  assert.equal(Number(r2.data.results[0].settlement.held_offset), 0.4);
  assert.equal(await bal('worker', w, mat), 0.6);
  // 3) زيادة 0.5 مع عهدة عامة 2 جم: تُسحب من العهدة العامة أولاً
  await call('POST', '/inventory/gold/to-worker', { worker_id: w, material_id: mat, weight: '2', purpose: 'إضافات', loss_rate_percent: '0' });
  const c3 = await mk('معلق 3');
  const r3 = await call('POST', '/sup/receive', { worker_id: w, items: [{ custody_id: c3.id, returned_weight: '10.5' }] });
  assert.equal(r3.status, 200, JSON.stringify(r3.data));
  assert.equal(Number(r3.data.results[0].settlement.held_offset), 0);
  const g = (await pool.query("select (weight_issued - weight_used)::float l from custodies where worker_id=$1 and kind='general' and status='open'", [w])).rows[0];
  assert.equal(g.l, 1.5, 'خُصمت الزيادة من العهدة العامة');
  assert.equal(await bal('worker', w, mat), 2.1, 'عامة 1.5 + عجز معلق 0.6');
  // 4) زيادة أكبر من كل ما لديه: مراجعة كما كانت
  const c4 = await mk('معلق 4');
  assert.equal((await call('POST', '/sup/receive', { worker_id: w, items: [{ custody_id: c4.id, returned_weight: '13' }] })).status, 400, 'تحتاج ملاحظة ومراجعة');
  await call('POST', '/sup/receive', { worker_id: w, items: [{ custody_id: c4.id, returned_weight: '10' }] });
  // ملخص العجز الشهري: 1 − 0.4 = 0.6
  const month = new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 7);
  const la = (await call('GET', `/admin/loss-advances?month=${month}`)).data;
  const h = la.held.find((x) => x.worker_id === w);
  assert.equal(Number(h.held), 0.6);
  assert.equal(Number(la.workers.find((x) => x.worker_id === w).charged), 0.6, 'على حسابه في الشهر');
  // 5) إقفال الشهر: يثبّت العجز ويخرج من رصيده
  const lossAb0 = await bal('loss_abnormal', null, mat);
  const fx = await call('POST', '/admin/loss-advances/fix', { month, worker_id: w });
  assert.equal(fx.status, 200, JSON.stringify(fx.data));
  assert.equal(await bal('worker', w, mat), 1.5, 'بقيت العهدة العامة فقط');
  assert.equal(+(await bal('loss_abnormal', null, mat) - lossAb0).toFixed(4), 0.6, 'ثُبّت غير طبيعي (المسموح 0%)');
  assert.equal(await recon(), true);
  assert.equal((await call('POST', `/sup/settlements/${r1.data.results[0].settlement.id}/reverse`, { reason: 'x' })).status, 409, 'لا تصحيح بعد التثبيت');
  assert.equal((await call('GET', `/admin/loss-advances?month=${month}`)).data.held.filter((x) => x.worker_id === w).length, 0);
  const cl = (await call('GET', `/admin/loss-advances?month=${month}`)).data.closings.find((x) => x.worker_id === w);
  assert.equal(Number(cl.abnormal), 0.6);
});

test('فريق 3D: أي طلب يعرض كل منتجاته بكل صورها، ويضيف صور/ملفات 3D على كل منتج (لا تظهر للعميل)', async () => {
  const mat = (await pool.query("select id from materials where metal='gold' and karat=18 and active")).rows[0].id;
  const r = await call('POST', '/orders/multi', { items: [{ title: 'عقد 1', product_type: 'عقد', karat: '18' }, { title: 'عقد 2', product_type: 'عقد', karat: '18' }] });
  const [a, b] = r.data.orders;
  const mkUser = async (u, spec) => { await pool.query("insert into users(username, password_hash, full_name, role_code, employee_no, specialty) values ($1,$2,$1,'worker',$1,$3)", [u, hashPassword('D3d#2026xx'), spec]); let ck = '';
    const go = async (m, p, body, form) => { const res = await fetch(base + '/api' + p, { method: m, headers: form ? { cookie: ck } : { cookie: ck, 'content-type': 'application/json' }, body: form || (body ? JSON.stringify(body) : undefined) }); const sc = res.headers.get('set-cookie'); if (sc) ck = sc.split(';')[0]; return { status: res.status, data: await res.json() }; };
    await go('POST', '/auth/login', { username: u, password: 'D3d#2026xx' }); return go; };
  const d3 = await mkUser('d3all', 'ثري دي');
  const tw = await mkUser('d3not', 'تلميع');
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const fd = new FormData(); fd.append('files', new Blob([PNG], { type: 'image/png' }), 'render.png'); fd.append('files', new Blob(['solid x\nendsolid x\n'], { type: 'model/stl' }), 'ring.stl');
  const up = await d3('POST', `/w/orders/${b.id}/3d-files`, null, fd);
  assert.equal(up.status, 200, JSON.stringify(up.data));
  const v = (await d3('GET', `/w/orders/${a.id}`)).data;
  assert.equal(v.items3d.length, 2, 'كل منتجات الطلب');
  const it = v.items3d.find((x) => x.id === b.id);
  assert.deepEqual(it.files.map((f) => f.kind).sort(), ['model3d', 'model3d']);
  assert.equal((await pool.query("select count(*)::int n from order_files where order_id=$1 and kind='model3d' and not customer_visible", [b.id])).rows[0].n, 2, 'لا تظهر للعميل');
  assert.equal((await d3('POST', `/w/orders/${b.id}/3d`, { needs_design: true, needs_print: false })).status, 200);
  assert.equal((await d3('GET', `/w/orders/${a.id}`)).data.items3d.find((x) => x.id === b.id).needs_3d_design, true);
  // غير فريق 3D
  const fd2 = new FormData(); fd2.append('files', new Blob([PNG], { type: 'image/png' }), 'x.png');
  assert.equal((await tw('POST', `/w/orders/${b.id}/3d-files`, null, fd2)).status, 403);
  // أي عامل يمسح QR يرى بيانات الطلب (عرض فقط) بدون صور 3D الداخلية، ولا يعدّل عليه
  const view = await tw('GET', `/w/orders/${a.id}`);
  assert.equal(view.status, 200, JSON.stringify(view.data));
  assert.equal(view.data.items3d, null, 'بدون أدوات 3D');
  assert.equal(view.data.order.assigned_to_me, false);
  assert.equal((await tw('POST', `/w/orders/${a.id}/note`, { note: 'x' })).status, 403, 'لا ملاحظات على طلب غير مسند');
  const lk = await tw('GET', `/w/lookup?code=${encodeURIComponent((await pool.query('select order_no from orders where id=$1', [a.id])).rows[0].order_no)}`);
  assert.deepEqual([lk.status, lk.data.order_id, lk.data.custody_id], [200, a.id, null], 'المسح يفتح الطلب');
  void mat;
});

test('فريق 3D: صفحة التصاميم وصفحة الطباعة لكل منتج على حدة (وليس الطلب كاملاً)', async () => {
  const r = await call('POST', '/orders/multi', { items: [{ title: 'خاتم أ', product_type: 'خاتم', karat: '18' }, { title: 'حلق ب', product_type: 'حلق', karat: '18' }, { title: 'عقد ج', product_type: 'عقد', karat: '18' }] });
  const [a, b, c] = r.data.orders;
  const mkUser = async (u, spec) => { await pool.query("insert into users(username, password_hash, full_name, role_code, employee_no, specialty) values ($1,$2,$1,'worker',$1,$3)", [u, hashPassword('D3d#2026xx'), spec]); let ck = '';
    const go = async (m, p, body, form) => { const res = await fetch(base + '/api' + p, { method: m, headers: form ? { cookie: ck } : { cookie: ck, 'content-type': 'application/json' }, body: form || (body ? JSON.stringify(body) : undefined) }); const sc = res.headers.get('set-cookie'); if (sc) ck = sc.split(';')[0]; return { status: res.status, data: await res.json() }; };
    await go('POST', '/auth/login', { username: u, password: 'D3d#2026xx' }); return go; };
  const d3 = await mkUser('d3dp', 'ثري دي');
  await d3('POST', `/w/orders/${b.id}/3d`, { needs_design: true, needs_print: true });
  await d3('POST', `/w/orders/${c.id}/3d`, { needs_design: false, needs_print: true });
  const des = (await d3('GET', '/w/3d/design')).data.map((x) => x.id);
  assert.ok(des.includes(b.id) && !des.includes(a.id) && !des.includes(c.id), 'المنتج المحدد للتصميم فقط');
  const pr = (await d3('GET', '/w/3d/print')).data.map((x) => x.id);
  assert.ok(pr.includes(b.id) && pr.includes(c.id) && !pr.includes(a.id), 'كل منتج للطباعة وحده');
  assert.equal((await d3('POST', `/w/orders/${b.id}/3d-done`, { kind: 'design' })).status, 400, 'ارفع ملف التصميم أولاً');
  assert.equal((await d3('POST', `/w/orders/${b.id}/3d-done`, { kind: 'print' })).status, 400, 'الطباعة بعد التصميم');
  assert.equal((await d3('POST', `/w/orders/${c.id}/3d-done`, { kind: 'print' })).status, 200, 'طباعة منتج لا يحتاج تصميم');
  const fd = new FormData(); fd.append('files', new Blob(['solid x\nendsolid x\n'], { type: 'model/stl' }), 'b.stl');
  assert.equal((await d3('POST', `/w/orders/${b.id}/3d-files`, null, fd)).status, 200);
  assert.equal((await d3('POST', `/w/orders/${b.id}/3d-done`, { kind: 'design' })).status, 200);
  assert.ok(!(await d3('GET', '/w/3d/design')).data.some((x) => x.id === b.id), 'خرج من الحالية');
  assert.ok((await d3('GET', '/w/3d/design?done=1')).data.some((x) => x.id === b.id && x.design_by_name === 'd3dp'), 'في المنجزة');
  assert.equal((await d3('POST', `/w/orders/${b.id}/3d-done`, { kind: 'print' })).status, 200);
  const st = (await pool.query('select d3_design_done_at is not null d, d3_print_done_at is not null p from orders where id=$1', [b.id])).rows[0];
  assert.deepEqual([st.d, st.p], [true, true]);
  assert.equal((await pool.query('select count(*)::int n from orders where id=$1 and d3_print_done_at is not null', [a.id])).rows[0].n, 0, 'بقية منتجات الطلب لم تتأثر');
  assert.equal((await d3('POST', `/w/orders/${b.id}/3d-done`, { kind: 'print', undo: true })).status, 200, 'تراجع');
  const tw = await mkUser('d3no', 'تلميع');
  assert.equal((await tw('GET', '/w/3d/design')).status, 403);
  assert.equal((await tw('POST', `/w/orders/${c.id}/3d-done`, { kind: 'print' })).status, 403);
});

test('أولوية كل منتج (ليس مستعجلاً/مستعجل/مستعجل جداً) ترتب قوائم 3D، وباركود واحد للطلب كاملاً يطبعه فريق 3D', async () => {
  const r = await call('POST', '/orders/multi', { items: [{ title: 'أ', product_type: 'خاتم', karat: '18' }, { title: 'ب', product_type: 'حلق', karat: '18' }] });
  const [a, b] = r.data.orders;
  assert.equal((await call('POST', `/orders/${b.id}/priority`, { priority: 2 })).status, 200);
  assert.equal((await call('POST', `/orders/${b.id}/priority`, { priority: 5 })).status, 400);
  assert.equal((await pool.query('select priority from orders where id=$1', [a.id])).rows[0].priority, 0, 'بقية المنتجات لم تتأثر');
  const mkUser = async (u, spec) => { await pool.query("insert into users(username, password_hash, full_name, role_code, employee_no, specialty) values ($1,$2,$1,'worker',$1,$3)", [u, hashPassword('D3d#2026xx'), spec]); let ck = '';
    const go = async (m, p, body) => { const res = await fetch(base + '/api' + p, { method: m, headers: { cookie: ck, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); const sc = res.headers.get('set-cookie'); if (sc) ck = sc.split(';')[0]; return { status: res.status, data: await res.json() }; };
    await go('POST', '/auth/login', { username: u, password: 'D3d#2026xx' }); return go; };
  const d3 = await mkUser('d3pr', 'ثري دي');
  assert.equal((await d3('POST', `/w/orders/${a.id}/priority`, { priority: 1 })).status, 200);
  await d3('POST', `/w/orders/${a.id}/3d`, { needs_design: true, needs_print: false });
  await d3('POST', `/w/orders/${b.id}/3d`, { needs_design: true, needs_print: false });
  const des = (await d3('GET', '/w/3d/design')).data.filter((x) => [a.id, b.id].includes(x.id)).map((x) => x.id);
  assert.deepEqual(des, [b.id, a.id], 'المستعجل جداً أولاً');
  // باركود واحد للطلب كاملاً — فريق 3D يطبعه
  const lb = await d3('GET', `/orders/labels?ids=${a.id},${b.id}`);
  assert.equal(lb.status, 200);
  assert.equal(lb.data.length, 1, 'ملصق واحد للطلب');
  assert.equal(lb.data[0].qr_code, r.data.cart_ref.replace(/\D/g, ''));
  const tw = await mkUser('d3pn', 'تلميع');
  assert.equal((await tw('GET', `/orders/labels?ids=${a.id}`)).status, 403);
  assert.equal((await tw('POST', `/w/orders/${a.id}/priority`, { priority: 1 })).status, 403);
});

test('كشف حساب العامل: مدين (المسلَّم له والمحوّل إليه) ودائن (المستلم منه والمحوّل منه) والرصيد والإجمالي وتصدير Excel', async () => {
  const mat = (await pool.query("select id from materials where metal='gold' and karat=21 and active")).rows[0].id;
  await call('POST', '/inventory/gold/in', { material_id: mat, weight: '300', note: 'رصيد' });
  const mkW = async (u) => { const id = (await pool.query("insert into users(username, password_hash, full_name, role_code, employee_no) values ($1,$2,$1,'worker',$1) returning id", [u, hashPassword('Ss#2026xx')])).rows[0].id; let ck = '';
    const go = async (m, p, body) => { const r = await fetch(base + '/api' + p, { method: m, headers: { cookie: ck, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); const sc = r.headers.get('set-cookie'); if (sc) ck = sc.split(';')[0]; return { status: r.status, data: await r.json() }; };
    await go('POST', '/auth/login', { username: u, password: 'Ss#2026xx' }); return { id, go }; };
  const A = await mkW('stA'), B = await mkW('stB');
  await call('POST', '/inventory/gold/to-worker', { worker_id: A.id, material_id: mat, weight: '20', purpose: 'عامة', loss_rate_percent: '0' });
  const gc = (await pool.query("select id from custodies where worker_id=$1 and kind='general' and status='open'", [A.id])).rows[0].id;
  await A.go('POST', `/w/custody/${gc}/ack`, {});
  // تحويل جزء 5 جم لـ B
  assert.equal((await call('POST', `/sup/custody/${gc}/transfer`, { to_worker_id: B.id, weight: '5', portion: 'part' })).status, 200);
  // استلام جزء 3 جم من A للخزنة
  assert.equal((await call('POST', `/sup/custody/${gc}/partial-return`, { weight: '3' })).status, 200);
  const st = (await call('GET', `/sup/workers/${A.id}/statement`)).data;
  assert.equal(Number(st.totals.debit), 20);
  assert.equal(Number(st.totals.credit), 8, '5 محوّل + 3 مستلم');
  assert.equal(Number(st.totals.balances[0].weight), 12);
  assert.equal(Number(st.totals.balance_pure), +(12 * 21 / 24).toFixed(4));
  assert.ok(st.rows.some((r) => r.credit && r.party.includes('stB')), 'الطرف في التحويل');
  assert.equal(Number(st.rows[st.rows.length - 1].balance), 12, 'الرصيد بعد آخر حركة');
  const stB = (await call('GET', `/sup/workers/${B.id}/statement`)).data;
  assert.ok(stB.rows.some((r) => r.debit && r.party.includes('stA')), 'محوّل له من عامل آخر = مدين');
  // فترة: رصيد افتتاحي
  const tomorrow = new Date(Date.now() + 86400e3 + 3 * 3600e3).toISOString().slice(0, 10);
  const stF = (await call('GET', `/sup/workers/${A.id}/statement?from=${tomorrow}`)).data;
  assert.equal(stF.rows.length, 0); assert.equal(Number(stF.opening[0].weight), 12);
  const x = await fetch(base + `/api/sup/workers/${A.id}/statement.xlsx`, { headers: { cookie } });
  assert.equal(x.status, 200); assert.match(x.headers.get('content-type'), /spreadsheet/);
});

test('استيراد صور منتجات كمسودات مخفية من ZIP: كل صورة منتج، والصور بنفس البادئة لمنتج واحد، وملف products.json', async () => {
  const JSZip = (await import('jszip')).default;
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const z = new JSZip();
  z.file('r0001_0.png', PNG); z.file('r0001_1.png', PNG); z.file('r0002_0.png', PNG); z.file('fake.jpg', Buffer.from('<html>x</html>'));
  const send = async (zipBuf, extra = {}) => {
    const fd = new FormData(); fd.append('file', new Blob([zipBuf], { type: 'application/zip' }), 'products.zip');
    for (const [k, v] of Object.entries(extra)) fd.append(k, v);
    const r = await fetch(base + '/api/catalog/products/import-draft', { method: 'POST', headers: { cookie }, body: fd });
    return { status: r.status, data: await r.json() };
  };
  const r = await send(await z.generateAsync({ type: 'nodebuffer' }), { product_type: 'تعليقة', name_prefix: 'إطار تجربة', karats: '18' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.created, 2, 'r0001 بصورتين + r0002');
  assert.ok(r.data.skipped.some((x) => /ليست صورة/.test(x.reason)), 'ملف ليس صورة يُتخطى');
  const ps = (await pool.query("select p.id, p.name, p.active, p.karats, p.sku, (select count(*)::int from product_media m where m.product_id=p.id) n from products p where p.name like 'إطار تجربة%' order by p.id")).rows;
  assert.deepEqual(ps.map((p) => [p.active, p.n, p.karats]), [[false, 2, [18]], [false, 1, [18]]], 'مخفية بصورها');
  assert.match(ps[0].sku, /^PR\d+/);
  // لا تظهر في المتجر
  const pub = await (await fetch(base + '/api/public/products?limit=200')).json();
  assert.ok(!(pub.products || []).some((x) => ps.some((p) => p.id === x.id)), 'المسودات لا تظهر في المتجر');
  // products.json: نوع ووزن واسم لكل منتج
  const z2 = new JSZip(); z2.file('a.png', PNG); z2.file('b.png', PNG);
  z2.file('products.json', JSON.stringify([{ images: ['a.png'], product_type: 'خاتم', approx_weight: 1.2 }, { images: ['b.png'], name: 'عقد الوردة', product_type: 'عقد' }]));
  const r2 = await send(await z2.generateAsync({ type: 'nodebuffer' }));
  assert.equal(r2.status, 200, JSON.stringify(r2.data));
  const q = (await pool.query('select name, product_type, approx_weight::float w, sku from products where id = any($1::int[]) order by id', [r2.data.products.map((p) => p.id)])).rows;
  assert.equal(q[0].product_type, 'خاتم'); assert.equal(q[0].w, 1.2); assert.match(q[0].sku, /^RIN/);
  assert.equal(q[1].name, 'عقد الوردة');
  const bad = await send(Buffer.from('not a zip'));
  assert.equal(bad.status, 400);
});

test('الذهب لا يدخل حساب العامل إلا بقبوله، ولا يخرج منه إلا بقبول الطرف الآخر', async () => {
  const mat = (await pool.query("select id from materials where metal='gold' and karat=21 and active")).rows[0].id;
  await call('POST', '/inventory/gold/in', { material_id: mat, weight: '200', note: 'رصيد' });
  const mkW = async (u, no) => (await pool.query("insert into users(username, password_hash, full_name, role_code, employee_no, must_change_password) values ($1,$2,$1,'worker',$3,false) returning id", [u, hashPassword('Ack#2026xx'), no])).rows[0].id;
  const a = await mkW('ackA', 'AK1'), b = await mkW('ackB', 'AK2');
  const client = async (u) => {
    let ck = '';
    const f = async (m, p, body) => { const r = await fetch(base + '/api' + p, { method: m, headers: { cookie: ck, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
      const sc = r.headers.get('set-cookie'); if (sc) ck = sc.split(';')[0]; return { status: r.status, data: await r.json() }; };
    await f('POST', '/auth/login', { username: u, password: 'Ack#2026xx' });
    return f;
  };
  const A = await client('ackA'), B = await client('ackB');
  const o = (await call('POST', '/orders', { title: 'خاتم قبول', product_type: 'خاتم', karat: 21, quantity: 1, material_id: mat })).data;
  for (let i = 0; i < 8 && !(await pool.query('select s.handles_gold h from orders o join stages s on s.id=o.current_stage_id where o.id=$1', [o.id])).rows[0].h; i++) await call('POST', `/orders/${o.id}/advance`, { force: true, reason: 'x' });
  await call('POST', `/admin/stages/${(await pool.query('select current_stage_id s from orders where id=$1', [o.id])).rows[0].s}/rate`, { rate_percent: '0', note: 'x' });
  const recon = async () => { const r = (await call('GET', '/inventory/reconciliation')).data; return r.ok && r.transitCheck.every((x) => x.ok); };

  // 1) التسليم: لا يدخل حساب العامل قبل قبوله
  const c = (await call('POST', '/sup/issue', { worker_id: a, items: [{ order_id: o.id, weight: '10' }] })).data.custodies[0];
  assert.equal(await bal('worker', a, mat), 0);
  assert.equal(await bal('transit', a, mat), 10);
  assert.equal(Number((await call('GET', '/sup/workers')).data.find((w) => w.id === a).open_weight), 0, 'لا يظهر في ذهب العامل');
  assert.equal(Number((await call('GET', '/sup/workers')).data.find((w) => w.id === a).pending_weight), 10, 'يظهر بانتظار قبوله');
  assert.equal((await call('GET', `/sup/workers/${a}/statement`)).data.rows.length, 0, 'كشف حسابه خالٍ قبل القبول');
  assert.equal(await recon(), true);
  // 2) القبول: يدخل حسابه، ويظهر في كشفه مديناً من ذهب الطلب
  assert.equal((await A('POST', `/w/custody/${c.id}/ack`, {})).status, 200);
  assert.equal(await bal('worker', a, mat), 10);
  assert.equal(await bal('transit', a, mat), 0);
  const st = (await call('GET', `/sup/workers/${a}/statement`)).data;
  assert.deepEqual([st.rows.length, st.rows[0].kind, Number(st.rows[0].debit), st.rows[0].party], [1, 'custody_accept', 10, 'من ذهب الطلب']);
  assert.equal(await recon(), true);
  // 3) المشرف يحوّل للعامل الثاني: يخرج من الأول ويدخل الثاني في نفس اللحظة (العامل لا يحوّل بنفسه)
  assert.equal((await A('POST', `/w/custody/${c.id}/transfer`, { to_worker_id: b, weight: '10', mode: 'same_stage' })).status, 403);
  void B;
  const t = await call('POST', `/sup/custody/${c.id}/transfer`, { to_worker_id: b, weight: '10', mode: 'same_stage' });
  assert.equal(t.status, 200, JSON.stringify(t.data));
  assert.equal(await bal('worker', a, mat), 0, 'خرج من الأول بقبول الثاني');
  assert.equal(await bal('worker', b, mat), 10, 'دخل حساب الثاني بقبوله');
  assert.equal(await bal('transit', b, mat), 0);
  assert.equal(await recon(), true);
  // 4) عهدة عامة يرفضها العامل: لا تُستلم منه، والإلغاء يعيدها للخزنة دون أن تمس حسابه
  const v0 = await bal('vault', null, mat);
  await call('POST', '/inventory/gold/to-worker', { worker_id: a, material_id: mat, weight: '5', purpose: 'لحام', loss_rate_percent: '0' });
  const gc = (await pool.query("select id from custodies where worker_id=$1 and kind='general' and status='open'", [a])).rows[0].id;
  assert.equal(await bal('worker', a, mat), 0);
  assert.equal((await A('POST', `/w/custody/${gc}/reject`, { reason: 'الوزن 4.5 فقط' })).status, 200);
  assert.equal((await call('POST', '/sup/receive', { worker_id: a, items: [{ custody_id: gc, returned_weight: '4.5' }] })).status, 409, 'المرفوضة لا تُستلم');
  assert.equal((await call('POST', `/sup/custodies/${gc}/reverse`, { reason: 'خطأ وزن' })).status, 200);
  assert.deepEqual([await bal('vault', null, mat), await bal('worker', a, mat), await bal('transit', a, mat)], [v0, 0, 0]);
  // 5) إلغاء تسليم بعد القبول: يخرج من حسابه بالعكس
  await call('POST', '/inventory/gold/to-worker', { worker_id: a, material_id: mat, weight: '3', purpose: 'لحام', loss_rate_percent: '0' });
  const gc2 = (await pool.query("select id from custodies where worker_id=$1 and kind='general' and status='open'", [a])).rows[0].id;
  await A('POST', `/w/custody/${gc2}/ack`, {});
  assert.equal(await bal('worker', a, mat), 3);
  assert.equal((await call('POST', `/sup/custodies/${gc2}/reverse`, { reason: 'خطأ' })).status, 200);
  assert.deepEqual([await bal('vault', null, mat), await bal('worker', a, mat), await bal('transit', a, mat)], [v0, 0, 0]);
  // 6) الاستلام من عامل لم يضغط قبول (سلّم القطع فعلياً) = قبول ضمني موثّق
  await call('POST', '/inventory/gold/to-worker', { worker_id: a, material_id: mat, weight: '2', purpose: 'لحام', loss_rate_percent: '0' });
  const gc3 = (await pool.query("select id from custodies where worker_id=$1 and kind='general' and status='open'", [a])).rows[0].id;
  assert.equal((await call('POST', '/sup/receive', { worker_id: a, items: [{ custody_id: gc3, returned_weight: '2' }] })).status, 200);
  assert.deepEqual([await bal('worker', a, mat), await bal('transit', a, mat)], [0, 0]);
  assert.equal((await pool.query("select count(*)::int n from custody_work_log where custody_id=$1 and event='ack' and reason like 'قبول ضمني%'", [gc3])).rows[0].n, 1);
  assert.equal(await recon(), true);
});

test('مرحلة الطلب تتبع العامل: التسليم أو التحويل لعامل مرحلة أخرى ينقل الطلب لمرحلته، والقبول يبدأ العمل', async () => {
  const mat = (await pool.query("select id from materials where metal='gold' and karat=21 and active")).rows[0].id;
  await call('POST', '/inventory/gold/in', { material_id: mat, weight: '100', note: 'رصيد' });
  const o = (await call('POST', '/orders', { title: 'خاتم مراحل', product_type: 'خاتم', karat: 21, quantity: 1, material_id: mat })).data;
  const cur = async () => (await pool.query('select o.current_stage_id id, o.stage_seq, o.stage_state, o.route_id from orders o where o.id=$1', [o.id])).rows[0];
  for (let i = 0; i < 8 && !(await pool.query('select s.handles_gold h from orders o join stages s on s.id=o.current_stage_id where o.id=$1', [o.id])).rows[0].h; i++) await call('POST', `/orders/${o.id}/advance`, { force: true, reason: 'x' });
  const c0 = await cur();
  // مرحلتان لاحقتان فيهما ذهب لكل منهما عامل
  const later = (await pool.query(`select rs.seq, s.id, s.name from route_stages rs join stages s on s.id=rs.stage_id where rs.route_id=$1 and rs.seq > $2 and s.handles_gold order by rs.seq`, [c0.route_id, c0.stage_seq])).rows;
  assert.ok(later.length >= 2, 'مرحلتان لاحقتان');
  const mkW = async (u, st) => { const id = (await pool.query("insert into users(username, password_hash, full_name, role_code, employee_no, must_change_password) values ($1,$2,$1,'worker',$1,false) returning id", [u, hashPassword('Stg#2026xx')])).rows[0].id;
    await pool.query('insert into stage_workers values ($1,$2)', [st, id]); return id; };
  const a = await mkW('stgA', later[0].id), b = await mkW('stgB', later[1].id);
  for (const s of [later[0].id, later[1].id]) await call('POST', `/admin/stages/${s}/rate`, { rate_percent: '0', note: 'x' });
  const client = async (u) => { let ck = ''; const f = async (m, p, body) => { const r = await fetch(base + '/api' + p, { method: m, headers: { cookie: ck, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const sc = r.headers.get('set-cookie'); if (sc) ck = sc.split(';')[0]; return { status: r.status, data: await r.json() }; }; await f('POST', '/auth/login', { username: u, password: 'Stg#2026xx' }); return f; };
  const A = await client('stgA'), B = await client('stgB');
  // 1) المشرف يسلّم لعامل المرحلة الأولى اللاحقة: ينتقل الطلب لمرحلته تلقائياً
  const iss = await call('POST', '/sup/issue', { worker_id: a, items: [{ order_id: o.id, weight: '10' }] });
  assert.equal(iss.status, 200, JSON.stringify(iss.data));
  assert.equal((await cur()).id, later[0].id, 'انتقل لمرحلة العامل');
  assert.equal(iss.data.custodies[0].stage_id, later[0].id);
  // 2) القبول = بدء العمل
  assert.equal((await A('POST', `/w/custody/${iss.data.custodies[0].id}/ack`, {})).status, 200);
  assert.equal((await pool.query('select work_state from custodies where id=$1', [iss.data.custodies[0].id])).rows[0].work_state, 'in_progress');
  assert.equal((await cur()).stage_state, 'in_progress');
  // 3) المشرف يحوّل لعامل مرحلة أخرى (حتى لو اختار "نفس المرحلة"): ينتقل الطلب لمرحلة المستلم فوراً
  void B;
  const t = await call('POST', `/sup/custody/${iss.data.custodies[0].id}/transfer`, { to_worker_id: b, weight: '10', mode: 'same_stage' });
  assert.equal(t.status, 200, JSON.stringify(t.data));
  const acc = { data: t.data.auto };
  assert.equal(acc.data.stage, later[1].name);
  const c2 = await cur();
  assert.deepEqual([c2.id, c2.stage_state], [later[1].id, 'in_progress'], 'مرحلة المستلم وبدأ العمل');
  assert.equal((await pool.query('select stage_id, work_state from custodies where id=$1', [acc.data.custody_id])).rows[0].stage_id, later[1].id);
  // 4) استلام المشرف ثم التسليم لعامل المرحلة السابقة (إعادة عمل): يرجع لمرحلته
  const rc = await call('POST', '/sup/receive', { worker_id: b, items: [{ custody_id: acc.data.custody_id, returned_weight: '10', advance: false }] });
  assert.equal(rc.status, 200, JSON.stringify(rc.data));
  assert.equal((await call('POST', '/sup/issue', { worker_id: a, items: [{ order_id: o.id, weight: '10' }] })).status, 200);
  assert.equal((await cur()).id, later[0].id, 'رجع لمرحلة العامل الأول');
});

test('حذف منتج من طلب متعدد المنتجات: يختفي من الطلب وذهبه لبقية الطلب، ولا حذف والطلب لدى عامل ولا لآخر منتج', async () => {
  const mat = (await pool.query("select id from materials where metal='gold' and karat=21 and active")).rows[0].id;
  await call('POST', '/inventory/gold/in', { material_id: mat, weight: '100', note: 'رصيد' });
  const m = await call('POST', '/orders/multi', { items: [{ title: 'خاتم', product_type: 'خاتم', karat: 21 }, { title: 'سوار', product_type: 'سوار', karat: 21 }, { title: 'حلق', product_type: 'حلق', karat: 21 }] });
  assert.equal(m.status, 200, JSON.stringify(m.data));
  const [a, b, c] = m.data.orders;
  assert.equal((await call('POST', `/orders/${a.id}/allocate`, { weight: '6' })).status, 200);
  assert.equal(await bal('order', a.id, mat), 6, 'الذهب على البند القائد');
  assert.equal((await call('POST', `/orders/${b.id}/remove-item`, {})).status, 400, 'السبب إلزامي');
  // حذف البند القائد: ذهبه ينتقل للبند التالي
  const r1 = await call('POST', `/orders/${a.id}/remove-item`, { reason: 'العميل ألغى الخاتم' });
  assert.equal(r1.status, 200, JSON.stringify(r1.data));
  assert.equal(r1.data.go_to, b.id);
  assert.deepEqual([await bal('order', a.id, mat), await bal('order', b.id, mat)], [0, 6]);
  const d = (await call('GET', `/orders/${b.id}`)).data;
  assert.deepEqual(d.siblings.map((x) => x.id), [b.id, c.id], 'المحذوف لا يظهر في الطلب');
  assert.equal(d.group.lead, b.id);
  // الطلب لدى عامل: لا حذف
  const w = (await pool.query("insert into users(username, password_hash, full_name, role_code, employee_no) values ('rmW',$1,'rmW','worker','RM1') returning id", [hashPassword('Rm#2026xx')])).rows[0].id;
  for (let i = 0; i < 8 && !(await pool.query('select s.handles_gold h from orders o join stages s on s.id=o.current_stage_id where o.id=$1', [b.id])).rows[0].h; i++) await call('POST', `/orders/${b.id}/group-advance`, { skip_gold: true });
  const iss = await call('POST', '/sup/issue', { worker_id: w, items: [{ order_id: b.id, weight: '6' }] });
  assert.equal(iss.status, 200, JSON.stringify(iss.data));
  assert.equal((await call('POST', `/orders/${c.id}/remove-item`, { reason: 'x' })).status, 409, 'لدى عامل');
  await call('POST', '/sup/receive', { worker_id: w, items: [{ custody_id: iss.data.custodies[0].id, returned_weight: '6', advance: false }] });
  assert.equal((await call('POST', `/orders/${c.id}/remove-item`, { reason: 'العميل ألغى الحلق' })).status, 200);
  // آخر منتج: لا حذف (يُلغى الطلب بدلاً منه)
  assert.equal((await call('POST', `/orders/${b.id}/remove-item`, { reason: 'x' })).status, 409);
  assert.equal(await bal('order', b.id, mat), 6, 'الذهب كاملاً على الباقي');
});

test('إضافة منتج على طلب قائم: الطلب الواحد يصبح متعدد المنتجات بنفس الرقم والعميل، ويبدأ إنتاجه إن كان الطلب قيد التصنيع', async () => {
  const cust = (await call('POST', '/admin/customers', { shop_name: 'محل الإضافة' })).data.id;
  const o = (await call('POST', '/orders', { title: 'خاتم', product_type: 'خاتم', karat: 21, quantity: 1, customer_id: cust, due_date: '2026-12-20' })).data;
  assert.equal((await pool.query('select status from orders where id=$1', [o.id])).rows[0].status, 'in_production');
  const r = await call('POST', `/orders/${o.id}/add-item`, { title: 'سوار مضاف', product_type: 'سوار', karat: 18, quantity: 2 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.cart_ref, o.order_no);
  assert.equal(r.data.order_no, `${o.order_no}-2`);
  const n = (await pool.query('select customer_id, cart_ref, status, quantity, due_date::text d from orders where id=$1', [r.data.id])).rows[0];
  assert.deepEqual([n.customer_id, n.cart_ref, n.status, n.quantity, n.d], [cust, o.order_no, 'in_production', 2, '2026-12-20']);
  const d = (await call('GET', `/orders/${o.id}`)).data;
  assert.equal(d.siblings.length, 2, 'الطلب صار منتجين');
  // إضافة ثالث برقم تالٍ
  const r2 = await call('POST', `/orders/${r.data.id}/add-item`, { title: 'حلق', product_type: 'حلق', karat: 21 });
  assert.equal(r2.data.order_no, `${o.order_no}-3`);
  // الطلب المغلق لا يُضاف عليه
  await call('POST', `/orders/${r2.data.id}/cancel`, { reason: 'x' });
  assert.equal((await call('POST', `/orders/${r2.data.id}/add-item`, { title: 'x', karat: 21 })).status, 409);
});

test('تعديل عميل الطلب: يُطبق على كل منتجات الطلب مع الفرع، ويُمنع مع ذهب مستلم من العميل أو فاتورة', async () => {
  const c1 = (await call('POST', '/admin/customers', { shop_name: 'عميل أول للتعديل' })).data.id;
  const c2 = (await call('POST', '/admin/customers', { shop_name: 'عميل ثان للتعديل' })).data.id;
  for (const c of [c1, c2]) await pool.query("update customers set status='approved' where id=$1", [c]);
  const br = (await pool.query("insert into customer_branches(customer_id, name) values ($1,'فرع الشمال') returning id", [c2])).rows[0].id;
  const m = await call('POST', '/orders/multi', { customer_id: c1, items: [{ title: 'عقد', product_type: 'عقد', karat: 21 }, { title: 'خاتم', product_type: 'خاتم', karat: 21 }] });
  const [a, b] = m.data.orders;
  assert.equal((await call('POST', `/orders/${a.id}/customer`, { customer_id: c2, branch_id: 999999 })).status, 400, 'فرع لا يتبع العميل');
  const r = await call('POST', `/orders/${b.id}/customer`, { customer_id: c2, branch_id: br, reason: 'سُجّل على عميل خطأ' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.updated, 2);
  const rows = (await pool.query('select customer_id, branch_id from orders where id = any($1::int[]) order by id', [[a.id, b.id]])).rows;
  assert.deepEqual(rows.map((x) => [x.customer_id, x.branch_id]), [[c2, br], [c2, br]]);
  // طلب داخلي
  assert.equal((await call('POST', `/orders/${a.id}/customer`, { customer_id: null })).status, 200);
  assert.equal((await pool.query('select customer_id from orders where id=$1', [b.id])).rows[0].customer_id, null);
  // ذهب مستلم من العميل يمنع التغيير
  await call('POST', `/orders/${a.id}/customer`, { customer_id: c1 });
  assert.equal((await call('POST', `/orders/${a.id}/allocate`, { weight: '2', source: 'customer' })).status, 200);
  const blk = await call('POST', `/orders/${a.id}/customer`, { customer_id: c2 });
  assert.equal(blk.status, 409);
  assert.match(blk.data.error, /ذهب مستلم من العميل/);
});

test('3D أول مرحلة، وزر فصل الطلب: باركود جديد لما لا يحتاج 3D وينتقل للمرحلة الثانية، والباقي برقم الطلب الأصلي', async () => {
  const mat = (await pool.query("select id from materials where metal='gold' and karat=21 and active")).rows[0].id;
  await call('POST', '/inventory/gold/in', { material_id: mat, weight: '50', note: 'رصيد' });
  const st = async (id) => (await pool.query('select s.code, s.kind, o.cart_ref, o.order_no, o.split_from from orders o join stages s on s.id=o.current_stage_id where o.id=$1', [id])).rows[0];
  const m = await call('POST', '/orders/multi', { items: ['خاتم', 'عقد', 'حلق'].map((t) => ({ title: t, product_type: t, karat: 21 })) });
  const parent = m.data.cart_ref;
  const [a, b, c] = m.data.orders;
  assert.equal((await st(a.id)).kind, 'design', 'الطلب يبدأ بمرحلة 3D');
  assert.equal((await call('POST', `/orders/${a.id}/allocate`, { weight: '5' })).status, 200);
  await call('POST', `/orders/${a.id}/3d`, { needs_design: false, needs_print: false });
  assert.equal((await st(a.id)).cart_ref, parent, 'التحديد لا يفصل');
  assert.equal((await call('POST', `/orders/${a.id}/split-3d`)).status, 400, 'منتجات بدون تحديد');
  await call('POST', `/orders/${b.id}/3d`, { needs_design: true, needs_print: false });
  await call('POST', `/orders/${c.id}/3d`, { needs_design: false, needs_print: false });
  const r = await call('POST', `/orders/${b.id}/split-3d`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual([r.data.none, r.data.needs, r.data.moved, r.data.kept_ref], [2, 1, 2, parent]);
  const [sa, sb, sc] = [await st(a.id), await st(b.id), await st(c.id)];
  assert.deepEqual([sa.cart_ref, sa.order_no, sa.split_from, sa.code], [r.data.new_ref, `${r.data.new_ref}-1`, parent, 'intake']);
  assert.deepEqual([sc.cart_ref, sc.order_no, sc.code], [r.data.new_ref, `${r.data.new_ref}-2`, 'intake']);
  assert.deepEqual([sb.cart_ref, sb.kind], [parent, 'design'], 'المحتاج 3D باقٍ برقم الطلب الأصلي');
  assert.equal(await bal('order', a.id, mat), 0);
  assert.equal(await bal('order', b.id, mat), 5, 'الذهب بقي مع الطلب الأصلي');
  // لا فصل ثانٍ: الطلب الأصلي صار منتجاً واحداً
  assert.equal((await call('POST', `/orders/${b.id}/split-3d`)).status, 400);
});

test('تصدير كل المنتجات ZIP (Excel + JSON + الصور) ثم حذف جميع المنتجات: غير المستخدم يُحذف والمرتبط بطلب يُؤرشف، والترقيم يبدأ من جديد', async () => {
  const { default: JSZip } = await import('jszip');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');
  const mk = async (name) => {
    const fd = new FormData(); fd.append('name', name); fd.append('product_type', 'خاتم'); fd.append('karats', '21'); fd.append('allow_similar', '1');
    fd.append('files', new Blob([png], { type: 'image/png' }), 'a.png');
    const r = await fetch(base + '/api/catalog/products', { method: 'POST', headers: { cookie }, body: fd });
    return r.json();
  };
  const a = await mk('خاتم للتصدير أ'), b = await mk('خاتم للتصدير ب');
  assert.ok(a.id && b.id, JSON.stringify(a));
  // b مستخدم في طلب
  assert.equal((await call('POST', '/orders', { title: 'طلب', product_type: 'خاتم', karat: 21, product_id: b.id })).status, 200);
  // الحذف قبل التصدير مرفوض
  assert.equal((await call('POST', '/catalog/products/delete-all', { confirm: 'حذف جميع المنتجات' })).status, 400, 'يتطلب التصدير أولاً');
  const res = await fetch(base + '/api/catalog/products/export.zip', { headers: { cookie } });
  assert.equal(res.status, 200);
  const zip = await JSZip.loadAsync(Buffer.from(await res.arrayBuffer()));
  const names = Object.keys(zip.files);
  assert.ok(names.includes('products.xlsx') && names.includes('products.json'), names.join(','));
  const json = JSON.parse(await zip.file('products.json').async('string'));
  const ja = json.find((p) => p.id === a.id);
  assert.equal(ja.images.length, 1);
  assert.ok(zip.file(ja.images[0]), 'الصورة داخل الملف');
  assert.equal((await call('POST', '/catalog/products/delete-all', { confirm: 'خطأ' })).status, 400, 'عبارة التأكيد');
  const del = await call('POST', '/catalog/products/delete-all', { confirm: 'حذف جميع المنتجات' });
  assert.equal(del.status, 200, JSON.stringify(del.data));
  assert.ok(del.data.deleted >= 1 && del.data.archived >= 1);
  assert.equal((await pool.query('select count(*)::int n from products where id=$1', [a.id])).rows[0].n, 0, 'غير المستخدم حُذف نهائياً');
  const pb = (await pool.query('select sku, deleted_at, active from products where id=$1', [b.id])).rows[0];
  assert.ok(pb.deleted_at && !pb.active && pb.sku.startsWith('OLD-'), 'المرتبط بطلب أُرشف');
  assert.equal((await call('GET', '/catalog/products')).data.length, 0, 'القائمة فارغة');
  const c = await mk('خاتم جديد');
  assert.match(c.sku, /000001$/, 'الترقيم يبدأ من جديد');
});

test('الفواتير المتكررة: توليد الاستحقاقات، التنبيه، السداد كمصروف، الإلغاء، التخطي، تعديل مبلغ استحقاق متغير', async () => {
  const { billReminders } = await import('../src/lib/bills.js');
  const d = (n) => { const x = new Date(); x.setDate(x.getDate() + n); return x.toISOString().slice(0, 10); };
  // إيجار شهري بدأ قبل 40 يوماً (استحقاق متأخر + استحقاقات قادمة)
  const rent = await call('POST', '/finance/bills', { name: 'إيجار المصنع', category: 'إيجار', payee: 'المؤجر', amount: '15000', freq_unit: 'month', freq_every: 1, first_due: d(-40), remind_days: 5 });
  assert.equal(rent.status, 200, JSON.stringify(rent.data));
  // كهرباء متغيرة كل شهرين تستحق بعد 3 أيام
  const elec = await call('POST', '/finance/bills', { name: 'كهرباء', category: 'كهرباء', amount: '2000', variable: true, freq_unit: 'month', freq_every: 2, first_due: d(3), remind_days: 5 });
  assert.equal((await call('POST', '/finance/bills', { name: 'x', category: 'أخرى', amount: '1', freq_unit: 'month', freq_every: 30, first_due: d(1) })).status, 400, 'التكرار 24 كحد أقصى');
  let dash = (await call('GET', '/finance/bills/dashboard')).data;
  const rentOcc = dash.occurrences.filter((o) => o.bill_id === rent.data.id);
  assert.ok(rentOcc.length >= 2, 'استحقاقات شهرية مولدة');
  const overdue = rentOcc.find((o) => o.state === 'overdue');
  assert.ok(overdue, 'استحقاق متأخر');
  assert.equal(dash.summary.overdue.count >= 1, true);
  const elecOcc = dash.occurrences.find((o) => o.bill_id === elec.data.id);
  assert.equal(elecOcc.state, 'due_soon');
  // التنبيهات مرة واحدة فقط
  const n1 = await billReminders(pool); const n2 = await billReminders(pool);
  assert.ok(n1.soon >= 1 && n1.late >= 1, JSON.stringify(n1));
  assert.deepEqual([n2.soon, n2.late], [0, 0], 'لا تكرار للتنبيه');
  assert.ok((await pool.query("select count(*)::int n from notifications where ref=$1", [`bill:${overdue.id}`])).rows[0].n >= 1);
  // وصلت فاتورة الكهرباء بالمبلغ الفعلي
  assert.equal((await call('PUT', `/finance/bills/occurrences/${elecOcc.id}`, { amount: '2350.50' })).status, 200);
  // السداد يُسجَّل مصروفاً ويعالج التنبيه
  const pay = await call('POST', `/finance/bills/occurrences/${overdue.id}/pay`, { paid_amount: '15000', method: 'تحويل بنكي', reference: 'TRX-55' });
  assert.equal(pay.status, 200, JSON.stringify(pay.data));
  const exp = (await pool.query('select category, amount::float a, bill_occurrence_id from expenses where id=$1', [pay.data.expense_id])).rows[0];
  assert.deepEqual([exp.category, exp.a, exp.bill_occurrence_id], ['إيجار', 15000, overdue.id]);
  assert.equal((await pool.query("select count(*)::int n from notifications where ref=$1 and resolved_at is null", [`bill:${overdue.id}`])).rows[0].n, 0, 'التنبيه عولج');
  assert.equal((await call('POST', `/finance/bills/occurrences/${overdue.id}/pay`, { paid_amount: '15000' })).status, 409, 'لا سداد مرتين');
  assert.equal((await call('DELETE', `/finance/expenses/${pay.data.expense_id}`)).status, 409, 'لا يُحذف من المصروفات مباشرة');
  // إلغاء السداد يحذف المصروف
  assert.equal((await call('POST', `/finance/bills/occurrences/${overdue.id}/unpay`, {})).status, 400, 'السبب إلزامي');
  assert.equal((await call('POST', `/finance/bills/occurrences/${overdue.id}/unpay`, { reason: 'خطأ' })).status, 200);
  assert.equal((await pool.query('select count(*)::int n from expenses where id=$1', [pay.data.expense_id])).rows[0].n, 0);
  // التخطي والتراجع
  assert.equal((await call('POST', `/finance/bills/occurrences/${overdue.id}/skip`, { reason: 'أُعفينا هذا الشهر' })).status, 200);
  dash = (await call('GET', '/finance/bills/dashboard')).data;
  assert.equal(dash.occurrences.find((o) => o.id === overdue.id).state, 'skipped');
  assert.equal((await call('POST', `/finance/bills/occurrences/${overdue.id}/skip`, { undo: true })).status, 200);
  // تعديل الفاتورة يعيد الاستحقاقات القادمة غير المعدلة يدوياً
  assert.equal((await call('PUT', `/finance/bills/${rent.data.id}`, { name: 'إيجار المصنع', category: 'إيجار', amount: '16000', freq_unit: 'month', freq_every: 1, first_due: d(-40), remind_days: 5 })).status, 200);
  const next = (await pool.query("select amount::float a from bill_occurrences where bill_id=$1 and status='pending' and due_date >= current_date order by due_date limit 1", [rent.data.id])).rows[0];
  assert.equal(next.a, 16000);
  assert.equal(Number((await pool.query('select amount from bill_occurrences where id=$1', [elecOcc.id])).rows[0].amount), 2350.5, 'المعدل يدوياً باقٍ');
  // لا حذف لفاتورة لها مدفوعات، والإيقاف يحذف القادم
  await call('POST', `/finance/bills/occurrences/${overdue.id}/pay`, { paid_amount: '15000' });
  assert.equal((await call('DELETE', `/finance/bills/${rent.data.id}`)).status, 409);
  assert.equal((await call('POST', `/finance/bills/${rent.data.id}/active`, { active: false })).status, 200);
  assert.equal((await pool.query("select count(*)::int n from bill_occurrences where bill_id=$1 and status='pending' and due_date >= current_date", [rent.data.id])).rows[0].n, 0);
  assert.equal((await call('DELETE', `/finance/bills/${elec.data.id}`)).status, 200, 'بدون مدفوعات يُحذف');
});

test('أجور الجنيه (للقطعة) واللؤلؤ (لكل حبة): تُحفظ مع المنتج، تنتقل للطلب، تُضاف للتقدير، وتظهر بنوداً مستقلة في الفاتورة', async () => {
  const fd = new FormData();
  Object.entries({ name: 'عقد جنيه ولؤلؤ', product_type: 'عقد', karats: '18', approx_weight: '2.4', labor_method: 'per_gram', labor_rate: '49',
    bullion_type: 'coin', bullion_weight: '1', bullion_labor: '37', pearl_weight: '0.5', pearl_count: '5', pearl_labor: '3', allow_similar: '1' }).forEach(([k, v]) => fd.append(k, v));
  const pr = await (await fetch(base + '/api/catalog/products', { method: 'POST', headers: { cookie }, body: fd })).json();
  assert.ok(pr.id, JSON.stringify(pr));
  const p = (await pool.query('select bullion_labor::float bl, pearl_count, pearl_labor::float pl from products where id=$1', [pr.id])).rows[0];
  assert.deepEqual([p.bl, p.pearl_count, p.pl], [37, 5, 3]);
  // قيمة غير صالحة مرفوضة
  const bad = new FormData(); Object.entries({ name: 'x', product_type: 'عقد', karats: '18', pearl_weight: '1', pearl_count: '-2', allow_similar: '1' }).forEach(([k, v]) => bad.append(k, v));
  assert.equal((await fetch(base + '/api/catalog/products', { method: 'POST', headers: { cookie }, body: bad })).status, 400);
  // طلب من المنتج: الأجور الإضافية تنتقل وتُضاف للتقدير (5 قطع)
  const cust = (await call('POST', '/admin/customers', { shop_name: 'محل الأجور الإضافية' })).data.id;
  const o = (await call('POST', '/orders', { product_id: pr.id, title: 'عقد جنيه ولؤلؤ', product_type: 'عقد', karat: 18, quantity: 5, customer_id: cust, labor_method: 'per_gram', labor_rate: '49', approx_weight: '2.4' })).data;
  const ord = (await pool.query('select bullion_labor::float bl, pearl_count, pearl_labor::float pl, labor_estimate::float est from orders where id=$1', [o.id])).rows[0];
  assert.deepEqual([ord.bl, ord.pearl_count, ord.pl], [37, 5, 3]);
  assert.equal(ord.est, +(49 * 2.4 + 37 * 5 + 5 * 3 * 5).toFixed(2), 'أجرة الذهب + 5 جنيهات + 25 حبة');
  // الفاتورة: بند الذهب + بند الجنيهات + بند اللؤلؤ
  await pool.query("update orders set final_weight=12, status='ready' where id=$1", [o.id]);
  const prev = await call('POST', '/finance/invoices/preview', { customer_id: cust, order_ids: [o.id] });
  assert.equal(prev.status, 200, JSON.stringify(prev.data));
  const lines = prev.data.lines.map((l) => [l.unit, Number(l.qty), Number(l.unit_price), Number(l.amount)]);
  assert.deepEqual(lines.find((l) => l[0] === 'جنيه'), ['جنيه', 5, 37, 185]);
  assert.deepEqual(lines.find((l) => l[0] === 'حبة'), ['حبة', 25, 3, 75]);
  assert.ok(lines.find((l) => l[0] === 'جرام'), 'بند أجرة الذهب');
});

test('تسليم واستلام الذهب (الدفتر المبسط): عليه/له، العجز الطبيعي، الباركود، الإلغاء، الجرد، واستيراد الإكسل', async () => {
  const p = (await call('POST', '/gold-desk/parties', { name: 'عامل الدفتر', kind: 'worker', code: '901' })).data;
  assert.ok(p.id, JSON.stringify(p));
  assert.equal((await call('POST', '/gold-desk/parties', { name: 'عامل الدفتر' })).status, 409, 'الاسم مكرر');
  // تسليم 100 جم ثم استلام 60 جم تشبيك (عجز طبيعي 0.15%)
  const o = (await call('POST', '/gold-desk/moves', { party_id: p.id, dir: 'out', weight: '100', karat: 18, task: 'تشبيك', note: 'سلاسل' })).data;
  assert.equal(o.party.balance, 100);
  assert.ok(o.move.no >= 10000);
  const i = (await call('POST', '/gold-desk/moves', { party_id: p.id, dir: 'in', weight: '60', karat: 18, task: 'تشبيك', pieces: 4 })).data;
  assert.equal(i.party.balance, 40);
  assert.equal(+i.party.normal.toFixed(3), 0.09);
  // الأحجار مع الحركة: تُحفظ، والسالب مرفوض، ورصيدها عند العامل = المسلَّم − المستلم
  const sp = (await call('POST', '/gold-desk/moves', { party_id: p.id, dir: 'out', weight: '2', zircon_g: '0.5', stone_g: '0.2', pearl_g: '1.1', diamond_ct: '0.75' })).data;
  assert.deepEqual([sp.move.zircon_g, sp.move.stone_g, sp.move.pearl_g, sp.move.diamond_ct], [0.5, 0.2, 1.1, 0.75]);
  await call('POST', '/gold-desk/moves', { party_id: p.id, dir: 'in', weight: '2', diamond_ct: '0.25' });
  assert.equal((await call('POST', '/gold-desk/moves', { party_id: p.id, dir: 'out', weight: '1', zircon_g: '-1' })).status, 400);
  const sst = (await call('GET', `/gold-desk/parties/${p.id}/statement`)).data;
  assert.deepEqual(sst.stones_balance, { zircon_g: 0.5, stone_g: 0.2, pearl_g: 1.1, diamond_ct: 0.5 });
  // التفاصيل: لؤلؤ خيط + حبات، وأصناف ألماس؛ المجموع يُحسب منها
  const dt = (await call('POST', '/gold-desk/moves', { party_id: p.id, dir: 'out', weight: '3', details: { pearl: { cm: '40', g1: '12.5', n: '20', g2: '3.25' }, diamonds: [{ shape: 'round', size: '2.0', n: '10', ct: '0.3' }, { shape: 'heart', size: '5×5', n: '1', ct: '0.52' }] } })).data.move;
  assert.deepEqual([dt.pearl_g, dt.diamond_ct, dt.details.diamonds.length, dt.details.pearl.cm], [15.75, 0.82, 2, 40]);
  assert.equal((await call('POST', '/gold-desk/moves', { party_id: p.id, dir: 'out', weight: '1', details: { diamonds: [{ lot_id: 999999, shape: 'راوند', size: '1', ct: '1' }] } })).status, 400, 'صنف غير موجود في المخزون');
  // الرصيد والكشف بوزن الذهب فقط؛ الوزن الإجمالي (ذهب + أحجار) يُحفظ للعرض
  {
    const b0 = (await call('GET', '/gold-desk/parties')).data.find((x) => x.id === p.id).balance;
    const go = (await call('POST', '/gold-desk/moves', { party_id: p.id, dir: 'out', weight: '10', zircon_g: '2', diamond_ct: '1' })).data;
    assert.equal(go.move.gross, 12.2);
    assert.equal(Math.round((go.party.balance - b0) * 1000) / 1000, 10, 'الرصيد ذهب فقط');
    const gi = (await call('POST', '/gold-desk/moves', { party_id: p.id, dir: 'in', weight: '9.9', zircon_g: '2', diamond_ct: '1', ref_id: go.move.id })).data;
    assert.equal(Math.round((gi.party.balance - b0) * 1000) / 1000, 0.1);
    const stt = (await call('GET', `/gold-desk/parties/${p.id}/statement`)).data;
    assert.equal(Math.round((stt.moves.find((m) => m.id === go.move.id).balance - stt.moves.find((m) => m.id === gi.move.id).balance) * 1000) / 1000, 9.9);
    for (const m of [gi.move, go.move]) await call('POST', `/gold-desk/moves/${m.id}/void`, { reason: 'تجربة' });
  }
  // الباركود وحدة مستقلة: استلام جزئي بباركود جديد والباقي عند العامل، وعجز الباركود عند الاستلام الكامل
  {
    const o = (await call('POST', '/gold-desk/moves', { party_id: p.id, dir: 'out', weight: '60', pieces: 30, zircon_g: '3' })).data.move;
    const part = (await call('POST', '/gold-desk/moves', { party_id: p.id, dir: 'in', weight: '2', pieces: 1, zircon_g: '0.1', ref_id: o.id, partial: true })).data.move;
    assert.ok(part.lot !== o.lot && part.src_lot === o.lot && part.fresh, 'الجزء المستلم باركود جديد');
    const lk = (await call('GET', `/gold-desk/moves/lookup?code=${o.lot}`)).data;
    assert.equal(lk.id, o.id, 'الأصلي ما زال عند العامل');
    assert.deepEqual([lk.holding.weight, lk.holding.pieces, lk.holding.zircon_g, lk.holding.parts], [58, 29, 2.9, 1]);
    assert.equal((await call('POST', '/gold-desk/moves', { party_id: p.id, dir: 'in', weight: '58', pieces: 29, ref_id: o.id, partial: true })).status, 400, 'الكل ليس جزئياً');
    const tr = (await call('GET', `/gold-desk/lots/${o.lot}`)).data;
    assert.ok(tr.holder && tr.moves.some((m) => m.src_lot === o.lot));
    const full = (await call('POST', '/gold-desk/moves', { party_id: p.id, dir: 'in', weight: '57.9', pieces: 29, zircon_g: '2.9', ref_id: o.id })).data.move;
    assert.ok(!full.fresh && full.lot === o.lot);
    const loss = (await call('GET', `/gold-desk/loss?party=${p.id}`)).data;
    const lr = loss.rows.find((x) => x.lot === o.lot);
    assert.deepEqual([lr.out_w, lr.in_w, lr.loss, lr.parts], [60, 59.9, 0.1, 1]);
    assert.ok(loss.parties.find((x) => x.party_id === p.id).loss >= 0.1);
    // تعديل الحركة: لصاحبها خلال 15 دقيقة فقط
    {
      const b0 = (await call('GET', '/gold-desk/parties')).data.find((x) => x.id === p.id).balance;
      const e = (await call('POST', '/gold-desk/moves', { party_id: p.id, dir: 'out', weight: '5', pieces: 2, note: 'قبل' })).data.move;
      const ed = await call('PUT', `/gold-desk/moves/${e.id}`, { weight: '6.5', karat: 21, pieces: 3, note: 'بعد', zircon_g: '0.5' });
      assert.equal(ed.status, 200, JSON.stringify(ed.data));
      assert.deepEqual([ed.data.move.weight, ed.data.move.karat, ed.data.move.pieces, ed.data.move.note, ed.data.move.zircon_g, ed.data.move.lot], [6.5, 21, 3, 'بعد', 0.5, e.lot]);
      assert.equal(Math.round((ed.data.party.balance - b0) * 1000) / 1000, 6.5);
      await pool.query("update gd_moves set created_at = now() - interval '16 minutes', created_by = null where id=$1", [e.id]);
      assert.equal((await call('PUT', `/gold-desk/moves/${e.id}`, { weight: '7' })).status, 200, 'الإدارة تعدّل في أي وقت');
      const sup = await pool.query("select u.id from users u where u.username='demo_sup' or u.role_code='supervisor' limit 1");
      if (sup.rows[0]) {
        await pool.query("update users set password_hash=$2 where id=$1", [sup.rows[0].id, hashPassword('Sup#2026edit')]);
        const un = (await pool.query('select username from users where id=$1', [sup.rows[0].id])).rows[0].username;
        let ck = ''; const go = async (m2, p2, b2) => { const r = await fetch(base + '/api' + p2, { method: m2, headers: { cookie: ck, 'content-type': 'application/json' }, body: b2 ? JSON.stringify(b2) : undefined }); const sc = r.headers.get('set-cookie'); if (sc) ck = sc.split(';')[0]; return { status: r.status }; };
        await go('POST', '/auth/login', { username: un, password: 'Sup#2026edit' });
        await pool.query('update gd_moves set created_by=$2 where id=$1', [e.id, sup.rows[0].id]);
        const st = (await go('PUT', `/gold-desk/moves/${e.id}`, { weight: '7' })).status;
        assert.ok([403].includes(st), `المشرف بعد 15 دقيقة: ${st}`);
      }
      await pool.query('update gd_moves set created_at = now(), created_by = (select id from users where username=$2) where id=$1', [e.id, 'admin']);
      await call('POST', `/gold-desk/moves/${e.id}/void`, { reason: 'تجربة' });
      assert.equal((await call('PUT', `/gold-desk/moves/${e.id}`, { weight: '7' })).status, 409, 'ملغاة');
    }
    // تصحيح العمليات القديمة: الوزن كان إجمالياً (ذهب + أحجار) → يصبح ذهباً فقط، مرة واحدة
    {
      const gd = async () => { const x = (await call('GET', '/gold-desk/parties')).data.find((y) => y.id === p.id); return x.gross_balance - x.balance; };
      const g0 = await gd();
      const o = (await call('POST', '/gold-desk/moves', { party_id: p.id, dir: 'out', weight: '10', zircon_g: '1', diamond_ct: '2.5' })).data.move;
      const pv = (await call('GET', '/gold-desk/fix-gold/preview')).data.find((x) => x.id === o.id);
      assert.deepEqual([pv.weight, pv.stones, pv.gold], [10, 1.5, 8.5]);
      assert.equal((await call('GET', `/gold-desk/fix-gold/preview?before=2000-01-01`)).data.length, 0);
      assert.equal(Math.round(((await gd()) - g0) * 1000) / 1000, 1.5, 'الوزن القائم = الذهب + الأحجار');
      assert.equal((await call('POST', '/gold-desk/fix-gold', { ids: [o.id] })).data.fixed, 1);
      const after = (await call('GET', `/gold-desk/moves/lookup?code=${o.lot}`)).data;
      assert.deepEqual([after.weight, after.gross, after.details.gold_fix.old_weight], [8.5, 10, 10]);
      assert.equal((await call('POST', '/gold-desk/fix-gold', { ids: [o.id] })).data.fixed, 0, 'لا يُصحح مرتين');
      await call('POST', `/gold-desk/moves/${o.id}/void`, { reason: 'تجربة' });
    }
    // خامات: تُسجل على العامل بدون رقم QR ولا تظهر في الباركودات
    const rw = (await call('POST', '/gold-desk/moves', { party_id: p.id, dir: 'out', weight: '4', raw: true })).data.move;
    assert.ok(rw.lot == null && rw.details?.raw && rw.fresh);
    assert.equal((await call('GET', '/gold-desk/lots?status=all')).data.rows?.some?.((x) => x.lot == null) ?? false, false);
    await call('POST', `/gold-desk/moves/${rw.id}/void`, { reason: 'تجربة' });
    // باركود عام في عهدة المشرف ثم يُسلَّم لعامل: يُستلم من العهدة تلقائياً
    const mine = (await call('GET', '/gold-desk/my-party')).data;
    assert.equal(mine.kind, 'supervisor');
    assert.equal((await call('GET', '/gold-desk/my-party')).data.id, mine.id);
    const g = (await call('POST', '/gold-desk/moves', { party_id: mine.id, dir: 'out', weight: '5', pieces: 2, note: 'عام' })).data.move;
    assert.ok(g.fresh);
    const d = (await call('POST', '/gold-desk/moves', { party_id: p.id, dir: 'out', weight: '5', pieces: 2, ref_id: g.id })).data;
    assert.ok(d.auto && d.auto.dir === 'in' && d.auto.party_id === mine.id && d.move.lot === g.lot);
    assert.equal((await call('GET', '/gold-desk/parties')).data.find((x) => x.id === mine.id).balance, 0);
    assert.equal((await call('GET', '/gold-desk/loss')).data.rows.some((x) => x.party_id === mine.id), false, 'المشرف ليس في كشف العجز');
    for (const m of [d.move, d.auto, g, full, part, o]) await call('POST', `/gold-desk/moves/${m.id}/void`, { reason: 'تجربة' });
  }
  // أكثر من عيار في نفس الحركة: الوزن = المجموع، والتفصيل في details.karats
  {
    const mk = (await call('POST', '/gold-desk/moves', { party_id: p.id, dir: 'out', weight: '99', karats: [{ karat: 18, weight: '10' }, { karat: 21, weight: '2.5' }] })).data.move;
    assert.deepEqual([mk.weight, mk.karat, mk.details.karats], [12.5, 18, [{ karat: 18, weight: 10 }, { karat: 21, weight: 2.5 }]]);
    assert.equal((await call('POST', '/gold-desk/moves', { party_id: p.id, dir: 'out', karats: [{ karat: 18, weight: '1' }, { karat: 19, weight: '1' }] })).status, 400);
    await call('POST', `/gold-desk/moves/${mk.id}/void`, { reason: 'تجربة' });
  }
  // QR القطعة: GD-رقم القطعة (وبتخطيط لوحة المفاتيح العربي) + تتبع المراحل
  {
    const o1 = (await call('POST', '/gold-desk/moves', { party_id: p.id, dir: 'out', weight: '3', pieces: 2, note: 'عقود الملاذ الجديدة للمعرض' })).data.move;
    const code = `GD-${String(o1.lot).padStart(6, '0')}`;
    assert.equal((await call('GET', `/gold-desk/moves/lookup?code=${code}`)).data.id, o1.id);
    assert.equal((await call('GET', `/gold-desk/moves/lookup?code=${encodeURIComponent('لي-' + String(o1.lot).padStart(6, '0'))}`)).data.id, o1.id);
    const i1 = (await call('POST', '/gold-desk/moves', { party_id: p.id, dir: 'in', weight: '3', ref_id: o1.id })).data.move;
    const lotsOpen = (await call('GET', '/gold-desk/lots?status=open')).data;
    assert.ok(!lotsOpen.rows.some((x) => x.lot === o1.lot), 'المستلمة ليست ضمن «عند العمال»');
    const done = (await call('GET', `/gold-desk/lots?status=done&q=${encodeURIComponent('الملاذ')}`)).data.rows;
    assert.deepEqual(done.map((x) => [x.lot, x.moves, x.pieces, x.dir]), [[o1.lot, 2, 2, 'in']]);
    assert.equal((await call('GET', `/gold-desk/lots?status=all&q=GD-${String(o1.lot).padStart(6, '0')}`)).data.rows.length, 1);
    const t = (await call('GET', `/gold-desk/lots/${o1.lot}`)).data;
    assert.deepEqual(t.moves.map((m) => m.dir), ['out', 'in']);
    assert.equal(t.holder, null);
    assert.equal(t.stage, null);
    assert.equal((await call('POST', `/gold-desk/lots/${o1.lot}/stage`, { stage: 'x' })).status, 400);
    await call('POST', `/gold-desk/lots/${o1.lot}/stage`, { stage: 'made' });
    const sg = (await call('POST', `/gold-desk/lots/${o1.lot}/stage`, { stage: 'ready' })).data;
    assert.equal(sg.stage, 'ready'); assert.ok(sg.by_name);
    const t2 = (await call('GET', `/gold-desk/lots/${o1.lot}`)).data;
    assert.deepEqual([t2.stage.stage, t2.stages.length], ['ready', 2]);
    assert.equal((await call('GET', `/gold-desk/lots?status=all&q=${o1.lot}`)).data.rows[0].stage, 'ready');
    assert.equal((await call('GET', '/gold-desk/lots/999999')).status, 404);
    for (const m of [o1, i1]) await call('POST', `/gold-desk/moves/${m.id}/void`, { reason: 'تجربة' });
  }
  // الربط بمخزون الألماس: التسليم يصرف من المخزن، والاستلام يُسجَّل مُركّباً، والإلغاء يعكس، ولا صرف فوق المتوفر
  {
    await call('POST', '/stones/import/commit', { rows: [{ name: 'راوند 1.3 mm', carats: '10', count: 100 }] });
    const lots = (await call('GET', '/gold-desk/diamond-lots')).data;
    const dl = lots.find((l) => l.shape === 'راوند' && l.size_label === '1.3 mm');
    assert.equal(dl.stock, 10);
    const bal = async () => (await pool.query('select stock_carats::float s, with_workers_carats::float w, used_carats::float u from stone_lot_balances where lot_id=$1', [dl.id])).rows[0];
    const line = (ct, nn) => ({ diamonds: [{ lot_id: dl.id, shape: 'راوند', size: '1.3 mm', n: nn, ct }] });
    assert.equal((await call('POST', '/gold-desk/moves', { party_id: p.id, dir: 'out', weight: '1', details: line('11', 5) })).status, 400, 'فوق المتوفر');
    const o = (await call('POST', '/gold-desk/moves', { party_id: p.id, dir: 'out', weight: '1', details: line('2.5', 25) })).data.move;
    assert.deepEqual(await bal(), { s: 7.5, w: 2.5, u: 0 });
    const iss = (await call('GET', '/stones/issues')).data.find((x) => x.lot_id === dl.id);
    assert.equal(iss.worker_name, p.name, 'يظهر اسم العامل في مخزون الألماس');
    const i1 = (await call('POST', '/gold-desk/moves', { party_id: p.id, dir: 'in', weight: '1', ref_id: o.id, details: line('2', 20) })).data.move;
    assert.deepEqual(await bal(), { s: 7.5, w: 0.5, u: 2 });
    await call('POST', `/gold-desk/moves/${i1.id}/void`, { reason: 'تجربة' });
    assert.deepEqual(await bal(), { s: 7.5, w: 2.5, u: 0 });
    await call('POST', '/gold-desk/moves', { party_id: p.id, dir: 'in', weight: '1', ref_id: o.id, diamond_return: true, details: line('2.5', 25) });
    assert.deepEqual(await bal(), { s: 10, w: 0, u: 0 });
    await pool.query("update gd_moves set voided_at=now(), void_reason='تجربة' where party_id=$1 and voided_at is null and created_at > now() - interval '1 minute' and weight=1", [p.id]);
  }
  await pool.query("update gd_moves set voided_at=now(), void_reason='تجربة' where id=$1", [dt.id]);
  await call('POST', `/gold-desk/moves/${sp.move.id}/void`, { reason: 'تجربة' });
  await pool.query("update gd_moves set voided_at=now(), void_reason='تجربة' where party_id=$1 and weight=2 and dir='in'", [p.id]);
  assert.equal((await call('POST', '/gold-desk/moves', { party_id: p.id, dir: 'in', weight: '0' })).status, 400);
  assert.equal((await call('POST', '/gold-desk/moves', { party_id: p.id, dir: 'in', weight: '1', task: 'مهنة غير موجودة' })).status, 400);
  // البحث بالباركود
  const lk = await call('GET', `/gold-desk/moves/lookup?code=G${i.move.no}`);
  assert.equal(lk.data.party_name, 'عامل الدفتر');
  assert.equal(lk.data.weight, 60);
  // حركة خاطئة ثم إلغاؤها: الرصيد يرجع
  const wrong = (await call('POST', '/gold-desk/moves', { party_id: p.id, dir: 'out', weight: '5' })).data;
  assert.equal(wrong.party.balance, 45);
  assert.equal((await call('POST', `/gold-desk/moves/${wrong.move.id}/void`, {})).status, 400, 'السبب مطلوب');
  const v = (await call('POST', `/gold-desk/moves/${wrong.move.id}/void`, { reason: 'وزن خطأ' })).data;
  assert.equal(v.party.balance, 40);
  // الكشف: الرصيد الجاري والإجماليات (الملغاة لا تحتسب)
  const st = (await call('GET', `/gold-desk/parties/${p.id}/statement`)).data;
  assert.deepEqual(st.moves.map((m) => m.balance), [100, 40, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null], "الملغاة بلا رصيد");
  assert.deepEqual([st.totals.out, st.totals.in, st.closing], [100, 60, 40]);
  // الجرد: الموجود 39.5 ← عجز 0.5، طبيعي 0.09، غير طبيعي 0.41 × 390
  const c = (await call('POST', `/gold-desk/parties/${p.id}/close`, { counted: '39.5', price: '390' })).data;
  assert.deepEqual([c.closing.shortage, c.closing.normal, c.closing.abnormal, c.closing.amount], [0.5, 0.09, 0.41, 159.9]);
  assert.equal(c.party.balance, 39.5);
  assert.equal(c.party.normal, 0, 'العجز الطبيعي يبدأ من جديد بعد الجرد');
  assert.equal((await call('GET', '/gold-desk/closings')).data.find((x) => x.party_id === p.id).abnormal, 0.41);
  const sum = (await call('GET', '/gold-desk/summary')).data;
  assert.ok(sum.workers >= 39.5);
  // ملف كشف Excel
  const x = await fetch(`${base}/api/gold-desk/parties/${p.id}/statement.xlsx`, { headers: { cookie } });
  assert.equal(x.status, 200);
  // استيراد الإكسل: ورقة عامل (عليه/له) + ورقة مكينة (عليها/لها) + ورقة أخرى تُتجاهل
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  const a = wb.addWorksheet('عامل مستورد');
  a.addRow(['عامل مستورد', 'عليه  OUT', 'له     IN', 'المهنة']); a.addRow(['X', { formula: 'SUM(B3:B4)' }, { formula: 'SUM(C3:C4)' }]);
  a.addRow([10000, 50, null, 'تركيب']); a.addRow([10001, null, 20.5, 'تركيب']); a.addRow([10002, 3, null, 'تركيب']);
  const m = wb.addWorksheet('مكينة اختبار');
  m.addRow(['مكينة', 'عليها', 'لها', 'الفارق']); m.addRow(['الاجمالي', 0, 0, '', '', '', '', '', 0.01, 'العجز الطبيعي التقريبي']); m.addRow([1, 10, 9.9]);
  wb.addWorksheet('قاعدة البيانات').addRow(['اسم العامل', 'المهام']);
  const buf = Buffer.from(await wb.xlsx.writeBuffer());
  const up = async (commit) => { const fd = new FormData(); fd.append('file', new Blob([buf]), 'factory.xlsx'); const r = await fetch(`${base}/api/gold-desk/import${commit ? '?commit=1' : ''}`, { method: 'POST', headers: { cookie }, body: fd }); return { status: r.status, data: await r.json() }; };
  const pv = await up(false);
  assert.equal(pv.status, 200, JSON.stringify(pv.data));
  assert.deepEqual(pv.data.sheets.map((s) => [s.name, s.kind, s.balance, s.task, s.loss_pct]), [['عامل مستورد', 'worker', 32.5, 'تركيب', null], ['مكينة اختبار', 'machine', 0.1, null, 1]],
    'الصفوف بعد نهاية معادلة الإجمالي تُحتسب أيضاً');
  const cm = await up(true);
  assert.deepEqual([cm.data.created, cm.data.opened], [2, 2]);
  const imported = (await call('GET', '/gold-desk/parties')).data.find((x) => x.name === 'عامل مستورد');
  assert.equal(imported.balance, 32.5);
  assert.equal(imported.task_name, 'تركيب');
  // الاستلام مقابل باركود التسليم + «استلم وحوّل» لمكينة في نفس العملية
  const mc = (await call('POST', '/gold-desk/parties', { name: 'مكينة التحويل', kind: 'machine', name_en: 'Transfer M' })).data;
  assert.equal(mc.name_en, 'Transfer M');
  const o1 = (await call('POST', '/gold-desk/moves', { party_id: p.id, dir: 'out', weight: '10' })).data.move;
  const tr = (await call('POST', '/gold-desk/moves', { party_id: p.id, dir: 'in', weight: '9.9', note: 'عقود', ref_id: o1.id, transfer_to: mc.id })).data;
  assert.equal(tr.transfer.note, `عقود — محوّل من ${p.name}`, 'الملاحظة تنتقل مع التحويل');
  assert.equal(tr.move.ref_id, o1.id);
  assert.deepEqual([tr.transfer.party_id, tr.transfer.dir, tr.transfer.weight, tr.transfer.ref_id], [mc.id, 'out', 9.9, tr.move.id]);
  // باركود القطعة: نفس الرقم في التسليم والاستلام والتحويل، والبحث به يعطي آخر حركة (عند من هي الآن)
  assert.ok(o1.lot > 0);
  assert.deepEqual([tr.move.lot, tr.transfer.lot], [o1.lot, o1.lot]);
  const nowAt = (await call('GET', `/gold-desk/moves/lookup?code=${String(o1.lot).padStart(6, '0')}`)).data;
  assert.deepEqual([nowAt.id, nowAt.party_id], [tr.transfer.id, mc.id]);
  const o2 = (await call('POST', '/gold-desk/moves', { party_id: p.id, dir: 'out', weight: '1' })).data.move;
  assert.ok(o2.lot > o1.lot, 'تسليم بدون باركود يصدر رقماً جديداً');
  await call('POST', `/gold-desk/moves/${o2.id}/void`, { reason: 'تجربة' });
  await call('POST', `/gold-desk/moves/${tr.transfer.id}/void`, { reason: 'تجربة' });
  await call('POST', `/gold-desk/moves/${tr.move.id}/void`, { reason: 'تجربة' });
  await call('POST', `/gold-desk/moves/${o1.id}/void`, { reason: 'تجربة' });
  // صلاحيات مفصلة: موظف لديه «الاستلام» فقط
  await pool.query("insert into roles(code, name) values ('gd_in_only', 'استلام فقط') on conflict do nothing");
  await pool.query("insert into role_permissions(role_code, perm_code) values ('gd_in_only', 'golddesk.in') on conflict do nothing");
  await pool.query("insert into users(username, password_hash, full_name, role_code) values ('gdin', $1, 'مستلم الذهب', 'gd_in_only')", [hashPassword('Gdin#2026xx')]);
  const lr = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'gdin', password: 'Gdin#2026xx' }) });
  const ck = lr.headers.get('set-cookie').split(';')[0];
  const as = (m, u, b) => fetch(base + '/api' + u, { method: m, headers: { cookie: ck, 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }).then((r) => r.status);
  assert.equal(await as('GET', '/gold-desk/parties'), 200, 'العرض متاح');
  assert.equal(await as('POST', '/gold-desk/moves', { party_id: p.id, dir: 'in', weight: '1' }), 200, 'الاستلام مسموح');
  assert.equal(await as('POST', '/gold-desk/moves', { party_id: p.id, dir: 'out', weight: '1' }), 403, 'التسليم ممنوع');
  assert.equal(await as('POST', `/gold-desk/parties/${p.id}/close`, { counted: '1' }), 403, 'الجرد ممنوع');
  assert.equal(await as('POST', '/gold-desk/parties', { name: 'x' }), 403, 'إضافة العمال ممنوعة');
  assert.equal((await pool.query("select count(*)::int n from permissions where code like 'golddesk.%'")).rows[0].n, 9);
  const again = await up(true);
  assert.deepEqual([again.data.created, again.data.opened], [0, 0], 'لا يتكرر الرصيد الافتتاحي');
  // التصفير: يحتاج كلمة التأكيد، يحفظ نسخة احتياطية، ويعيد ترقيم الباركود من 1
  assert.equal((await call('POST', '/gold-desk/reset', { confirm: 'نعم' })).status, 400);
  const nMoves = (await pool.query('select count(*)::int n from gd_moves')).rows[0].n;
  const rs = (await call('POST', '/gold-desk/reset', { confirm: 'تصفير' })).data;
  assert.equal(rs.moves, nMoves);
  assert.equal((await pool.query('select count(*)::int n from gd_moves')).rows[0].n, 0);
  assert.equal((await pool.query('select jsonb_array_length(backup->\'moves\') n from gd_resets where id=$1', [rs.id])).rows[0].n, nMoves);
  assert.equal((await call('POST', '/gold-desk/moves', { party_id: p.id, dir: 'out', weight: '1' })).data.move.lot, 1);
  // ملف مختصر: «اسم العامل/اسم المكينة» + الرصيد، مع حذف غير الموجودين وتعديل الرصيد الافتتاحي
  {
    const wb2 = new ExcelJS.Workbook(); const w2 = wb2.addWorksheet('الأرصدة');
    w2.addRow(['اسم العامل', 'الذهب لدى العامل']); w2.addRow(['عامل مختصر', 84.12]); w2.addRow(['عامل مستورد', 10]); w2.addRow(['الاجمالي', 94.12]); w2.addRow([]);
    w2.addRow(['اسم المكينة', 'الذهب في المكينة']); w2.addRow(['مكينة مختصرة', 6.19]); w2.addRow(['الاجمالي', 6.19]);
    const b2 = Buffer.from(await wb2.xlsx.writeBuffer());
    const up2 = async (q, extra = {}) => { const fd = new FormData(); fd.append('file', new Blob([b2]), 'x.xlsx'); for (const [k, v] of Object.entries(extra)) fd.append(k, v);
      const r = await fetch(`${base}/api/gold-desk/import${q}`, { method: 'POST', headers: { cookie }, body: fd }); return { status: r.status, data: await r.json() }; };
    const pv2 = await up2('');
    assert.equal(pv2.status, 200, JSON.stringify(pv2.data));
    assert.deepEqual(pv2.data.sheets.map((x) => [x.name, x.kind, x.balance]), [['عامل مختصر', 'worker', 84.12], ['عامل مستورد', 'worker', 10], ['مكينة مختصرة', 'machine', 6.19]]);
    const imp = await call('GET', '/gold-desk/parties');
    const cm = (await up2('?commit=1', { replace: 'الأرصدة:عامل مستورد', prune: '1' })).data;
    assert.deepEqual([cm.created, cm.opened, cm.replaced], [2, 3, 0]);
    const after = (await call('GET', '/gold-desk/parties?all=1')).data;
    const act = after.filter((x) => x.active).map((x) => x.name).sort();
    assert.deepEqual(act, ['عامل مختصر', 'عامل مستورد', 'مكينة مختصرة'].sort(), 'غير الموجودين في الملف أُوقفوا أو حُذفوا');
    const im = after.find((x) => x.name === 'عامل مستورد');
    assert.equal(im.opening, 10);
    assert.ok(imp.status === 200);
    // تعديل الرصيد الافتتاحي يدوياً
    const ed = (await call('PUT', `/gold-desk/parties/${im.id}/opening`, { weight: '12.5' })).data;
    assert.deepEqual([ed.opening, ed.balance], [12.5, Math.round((im.balance + 2.5) * 1000) / 1000]);
    await pool.query("update gd_parties set active=true");
  }
  // حذف عامل مع حركاته (مع نسخة احتياطية)
  {
    const dp = (await call('POST', '/gold-desk/parties', { name: 'عامل للحذف' })).data;
    const o = (await call('POST', '/gold-desk/moves', { party_id: dp.id, dir: 'out', weight: '3' })).data.move;
    const other = (await call('POST', '/gold-desk/parties', { name: 'عامل يستلم المحوّل' })).data;
    await call('POST', '/gold-desk/moves', { party_id: dp.id, dir: 'in', weight: '3', ref_id: o.id, transfer_to: other.id });
    const nb = (await pool.query('select count(*)::int n from gd_resets')).rows[0].n;
    const d = (await call('DELETE', `/gold-desk/parties/${dp.id}`)).data;
    assert.deepEqual([d.deleted, d.moves], [true, 2]);
    assert.equal((await pool.query('select count(*)::int n from gd_parties where id=$1', [dp.id])).rows[0].n, 0);
    assert.equal((await pool.query('select count(*)::int n from gd_resets')).rows[0].n, nb + 1);
    assert.equal((await call('GET', `/gold-desk/parties/${other.id}/statement`)).data.moves.length, 1, 'حركة الطرف الآخر باقية');
    await call('DELETE', `/gold-desk/parties/${other.id}`);
  }
  // الأسماء المتقاربة: اقتراح الربط في المعاينة، والدمج اليدوي
  {
    const real = (await call('POST', '/gold-desk/parties', { name: 'سايون كانتي' })).data;
    const wb3 = new ExcelJS.Workbook(); const w3 = wb3.addWorksheet('ش');
    w3.addRow(['اسم العامل', 'الرصيد']); w3.addRow(['سابون', 314.75]);
    const b3 = Buffer.from(await wb3.xlsx.writeBuffer());
    const up3 = async (q, extra = {}) => { const fd = new FormData(); fd.append('file', new Blob([b3]), 'x.xlsx'); for (const [k, v] of Object.entries(extra)) fd.append(k, v);
      const r = await fetch(`${base}/api/gold-desk/import${q}`, { method: 'POST', headers: { cookie }, body: fd }); return (await r.json()); };
    const pv3 = await up3('');
    assert.equal(pv3.sheets[0].suggest[0].id, real.id, 'سابون ≈ سايون كانتي');
    const c3 = await up3('?commit=1', { map: `ش:سابون=${real.id}`, replace: 'ش:سابون' });
    assert.equal(c3.created, 0);
    assert.equal((await call('GET', `/gold-desk/parties/${real.id}/statement`)).data.party.balance, 314.75);
    // الدمج: عامل مكرر تنتقل حركاته للصحيح
    const dup = (await call('POST', '/gold-desk/parties', { name: 'ريبون مكرر' })).data;
    await call('POST', '/gold-desk/moves', { party_id: dup.id, dir: 'out', weight: '2' });
    const mg = (await call('POST', `/gold-desk/parties/${dup.id}/merge`, { into: real.id })).data;
    assert.deepEqual([mg.moves, mg.party.balance], [1, 316.75]);
    await call('DELETE', `/gold-desk/parties/${real.id}`);
  }
  // بعد التصفير يُعاد الاستيراد فتنشأ الأرصدة الافتتاحية من جديد
  const re = await up(true);
  assert.ok(re.data.opened > 0);
});

test('واجهة API للقراءة فقط: مفاتيح بنطاقات، GET فقط، إيقاف المفتاح', async () => {
  const mk = await call('POST', '/api-keys', { name: 'تجربة ذكاء', scopes: ['gold'] });
  assert.equal(mk.status, 200, JSON.stringify(mk.data));
  const key = mk.data.key;
  assert.match(key, /^avk_/);
  const get = async (p, k = key, opt = {}) => { const r = await fetch(base + '/api/v1' + p, { headers: k ? { authorization: `Bearer ${k}` } : {}, ...opt }); return { status: r.status, data: await r.json() }; };
  assert.equal((await get('/gold-desk/parties', null)).status, 401);
  assert.equal((await get('/gold-desk/parties', 'avk_wrong')).status, 401);
  const idx = await get('/');
  assert.ok(idx.data.endpoints.every((e) => e.scope === 'gold'));
  const ps = await get('/gold-desk/parties');
  assert.equal(ps.status, 200); assert.ok(Array.isArray(ps.data));
  assert.equal((await get('/gold-desk/summary')).status, 200);
  if (ps.data[0]) assert.equal((await get(`/gold-desk/parties/${ps.data[0].id}/statement?from=2020-01-01`)).status, 200);
  assert.equal((await get('/gold-desk/loss')).status, 200);
  assert.equal((await get('/orders')).status, 403, 'بدون نطاق الطلبات');
  assert.equal((await get('/gold-desk/fix-gold/preview')).status, 404, 'مسار غير مدرج');
  assert.equal((await get('/gold-desk/my-party')).status, 404);
  assert.equal((await get('/gold-desk/parties', key, { method: 'POST' })).status, 405, 'قراءة فقط');
  const x = await fetch(base + '/api/v1/gold-desk/parties', { headers: { 'x-api-key': key } });
  assert.equal(x.status, 200);
  assert.equal((await fetch(base + '/api/v1/openapi.json')).status, 200);
  const list = (await call('GET', '/api-keys')).data;
  const row = list.keys.find((k) => k.id === mk.data.id);
  assert.ok(row.uses >= 5 && !('key_hash' in row));
  assert.equal((await call('POST', `/api-keys/${mk.data.id}/revoke`)).status, 200);
  assert.equal((await get('/gold-desk/parties')).status, 401, 'بعد الإيقاف');
});

test('بوابة لوحة رقابة الذهب: دخول + صلاحية في كل طلب، والسر من الخادم فقط، قراءة فقط', async () => {
  const http = await import('node:http');
  const seen = [];
  const secret = 'TEST_ONLY_GATEWAY_SECRET_0123456789abcdef';
  const up = http.createServer((req, res) => { seen.push({ url: req.url, h: req.headers }); res.writeHead(200, { 'content-type': 'text/plain', 'x-secret-echo': 'no' }); res.end('ok'); });
  await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const old = [process.env.GOLD_CONTROL_URL, process.env.AV_PROXY_SHARED_SECRET];
  process.env.GOLD_CONTROL_URL = `http://127.0.0.1:${up.address().port}`;
  process.env.AV_PROXY_SHARED_SECRET = secret;
  try {
    const raw = (p, o = {}) => fetch(base + p, { redirect: 'manual', ...o });
    assert.equal((await raw('/gold-control/')).status, 302, 'بدون دخول');
    const r = await raw('/gold-control/app.js?x=1', { headers: { cookie, 'x-av-admin-proxy-secret': 'spoof', 'x-av-admin-id': 'spoof' } });
    assert.equal(r.status, 200);
    assert.equal(await r.text(), 'ok');
    assert.equal(r.headers.get('x-secret-echo'), null, 'لا تُمرَّر ترويسات غير معروفة');
    const last = seen.at(-1);
    assert.equal(last.url, '/app.js?x=1');
    assert.equal(last.h['x-av-admin-proxy-secret'], secret);
    assert.match(last.h['x-av-admin-id'], /^\d+:admin$/);
    assert.equal(last.h.cookie, undefined, 'الكوكي لا يصل للوحة');
    assert.equal((await raw('/gold-control', { headers: { cookie } })).status, 301);
    assert.equal((await raw('/gold-control/api/custody', { method: 'POST', headers: { cookie } })).status, 405);
    process.env.AV_PROXY_SHARED_SECRET = 'short';
    assert.equal((await raw('/gold-control/', { headers: { cookie } })).status, 503, 'غير مفعّلة بدون سر');
  } finally {
    [process.env.GOLD_CONTROL_URL, process.env.AV_PROXY_SHARED_SECRET] = old;
    if (old[0] === undefined) delete process.env.GOLD_CONTROL_URL;
    if (old[1] === undefined) delete process.env.AV_PROXY_SHARED_SECRET;
    await new Promise((r) => up.close(r));
  }
});

test('ربط تسليم واستلام الذهب بالخزنة: التسليم يخصم والاستلام يرجع والإلغاء يعكس، والرصيد الناقص تنبيه لا منع', async () => {
  const vault = async () => n((await pool.query("select coalesce(sum(balance),0) b from gold_balance_totals where loc_type='vault' and material_id=1")).rows[0].b);
  const gd = async () => n((await pool.query("select coalesce(sum(balance),0) b from gold_balance_totals where loc_type='gd' and material_id=1")).rows[0].b);
  await pool.query("insert into settings(key, value) values ('gd_vault_link', jsonb_build_object('from_move_id', (select coalesce(max(id),0) from gd_moves))) on conflict (key) do update set value=excluded.value");
  try {
    const p = (await call('POST', '/gold-desk/parties', { name: 'عامل ربط الخزنة' })).data;
    const v0 = await vault();
    const o = (await call('POST', '/gold-desk/moves', { party_id: p.id, dir: 'out', weight: '7', karat: 18 })).data;
    assert.equal(await vault(), n(v0 - 7), 'التسليم يخصم من الخزنة');
    const g1 = await gd();
    await call('POST', '/gold-desk/moves', { party_id: p.id, dir: 'in', weight: '6.5', karat: 18, ref_id: o.move.id });
    assert.equal(await vault(), n(v0 - 0.5), 'الاستلام يرجع للخزنة');
    assert.equal(await gd(), n(g1 - 6.5));
    const big = (await call('POST', '/gold-desk/moves', { party_id: p.id, dir: 'out', weight: String(Math.max(v0, 0) + 1000), karat: 18 }));
    assert.equal(big.status, 200, 'لا يُمنع التسليم');
    assert.match(big.data.vault_warning || '', /رصيد الخزنة لا يكفي/);
    await call('POST', `/gold-desk/moves/${big.data.move.id}/void`, { reason: 'اختبار' });
    assert.equal(await vault(), n(v0 - 0.5), 'الإلغاء يرجع الخزنة');
    const s = await pool.query("select coalesce(sum(balance),0) s from gold_balance_totals where material_id=1");
    assert.equal(n(s.rows[0].s), 0, 'الدفتر متوازن');
  } finally {
    await pool.query("delete from settings where key='gd_vault_link'");
  }
});

test('الباركود: لا يُستلم إلا ممن هو عنده ولا يُصرف وهو عند غيره، وفحص/تصحيح الأخطاء القديمة', async () => {
  const mk = async (name, kind = 'worker') => (await call('POST', '/gold-desk/parties', { name, kind })).data;
  const A = await mk('عامل باركود أ'), B = await mk('عامل باركود ب'), M = await mk('مكينة باركود', 'machine');
  const balOf = async (p) => (await call('GET', '/gold-desk/parties')).data.find((x) => x.id === p.id).balance;
  const o = (await call('POST', '/gold-desk/moves', { party_id: A.id, dir: 'out', weight: '10', karat: 18 })).data.move;
  // استلام من المكينة والباركود عند العامل أ: مرفوض
  const bad1 = await call('POST', '/gold-desk/moves', { party_id: M.id, dir: 'in', weight: '10', karat: 18, ref_id: o.id });
  assert.equal(bad1.status, 409); assert.match(bad1.data.error, /عند عامل باركود أ/);
  // صرفه لعامل آخر وهو عند أ: مرفوض
  const bad2 = await call('POST', '/gold-desk/moves', { party_id: B.id, dir: 'out', weight: '10', karat: 18, ref_id: o.id });
  assert.equal(bad2.status, 409); assert.match(bad2.data.error, /استلمه منه أولاً/);
  // استلام وتحويل: مسموح
  const ok = await call('POST', '/gold-desk/moves', { party_id: A.id, dir: 'in', weight: '10', karat: 18, ref_id: o.id, transfer_to: M.id });
  assert.equal(ok.status, 200);
  // خطأ قديم (قبل المنع): استلام مسجل من العامل ب والباركود عند المكينة
  await pool.query(`insert into gd_moves(party_id, dir, weight, karat, lot, ref_id, loss_pct, created_by) values ($1,'in',9.9,18,$2,$3,0,1)`, [B.id, o.lot, ok.data.transfer.id]);
  assert.equal(await balOf(B), -9.9);
  const errs = (await call('GET', '/gold-desk/lot-errors')).data.filter((e) => e.lot === o.lot);
  assert.equal(errs.length, 1); assert.equal(errs[0].type, 'wrong_receive'); assert.equal(errs[0].actual.id, M.id);
  const fx = (await call('POST', '/gold-desk/lot-errors/fix', { ids: [errs[0].move_id] })).data;
  assert.equal(fx.fixed, 1);
  assert.equal(await balOf(B), 0, 'رجع رصيد الجهة الخطأ');
  assert.equal(await balOf(M), 0.1, 'الاستلام صار من المكينة');
  assert.equal(fx.remaining.filter((e) => e.lot === o.lot).length, 0);
});

test('إرجاع حركة ملغاة للإدارة: تعود للرصيد، ويُرفض إن أفسد تسلسل الباركود', async () => {
  const mk = async (name, kind = 'worker') => (await call('POST', '/gold-desk/parties', { name, kind })).data;
  const A = await mk('عامل إرجاع أ'), B = await mk('عامل إرجاع ب');
  const balOf = async (p) => (await call('GET', '/gold-desk/parties')).data.find((x) => x.id === p.id).balance;
  const o = (await call('POST', '/gold-desk/moves', { party_id: A.id, dir: 'out', weight: '8', karat: 18 })).data.move;
  await call('POST', `/gold-desk/moves/${o.id}/void`, { reason: 'خطأ' });
  assert.equal(await balOf(A), 0);
  assert.equal((await call('POST', `/gold-desk/moves/${o.id}/unvoid`)).status, 200);
  assert.equal(await balOf(A), 8, 'رجعت الحركة');
  assert.equal((await call('POST', `/gold-desk/moves/${o.id}/unvoid`)).status, 409, 'ليست ملغاة');
  // استلام ملغى ثم صُرف الباركود لغيره عبر استلام جديد: إرجاع الاستلام الملغى يُفسد التسلسل → مرفوض
  const i1 = (await call('POST', '/gold-desk/moves', { party_id: A.id, dir: 'in', weight: '8', karat: 18, ref_id: o.id })).data.move;
  await call('POST', `/gold-desk/moves/${i1.id}/void`, { reason: 'خطأ' });
  await call('POST', '/gold-desk/moves', { party_id: A.id, dir: 'in', weight: '8', karat: 18, ref_id: o.id });
  const r = await call('POST', `/gold-desk/moves/${i1.id}/unvoid`);
  assert.equal(r.status, 409); assert.match(r.data.error, /مستلم/);
  assert.equal(await balOf(A), 0);
  void B;
});

test('باركود بدأ باستلام ثم أُلغي: يظهر بالبحث كملغى، ويمكن إرجاعه', async () => {
  const A = (await call('POST', '/gold-desk/parties', { name: 'عامل باركود استلام' })).data;
  const i = (await call('POST', '/gold-desk/moves', { party_id: A.id, dir: 'in', weight: '5', karat: 18 })).data.move;
  assert.ok(i.lot);
  await call('POST', `/gold-desk/moves/${i.id}/void`, { reason: 'خطأ' });
  const lk = await call('GET', `/gold-desk/moves/lookup?code=${i.lot}`);
  assert.equal(lk.status, 200); assert.ok(lk.data.voided_at, 'يظهر كملغى');
  assert.equal((await call('GET', `/gold-desk/lots/${i.lot}`)).status, 200);
  const u = await call('POST', `/gold-desk/moves/${i.id}/unvoid`);
  assert.equal(u.status, 200, u.data.error);
  assert.equal((await call('GET', `/gold-desk/lot-errors`)).data.filter((e) => e.lot === i.lot).length, 0);
});
