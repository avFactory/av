// كشف حساب العميل: مبالغ وذهب، رصيد افتتاحي، ومستندات سداد من العميل تُعتمد أو تُرفض
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.DATABASE_URL = process.env.DATABASE_URL_TEST || 'postgres://goldadmin:goldadmin@localhost:5432/goldfactory_test';
process.env.ADMIN_PASSWORD = 'Admin#2026pass';
process.env.UPLOAD_DIR = process.env.UPLOAD_DIR || '/tmp/goldfactory-test-uploads';

const { pool } = await import('../src/db.js');
const { migrate } = await import('../src/migrate.js');
const { createApp } = await import('../src/app.js');
const { hashPassword } = await import('../src/lib/auth.js');
const ledger = await import('../src/lib/ledger.js');

let server, base;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
function client() {
  let cookie = '';
  return async (method, p, body, form) => {
    const h = { cookie };
    if (!form && body) h['content-type'] = 'application/json';
    const r = await fetch(base + '/api' + p, { method, headers: h, body: form || (body ? JSON.stringify(body) : undefined) });
    const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    const ct = r.headers.get('content-type') || '';
    return { status: r.status, data: ct.includes('json') ? await r.json() : null };
  };
}
const admin = client();
const form = (o, file = true) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.append(k, v); if (file) f.append('document', new Blob([PNG], { type: 'image/png' }), 'receipt.png'); return f; };

before(async () => {
  await pool.query('drop schema public cascade; create schema public;');
  await migrate({ log: false });
  await (await import('./_legacy.js')).grantLegacySupervisor(pool);
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  await admin('POST', '/auth/login', { username: 'admin', password: 'Admin#2026pass' });
});
after(async () => { server?.close(); await pool.end(); });

test('كشف الحساب: أجور وألماس مدين، المستلم دائن، ذهب مباع/مسدد، رصيد افتتاحي، ومستندات سداد', async () => {
  const cid = (await pool.query("insert into customers(shop_name, owner_name, phone, status) values ('محل الكشف','م','0500001111','approved') returning id")).rows[0].id;
  await pool.query("insert into users(username, password_hash, full_name, role_code, customer_id, must_change_password) values ('stmtshop',$1,'م','customer',$2,false)", [hashPassword('Stmt#2026shop'), cid]);
  const cu = client();
  assert.equal((await cu('POST', '/auth/login', { username: 'stmtshop', password: 'Stmt#2026shop' })).status, 200);
  const m21 = (await pool.query("select id from materials where karat=21 and active limit 1")).rows[0].id;
  const m18 = (await pool.query("select id from materials where karat=18 and active limit 1")).rows[0].id;

  // رصيد افتتاحي: عليه 1000 ريال و 10 جم عيار 21
  const op = await admin('POST', `/finance/customers/${cid}/entries`, null, form({ kind: 'opening', money_debit: '1000', gold_debit: '10', karat: '21', entry_date: '2026-01-01', description: 'من النظام السابق' }, false));
  assert.equal(op.status, 200, JSON.stringify(op.data));
  assert.equal((await admin('POST', `/finance/customers/${cid}/entries`, null, form({ kind: 'opening', money_debit: '5' }, false))).status, 409, 'رصيد افتتاحي واحد');

  // فاتورة: أجور 100 + ألماس 200 + ضريبة 45 = 345
  const o = (await admin('POST', '/orders', { title: 'خاتم', product_type: 'خاتم', karat: 21, material_id: m21, customer_id: cid, start: false })).data;
  await pool.query(`insert into invoices(invoice_no, icv, customer_id, subtotal, vat_rate, vat_amount, total, invoice_hash, qr_tlv) values ('INV-T-1', 99001, $1, 300, 15, 45, 345, 'h', 'q')`, [cid]);
  const inv = (await pool.query("select id from invoices where invoice_no='INV-T-1'")).rows[0].id;
  await pool.query(`insert into invoice_lines(invoice_id, order_id, kind, description, qty, unit, unit_price, amount) values ($1,$2,'labor','أجور',1,'قطعة',100,100), ($1,$2,'stones','ألماس',1,'قطعة',200,200)`, [inv, o.id]);
  // دفعة مستلمة 300
  await admin('POST', '/finance/payments', { customer_id: cid, amount: '300', method: 'cash' });
  // ذهب: العميل سلّم 5 جم على الطلب، وسُلّم له الطلب بوزن 8 جم
  await ledger.post(pool, { kind: 'customer_gold_in', material_id: m21, weight: '5', from: ['external', cid], to: ['order', o.id], order_id: o.id, user_id: 1 });
  await ledger.post(pool, { kind: 'delivery', material_id: m21, weight: '8', from: ['order', o.id], to: ['delivered', o.id], order_id: o.id, user_id: 1 });

  let st = (await admin('GET', `/finance/customers/${cid}/statement`)).data;
  // مبالغ: 1000 + 345 − 300 = 1045 ؛ ذهب عيار 21: 10 + 8 − 5 = 13 جم = 11.375 صافي 24
  assert.equal(st.balance.money, 1045);
  assert.equal(st.balance.by_karat['21'], 13);
  assert.equal(st.balance.pure, 11.375);
  const invRow = st.rows.find((r) => r.ref === 'INV-T-1');
  assert.deepEqual([invRow.money_debit, invRow.labor, invRow.stones], [345, 100, 200], 'الأجور وقيمة الألماس مدين');
  assert.match(invRow.description, /أجور 100/);
  assert.match(invRow.description, /ألماس مخبري 200/);
  assert.equal(st.rows[0].type, 'opening', 'الرصيد الافتتاحي أولاً');

  // العميل يرفع مستند تحويل 500 ومستند تسليم ذهب 4 جم عيار 18
  assert.equal((await cu('POST', '/store/submissions', null, form({ kind: 'money', amount: '500' }, false))).status, 400, 'المستند إلزامي');
  const s1 = await cu('POST', '/store/submissions', null, form({ kind: 'money', amount: '500', method: 'transfer', reference: 'TRX-1', paid_at: '2026-11-01' }));
  assert.equal(s1.status, 200, JSON.stringify(s1.data));
  const s2 = (await cu('POST', '/store/submissions', null, form({ kind: 'gold', weight: '4', karat: '18', note: 'تسليم سبائك' }) /* العيار يُفرض 24 */)).data;
  assert.equal(s2.method, 'gold', 'طريقة تسليم الذهب الافتراضية: تسليم ذهب');
  assert.equal((await cu('POST', '/store/submissions', null, form({ kind: 'gold', weight: '1', method: 'cash' }))).status, 400, 'الكاش ليس طريقة لتسليم الذهب');
  assert.equal((await cu('POST', '/store/submissions', null, form({ kind: 'money', amount: '10', method: 'coin' }))).status, 400, 'الجنيه ليس طريقة دفع مبلغ');
  const s3 = (await cu('POST', '/store/submissions', null, form({ kind: 'money', amount: '50' }))).data;
  // قبل الاعتماد لا يتغير الرصيد
  assert.equal((await cu('GET', '/store/statement')).data.balance.money, 1045);
  const m24 = (await pool.query("select id from materials where metal='gold' and karat=24 and active order by id limit 1")).rows[0].id;
  const vault18 = async () => Number((await pool.query("select coalesce(sum(balance),0) b from gold_balances where loc_type='vault' and material_id=$1", [m24])).rows[0].b);
  const v0 = await vault18();
  assert.equal((await admin('POST', `/finance/submissions/${s1.data.id}/approve`, {})).status, 200);
  assert.equal((await admin('POST', `/finance/submissions/${s2.id}/approve`, {})).status, 200);
  assert.equal((await admin('POST', `/finance/submissions/${s3.id}/reject`, { reason: 'المستند غير واضح' })).status, 200);
  assert.equal((await admin('POST', `/finance/submissions/${s1.data.id}/approve`, {})).status, 409, 'لا اعتماد مرتين');
  assert.equal(await vault18(), v0 + 4, 'الذهب المسدد دخل الخزنة');

  st = (await cu('GET', '/store/statement')).data;
  assert.equal(st.balance.money, 545, '1045 − 500');
  assert.equal(st.balance.by_karat['24'], -4, 'سداد الذهب بعيار 24 فقط');
  assert.equal(st.balance.pure, 11.375 - 4, '4 جم عيار 24 = 4 صافي');
  assert.deepEqual(st.submissions.map((s) => s.status).sort(), ['approved', 'approved', 'rejected']);

  // كشف لفترة: رصيد سابق ثم حركات الفترة فقط
  const p = (await admin('GET', `/finance/customers/${cid}/statement?from=2026-11-01&to=2099-12-31`)).data;
  assert.ok(p.rows.every((r) => r.date >= '2026-11-01'));
  assert.equal(p.opening.money, 1000, 'الرصيد الافتتاحي قبل الفترة');
  assert.equal(p.closing.money, 545);

  // إلغاء قيد سداد الذهب يعيد الرصيد ويخرج الذهب من الخزنة
  const ge = st.rows.find((r) => r.type === 'gold_payment');
  assert.equal((await admin('POST', `/finance/entries/${ge.entry_id}/reverse`, { reason: 'خطأ' })).status, 200);
  assert.equal(await vault18(), v0);
  assert.equal((await admin('GET', `/finance/customers/${cid}/statement`)).data.balance.pure, 11.375);

  // صلاحيات: العميل لا يرى كشف عميل آخر عبر مسار الموظفين
  assert.equal((await cu('GET', `/finance/customers/${cid}/statement`)).status, 403);
  assert.equal((await cu('POST', `/finance/submissions/${s3.id}/approve`, {})).status, 403);
  const xl = await fetch(`${base}/api/finance/customers/${cid}/statement.xlsx`, { headers: { cookie: '' } });
  assert.equal(xl.status, 401);
});

test('كشف حساب منفصل لكل فرع: رصيد افتتاحي ومدفوعات ومستندات لكل فرع، والفرع يرى كشفه فقط', async () => {
  const cid = (await pool.query("insert into customers(shop_name, owner_name, phone, status) values ('شركة الفروع','م','0500002222','approved') returning id")).rows[0].id;
  const [ba, bb] = (await pool.query("insert into customer_branches(customer_id, name, phone) values ($1,'فرع أ','0511111111'),($1,'فرع ب','0522222222') returning id", [cid])).rows.map((r) => r.id);
  await pool.query("insert into users(username, password_hash, full_name, role_code, customer_id, must_change_password) values ('brmain',$1,'م','customer',$2,false)", [hashPassword('Brmain#2026'), cid]);
  await pool.query("insert into users(username, password_hash, full_name, role_code, customer_id, branch_id, must_change_password) values ('br-a-x',$1,'أ','customer',$2,$3,false)", [hashPassword('BranchA#2026'), cid, ba]);
  // رصيد افتتاحي لكل فرع، ولا يتكرر لنفس الفرع
  assert.equal((await admin('POST', `/finance/customers/${cid}/entries`, null, form({ kind: 'opening', money_debit: '1000', branch_id: String(ba) }, false))).status, 200);
  assert.equal((await admin('POST', `/finance/customers/${cid}/entries`, null, form({ kind: 'opening', money_debit: '300', gold_debit: '2', karat: '21', branch_id: String(bb) }, false))).status, 200);
  assert.equal((await admin('POST', `/finance/customers/${cid}/entries`, null, form({ kind: 'opening', money_debit: '5', branch_id: String(ba) }, false))).status, 409);
  const other = (await pool.query("insert into customers(shop_name, owner_name, phone, status) values ('آخر','م','0500003333','approved') returning id")).rows[0].id;
  const ob = (await pool.query("insert into customer_branches(customer_id, name, phone) values ($1,'فرع غريب','0533333333') returning id", [other])).rows[0].id;
  assert.equal((await admin('POST', `/finance/customers/${cid}/entries`, null, form({ kind: 'money_adjust', money_debit: '5', branch_id: String(ob) }, false))).status, 400, 'فرع عميل آخر');
  // دفعة لفرع أ
  assert.equal((await admin('POST', '/finance/payments', { customer_id: cid, amount: '400', method: 'cash', branch_id: ba })).status, 200);
  const S = async (b) => (await admin('GET', `/finance/customers/${cid}/statement${b ? `?branch=${b}` : ''}`)).data;
  assert.equal((await S(ba)).balance.money, 600, 'فرع أ: 1000 − 400');
  assert.equal((await S(bb)).balance.money, 300, 'فرع ب منفصل');
  assert.equal((await S(bb)).balance.by_karat['21'], 2);
  assert.equal((await S()).balance.money, 900, 'كل الفروع مجمّعة');
  assert.equal((await S('main')).balance.money, 0, 'الحساب الرئيسي');
  // حساب الفرع يرى كشف فرعه فقط حتى لو طلب فرعاً آخر
  const cu = client();
  const opts = await fetch(base + '/api/auth/login-options', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'brmain' }) }).then((r) => r.json());
  assert.equal((await cu('POST', '/auth/login', { username: 'brmain', password: 'BranchA#2026', branch_id: opts.branches.find((x) => x.name === 'فرع أ').id })).status, 200);
  const mine = (await cu('GET', `/store/statement?branch=${bb}`)).data;
  assert.equal(mine.balance.money, 600);
  assert.equal(mine.scope, ba);
  // مستند سداد من الفرع يُعتمد في حساب الفرع نفسه
  const sub = (await cu('POST', '/store/submissions', null, form({ kind: 'money', amount: '100' }))).data;
  assert.equal(sub.branch_id, ba);
  await admin('POST', `/finance/submissions/${sub.id}/approve`, {});
  assert.equal((await S(ba)).balance.money, 500);
  assert.equal((await S(bb)).balance.money, 300, 'لم يتأثر فرع ب');
  // الحساب الرئيسي يرى كل الفروع ويختار
  const main = client();
  assert.equal((await main('POST', '/auth/login', { username: 'brmain', password: 'Brmain#2026' })).status, 200);
  assert.equal((await main('GET', '/store/statement')).data.balance.money, 800);
  assert.equal((await main('GET', `/store/statement?branch=${bb}`)).data.balance.money, 300);
});

test('الفوترة على الطلب كاملاً: سطر واحد بمبلغ شامل الضريبة وذهب صافي 24، والكشف بالطلب', async () => {
  const cid = (await pool.query("insert into customers(shop_name, owner_name, phone, status) values ('محل الفوترة بالطلب','م','0500002222','approved') returning id")).rows[0].id;
  const m21 = (await pool.query("select id from materials where karat=21 and active limit 1")).rows[0].id;
  const mk = async (t, q) => (await admin('POST', '/orders', { title: t, product_type: t, karat: 21, quantity: q, material_id: m21, customer_id: cid })).data.id;
  const a = await mk('خاتم', 3), b = await mk('عقد', 2);
  await pool.query("update orders set cart_ref='ORD-2026-888888', final_weight=8, final_gold_weight=8 where id = any($1::int[])", [[a, b]]);
  const inv = (await admin('GET', `/finance/invoiceable?customer_id=${cid}`)).data;
  assert.equal(inv.length, 1, 'الطلب مرة واحدة مهما كان عدد أصنافه');
  assert.deepEqual([inv[0].key, inv[0].count, inv[0].pieces, inv[0].gold24], ['ORD-2026-888888', 2, 5, 14], 'الذهب المقترح: 16 جم عيار 21 = 14 صافي');
  const r = await admin('POST', '/finance/invoices', { customer_id: cid, orders: [{ order_id: b, amount: '4000', gold24: '5' }] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(Number(r.data.total), 4000, 'الإجمالي شامل الضريبة كما أُدخل');
  const lines = (await pool.query('select gold24::float g, covers, order_id from invoice_lines where invoice_id=$1', [r.data.id])).rows;
  assert.equal(lines.length, 1);
  assert.deepEqual([lines[0].g, lines[0].order_id, lines[0].covers.sort()], [5, a, [a, b].sort()]);
  assert.equal((await admin('POST', '/finance/invoices', { customer_id: cid, orders: [{ order_id: a, amount: '10', gold24: '1' }] })).status, 409, 'مفوتر مسبقاً');
  assert.equal((await admin('GET', `/finance/invoiceable?customer_id=${cid}`)).data.length, 0);
  // الكشف: سطر الطلب بالمبلغ والذهب الصافي
  const st = (await admin('GET', `/finance/customers/${cid}/statement`)).data;
  const row = st.rows.find((x) => x.ref === r.data.invoice_no);
  assert.deepEqual([row.money_debit, row.gold_debit, row.karat, row.pure_debit], [4000, 5, 24, 5]);
  assert.match(row.description, /ORD-2026-888888/);
  assert.equal(st.balance.money, 4000);
  assert.equal(st.balance.pure, 5);
});

test('الذهب لدى الجملة: مجموع رصيد الذهب الصافي للعملاء من كشوفهم', async () => {
  const r = await admin('GET', '/admin/customer-gold');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const c = r.data.rows.find((x) => x.shop_name === 'محل الفوترة بالطلب');
  assert.ok(c, 'العميل في القائمة');
  assert.equal(c.pure, 5, 'رصيده 5 جم صافي من فاتورة الطلب');
  assert.equal(r.data.total, Math.round(r.data.rows.filter((x) => x.pure > 0).reduce((a, x) => a + x.pure, 0) * 10000) / 10000);
});

test('جمل الصافي: سداد العميل عن طريق ديوان الذهب يدخل رصيد الجمل، والسحب للخزنة، وإضافة ذهب من عميل', async () => {
  const cid = (await pool.query("insert into customers(shop_name, owner_name, phone, status) values ('محل الجمل','م','0500002222','approved') returning id")).rows[0].id;
  await pool.query("insert into users(username, password_hash, full_name, role_code, customer_id, must_change_password) values ('dealercu',$1,'م','customer',$2,false)", [hashPassword('Dealer#2026cu'), cid]);
  const cu = client();
  assert.equal((await cu('POST', '/auth/login', { username: 'dealercu', password: 'Dealer#2026cu' })).status, 200);
  const m24 = (await pool.query("select id from materials where metal='gold' and karat=24 and active order by id limit 1")).rows[0].id;
  const m21 = (await pool.query("select id from materials where metal='gold' and karat=21 and active order by id limit 1")).rows[0].id;
  const vault = async (m) => Number((await pool.query("select coalesce(sum(balance),0) b from gold_balances where loc_type='vault' and material_id=$1", [m])).rows[0].b);
  const dealers = async () => (await admin('GET', '/inventory/dealers')).data;
  const diwan = (await dealers()).dealers.find((d) => d.code === 'diwan');
  assert.ok(diwan && (await dealers()).dealers.some((d) => d.code === 'coin'), 'ديوان الذهب والجنيه العربي موجودان');
  const d0 = Number(diwan.balance), v0 = await vault(m24);

  const s = (await cu('POST', '/store/submissions', null, form({ kind: 'gold', weight: '10', method: 'diwan' }))).data;
  assert.equal((await admin('POST', `/finance/submissions/${s.id}/approve`, {})).status, 200);
  assert.equal(await vault(m24), v0, 'لا يدخل الخزنة');
  assert.equal(Number((await dealers()).dealers.find((d) => d.id === diwan.id).balance), d0 + 10, 'يدخل رصيد الجمل');
  assert.equal((await cu('GET', '/store/statement')).data.balance.pure, -10, 'يُقيد للعميل في كشفه');

  // السحب للخزنة من الجمل: لا يتجاوز الرصيد
  assert.equal((await admin('POST', '/inventory/gold/in', { source: 'dealer', dealer_id: diwan.id, material_id: m24, weight: String(d0 + 11) })).status, 400);
  assert.equal((await admin('POST', '/inventory/gold/in', { source: 'dealer', dealer_id: diwan.id, material_id: m24, weight: '6' })).status, 200);
  assert.equal(await vault(m24), v0 + 6);
  assert.equal(Number((await dealers()).dealers.find((d) => d.id === diwan.id).balance), d0 + 4);
  // إلغاء السداد بعد سحب أكثر من المتبقي يُرفض
  assert.equal((await admin('POST', '/inventory/gold/in', { source: 'dealer', dealer_id: diwan.id, material_id: m24, weight: '4' })).status, 200);
  const ent = (await pool.query('select id from customer_entries where submission_id=$1', [s.id])).rows[0].id;
  assert.equal((await admin('POST', `/finance/entries/${ent}/reverse`, { reason: 'خطأ' })).status, 409, 'الذهب سُحب من الجمل');

  // من عميل: يدخل الخزنة ويُقيد سداد ذهب في كشفه
  const src = (await admin('GET', '/inventory/gold/sources')).data;
  assert.ok(src.customers.some((c) => c.id === cid) && src.dealers.length >= 2);
  const v21 = await vault(m21);
  assert.equal((await admin('POST', '/inventory/gold/in', { source: 'customer', customer_id: cid, material_id: m21, weight: '8' })).status, 200);
  assert.equal(await vault(m21), v21 + 8);
  assert.equal((await cu('GET', '/store/statement')).data.balance.pure, -10 - 7, '8 جم عيار 21 = 7 صافي');
  // شراء: البيان إلزامي
  assert.equal((await admin('POST', '/inventory/gold/in', { source: 'purchase', material_id: m24, weight: '1' })).status, 400);
  assert.equal((await admin('POST', '/inventory/gold/in', { source: 'purchase', material_id: m24, weight: '1', note: 'شراء سبيكة' })).status, 200);
});

test('الموردون: صرف ذهب صافي مقدماً للمورد، واستلام خامات منه يُخصم من رصيده', async () => {
  const sups = async () => (await admin('GET', '/inventory/suppliers')).data;
  const s0 = await sups();
  const lin = s0.suppliers.find((s) => s.name === 'مصنع لين');
  assert.ok(lin && s0.suppliers.some((s) => s.name === 'كنوز الشرق'), 'المورّدان الافتراضيان موجودان');
  const m24 = (await pool.query("select id from materials where metal='gold' and karat=24 and active order by id limit 1")).rows[0].id;
  const m18 = (await pool.query("select id from materials where metal='gold' and karat=18 and active order by id limit 1")).rows[0].id;
  await ledger.post(pool, { kind: 'stock_in', material_id: m24, weight: '100', from: ['external', null], to: ['vault', null], reason: 'اختبار', user_id: 1 });
  const vault = async () => Number((await pool.query("select coalesce(sum(balance),0) b from gold_balances where loc_type='vault' and material_id=$1", [m24])).rows[0].b);
  const v0 = await vault();
  assert.equal((await admin('POST', '/inventory/gold/out', { to: 'supplier', supplier_id: lin.id, material_id: m24, weight: '50' })).status, 200);
  assert.equal(await vault(), v0 - 50, 'خرج من الخزنة');
  const bal = async () => Number((await sups()).suppliers.find((s) => s.id === lin.id).balance);
  assert.equal(await bal(), Number(lin.balance) + 50);
  assert.equal((await admin('POST', '/inventory/gold/out', { material_id: m24, weight: '1' })).status, 400, 'الصرف لخارج المصنع يتطلب بياناً');
  // خامة سلاسل عيار 18 تُستلم من المورد: 40 جم × 18/24 = 30 صافي
  const f = (await admin('POST', '/findings', { name: 'سلسال لين 45', category: 'سلسلة', material_id: m18 })).data;
  assert.equal((await admin('POST', `/findings/${f.id}/in`, { source: 'supplier', supplier_id: lin.id, weight: '40', pieces: '20' })).status, 200);
  assert.equal(await bal(), Number(lin.balance) + 20, '50 − 30');
  assert.equal((await admin('POST', `/findings/${f.id}/in`, { source: 'supplier', weight: '1' })).status, 400, 'المورد مطلوب');
  // ذهب من المورد للخزنة: 8 جم عيار 18 = 6 صافي يُخصم من رصيده
  const v1 = Number((await pool.query("select coalesce(sum(balance),0) b from gold_balances where loc_type='vault' and material_id=$1", [m18])).rows[0].b);
  assert.equal((await admin('POST', '/inventory/gold/in', { source: 'supplier', supplier_id: lin.id, material_id: m18, weight: '8' })).status, 200);
  assert.equal(await bal(), Number(lin.balance) + 14, '20 − 6');
  assert.equal(Number((await pool.query("select coalesce(sum(balance),0) b from gold_balances where loc_type='vault' and material_id=$1", [m18])).rows[0].b), v1 + 8, 'دخل الخزنة');
  assert.equal((await admin('POST', '/inventory/gold/in', { source: 'supplier', material_id: m18, weight: '1' })).status, 400, 'المورد مطلوب');
  assert.ok((await admin('GET', '/inventory/gold/sources')).data.suppliers.some((s) => s.id === lin.id), 'الموردون ضمن مصادر الإضافة');
  // إضافة مورد جديد
  const n = await admin('POST', '/inventory/suppliers', { name: 'مورد ثالث', supplies: 'أقفال' });
  assert.equal(n.status, 200);
  assert.equal((await admin('POST', '/inventory/suppliers', { name: 'مورد ثالث' })).status, 409);
  assert.equal((await admin('POST', `/inventory/suppliers/${n.data.id}/opening`, { weight: '5', note: 'قبل النظام' })).status, 200);
  assert.equal(Number((await sups()).suppliers.find((s) => s.id === n.data.id).balance), 5);
});

test('ذهب المؤسسة: الجاهز للتسليم، مخزون الفروع (للمدير فقط)، والمجموع من كل المواقع', async () => {
  const og0 = (await admin('GET', '/admin/org-gold')).data;
  assert.ok(og0.ready && og0.branches.taiba && og0.branches.store);
  assert.equal((await admin('PUT', '/admin/branch-stock/taiba', { weight: '240', karat: '21' })).status, 200);
  assert.equal((await admin('PUT', '/admin/branch-stock/store', { weight: '100', karat: '24' })).status, 200);
  assert.equal((await admin('PUT', '/admin/branch-stock/other', { weight: '1' })).status, 400);
  const og = (await admin('GET', '/admin/org-gold')).data;
  assert.equal(og.branches.taiba.pure, 210, '240 × 21/24');
  assert.equal(og.parts.store, 100);
  const st = (await admin('GET', '/admin/stats')).data;
  assert.ok(Math.abs(Number(st.gold_in_factory) - og.parts.factory) < 0.001, 'لوحة الإحصائيات بالصافي عيار 24 مثل ذهب المؤسسة');
  const gross = Number((await pool.query("select coalesce(sum(balance),0) b from gold_balances where loc_type in ('vault','order','worker','scrap','finished','loss_suspense','findings')")).rows[0].b);
  if (gross) assert.ok(Number(st.gold_in_factory) < gross, 'الصافي أقل من الوزن الفعلي لوجود عيار 18/21');
  const sum = Object.values(og.parts).reduce((a, x) => a + x, 0);
  assert.ok(Math.abs(og.total - sum) < 0.001, 'الإجمالي = مجموع البنود');
  assert.ok(Math.abs(og.total - og0.total - (210 - og0.parts.taiba) - (100 - og0.parts.store)) < 0.001);
  // موظف غير مدير لا يعدل مخزون الفروع
  await pool.query("insert into users(username, password_hash, full_name, role_code, must_change_password) values ('supdash',$1,'مشرف','supervisor',false) on conflict do nothing", [hashPassword('Sup#2026dash')]);
  const sup = client();
  await sup('POST', '/auth/login', { username: 'supdash', password: 'Sup#2026dash' });
  assert.equal((await sup('PUT', '/admin/branch-stock/taiba', { weight: '1', karat: '24' })).status, 403);
});

test('تقارير المتجر: المؤشرات والمنتجات الأكثر طلباً والعملاء والأصناف', async () => {
  const cid = (await pool.query("insert into customers(shop_name, owner_name, phone, status, city) values ('محل التقارير','م','0500003333','approved','الرياض') returning id")).rows[0].id;
  const m21 = (await pool.query("select id from materials where metal='gold' and karat=21 and active order by id limit 1")).rows[0].id;
  const p = (await pool.query("insert into products(sku, name, product_type, karats, colors) values ('RPT-1','خاتم التقارير','خاتم','{21}','{yellow}') returning id")).rows[0].id;
  for (const [q, st] of [[5, 'approved'], [3, 'delivered'], [2, 'cancelled']]) {
    await pool.query(`insert into orders(order_no, customer_id, source, product_id, product_type, title, material_id, quantity, status, final_weight, delivered_at, labor_estimate)
      values (next_doc_no('RPT'),$1,'store_catalog',$2,'خاتم','خاتم التقارير',$3,$4,$5,$6,$7,100)`, [cid, p, m21, q, st, st === 'delivered' ? 24 : null, st === 'delivered' ? new Date() : null]);
  }
  const r = await admin('GET', '/reports/store');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const d = r.data;
  const prod = d.products.find((x) => x.id === p);
  assert.equal(prod.pieces, 8, 'الملغى لا يُحسب');
  assert.equal(Number(prod.delivered_pure), 21, '24 جم عيار 21 = 21 صافي');
  const cust = d.customers.find((x) => x.id === cid);
  assert.equal(cust.pieces, 8); assert.equal(cust.delivered_pieces, 3);
  assert.ok(d.byType.some((x) => x.key === 'خاتم' && x.pieces >= 8));
  assert.ok(d.byCity.some((x) => x.key === 'الرياض'));
  assert.ok(d.kpi.pieces >= 8 && d.kpi.cancelled_items >= 1);
  assert.ok(d.trend.length >= 1);
  assert.equal((await admin('GET', '/reports/store?from=2026-12-01&to=2026-01-01')).status, 400);
  assert.equal((await client()('GET', '/reports/store')).status, 401);
});

test('رفع الأرصدة الافتتاحية للعملاء من Excel: ذهب عيار 24 ومبالغ، مطابقة بالجوال والاسم والفرع، واستبدال الموجود', async () => {
  const ExcelJS = (await import('exceljs')).default;
  const c1 = (await pool.query("insert into customers(shop_name, owner_name, phone, status) values ('محل الافتتاحي الأول','م','0501112233','approved') returning id")).rows[0].id;
  const c2 = (await pool.query("insert into customers(shop_name, owner_name, phone, status) values ('مؤسسة الوردة للذهب','م','0502223344','approved') returning id")).rows[0].id;
  const c3 = (await pool.query("insert into customers(shop_name, owner_name, phone, status, branches_only) values ('شركة الفروع الافتتاحية','م','0503334455','approved',true) returning id")).rows[0].id;
  const br = (await pool.query("insert into customer_branches(customer_id, name, phone) values ($1,'فرع العليا','0509998877') returning id", [c3])).rows[0].id;
  // رصيد افتتاحي سابق لـ c2
  await admin('POST', `/finance/customers/${c2}/entries`, null, form({ kind: 'opening', gold_debit: '1', karat: '24' }, false));
  const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('S');
  ws.addRow(['اسم العميل', 'الجوال', 'الفرع', 'الذهب عيار 24', 'المبلغ', 'التاريخ', 'البيان']);
  ws.addRow(['اسم مختلف', '٠٥٠١١١٢٢٣٣', '', '١٢٥٫٥', '3,200', '2026-11-01', 'من النظام السابق']); // بالجوال
  ws.addRow(['مؤسسه الورده للذهب', '', '', '(20)', '0', '', 'له ذهب']); // بالاسم (ة/ه) ورصيد سابق
  ws.addRow(['شركة الفروع الافتتاحية', '', 'فرع العليا', 10, -500, '', '']);
  ws.addRow(['شركة الفروع الافتتاحية', '', '', 5, 0, '', '']); // فروع فقط بدون فرع ← خطأ
  ws.addRow(['محل غير موجود', '', '', 3, 0, '', '']);
  ws.addRow(['ملاحظة: الموجب على العميل']);
  const tpl = await admin('GET', '/finance/opening-import/template.xlsx');
  assert.equal(tpl.status, 200, 'نموذج الملف');
  const fd = new FormData(); fd.append('file', new Blob([await wb.xlsx.writeBuffer()]), 'opening.xlsx');
  const p = await admin('POST', '/finance/opening-import/parse', null, fd);
  assert.equal(p.status, 200, JSON.stringify(p.data));
  const plan = p.data.plan;
  assert.equal(plan.length, 5, 'سطر الملاحظة يُتجاهل');
  assert.deepEqual(plan.map((x) => [x.customer_id, x.status]), [[c1, 'new'], [c2, 'exists'], [c3, 'new'], [c3, 'error'], [null, 'error']]);
  assert.deepEqual([plan[0].gold, plan[0].money, plan[0].date], [125.5, 3200, '2026-11-01']);
  assert.deepEqual([plan[1].gold, plan[2].branch_id, plan[2].money], [-20, br, -500]);
  // الأخطاء تمنع الاعتماد إلا بالتجاهل
  assert.equal((await admin('POST', '/finance/opening-import/commit', { rows: p.data.rows })).status, 400);
  const r = await admin('POST', '/finance/opening-import/commit', { rows: p.data.rows, skip_errors: true });
  assert.deepEqual(r.data, { added: 2, replaced: 0, skipped: 1, errors: 2 });
  const bal = async (id, branch = '') => (await admin('GET', `/finance/customers/${id}/statement${branch ? `?branch=${branch}` : ''}`)).data.balance;
  const b1 = await bal(c1);
  assert.deepEqual([b1.pure, b1.money], [125.5, 3200]);
  assert.equal((await bal(c2)).pure, 1, 'الموجود لم يُستبدل');
  const b3 = await bal(c3, br);
  assert.deepEqual([b3.pure, b3.money], [10, -500], 'على الفرع');
  // الاستبدال
  const r2 = await admin('POST', '/finance/opening-import/commit', { rows: p.data.rows, skip_errors: true, replace: true });
  assert.deepEqual([r2.data.added, r2.data.replaced], [3, 3]);
  assert.equal((await bal(c2)).pure, -20, 'استُبدل بقيمة الملف (له ذهب)');
  assert.equal((await bal(c1)).pure, 125.5, 'لا تكرار');
  // الرصيد الافتتاحي لا يحرّك ذهب الخزنة
  assert.equal((await pool.query("select count(*)::int n from gold_ledger where reason like '%افتتاحي%'")).rows[0].n, 0);
});

test('لوحة الإحصائيات في الأدوار والصلاحيات: مجموعة مستقلة وأقسام حسب الصلاحية', async () => {
  const roles = (await admin('GET', '/admin/roles')).data;
  const dash = roles.perms.filter((p) => p.grp === 'لوحة الإحصائيات').map((p) => p.code).sort();
  assert.deepEqual(dash, ['dashboard.finance', 'dashboard.gold', 'dashboard.org', 'dashboard.view']);
  const acc = roles.roles.find((r) => r.code === 'accountant');
  assert.ok(['dashboard.gold', 'dashboard.org', 'dashboard.finance'].every((c) => acc.perms.includes(c)), 'من يملك اللوحة سابقاً يحتفظ بكل أقسامها');
  // دور يرى قسم الطلبات فقط
  assert.equal((await admin('PUT', '/admin/roles/dash_orders', { name: 'لوحة الطلبات فقط', perms: ['dashboard.view'] })).status, 200);
  await pool.query("insert into users(username, password_hash, full_name, role_code, must_change_password) values ('dashonly',$1,'لوحة فقط','dash_orders',false)", [hashPassword('Dash#2026only')]);
  const u = client();
  await u('POST', '/auth/login', { username: 'dashonly', password: 'Dash#2026only' });
  const st = (await u('GET', '/admin/stats')).data;
  assert.ok(st.new_orders !== undefined && st.byStage, 'قسم الطلبات');
  assert.equal(st.gold_in_factory, undefined, 'بدون الذهب');
  assert.equal(st.invoiced_total, undefined, 'بدون المالية');
  assert.equal(st.abnormal_loss, undefined);
  assert.equal((await u('GET', '/admin/org-gold')).status, 403);
  // إضافة قسم المالية
  await admin('PUT', '/admin/roles/dash_orders', { perms: ['dashboard.view', 'dashboard.finance'] });
  const u2 = client(); await u2('POST', '/auth/login', { username: 'dashonly', password: 'Dash#2026only' });
  const st2 = (await u2('GET', '/admin/stats')).data;
  assert.ok(st2.invoiced_total !== undefined && st2.gold_in_factory === undefined);
  // المدير يرى الكل
  const sa = (await admin('GET', '/admin/stats')).data;
  assert.ok(sa.gold_in_factory !== undefined && sa.invoiced_total !== undefined);
});
