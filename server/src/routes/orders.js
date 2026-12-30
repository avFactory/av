// إدارة الطلبات وأوامر الإنتاج (الإدارة / مدير الإنتاج / المشرف)
import { Router } from 'express';
import { orderThumb } from '../lib/orderThumb.js';
import { releaseDiamonds, parseDiamonds, optW } from '../lib/stoneReserve.js';
import { autoShortName } from '../lib/shortName.js';
import QRCode from 'qrcode';
import { pool, tx, many, one } from '../db.js';
import { requirePerm, has } from '../lib/auth.js';
import { bad, conflict, notFound, int, str, weight as W, money, oneOf, forbidden, HttpError } from '../lib/http.js';
import { audit } from '../lib/audit.js';
import { notifyCustomer, notifyPerm } from '../lib/notify.js';
import { upload, registerFiles } from '../lib/uploads.js';
import * as ledger from '../lib/ledger.js';
import * as prod from '../lib/production.js';
import { resolveLabor, laborAmount, extraLabor, extraLaborVals } from '../lib/labor.js';
import { nextItemNo, orderCopyColumns, groupInfo, newGroupNo } from '../lib/orderGroups.js';
import { applyDueDate, capacity } from '../lib/leadTime.js';
import { bullionVals } from './catalog.js';
import { addInternalImages, is3D } from '../lib/internalImages.js';
import { advanceGroup, set3d, split3d, setPriority } from '../lib/orderGroup3d.js';
import { moveToShortage, resumeShortage } from '../lib/shortage.js';

const r = Router();

/** مادة المخزون حسب العيار فقط (المخزون بدون ألوان: ذهب عيار 18 / 21 / 24) */
export async function materialFor(db, karat) {
  const m = (await db.query("select id from materials where metal='gold' and karat=$1 and active order by id limit 1", [int(karat, 'العيار')])).rows[0];
  if (!m) throw bad('العيار غير معرّف في المواد');
  return m.id;
}
const COLORS_OK = ['yellow', 'white', 'rose'];
/** لون القطعة المطلوبة (خاصية للطلب وليست مادة مخزون) */
export const orderColor = (c) => (COLORS_OK.includes(c) ? c : null);

/** إنشاء طلب تصنيع (داخلي أو نيابة عن عميل) */
/** إنشاء طلب تصنيع من شاشة الموظفين (بند واحد، أو بند ضمن طلب متعدد المنتجات برقم مشترك) */
async function createStaffOrder(db, req, b, opts = {}) {
  const materialId = b.material_id ? int(b.material_id) : await materialFor(db, b.karat);
  const customerId = b.customer_id ? int(b.customer_id) : null;
  // فرع العميل (إن وُجد): يجب أن يكون من فروع نفس العميل
  const branchId = customerId && b.branch_id ? int(b.branch_id, 'الفرع') : null;
  if (branchId && !(await db.query('select 1 from customer_branches where id=$1 and customer_id=$2 and active', [branchId, customerId])).rowCount) throw bad('الفرع لا يتبع هذا العميل');
  const productId = b.product_id ? int(b.product_id) : null;
  const product = productId ? (await db.query('select * from products where id=$1', [productId])).rows[0] : null;
  const productType = str(b.product_type, 'نوع القطعة') || product?.product_type || null;
  const labor = b.labor_method
    ? { method: oneOf(b.labor_method, ['per_gram', 'per_piece', 'fixed', 'manual'], 'طريقة الأجرة'), rate: money(b.labor_rate ?? 0, 'الأجرة', { allowZero: true }) }
    : await resolveLabor(db, { customer_id: customerId, product_id: productId, product_type: productType });
  const qty = int(b.quantity ?? 1, 'الكمية', { min: 1 });
  const approx = b.approx_weight ? W(b.approx_weight, 'الوزن التقريبي') : product?.approx_weight || null;
  let o = (await db.query(
    `insert into orders(order_no, cart_ref, customer_id, source, product_id, product_type, title, material_id, approx_weight, size, quantity, due_date, notes,
     status, route_id, design_approval_required, labor_method, labor_rate, labor_estimate, created_by, color, diamonds, pearl_weight, stone_weight, zircon_weight, bullion_type, bullion_weight)
     values (coalesce($24, next_doc_no('ORD')),$25,$1,'internal',$2,$3,$4,$5,$6,$7,$8,$9,$10,'approved',$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23) returning *`,
    [customerId, productId, productType, str(b.title, 'وصف الطلب') || product?.name || productType || 'طلب تصنيع', materialId, approx,
     str(b.size, 'المقاس'), qty, b.due_date || null, str(b.notes, 'ملاحظات'),
     b.route_id ? int(b.route_id) : await prod.pickRoute(db, productType, product?.route_id), !!b.design_approval_required,
     labor?.method || null, labor?.rate || null, labor && labor.method !== 'manual' ? laborAmount(labor.method, labor.rate, approx, qty) : (b.labor_rate || null), req.user.id, orderColor(b.color) || 'yellow',
     JSON.stringify(b.diamonds !== undefined ? parseDiamonds(b.diamonds) : product?.diamonds || []), b.pearl_weight !== undefined ? optW(b.pearl_weight, 'وزن اللؤلؤ') : product?.pearl_weight ?? null,
     b.stone_weight !== undefined ? optW(b.stone_weight, 'وزن الحجر') : product?.stone_weight ?? null, b.zircon_weight !== undefined ? optW(b.zircon_weight, 'وزن الزركون') : product?.zircon_weight ?? null,
     ...(b.bullion_type !== undefined ? bullionVals(b) : [product?.bullion_type ?? null, product?.bullion_weight ?? null]), opts.orderNo || null, opts.cartRef || null]
  )).rows[0];
  if (branchId) { await db.query('update orders set branch_id=$2 where id=$1', [o.id, branchId]); o.branch_id = branchId; }
  // أجور الجنيه واللؤلؤ من المنتج (أو من النموذج) تُضاف لتقدير أجور الطلب
  {
    const src = { bullion_type: o.bullion_type, bullion_labor: b.bullion_labor ?? product?.bullion_labor, pearl_count: b.pearl_count ?? product?.pearl_count, pearl_labor: b.pearl_labor ?? product?.pearl_labor };
    const [bl, pc, pl] = extraLaborVals(src, o.bullion_type);
    const extra = extraLabor({ bullion_type: o.bullion_type, bullion_labor: bl, pearl_count: pc, pearl_labor: pl });
    if (bl !== null || pc !== null || pl !== null) {
      o = (await db.query(`update orders set bullion_labor=$2, pearl_count=$3, pearl_labor=$4,
          labor_estimate=case when $5::numeric > 0 and labor_method <> 'manual' then coalesce(labor_estimate, 0) + $5::numeric * quantity else labor_estimate end where id=$1 returning *`, [o.id, bl, pc, pl, extra])).rows[0];
    }
  }
  await prod.logStage(db, o.id, null, 'created', req.user.id, opts.cartRef ? `إنشاء الطلب (${opts.cartRef})` : 'إنشاء الطلب', true);
  // موعد التسليم التلقائي حسب الفئة وتصنيف العميل (إن لم يُحدد يدوياً)
  await applyDueDate(db, o.id);
  if (b.start !== false) await prod.startProduction(db, o, req.user.id);
  await audit(db, req, 'order.create', 'order', o.id, { order_no: o.order_no });
  return o;
}

r.post('/', requirePerm('orders.manage', 'orders.create'), async (req, res) => {
  res.json(await tx((db) => createStaffOrder(db, req, req.body)));
});

/** طلب متعدد المنتجات من شاشتنا: بيانات مشتركة (العميل والموعد…) + بنود، برقم طلب واحد مثل سلة المتجر */
r.post('/multi', requirePerm('orders.manage', 'orders.create'), async (req, res) => {
  const { items, ...common } = req.body || {};
  if (!Array.isArray(items) || !items.length) throw bad('أضف منتجاً واحداً على الأقل');
  if (items.length > 200) throw bad('عدد المنتجات كبير (الحد 200 منتج في الطلب الواحد)');
  res.json(await tx(async (db) => {
    if (items.length === 1) { const o = await createStaffOrder(db, req, { ...common, ...items[0] }); return { cart_ref: null, orders: [{ id: o.id, order_no: o.order_no }] }; }
    const ref = await newGroupNo(db);
    const created = [];
    for (const [i, it] of items.entries()) {
      try {
        created.push(await createStaffOrder(db, req, { ...common, ...it }, { cartRef: ref, orderNo: `${ref}-${i + 1}` }));
      } catch (e) { e.message = `المنتج ${i + 1}: ${e.message}`; throw e; }
    }
    await audit(db, req, 'order.create_multi', 'cart', ref, { orders: created.map((o) => o.order_no) });
    return { cart_ref: ref, orders: created.map((o) => ({ id: o.id, order_no: o.order_no })) };
  }));
});

/**
 * جدول الطلبات حسب موعد التسليم بين تاريخين (يومي/أسبوعي/شهري/سنوي)، مع الطلبات المتأخرة.
 * لا يشمل الملغاة والمرفوضة.
 */
r.get('/schedule', requirePerm('schedule.view'), async (req, res) => {
  const iso = (v, d) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : d);
  const from = iso(req.query.from, null);
  const to = iso(req.query.to, null);
  if (!from || !to) throw bad('حدد الفترة');
  if ((new Date(to) - new Date(from)) / 864e5 > 400) throw bad('الفترة طويلة جداً');
  const cols = `o.id, o.order_no, o.cart_ref, o.title, o.quantity, o.status, to_char(o.due_date, 'YYYY-MM-DD') as due, coalesce(o.final_weight, o.approx_weight)::float as grams, o.approx_weight::text, o.final_weight::text,
      c.shop_name, br.name as branch_name, case when o.stage_state='shortage' then '⚠ النواقص' else s.name end as stage_name, w.full_name as worker_name, o.delivered_at, o.ready_at,
      (o.due_date < (now() at time zone 'Asia/Riyadh')::date and o.status not in ('delivered','cancelled','rejected')) as late, ${orderThumb()} as thumb`;
  const joins = `from orders o left join customers c on c.id=o.customer_id left join customer_branches br on br.id=o.branch_id
      left join stages s on s.id=o.current_stage_id left join users w on w.id=o.assigned_worker_id`;
  const rows = await many(`select ${cols} ${joins}
    where o.due_date between $1::date and $2::date and o.status not in ('cancelled','rejected') order by o.due_date, o.id`, [from, to]);
  const overdue = await many(`select ${cols} ${joins}
    where o.due_date < (now() at time zone 'Asia/Riyadh')::date and o.status not in ('delivered','cancelled','rejected') order by o.due_date, o.id limit 300`);
  // الطلبات المفتوحة بدون موعد تسليم (لا تظهر في التقويم)، وأقرب موعد قادم بعد الفترة
  const noDue = await many(`select ${cols} ${joins}
    where o.due_date is null and o.status not in ('delivered','cancelled','rejected') order by o.id desc limit 300`);
  const next = await one(`select to_char(min(due_date), 'YYYY-MM-DD') as day from orders
    where due_date > $1::date and status not in ('delivered','cancelled','rejected')`, [to]);
  const nextCount = next?.day ? (await one("select count(*)::int n from orders where due_date=$1::date and status not in ('delivered','cancelled','rejected')", [next.day])).n : 0;
  res.json({ from, to, rows, overdue, no_due: noDue, next_due: next?.day ? { day: next.day, count: nextCount } : null, capacity: await capacity(pool), today: new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10) });
});

r.get('/', requirePerm('orders.view'), async (req, res) => {
  const f = req.query;
  const params = [];
  const where = [];
  const add = (sql, v) => { params.push(v); where.push(sql.replaceAll('?', `$${params.length}`)); };
  if (f.status) add('o.status = ?', String(f.status));
  if (f.stage_id) add('o.current_stage_id = ?', int(f.stage_id));
  if (f.customer_id) add('o.customer_id = ?', int(f.customer_id));
  if (f.q) add('(o.order_no ilike ? or o.cart_ref ilike ? or o.title ilike ? or c.shop_name ilike ?)', `%${f.q}%`);
  // صفحات: الأحدث أولاً، و«تحميل المزيد» يطلب ما قبل آخر رقم ظاهر
  if (f.before_id) add('o.id < ?', int(f.before_id));
  const limit = Math.min(Math.max(Number(f.limit) || 500, 1), 2000);
  if (f.late) where.push("o.due_date < current_date and o.status not in ('delivered','cancelled','rejected')");
  res.json(await many(`
    select o.id, o.order_no, o.cart_ref, o.customer_id, o.title, o.status, o.quantity, o.due_date, o.created_at, o.source, o.design_status, o.stage_state,
           o.final_weight::text, o.approx_weight::text, o.labor_estimate::text,
           c.shop_name, br.name as branch_name, case when o.stage_state='shortage' then '⚠ النواقص' else s.name end as stage_name, m.name || coalesce(' ' || case o.color when 'yellow' then 'أصفر' when 'white' then 'أبيض' when 'rose' then 'روز' end, '') as material_name, w.full_name as worker_name,
           (o.due_date < current_date and o.status not in ('delivered','cancelled','rejected')) as late, ${orderThumb()} as thumb
    from orders o left join customers c on c.id=o.customer_id left join stages s on s.id=o.current_stage_id
    join materials m on m.id=o.material_id left join users w on w.id=o.assigned_worker_id left join customer_branches br on br.id=o.branch_id
    ${where.length ? 'where ' + where.join(' and ') : ''}
    order by o.id desc limit ${limit}`, params));
});

export async function orderDetail(db, id) {
  const o = (await db.query(`select o.*, o.approx_weight::text, o.final_weight::text, o.final_gold_weight::text, o.labor_rate::text, o.labor_estimate::text, ${orderThumb()} as thumb,
      c.shop_name, c.owner_name, c.phone as customer_phone,
      coalesce((select json_agg(json_build_object('shape', s2.name, 'size', l2.size_label, 'color', l2.color, 'clarity', l2.clarity, 'carats', (d->>'carats')::numeric, 'count', (d->>'count')::int))
        from jsonb_array_elements(o.diamonds) d join stone_lots l2 on l2.id=(d->>'lot_id')::int left join stone_shapes s2 on s2.id=l2.shape_id), '[]') as diamond_details, s.name as stage_name, s.kind as stage_kind, s.handles_gold, m.name || coalesce(' ' || case o.color when 'yellow' then 'أصفر' when 'white' then 'أبيض' when 'rose' then 'روز' end, '') as material_name, m.karat, o.color,
      w.full_name as worker_name, r.name as route_name, p.name as product_name, p.sku, br.name as branch_name, br.address as branch_address, br.phone as branch_phone
    from orders o left join customers c on c.id=o.customer_id left join stages s on s.id=o.current_stage_id join materials m on m.id=o.material_id
    left join users w on w.id=o.assigned_worker_id left join routes r on r.id=o.route_id left join products p on p.id=o.product_id left join customer_branches br on br.id=o.branch_id where o.id=$1`, [id])).rows[0];
  return o;
}

/**
 * ملصق واحد لكل طلب (الطلب الرئيسي ORD-… وليس لكل قطعة/بند):
 * رقم الطلب، ثم عدد القطع لكل نوع (خاتم 3 · عقد 2 …)، ثم خط وتحته العميل.
 * رمز QR = أرقام رقم الطلب الرئيسي، ومسحه يفتح بنود الطلب.
 */
// الملصق (باركود الطلب كاملاً): للموظفين، ولفريق 3D من شاشتهم
const labelsAccess = (req, _res, next) => (req.user && (has(req, 'orders.view') || is3D(req.user)) ? next() : next(req.user ? forbidden() : new HttpError(401, 'يجب تسجيل الدخول')));
r.get('/labels', labelsAccess, async (req, res) => {
  const ids = String(req.query.ids || '').split(',').filter(Boolean).slice(0, 200).map((x) => int(x));
  if (!ids.length) throw bad('لم يتم تحديد طلبات');
  const picked = await many('select id, coalesce(cart_ref, order_no) as grp from orders where id = any($1::int[])', [ids]);
  const grpOf = new Map(picked.map((r) => [r.id, r.grp]));
  const groups = [...new Set(ids.map((id) => grpOf.get(id)).filter(Boolean))];
  if (!groups.length) return res.json([]);
  const items = await many(`select o.id, coalesce(o.cart_ref, o.order_no) as grp, o.product_type, o.quantity, o.status, c.shop_name, c.short_name, br.name as branch_name
    from orders o left join customers c on c.id=o.customer_id left join customer_branches br on br.id=o.branch_id
    where coalesce(o.cart_ref, o.order_no) = any($1::text[]) order by o.id`, [groups]);
  const out = [];
  for (const g of groups) {
    const all = items.filter((x) => x.grp === g);
    const live = all.filter((x) => !['cancelled', 'rejected'].includes(x.status));
    const rows = live.length ? live : all;
    const counts = new Map();
    for (const x of rows) counts.set(x.product_type || 'قطعة', (counts.get(x.product_type || 'قطعة') || 0) + Number(x.quantity || 0));
    const types = [...counts].map(([type, qty]) => ({ type, qty }));
    const first = rows[0] || {};
    // محتوى QR أرقام فقط (سنة + تسلسل الطلب): يقرؤه أي ماسح باركود مهما كانت لغة لوحة المفاتيح
    const code = g.replace(/\D/g, '');
    const m = QRCode.create(code, { errorCorrectionLevel: 'M' }).modules;
    const shop = first.shop_name ? (first.short_name || autoShortName(first.shop_name)) : null;
    out.push({
      id: first.id, order_no: g, items_count: rows.length, types,
      total_qty: types.reduce((a, t) => a + t.qty, 0),
      qr_code: code,
      qr_svg: await QRCode.toString(code, { type: 'svg', margin: 2, errorCorrectionLevel: 'M' }),
      // مصفوفة نقاط QR لرسمها بدقة على طابعات Zebra (ZPL)
      qr_matrix: { size: m.size, bits: Array.from(m.data, (b) => (b ? '1' : '0')).join('') },
      customer_label: shop ? `${shop}${first.branch_name ? ` - ${first.branch_name}` : ''}` : null,
    });
  }
  res.json(out);
});

/** استعراض الطلب كاملاً (كل منتجاته بصورها) للعرض والطباعة */
r.get('/:id/preview', requirePerm('orders.view'), async (req, res) => {
  const o = await one('select id, cart_ref, order_no from orders where id=$1', [int(req.params.id)]);
  if (!o) throw notFound('الطلب غير موجود');
  const items = await many(`select o.id, o.order_no, o.title, o.product_type, o.quantity, o.size, o.color, o.notes, o.status, o.priority,
      o.approx_weight::text, o.final_weight::text, o.due_date, o.created_at, m.karat, c.shop_name, br.name as branch_name, s.name as stage_name, ${orderThumb()} as thumb
    from orders o join materials m on m.id=o.material_id left join customers c on c.id=o.customer_id left join customer_branches br on br.id=o.branch_id
    left join stages s on s.id=o.current_stage_id
    where ($1::text is not null and o.cart_ref=$1 and o.status not in ('cancelled','rejected')) or ($1::text is null and o.id=$2) order by o.order_no`, [o.cart_ref, o.id]);
  const f = items[0] || {};
  res.json({ ref: o.cart_ref || o.order_no, shop_name: f.shop_name, branch_name: f.branch_name, due_date: items.map((x) => x.due_date).filter(Boolean).sort()[0] || null,
    created_at: items.map((x) => x.created_at).sort()[0], pieces: items.reduce((a, x) => a + Number(x.quantity || 0), 0), items });
});

r.get('/:id', requirePerm('orders.view'), async (req, res) => {
  const id = int(req.params.id);
  const o = await orderDetail(pool, id);
  if (!o) throw notFound('الطلب غير موجود');
  const stages = o.route_id ? await prod.routeStages(pool, o.route_id) : [];
  const log = await many(`select l.*, s.name as stage_name, u.full_name as user_name, w.full_name as worker_name from order_stage_log l
                          left join stages s on s.id=l.stage_id left join users u on u.id=l.user_id left join users w on w.id=l.worker_id
                          where l.order_id=$1 order by l.id desc`, [id]);
  const files = await many('select f.*, u.full_name as uploaded_by_name from order_files f left join users u on u.id=f.uploaded_by where order_id=$1 order by id', [id]);
  const grp = await groupInfo(pool, id);
  const goldIds = grp?.isGroup ? grp.ids : [id];
  const custodies = await many(`select c.id, c.worker_id, c.stage_id, c.custody_no, c.status, c.work_state, (c.weight_issued - c.weight_used)::numeric(16,4)::text as weight_issued, c.issued_at, c.closed_at, c.loss_rate_snapshot::text,
      u.full_name as worker_name, s.name as stage_name, st.settlement_no, st.returned_weight::text, st.scrap_weight::text, st.actual_loss::text,
      st.normal_loss::text, st.abnormal_loss::text, st.status as settlement_status, st.id as settlement_id
    from custodies c join users u on u.id=c.worker_id join stages s on s.id=c.stage_id
    left join settlements st on st.custody_id=c.id and st.status <> 'reversed' where c.order_id = any($1::int[]) order by c.id`, [goldIds]);
  const gold = await many(`select b.loc_type, b.material_id, m.name, b.balance::text from gold_balances b join materials m on m.id=b.material_id
    where b.balance <> 0 and ((b.loc_type in ('order','delivered') and b.loc_ref = any($1::int[])))`, [goldIds]);
  const goldFlow = await one(`select
      coalesce(sum(weight) filter (where kind in ('allocate','customer_gold_in','from_finished_stock')),0)::text as allocated,
      coalesce(sum(weight) filter (where kind='normal_loss'),0)::text as normal_loss,
      coalesce(sum(weight) filter (where kind in ('abnormal_loss','abnormal_loss_approved')),0)::text as abnormal_loss,
      coalesce(sum(weight) filter (where kind='abnormal_pending'),0)::text as abnormal_pending,
      coalesce(sum(weight) filter (where kind='scrap_return'),0)::text as scrap,
      coalesce(sum(weight) filter (where kind='loss_recovered'),0)::text as recovered,
      coalesce(sum(weight) filter (where kind='final_excess'),0)::text as final_excess,
      (select coalesce(sum(a.weight),0) from custody_additions a where a.order_id = any($1::int[]) and not a.reversed)::text as findings_added
    from gold_ledger g where order_id = any($1::int[]) and reverses_id is null and not exists (select 1 from gold_ledger r where r.reverses_id=g.id)`, [goldIds]);
  // العجز المعلق في حساب العامل (يُثبَّت بإقفال الشهر) يُحسب في عجز الطلب من التسويات
  const held = await one(`select coalesce(sum(st.normal_loss - st.held_offset),0) n,
      coalesce(sum(st.abnormal_loss - coalesce(st.recovered_weight,0)) filter (where st.status not in ('pending_review','investigating')),0) a,
      coalesce(sum(st.abnormal_loss) filter (where st.status in ('pending_review','investigating')),0) p
    from settlements st join custodies c on c.id=st.custody_id where c.order_id = any($1::int[]) and st.loss_held and st.status <> 'reversed'`, [goldIds]);
  const add4 = (x, y) => (Number(x) + Number(y)).toFixed(4);
  goldFlow.normal_loss = add4(goldFlow.normal_loss, held.n);
  goldFlow.abnormal_loss = add4(goldFlow.abnormal_loss, held.a);
  goldFlow.abnormal_pending = add4(goldFlow.abnormal_pending, held.p);
  // الذهب المستلم من العميل على الطلب (يمكن إلغاء الخاطئ منه)
  const customerGold = await many(`select g.id, g.movement_no, g.weight::text, g.reason, g.created_at, u.full_name as user_name
    from gold_ledger g left join users u on u.id=g.created_by where g.order_id = any($1::int[]) and g.kind='customer_gold_in'
      and not exists (select 1 from gold_ledger r where r.reverses_id=g.id) order by g.id`, [goldIds]);
  const designs = await many('select d.*, u.full_name as sent_by_name from design_reviews d left join users u on u.id=d.sent_by where order_id=$1 order by id desc', [id]);
  const stones = await many(`select m.id, m.kind, m.carats::text, m.count, m.created_at, l.lot_no, l.stone_type, w.full_name as worker_name
    from stone_movements m join stone_lots l on l.id=m.lot_id left join users w on w.id=m.worker_id where m.order_id=$1 order by m.id`, [id]);
  const invoices = await many(`select distinct i.id, i.invoice_no, i.total::text, i.status, i.invoice_type from invoice_lines l join invoices i on i.id=l.invoice_id where l.order_id=$1 or $1 = any(l.covers)`, [id]);
  const stonesG = await prod.embeddedStonesGrams(pool, id);
  const labor = await resolveLabor(pool, { customer_id: o.customer_id, product_id: o.product_id, product_type: o.product_type });
  // بنود نفس الطلب (من السلة أو بعد التقسيم)
  const siblings = o.cart_ref ? await many(`select o.id, o.order_no, o.title, o.product_type, o.quantity, o.size, o.color, o.notes, o.status, o.priority, o.approx_weight::text,
        o.pearl_weight::text, o.stone_weight::text, o.zircon_weight::text, o.bullion_type, o.bullion_weight::text, o.labor_estimate::text,
        o.needs_3d_design, o.needs_3d_print, o.d3_checked_at, o.current_stage_id, s.kind as stage_kind,
        r.name as route_name, case when o.stage_state='shortage' then '⚠ النواقص' else s.name end as stage_name, ${orderThumb()} as thumb,
        coalesce((select json_agg(json_build_object('shape', s2.name, 'size', l2.size_label, 'color', l2.color, 'clarity', l2.clarity, 'carats', (d->>'carats')::numeric, 'count', (d->>'count')::int))
          from jsonb_array_elements(o.diamonds) d join stone_lots l2 on l2.id=(d->>'lot_id')::int left join stone_shapes s2 on s2.id=l2.shape_id), '[]') as diamond_details
      from orders o left join routes r on r.id=o.route_id left join stages s on s.id=o.current_stage_id
      where o.cart_ref=$1 and (o.status not in ('cancelled','rejected') or o.id=$2) order by o.order_no`, [o.cart_ref, o.id]) : [];
  res.json({ order: o, stages, log, files, custodies, gold, goldFlow, customerGold, designs, stones, invoices, stonesGrams: stonesG, suggestedLabor: labor, siblings, group: grp?.isGroup ? { lead: grp.lead, ids: grp.ids } : null });
});

r.put('/:id', requirePerm('orders.manage'), async (req, res) => {
  const b = req.body;
  res.json(await tx(async (db) => {
    const o = await prod.lockOrder(db, int(req.params.id));
    if (['delivered', 'cancelled'].includes(o.status)) throw conflict('لا يمكن تعديل طلب مغلق');
    const custodyCount = (await db.query('select count(*)::int n from custodies where order_id=$1', [o.id])).rows[0].n;
    let materialId = o.material_id;
    if (b.karat || b.material_id) {
      const m = b.material_id ? int(b.material_id) : await materialFor(db, b.karat);
      if (m !== o.material_id && custodyCount) throw conflict('لا يمكن تغيير العيار/اللون بعد بدء حركات الذهب - التحويل بين المواد يتم عبر تحويل موثق في المخزون');
      materialId = m;
    }
    if (b.route_id && int(b.route_id) !== o.route_id && o.status === 'in_production') throw conflict('لا يمكن تغيير المسار أثناء التصنيع');
    if (b.color !== undefined && orderColor(b.color)) await db.query('update orders set color=$2 where id=$1', [o.id, orderColor(b.color)]);
    if (b.labor_method === 'manual' && !has(req, 'labor.approve_manual')) {
      // الأجرة اليدوية تحتاج اعتماد الإدارة
      await notifyPerm(db, 'labor.approve_manual', { kind: 'labor', title: `أجرة يدوية بانتظار الاعتماد - ${o.order_no}`, link: `/orders/${o.id}` });
    }
    const upd = {
      title: b.title !== undefined ? str(b.title, 'الوصف', { required: true }) : o.title,
      size: b.size !== undefined ? str(b.size, 'المقاس') : o.size,
      quantity: b.quantity !== undefined ? int(b.quantity, 'الكمية', { min: 1 }) : o.quantity,
      due_date: b.due_date !== undefined ? b.due_date || null : o.due_date,
      notes: b.notes !== undefined ? str(b.notes, 'ملاحظات') : o.notes,
      approx_weight: b.approx_weight !== undefined ? (b.approx_weight ? W(b.approx_weight, 'الوزن التقريبي') : null) : o.approx_weight,
      route_id: b.route_id ? int(b.route_id) : o.route_id,
      design_approval_required: b.design_approval_required !== undefined ? !!b.design_approval_required : o.design_approval_required,
      labor_method: b.labor_method !== undefined ? (b.labor_method ? oneOf(b.labor_method, ['per_gram', 'per_piece', 'fixed', 'manual'], 'طريقة الأجرة') : null) : o.labor_method,
      labor_rate: b.labor_rate !== undefined ? (b.labor_rate === '' || b.labor_rate == null ? null : money(b.labor_rate, 'الأجرة', { allowZero: true })) : o.labor_rate,
      customer_id: b.customer_id !== undefined ? (b.customer_id ? int(b.customer_id) : null) : o.customer_id,
    };
    const manualChanged = upd.labor_method === 'manual' && (o.labor_method !== 'manual' || String(upd.labor_rate) !== String(o.labor_rate));
    await db.query(
      `update orders set title=$2, size=$3, quantity=$4, due_date=$5, notes=$6, approx_weight=$7, route_id=$8, design_approval_required=$9,
         labor_method=$10, labor_rate=$11, material_id=$12, customer_id=$13, updated_at=now(),
         labor_manual_approved_by = case when $14 then $15 else labor_manual_approved_by end,
         design_status = case when $9 and design_status='not_required' and status='in_production' then 'pending_upload'
                              when not $9 then 'not_required' else design_status end
       where id=$1`,
      [o.id, upd.title, upd.size, upd.quantity, upd.due_date, upd.notes, upd.approx_weight, upd.route_id, upd.design_approval_required,
       upd.labor_method, upd.labor_rate, materialId, upd.customer_id, manualChanged, has(req, 'labor.approve_manual') ? req.user.id : null]
    );
    await audit(db, req, 'order.update', 'order', o.id, { before: { title: o.title, labor_method: o.labor_method, labor_rate: o.labor_rate, due_date: o.due_date }, after: upd });
    return { ok: true };
  }));
});

r.post('/:id/approve-manual-labor', requirePerm('labor.approve_manual'), async (req, res) => {
  res.json(await tx(async (db) => {
    const o = await prod.lockOrder(db, int(req.params.id));
    if (o.labor_method !== 'manual') throw bad('الطلب لا يستخدم أجرة يدوية');
    await db.query('update orders set labor_manual_approved_by=$2 where id=$1', [o.id, req.user.id]);
    await audit(db, req, 'labor.approve_manual', 'order', o.id, { rate: o.labor_rate });
    return { ok: true };
  }));
});

/** عرض أجور التصنيع للعميل (للتصميم حسب الطلب) */
r.post('/:id/quote', requirePerm('orders.quote'), async (req, res) => {
  res.json(await tx(async (db) => {
    const o = await prod.lockOrder(db, int(req.params.id));
    if (!['pending_review', 'quoted'].includes(o.status)) throw conflict('لا يمكن إرسال عرض لهذا الطلب');
    const method = oneOf(req.body.labor_method, ['per_gram', 'per_piece', 'fixed'], 'طريقة الأجرة');
    const rate = money(req.body.labor_rate, 'الأجرة', { allowZero: true });
    const approx = req.body.approx_weight ? W(req.body.approx_weight, 'الوزن التقريبي') : o.approx_weight;
    // أجور الجنيه واللؤلؤ للقطعة تُضاف للتقدير
    const estimate = Math.round((laborAmount(method, rate, approx, o.quantity) + extraLabor(o) * Number(o.quantity || 1)) * 100) / 100;
    await db.query(`update orders set status='quoted', labor_method=$2, labor_rate=$3, approx_weight=$4, labor_estimate=$5, quote_note=$6,
                    quote_sent_at=now(), due_date=coalesce($7, due_date), design_approval_required=$8, updated_at=now() where id=$1`,
      [o.id, method, rate, approx, estimate, str(req.body.note, 'ملاحظات العرض'), req.body.due_date || null, req.body.design_approval_required !== false]);
    await prod.logStage(db, o.id, null, 'quote', req.user.id, `عرض أجور: ${estimate} ر.س`, true);
    await notifyCustomer(db, o.customer_id, { kind: 'quote', title: `عرض أجور التصنيع للطلب ${o.order_no}`, body: `${estimate} ر.س (أجور تصنيع فقط)`, link: `/store/orders/${o.id}` });
    await audit(db, req, 'order.quote', 'order', o.id, { method, rate, estimate });
    return { ok: true, estimate };
  }));
});

r.post('/:id/reject', requirePerm('orders.manage'), async (req, res) => {
  res.json(await tx(async (db) => {
    const o = await prod.lockOrder(db, int(req.params.id));
    if (!['pending_review', 'quoted', 'approved'].includes(o.status)) throw conflict('لا يمكن رفض الطلب في حالته الحالية');
    const reason = str(req.body.reason, 'السبب', { required: true });
    await db.query("update orders set status='rejected', updated_at=now() where id=$1", [o.id]);
    await releaseDiamonds(db, o.id, req.user.id, `رفض الطلب ${o.order_no}`);
    await prod.logStage(db, o.id, null, 'status', req.user.id, `رفض الطلب: ${reason}`, true);
    await notifyCustomer(db, o.customer_id, { kind: 'order', title: `تعذر قبول الطلب ${o.order_no}`, body: reason, link: `/store/orders/${o.id}` });
    await audit(db, req, 'order.reject', 'order', o.id, { reason });
    return { ok: true };
  }));
});

/** بدء إنتاج كل بنود الطلب الجاهزة دفعة واحدة (التصاميم الخاصة تنتظر عرض الأجور) */
r.post('/group/start', requirePerm('orders.manage'), async (req, res) => {
  const ref = str(req.body.ref, 'رقم الطلب', { required: true, max: 60 });
  res.json(await tx(async (db) => {
    const items = (await db.query("select id from orders where cart_ref=$1 and status in ('pending_review','approved') order by id", [ref])).rows;
    if (!items.length) throw bad('لا توجد بنود بانتظار البدء في هذا الطلب');
    const started = [], skipped = [];
    for (const { id } of items) {
      const o = await prod.lockOrder(db, id);
      if (o.source === 'store_custom' && o.status === 'pending_review') { skipped.push({ order_no: o.order_no, reason: 'تصميم خاص بانتظار عرض الأجور' }); continue; }
      await prod.startProduction(db, o, req.user.id);
      started.push(o.order_no);
    }
    await audit(db, req, 'order.group_start', 'order_group', ref, { started, skipped });
    return { started, skipped };
  }));
});

/**
 * فصل جزء من كمية البند في بند مستقل (مثلاً جزء يحتاج صب وجزء لا) — قبل بدء الإنتاج فقط.
 * الوزن التقريبي والأجرة التقديرية تُقسم بالنسبة، والصور تبقى للبندين.
 */
r.post('/:id/split', requirePerm('orders.manage'), async (req, res) => {
  res.json(await tx(async (db) => {
    const o = await prod.lockOrder(db, int(req.params.id));
    if (!['pending_review', 'quoted'].includes(o.status)) throw conflict('التقسيم متاح قبل اعتماد البند وبدء إنتاجه فقط');
    const qty = int(req.body.quantity, 'الكمية المفصولة', { min: 1 });
    if (qty >= o.quantity) throw bad(`الكمية المفصولة يجب أن تكون أقل من كمية البند (${o.quantity})`);
    const routeId = req.body.route_id ? int(req.body.route_id, 'المسار') : o.route_id;
    if (routeId && !(await db.query('select 1 from routes where id=$1 and active', [routeId])).rowCount) throw bad('مسار غير صالح');
    const ref = o.cart_ref || o.order_no;
    if (!o.cart_ref) await db.query('update orders set cart_ref=$2 where id=$1', [o.id, ref]);
    const orderNo = await nextItemNo(db, ref, 2);
    const ratio = qty / o.quantity;
    const r4 = (x) => (x == null ? null : Math.round(Number(x) * ratio * 10000) / 10000);
    const r2 = (x) => (x == null ? null : Math.round(Number(x) * ratio * 100) / 100);
    const newW = r4(o.approx_weight);
    const newEst = o.labor_method === 'fixed' ? null : r2(o.labor_estimate);
    const cols = await orderCopyColumns(db);
    const n = (await db.query(
      `insert into orders(${cols.join(', ')}, order_no, quantity, approx_weight, labor_estimate, route_id)
       select ${cols.map((c) => (c === 'cart_ref' ? '$2' : c)).join(', ')}, $3, $4, $5, $6, $7 from orders where id=$1 returning id, order_no`,
      [o.id, ref, orderNo, qty, newW, newEst, routeId]
    )).rows[0];
    await db.query(`update orders set quantity=quantity-$2, approx_weight=case when approx_weight is null then null else approx_weight-$3 end,
        labor_estimate=case when labor_estimate is null or $4::numeric is null then labor_estimate else labor_estimate-$4 end, updated_at=now() where id=$1`,
      [o.id, qty, newW || 0, newEst]);
    await db.query(`insert into order_files(order_id, kind, path, original_name, mime, uploaded_by, customer_visible)
      select $2, kind, path, original_name, mime, uploaded_by, customer_visible from order_files where order_id=$1 order by id`, [o.id, n.id]);
    await prod.logStage(db, n.id, null, 'created', req.user.id, `فُصل من ${o.order_no} (الكمية ${qty})`, false);
    await prod.logStage(db, o.id, null, 'note', req.user.id, `فصل ${qty} قطعة إلى ${n.order_no}`, false);
    await audit(db, req, 'order.split', 'order', o.id, { new_order: n.order_no, quantity: qty, route_id: routeId });
    return n;
  }));
});

r.post('/:id/start', requirePerm('orders.manage'), async (req, res) => {
  res.json(await tx(async (db) => {
    const o = await prod.lockOrder(db, int(req.params.id));
    if (o.status === 'quoted' && o.customer_id && !o.customer_accepted_at) throw conflict('بانتظار موافقة العميل على العرض');
    await prod.startProduction(db, o, req.user.id);
    await audit(db, req, 'order.start', 'order', o.id);
    return { ok: true };
  }));
});

r.post('/:id/cancel', requirePerm('orders.manage'), async (req, res) => {
  res.json(await tx(async (db) => {
    const o = await prod.lockOrder(db, int(req.params.id));
    if (['delivered', 'cancelled'].includes(o.status)) throw conflict('الطلب مغلق');
    const reason = str(req.body.reason, 'سبب الإلغاء', { required: true });
    const open = (await db.query("select count(*)::int n from custodies where order_id=$1 and status in ('open','under_review')", [o.id])).rows[0].n;
    if (open) throw conflict('يجب استلام جميع عهد الطلب قبل إلغائه');
    // إعادة رصيد ذهب الطلب للخزنة
    const bals = await db.query("select material_id, balance::text from gold_balances where loc_type='order' and loc_ref=$1 and balance > 0", [o.id]);
    for (const b of bals.rows) await ledger.post(db, { kind: 'dealloc', material_id: b.material_id, weight: b.balance, from: ['order', o.id], to: ['vault', null], order_id: o.id, reason: `إلغاء الطلب: ${reason}`, user_id: req.user.id });
    await db.query("update orders set status='cancelled', updated_at=now() where id=$1", [o.id]);
    await releaseDiamonds(db, o.id, req.user.id, `إلغاء الطلب ${o.order_no}`);
    await prod.logStage(db, o.id, o.current_stage_id, 'status', req.user.id, `إلغاء: ${reason}`, true);
    await audit(db, req, 'order.cancel', 'order', o.id, { reason });
    return { ok: true };
  }));
});

/**
 * تعديل عميل الطلب (وفرعه) لكل منتجات الطلب. يُمنع إذا كان على الطلب فاتورة صادرة أو منتج مسلَّم
 * أو ذهب مستلم من العميل (حتى لا تختلط حسابات العملاء) — تُصحح تلك أولاً.
 */
r.post('/:id/customer', requirePerm('orders.manage'), async (req, res) => {
  res.json(await tx(async (db) => {
    const o = await prod.lockOrder(db, int(req.params.id));
    const customerId = req.body.customer_id ? int(req.body.customer_id, 'العميل') : null;
    const branchId = customerId && req.body.branch_id ? int(req.body.branch_id, 'الفرع') : null;
    const reason = str(req.body.reason, 'سبب التعديل', { max: 300 });
    const ids = o.cart_ref
      ? (await db.query("select id from orders where cart_ref=$1 and status not in ('cancelled','rejected') order by id for update", [o.cart_ref])).rows.map((x) => x.id)
      : [o.id];
    const cust = customerId ? (await db.query("select id, shop_name, branches_only from customers where id=$1 and status='approved'", [customerId])).rows[0] : null;
    if (customerId && !cust) throw bad('العميل غير موجود أو غير معتمد');
    if (branchId && !(await db.query('select 1 from customer_branches where id=$1 and customer_id=$2 and active', [branchId, customerId])).rowCount) throw bad('الفرع لا يتبع هذا العميل');
    if (cust?.branches_only && !branchId && (await db.query('select 1 from customer_branches where customer_id=$1 and active limit 1', [customerId])).rowCount) throw bad(`اختر فرع ${cust.shop_name}`);
    if ((await db.query("select 1 from orders where id = any($1::int[]) and status='delivered' limit 1", [ids])).rowCount) throw conflict('في الطلب منتج مسلَّم للعميل — لا يمكن تغيير العميل');
    const inv = await db.query(`select i.invoice_no from invoice_lines l join invoices i on i.id=l.invoice_id
      where (l.order_id = any($1::int[]) or l.covers && $1::int[]) and i.status='issued' limit 1`, [ids]);
    if (inv.rowCount) throw conflict(`الطلب مفوتر (${inv.rows[0].invoice_no}) — ألغِ الفاتورة أولاً ثم غيّر العميل`);
    const cg = await db.query("select 1 from gold_ledger g where g.order_id = any($1::int[]) and g.kind='customer_gold_in' and not exists (select 1 from gold_ledger r where r.reverses_id=g.id) limit 1", [ids]);
    if (cg.rowCount) throw conflict('على الطلب ذهب مستلم من العميل الحالي — ألغِ تسجيله أولاً ثم غيّر العميل وسجّله للعميل الجديد');
    const old = (await db.query('select c.shop_name, br.name as branch from orders o left join customers c on c.id=o.customer_id left join customer_branches br on br.id=o.branch_id where o.id=$1', [o.id])).rows[0];
    const name = (n, b) => (n ? `${n}${b ? ` — ${b}` : ''}` : 'طلب داخلي');
    const newBranch = branchId ? (await db.query('select name from customer_branches where id=$1', [branchId])).rows[0].name : null;
    await db.query('update orders set customer_id=$2, branch_id=$3, updated_at=now() where id = any($1::int[])', [ids, customerId, branchId]);
    const note = `تغيير العميل من «${name(old.shop_name, old.branch)}» إلى «${name(cust?.shop_name, newBranch)}»${reason ? `: ${reason}` : ''}`;
    for (const id of ids) await prod.logStage(db, id, null, 'note', req.user.id, note, false);
    await audit(db, req, 'order.change_customer', 'order', o.id, { ids, from: name(old.shop_name, old.branch), to: name(cust?.shop_name, newBranch), reason });
    return { ok: true, updated: ids.length };
  }));
});

/**
 * إضافة منتج على طلب قائم (بعد إنشائه): يصبح بنداً جديداً بنفس رقم الطلب ونفس العميل والفرع والموعد.
 * الطلب المكوّن من منتج واحد يتحول لطلب متعدد المنتجات. يبدأ إنتاج البند إن كان الطلب قيد التصنيع.
 */
r.post('/:id/add-item', requirePerm('orders.manage'), async (req, res) => {
  res.json(await tx(async (db) => {
    const o = await prod.lockOrder(db, int(req.params.id));
    if (['delivered', 'cancelled', 'rejected'].includes(o.status)) throw conflict('الطلب مغلق — لا يمكن إضافة منتج');
    const ref = o.cart_ref || o.order_no;
    if (!o.cart_ref) await db.query('update orders set cart_ref=$2 where id=$1', [o.id, ref]);
    const orderNo = await nextItemNo(db, ref, 2);
    const running = (await db.query("select 1 from orders where (cart_ref=$1 or id=$2) and status in ('in_production','ready','on_hold') limit 1", [ref, o.id])).rowCount > 0;
    const b = req.body || {};
    const n = await createStaffOrder(db, req, {
      ...b, customer_id: o.customer_id, branch_id: o.branch_id, due_date: o.due_date, design_approval_required: o.design_approval_required, start: running,
    }, { cartRef: ref, orderNo });
    if (!running) await db.query('update orders set status=$2 where id=$1', [n.id, o.status === 'quoted' || o.status === 'pending_review' ? o.status : 'approved']);
    await prod.logStage(db, o.id, null, 'note', req.user.id, `أُضيف منتج للطلب: ${n.order_no} (${n.product_type || n.title} × ${n.quantity})`, true);
    await audit(db, req, 'order.add_item', 'order', n.id, { cart_ref: ref, order_no: n.order_no });
    return { id: n.id, order_no: n.order_no, cart_ref: ref };
  }));
});

/**
 * حذف منتج من طلب متعدد المنتجات: يُلغى البند (يبقى في السجل) ويختفي من الطلب.
 * ذهبه ينتقل لبقية الطلب (البند القائد الجديد) إن كان بنفس العيار، وإلا يعود للخزنة. لا حذف والطلب لدى عامل.
 */
r.post('/:id/remove-item', requirePerm('orders.manage'), async (req, res) => {
  res.json(await tx(async (db) => {
    const o = await prod.lockOrder(db, int(req.params.id));
    const reason = str(req.body.reason, 'سبب الحذف', { required: true });
    if (!o.cart_ref) throw bad('الطلب منتج واحد — استخدم «إلغاء» لإلغاء الطلب كاملاً');
    if (['delivered', 'cancelled', 'rejected'].includes(o.status)) throw conflict('هذا المنتج مغلق');
    const g = await groupInfo(db, o.id);
    const rest = (await db.query("select id, order_no, material_id from orders where cart_ref=$1 and id<>$2 and status not in ('cancelled','rejected') order by id", [o.cart_ref, o.id])).rows;
    if (!rest.length) throw conflict('آخر منتج في الطلب — استخدم «إلغاء» لإلغاء الطلب كاملاً');
    const busy = await db.query("select 1 from custodies where order_id = any($1::int[]) and status in ('open','under_review') limit 1", [g?.ids || [o.id]]);
    if (busy.rowCount) throw conflict('الطلب لدى عامل الآن — استلمه أولاً ثم احذف المنتج');
    const inv = await db.query(`select 1 from invoice_lines l join invoices i on i.id=l.invoice_id where (l.order_id=$1 or $1 = any(l.covers)) and i.status='issued' limit 1`, [o.id]);
    if (inv.rowCount) throw conflict('المنتج مفوتر — ألغِ الفاتورة أو أصدر إشعاراً دائناً أولاً');
    const newLead = rest[0];
    const bals = (await db.query("select material_id, balance::text from gold_balances where loc_type='order' and loc_ref=$1 and balance > 0", [o.id])).rows;
    for (const b of bals) {
      if (b.material_id === newLead.material_id) {
        await ledger.post(db, { kind: 'group_merge', material_id: b.material_id, weight: b.balance, from: ['order', o.id], to: ['order', newLead.id], order_id: newLead.id, reason: `حذف ${o.order_no} من الطلب: ذهبه لبقية الطلب`, user_id: req.user.id });
      } else {
        await ledger.post(db, { kind: 'dealloc', material_id: b.material_id, weight: b.balance, from: ['order', o.id], to: ['vault', null], order_id: o.id, reason: `حذف المنتج من الطلب: ${reason}`, user_id: req.user.id });
      }
    }
    await db.query("update orders set status='cancelled', updated_at=now() where id=$1", [o.id]);
    await releaseDiamonds(db, o.id, req.user.id, `حذف ${o.order_no} من الطلب`);
    await prod.logStage(db, o.id, o.current_stage_id, 'status', req.user.id, `حُذف المنتج من الطلب ${o.cart_ref}: ${reason}`, true);
    await prod.logStage(db, newLead.id, null, 'note', req.user.id, `حُذف المنتج ${o.order_no} (${o.product_type || o.title}) من الطلب: ${reason}`, true);
    await audit(db, req, 'order.remove_item', 'order', o.id, { cart_ref: o.cart_ref, reason, gold_to: bals.length ? newLead.order_no : null });
    return { ok: true, go_to: newLead.id };
  }));
});

/** تسجيل ذهب على الطلب (من الخزنة أو ذهب مستلم من العميل) */
r.post('/:id/allocate', requirePerm('custody.issue', 'inventory.manage', 'orders.manage'), async (req, res) => {
  res.json(await tx(async (db) => {
    const o = await prod.lockOrder(db, (await groupInfo(db, int(req.params.id)))?.lead ?? int(req.params.id));
    if (!['in_production', 'approved'].includes(o.status)) throw conflict('الطلب ليس قيد التصنيع');
    const w = W(req.body.weight, 'الوزن');
    const source = oneOf(req.body.source || 'vault', ['vault', 'customer'], 'المصدر');
    const note = str(req.body.note, 'ملاحظات');
    if (source === 'vault') {
      await ledger.requireBalance(db, 'vault', null, o.material_id, w, 'رصيد الخزنة غير كافٍ');
      await ledger.post(db, { kind: 'allocate', material_id: o.material_id, weight: w, from: ['vault', null], to: ['order', o.id], order_id: o.id, stage_id: o.current_stage_id, reason: note, user_id: req.user.id });
    } else {
      await ledger.post(db, { kind: 'customer_gold_in', material_id: o.material_id, weight: w, from: ['external', o.customer_id], to: ['order', o.id], order_id: o.id, stage_id: o.current_stage_id, reason: note || 'ذهب مستلم من العميل', user_id: req.user.id });
    }
    await prod.logStage(db, o.id, o.current_stage_id, 'note', req.user.id, `تسجيل ${w} جم ذهب على الطلب (${source === 'vault' ? 'من الخزنة' : 'من العميل'})`);
    await audit(db, req, 'order.allocate', 'order', o.id, { weight: w, source });
    return { ok: true, balance: await ledger.balance(db, 'order', o.id, o.material_id) };
  }));
});

/** إلغاء ذهب مستلم من العميل سُجّل بالخطأ (بحركة عكسية) — ثم يُسجّل الوزن الصحيح من جديد */
r.post('/:id/customer-gold/:mvId/reverse', requirePerm('orders.manage'), async (req, res) => {
  res.json(await tx(async (db) => {
    const reason = str(req.body.reason, 'سبب الإلغاء', { required: true });
    const grp = await groupInfo(db, int(req.params.id));
    const ids = grp?.isGroup ? grp.ids : [int(req.params.id)];
    const mv = (await db.query("select * from gold_ledger where id=$1 and kind='customer_gold_in' and order_id = any($2::int[]) for update", [int(req.params.mvId), ids])).rows[0];
    if (!mv) throw notFound('الحركة غير موجودة');
    if ((await db.query('select 1 from gold_ledger where reverses_id=$1', [mv.id])).rowCount) throw conflict('أُلغيت مسبقاً');
    const o = await prod.lockOrder(db, mv.order_id);
    if (o.status === 'delivered') throw conflict('الطلب مُسلَّم — ألغِ التسليم أولاً');
    await ledger.requireBalance(db, 'order', mv.order_id, mv.material_id, mv.weight, 'ذهب الطلب الحالي أقل من الوزن المراد إلغاؤه (صُرف للعامل) — استلمه أولاً');
    const rv = await ledger.reverse(db, mv, `إلغاء ذهب مستلم من العميل: ${reason}`, req.user.id);
    await prod.logStage(db, o.id, o.current_stage_id, 'note', req.user.id, `أُلغي استلام ${Number(mv.weight)} جم من العميل: ${reason}`);
    await audit(db, req, 'order.customer_gold_reverse', 'order', o.id, { movement: mv.movement_no, weight: mv.weight, reason });
    return { ok: true, reversal: rv.movement_no };
  }));
});

/** أولوية المنتج: 0 ليس مستعجلاً، 1 مستعجل، 2 مستعجل جداً */
r.post('/:id/priority', requirePerm('orders.manage', 'orders.advance'), async (req, res) => {
  res.json(await tx((db) => setPriority(db, req, int(req.params.id), req.body.priority)));
});

/** إرجاع فائض ذهب الطلب للخزنة */
r.post('/:id/deallocate', requirePerm('custody.issue', 'inventory.manage', 'orders.manage'), async (req, res) => {
  res.json(await tx(async (db) => {
    const o = await prod.lockOrder(db, (await groupInfo(db, int(req.params.id)))?.lead ?? int(req.params.id));
    const w = W(req.body.weight, 'الوزن');
    const note = str(req.body.note, 'السبب', { required: true, max: 300 });
    await ledger.requireBalance(db, 'order', o.id, o.material_id, w, 'رصيد الطلب غير كافٍ (جزء من الذهب لدى العمال؟ استلمه أولاً)');
    await ledger.post(db, { kind: 'dealloc', material_id: o.material_id, weight: w, from: ['order', o.id], to: ['vault', null], order_id: o.id, reason: note, user_id: req.user.id });
    await prod.logStage(db, o.id, o.current_stage_id, 'note', req.user.id, `تخفيض ذهب الطلب ${Number(w)} جم وإرجاعه للخزنة: ${note}`);
    await audit(db, req, 'order.deallocate', 'order', o.id, { weight: w, note });
    return { ok: true };
  }));
});

/** نقل قطع من الطلب للنواقص (طلب جديد برقم وباركود جديدين) */
r.post('/:id/shortage', requirePerm('custody.receive', 'orders.advance'), async (req, res) => {
  res.json(await tx((db) => moveToShortage(db, req, req.params.id, req.body)));
});
r.post('/:id/shortage/resume', requirePerm('orders.advance', 'custody.issue'), async (req, res) => {
  res.json(await tx((db) => resumeShortage(db, req, req.params.id, req.body)));
});

/** نقل الطلب كاملاً (كل بنوده في نفس المرحلة) للمرحلة التالية */
r.post('/:id/group-advance', requirePerm('orders.view'), async (req, res) => {
  res.json(await tx((db) => advanceGroup(db, req, int(req.params.id), req.body || {})));
});

/** مرحلة 3D: هل تحتاج القطعة تصميم أو طباعة */
r.post('/:id/split-3d', requirePerm('orders.view'), async (req, res) => {
  res.json(await tx((db) => split3d(db, req, int(req.params.id))));
});

r.post('/:id/3d', requirePerm('orders.view'), async (req, res) => {
  res.json(await tx((db) => set3d(db, req, int(req.params.id), req.body)));
});

r.post('/:id/advance', requirePerm('orders.advance'), async (req, res) => {
  res.json(await tx(async (db) => {
    const o = await prod.lockOrder(db, int(req.params.id));
    const force = !!req.body.force;
    if (force && !has(req, 'orders.manage')) throw bad('التجاوز يتطلب صلاحية إدارة الطلبات');
    if (force && !req.body.reason) throw bad('سبب التجاوز مطلوب');
    const skipGold = !!req.body.skip_gold;
    const r2 = await prod.advance(db, o, req.user.id, { force, reason: req.body.reason, skipGold });
    await audit(db, req, 'order.advance', 'order', o.id, { from: o.current_stage_id, force, reason: req.body.reason, ...(skipGold ? { skip_gold: true } : {}) });
    return r2;
  }));
});

r.post('/:id/assign', requirePerm('orders.advance'), async (req, res) => {
  res.json(await tx(async (db) => {
    const o = await prod.lockOrder(db, int(req.params.id));
    const wid = req.body.worker_id ? int(req.body.worker_id) : null;
    if (wid) {
      const w = (await db.query("select id from users where id=$1 and role_code='worker' and active", [wid])).rows[0];
      if (!w) throw bad('العامل غير موجود');
    }
    await db.query("update orders set assigned_worker_id=$2, stage_state='waiting', updated_at=now() where id=$1", [o.id, wid]);
    await prod.logStage(db, o.id, o.current_stage_id, 'assigned', req.user.id, null, false, wid);
    if (wid) await prod.notifyWorkerAssigned(db, o, wid);
    await audit(db, req, 'order.assign', 'order', o.id, { worker_id: wid });
    return { ok: true };
  }));
});

r.post('/:id/final-weight', requirePerm('orders.advance'), async (req, res) => {
  res.json(await tx(async (db) => {
    const o = await prod.lockOrder(db, int(req.params.id));
    const st = (await db.query('select id, name, kind, handles_gold from stages where id=$1', [o.current_stage_id])).rows[0];
    if (st?.kind !== 'final_weight') throw conflict('الطلب ليس في مرحلة الوزن النهائي');
    const g = await groupInfo(db, o.id);
    const gIds = g?.isGroup ? g.ids : [o.id];
    const cs = (await db.query(`select count(*) filter (where status in ('open','under_review'))::int open,
        count(*) filter (where status='closed' and stage_id=$2)::int closed from custodies where order_id = any($1::int[])`, [gIds, st.id])).rows[0];
    if (cs.open) throw conflict('استلم الذهب من العامل وأقفل العهدة أولاً ثم سجّل الوزن النهائي');
    if (st.handles_gold && !cs.closed) throw conflict(`سلّم الطلب لعامل "${st.name}" واستلمه منه أولاً، ثم سجّل الوزن النهائي`);
    if (g?.isGroup) return prod.setGroupFinalWeights(db, req, o.id, req.body.weights || {}, str(req.body.note, 'السبب'));
    return prod.setFinalWeight(db, req, o, W(req.body.weight, 'الوزن النهائي'), str(req.body.note, 'السبب'));
  }));
});

r.post('/:id/deliver', requirePerm('orders.manage', 'orders.advance'), async (req, res) => {
  res.json(await tx(async (db) => {
    const o = await prod.lockOrder(db, int(req.params.id));
    await prod.deliver(db, req, o, str(req.body.note, 'ملاحظات'));
    return { ok: true };
  }));
});

/** إلغاء التسليم للعميل (للتصحيح): الذهب يعود للطلب ويرجع «جاهز للتسليم» ثم يُسلَّم من جديد */
r.post('/:id/undeliver', requirePerm('orders.manage'), async (req, res) => {
  res.json(await tx(async (db) => {
    const o = await prod.lockOrder(db, int(req.params.id));
    return prod.undeliver(db, req, o, str(req.body.reason, 'سبب الإلغاء', { required: true }));
  }));
});

/** صور داخلية على الطلب (فريق 3D فقط) — لا تظهر للعميل */
r.post('/:id/internal', requirePerm('orders.view'), upload.array('files', 20), async (req, res) => {
  res.json(await tx((db) => addInternalImages(db, req, int(req.params.id))));
});

r.post('/:id/files', requirePerm('orders.manage', 'design.manage', 'orders.advance'), upload.array('files', 20), async (req, res) => {
  res.json(await tx(async (db) => {
    const o = await prod.lockOrder(db, int(req.params.id));
    const kind = oneOf(req.body.kind || 'other', ['reference', 'sketch', 'model3d', 'design', 'execution', 'other'], 'نوع الملف');
    const files = await registerFiles(db, req.files, req.user.id);
    if (!files.length) throw bad('لم يتم اختيار ملفات');
    const ids = [];
    for (const f of files) {
      ids.push((await db.query('insert into order_files(order_id, kind, path, original_name, mime, uploaded_by, customer_visible) values ($1,$2,$3,$4,$5,$6,$7) returning id',
        [o.id, kind, f.path, f.original_name, f.mime, req.user.id, req.body.customer_visible === 'true'])).rows[0].id);
    }
    if (kind === 'design' && o.design_status === 'pending_upload') await db.query("update orders set design_status='pending_upload' where id=$1", [o.id]);
    await audit(db, req, 'order.files', 'order', o.id, { count: files.length, kind });
    return { ok: true, ids };
  }));
});

/** إرسال التصميم للعميل للاعتماد الإلكتروني */
r.post('/:id/design/send', requirePerm('design.manage'), async (req, res) => {
  res.json(await tx(async (db) => {
    const o = await prod.lockOrder(db, int(req.params.id));
    const fileIds = (req.body.file_ids || []).map((x) => int(x));
    if (!fileIds.length) throw bad('اختر ملفات التصميم المرسلة');
    const f = await db.query("select count(*)::int n from order_files where order_id=$1 and id = any($2::int[]) and kind <> 'internal'", [o.id, fileIds]);
    if (f.rows[0].n !== fileIds.length) throw bad('ملفات غير صالحة');
    await db.query('update order_files set customer_visible=true where id = any($1::int[])', [fileIds]);
    await db.query("update design_reviews set status='rejected', customer_note=coalesce(customer_note,'استبدل بتصميم أحدث') where order_id=$1 and status='pending'", [o.id]);
    const d = (await db.query('insert into design_reviews(order_id, file_ids, message, sent_by) values ($1,$2,$3,$4) returning id', [o.id, fileIds, str(req.body.message, 'الرسالة'), req.user.id])).rows[0];
    await db.query("update orders set design_status='sent', design_approval_required=true, updated_at=now() where id=$1", [o.id]);
    await prod.logStage(db, o.id, o.current_stage_id, 'design', req.user.id, 'إرسال التصميم للعميل للاعتماد', true);
    await notifyCustomer(db, o.customer_id, { kind: 'design', title: `التصميم جاهز لاعتمادك - ${o.order_no}`, link: `/store/orders/${o.id}` });
    await audit(db, req, 'design.send', 'order', o.id, { review: d.id, files: fileIds });
    return { ok: true };
  }));
});

/** تسجيل اعتماد التصميم نيابة عن العميل (موافقة هاتفية/حضورية موثقة) */
r.post('/:id/design/record', requirePerm('design.manage'), async (req, res) => {
  res.json(await tx(async (db) => {
    const o = await prod.lockOrder(db, int(req.params.id));
    const decision = oneOf(req.body.decision, ['approved', 'changes_requested', 'rejected'], 'القرار');
    const note = str(req.body.note, 'الملاحظة', { required: true });
    const d = (await db.query("select * from design_reviews where order_id=$1 and status='pending' order by id desc limit 1", [o.id])).rows[0];
    if (!d) throw conflict('لا يوجد تصميم مرسل بانتظار القرار');
    await db.query('update design_reviews set status=$2, customer_note=$3, decided_by=$4, decided_at=now() where id=$1', [d.id, decision, `مسجل بواسطة المصنع: ${note}`, req.user.id]);
    await db.query(`update orders set design_status=$2, design_approved_at=case when $2='approved' then now() else design_approved_at end where id=$1`, [o.id, decision]);
    await prod.logStage(db, o.id, o.current_stage_id, 'design', req.user.id, `قرار التصميم: ${decision} - ${note}`, true);
    await audit(db, req, 'design.record', 'order', o.id, { decision, note });
    return { ok: true };
  }));
});

/** تلبية طلب منتج جاهز من المخزون الجاهز (بدون تصنيع) */
r.post('/:id/from-stock', requirePerm('orders.manage'), async (req, res) => {
  res.json(await tx(async (db) => {
    const o = await prod.lockOrder(db, int(req.params.id));
    if (!['pending_review', 'approved'].includes(o.status) || !o.product_id) throw conflict('الطلب غير قابل للتلبية من المخزون');
    const p = (await db.query('select * from products where id=$1 for update', [o.product_id])).rows[0];
    if (p.stock_qty < o.quantity) throw conflict(`المخزون الجاهز غير كافٍ (المتوفر ${p.stock_qty})`);
    const bal = await ledger.balance(db, 'finished', p.id, o.material_id);
    if (Number(bal) <= 0) throw conflict('لا يوجد رصيد ذهب للمنتج الجاهز من نفس العيار واللون');
    const w = (await db.query('select round($1::numeric * $2 / $3, 4)::text v', [bal, o.quantity, p.stock_qty])).rows[0].v;
    await ledger.post(db, { kind: 'from_finished_stock', material_id: o.material_id, weight: w, from: ['finished', p.id], to: ['order', o.id], order_id: o.id, reason: 'صرف من المخزون الجاهز', user_id: req.user.id });
    await db.query('update products set stock_qty = stock_qty - $2 where id=$1', [p.id, o.quantity]);
    const route = (await db.query("select id from routes where product_type='__stock__' and active order by id limit 1")).rows[0];
    if (!route) throw bad('لا يوجد مسار "بيع من المخزون الجاهز"');
    await db.query('update orders set from_stock=true, route_id=$2, final_weight=$3, final_gold_weight=$3, design_approval_required=false where id=$1', [o.id, route.id, w]);
    await prod.startProduction(db, { ...o, route_id: route.id, design_approval_required: false }, req.user.id);
    await audit(db, req, 'order.from_stock', 'order', o.id, { weight: w, qty: o.quantity });
    return { ok: true, weight: w };
  }));
});

r.get('/:id/labor', requirePerm('orders.view'), async (req, res) => {
  const o = await one('select * from orders where id=$1', [int(req.params.id)]);
  if (!o) throw notFound();
  res.json(await resolveLabor(pool, { customer_id: o.customer_id, product_id: o.product_id, product_type: o.product_type }));
});

export default r;
