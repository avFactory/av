// تسليم واستلام الذهب — دفتر مبسط مثل ملف الإكسل:
// لكل عامل/مكينة: «عليه» (ذهب سُلِّم له) و«له» (ذهب استُلم منه) والرصيد = عليه − له.
// العجز الطبيعي = الوزن المستلم × نسبة المهنة، ويُحسم عند الجرد مع العجز غير الطبيعي.
import { normalizeScan } from '../lib/shortName.js';
import { Router } from 'express';
import multer from 'multer';
import ExcelJS from 'exceljs';
import { Readable } from 'node:stream';
import { pool, tx, many, one } from '../db.js';
import { requirePerm, has } from '../lib/auth.js';
import { bad, conflict, forbidden, notFound, int, str, oneOf, money, weight as W } from '../lib/http.js';
import { audit } from '../lib/audit.js';
import { syncGdVault, vaultWarning } from '../lib/gdVault.js';
import { sendXlsx } from '../lib/xlsx.js';

const r = Router();
// تنبيه الخزنة يُضاف لأي رد بعد تغيير (لا يمنع العملية)
r.use((req, res, next) => {
  const json = res.json.bind(res);
  res.json = (body) => json(req.vaultWarning && body && typeof body === 'object' && !Array.isArray(body) ? { ...body, vault_warning: req.vaultWarning } : body);
  next();
});
const ALL = ['golddesk.loss', 'golddesk.reset', 'golddesk.view', 'golddesk.out', 'golddesk.in', 'golddesk.void', 'golddesk.close', 'golddesk.parties', 'golddesk.import'];
/** العرض متاح لمن لديه أي صلاحية في الصفحة */
const USE = requirePerm(...ALL);
const PARTIES = requirePerm('golddesk.parties');
const CLOSE = requirePerm('golddesk.close');
const IMPORT = requirePerm('golddesk.import');

/** أثر الحركة على رصيد العامل */
// الرصيد والكشف بوزن الذهب فقط (الأحجار تُعرض لوحدها)، والعجز الطبيعي على الذهب
/** معاملة «تسليم واستلام الذهب»: بعد أي تغيير تُطابَق أرصدة العمال والمكائن مع مخزون الذهب في نفس المعاملة.
 *  رصيد الخزنة غير الكافي لا يمنع العملية، بل يرجع تنبيهاً (vault_warning) مع الرد */
const gtx = (req, fn) => tx(async (db) => {
  const out = await fn(db);
  req.vaultWarning = vaultWarning(await syncGdVault(db, req.user?.id));
  return out;
});

const DELTA = `(case m.dir when 'out' then m.weight when 'in' then -m.weight else m.weight end)`;
const TODAY = `(now() at time zone 'Asia/Riyadh')::date`;
const LOCAL = (col) => `(${col} at time zone 'Asia/Riyadh')`;
const KARATS = [18, 21, 22, 24];
const DEFAULT_PRICE = 390;

const optW = (v, name) => (v === undefined || v === null || v === '' ? null : W(v, name, { allowZero: true }));
const optKarat = (v) => (v === undefined || v === null || v === '' ? null : oneOf(Number(v), KARATS, 'العيار'));
const optPct = (v, name) => {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(String(v).replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace('٫', '.'));
  if (!Number.isFinite(n) || n < 0 || n >= 100) throw bad(`${name} غير صالحة`);
  return n;
};
const dateArg = (v, name) => {
  if (!v) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v))) throw bad(`${name} غير صالح`);
  return String(v);
};

/** تنظيف تفاصيل الأحجار القادمة من الواجهة */
function stoneDetails(d) {
  if (!d || typeof d !== 'object') return null;
  const pos = (v, name) => { const x = optW(v, name); return x === null || Number(x) === 0 ? null : Number(x); };
  const out = {};
  if (d.pearl && typeof d.pearl === 'object') {
    const p = { cm: pos(d.pearl.cm, 'طول خيط اللؤلؤ'), g1: pos(d.pearl.g1, 'وزن خيط اللؤلؤ'), n: d.pearl.n ? int(d.pearl.n, 'عدد حبات اللؤلؤ', { min: 0 }) : null, g2: pos(d.pearl.g2, 'وزن حبات اللؤلؤ') };
    if (Object.values(p).some((v) => v)) out.pearl = p;
  }
  if (Array.isArray(d.diamonds)) {
    if (d.diamonds.length > 30) throw bad('أصناف الألماس كثيرة');
    const list = d.diamonds.map((x) => ({
      lot_id: x?.lot_id ? int(x.lot_id, 'صنف الألماس') : null,
      shape: str(x?.shape, 'شكل الألماس', { required: true, max: 40 }), size: str(x?.size, 'مقاس الألماس', { max: 30 }),
      n: x?.n ? int(x.n, 'عدد حبات الألماس', { min: 0 }) : null, ct: pos(x?.ct, 'قيراط الألماس'),
    })).filter((x) => x.n || x.ct);
    if (list.length) out.diamonds = list;
  }
  return Object.keys(out).length ? out : null;
}

/** أثر ألماس الحركة على مخزون الألماس:
 *  تسليم بدون باركود = صرف من المخزن للعامل، استلام = مُركّب في القطعة (used) أو إرجاع للمخزن، بحدود ما صُرف لهذا العامل */
async function diamondStock(db, req, mv, details, { fromStock, back }) {
  const lines = (details?.diamonds || []).filter((x) => x.lot_id && (x.ct || x.n));
  if (!lines.length || !['out', 'in'].includes(mv.dir)) return;
  const tag = `${mv.dir === 'out' ? 'تسليم ذهب إلى' : 'استلام ذهب من'} ${mv.party_name} (${String(mv.lot || mv.no).padStart(6, '0')})`;
  for (const x of lines) {
    await db.query('select pg_advisory_xact_lock(hashtext($1))', [`stone:${x.lot_id}`]);
    const lot = (await db.query(`select l.size_label, s.name shape, b.stock_carats::float stock, b.stock_count::int scount from stone_lots l join stone_shapes s on s.id=l.shape_id
      join stone_lot_balances b on b.lot_id=l.id where l.id=$1`, [x.lot_id])).rows[0];
    if (!lot) throw bad('صنف الألماس غير موجود في المخزون');
    const ct = Number(x.ct || 0), n = Number(x.n || 0);
    if (mv.dir === 'out') {
      if (!fromStock) continue;
      if (ct > lot.stock + 1e-9) throw bad(`مخزون الألماس لا يكفي: ${lot.shape} ${lot.size_label || ''} المتوفر ${lot.stock} قيراط`);
      await db.query(`insert into stone_movements(lot_id, kind, carats, count, gd_party_id, gd_move_id, note, created_by) values ($1,'issue',$2,$3,$4,$5,$6,$7)`,
        [x.lot_id, ct.toFixed(4), Math.min(n, Math.max(lot.scount, 0)) || 0, mv.party_id, mv.id, tag, req.user.id]);
    } else {
      // ما لدى هذا العامل من هذا الصنف (من صرف الشاشة)
      const h = (await db.query(`select coalesce(sum(case kind when 'issue' then carats else -carats end),0)::float c, coalesce(sum(case kind when 'issue' then count else -count end),0)::int n
        from stone_movements m where lot_id=$1 and gd_party_id=$2 and kind in ('issue','return','used','lost') and not exists (select 1 from stone_movements r where r.reverses_id=m.id)`, [x.lot_id, mv.party_id])).rows[0];
      const c = Math.min(ct, h.c), cn = Math.max(Math.min(n, h.n), 0);
      if (c <= 0 && cn <= 0) continue;
      await db.query(`insert into stone_movements(lot_id, kind, carats, count, gd_party_id, gd_move_id, note, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [x.lot_id, back ? 'return' : 'used', Math.max(c, 0).toFixed(4), cn, mv.party_id, mv.id, `${tag}${back ? ' — إرجاع للمخزن' : ' — مُركّب في القطعة'}`, req.user.id]);
    }
  }
}

async function gramPrice(db) {
  const v = (await db.query("select value from settings where key='gd_gram_price'")).rows[0]?.value;
  return Number(v) > 0 ? Number(v) : DEFAULT_PRICE;
}

/** قائمة العمال والمكائن مع الرصيد والعجز الطبيعي منذ آخر جرد */
const PARTIES_SQL = `
  select p.id, p.name, p.name_en, p.kind, p.code, p.task_id, p.loss_pct::float, p.note, p.active, p.user_id,
    t.name as task_name, t.loss_pct::float as task_loss,
    coalesce(b.balance, 0)::float as balance, coalesce(b.gross_balance, 0)::float as gross_balance, coalesce(b.normal, 0)::float as normal, b.last_at, coalesce(b.today, 0)::int as today,
    lc.created_at as last_close_at,
    (select coalesce(sum(o.weight), 0) from gd_moves o where o.party_id = p.id and o.dir = 'opening' and o.voided_at is null)::float as opening
  from gd_parties p
  left join gd_tasks t on t.id = p.task_id
  left join lateral (select c.created_at from gd_closings c where c.party_id = p.id order by c.id desc limit 1) lc on true
  left join lateral (
    select sum(${DELTA}) as balance,
      sum(case m.dir when 'out' then m.gross when 'in' then -m.gross else m.weight end) as gross_balance,
      sum(case when m.dir = 'in' and m.created_at > coalesce(lc.created_at, '-infinity') then m.weight * m.loss_pct / 100 else 0 end) as normal,
      max(m.created_at) filter (where m.dir in ('out', 'in')) as last_at,
      count(*) filter (where m.dir in ('out', 'in') and ${LOCAL('m.created_at')}::date = ${TODAY}) as today
    from gd_moves m where m.party_id = p.id and m.voided_at is null) b on true`;

async function partyRow(db, id) {
  const p = (await db.query(`${PARTIES_SQL} where p.id = $1`, [id])).rows[0];
  if (!p) throw notFound('العامل غير موجود');
  return p;
}

const MOVE_COLS = `m.id, m.no, m.party_id, m.dir, m.weight::float, m.gross::float, m.karat, m.task, m.loss_pct::float, m.pieces, m.note, m.closing_id, m.ref_id, m.lot, m.src_lot, m.details, m.zircon_g::float, m.stone_g::float, m.pearl_g::float, m.diamond_ct::float,
  m.created_at, m.voided_at, m.void_reason, u.full_name as by_name, vu.full_name as voided_by_name, m.created_by,
  (select p2.name from gd_moves t join gd_parties p2 on p2.id=t.party_id where m.dir='in' and t.ref_id=m.id and t.dir='out' and t.voided_at is null order by t.id desc limit 1) as to_name`;
const MOVE_FROM = `from gd_moves m left join users u on u.id = m.created_by left join users vu on vu.id = m.voided_by`;

// ------------------------------------------------------------------ القوائم
r.get('/tasks', USE, async (_req, res) => {
  res.json(await many('select id, name, loss_pct::float, sort, active from gd_tasks order by active desc, sort, id'));
});

r.get('/parties', USE, async (req, res) => {
  const all = req.query.all === '1';
  res.json(await many(`${PARTIES_SQL} ${all ? '' : 'where p.active'} order by p.kind desc, p.active desc, p.name`));
});

/** أصناف مخزون الألماس لخانة الألماس في النموذج (مع المتوفر) */
r.get('/diamond-lots', USE, async (_req, res) => {
  res.json(await many(`select l.id, l.size_label, l.stone_type, s.name as shape, s.sort_order, b.stock_carats::float as stock, b.stock_count::int as stock_count
    from stone_lots l join stone_shapes s on s.id=l.shape_id join stone_lot_balances b on b.lot_id=l.id
    where l.active order by s.sort_order nulls last, s.name, (l.size_unit = 'mm') desc, l.size_value nulls last, l.size_label`));
});

r.get('/summary', USE, async (_req, res) => {
  const s = await one(`select
      coalesce(sum(${DELTA}) filter (where p.kind = 'worker'), 0)::float as workers,
      coalesce(sum(${DELTA}) filter (where p.kind = 'machine'), 0)::float as machines,
      coalesce(sum(m.weight) filter (where m.dir = 'out' and ${LOCAL('m.created_at')}::date = ${TODAY}), 0)::float as today_out,
      coalesce(sum(m.weight) filter (where m.dir = 'in' and ${LOCAL('m.created_at')}::date = ${TODAY}), 0)::float as today_in,
      count(*) filter (where m.dir in ('out', 'in') and ${LOCAL('m.created_at')}::date = ${TODAY})::int as today_count
    from gd_moves m join gd_parties p on p.id = m.party_id where m.voided_at is null`);
  res.json({ ...s, total: s.workers + s.machines, price: await gramPrice(pool) });
});

// ------------------------------------------------------------------ العمال والمكائن
function partyVals(b) {
  return [
    str(b.name, 'الاسم', { required: true, max: 120 }), oneOf(b.kind || 'worker', ['worker', 'machine'], 'النوع'),
    str(b.code, 'رقم العامل', { max: 40 }), b.task_id ? int(b.task_id, 'المهنة') : null, optPct(b.loss_pct, 'نسبة العجز'), str(b.note, 'ملاحظة', { max: 500 }), str(b.name_en, 'الاسم بالإنجليزي', { max: 120 }),
  ];
}
const dupName = (e) => { if (e.code === '23505') throw conflict('يوجد عامل/مكينة بنفس الاسم'); throw e; };

r.post('/parties', PARTIES, async (req, res) => {
  const p = await one('insert into gd_parties(name, kind, code, task_id, loss_pct, note, name_en) values ($1,$2,$3,$4,$5,$6,$7) returning id', partyVals(req.body)).catch(dupName);
  await audit(pool, req, 'golddesk.party_add', 'gd_party', p.id, { name: req.body.name });
  res.json(await partyRow(pool, p.id));
});

r.put('/parties/:id', PARTIES, async (req, res) => {
  const id = int(req.params.id);
  const v = partyVals(req.body);
  const active = req.body.active === undefined ? true : req.body.active === true || req.body.active === 'true';
  const done = await pool.query('update gd_parties set name=$2, kind=$3, code=$4, task_id=$5, loss_pct=$6, note=$7, name_en=$8, active=$9 where id=$1', [id, ...v, active]).catch(dupName);
  if (!done.rowCount) throw notFound('العامل غير موجود');
  await audit(pool, req, 'golddesk.party_edit', 'gd_party', id, { name: v[0], active });
  res.json(await partyRow(pool, id));
});

/** حذف عامل/مكينة مع حركاته وتقارير جرده؛ تُحفظ نسخة احتياطية في gd_resets قبل الحذف */
r.delete('/parties/:id', PARTIES, async (req, res) => {
  const id = int(req.params.id);
  const out = await gtx(req, async (db) => {
    const p = (await db.query('select * from gd_parties where id=$1 for update', [id])).rows[0];
    if (!p) throw notFound('العامل غير موجود');
    const rows = async (sql) => (await db.query(`select coalesce(jsonb_agg(to_jsonb(x) order by x.id), '[]') j from (${sql}) x`, [id])).rows[0].j;
    const backup = { parties: [p], moves: await rows('select * from gd_moves where party_id=$1'), closings: await rows('select * from gd_closings where party_id=$1') };
    await db.query('insert into gd_resets(with_parties, moves, closings, parties, backup, created_by) values (true,$1,$2,1,$3,$4)', [backup.moves.length, backup.closings.length, backup, req.user.id]);
    // فك الروابط من حركات أخرى (تحويل/باركود) تشير لحركات هذا العامل
    await db.query('update gd_moves set ref_id=null where ref_id in (select id from gd_moves where party_id=$1)', [id]);
    await db.query('delete from gd_moves where party_id=$1', [id]);
    await db.query('delete from gd_closings where party_id=$1', [id]);
    await db.query('delete from gd_parties where id=$1', [id]);
    await audit(db, req, 'golddesk.party_delete', 'gd_party', id, { name: p.name, moves: backup.moves.length });
    return { deleted: true, name: p.name, moves: backup.moves.length };
  });
  res.json(out);
});

/** دمج عامل/مكينة في آخر: تنتقل كل الحركات وتقارير الجرد للهدف ثم يُحذف المصدر */
r.post('/parties/:id/merge', PARTIES, async (req, res) => {
  const id = int(req.params.id), into = int(req.body.into, 'العامل المدموج فيه');
  if (id === into) throw bad('اختر عاملاً آخر');
  const out = await gtx(req, async (db) => {
    const ps = (await db.query('select * from gd_parties where id = any($1) for update', [[id, into]])).rows;
    const src = ps.find((x) => x.id === id), dst = ps.find((x) => x.id === into);
    if (!src || !dst) throw notFound('العامل غير موجود');
    const moves = (await db.query('update gd_moves set party_id=$2 where party_id=$1', [id, into])).rowCount;
    await db.query('update gd_closings set party_id=$2 where party_id=$1', [id, into]);
    await db.query('delete from gd_parties where id=$1', [id]);
    await audit(db, req, 'golddesk.party_merge', 'gd_party', into, { from: src.name, into: dst.name, moves });
    return { into, name: dst.name, moves };
  });
  res.json({ ...out, party: await partyRow(pool, into) });
});

/** تعديل الرصيد الافتتاحي: يُلغى السابق (يبقى في السجل) ويُسجَّل الجديد */
r.put('/parties/:id/opening', PARTIES, async (req, res) => {
  const id = int(req.params.id);
  const raw = String(req.body.weight ?? '').trim().replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace('٫', '.');
  const w = raw === '' ? 0 : Number(raw);
  if (!Number.isFinite(w) || Math.abs(w) > 1e7) throw bad('الرصيد الافتتاحي غير صالح');
  const v = Math.round(w * 1000) / 1000;
  await gtx(req, async (db) => {
    const p = (await db.query('select id, name from gd_parties where id=$1 for update', [id])).rows[0];
    if (!p) throw notFound('العامل غير موجود');
    const old = (await db.query("select coalesce(sum(weight),0)::float s from gd_moves where party_id=$1 and dir='opening' and voided_at is null", [id])).rows[0].s;
    if (old === v) return;
    await db.query("update gd_moves set voided_at=now(), voided_by=$2, void_reason='تعديل الرصيد الافتتاحي' where party_id=$1 and dir='opening' and voided_at is null", [id, req.user.id]);
    if (v !== 0) await db.query(`insert into gd_moves(party_id, dir, weight, note, created_by) values ($1,'opening',$2,'رصيد افتتاحي (تعديل يدوي)',$3)`, [id, v, req.user.id]);
    await audit(db, req, 'golddesk.opening', 'gd_party', id, { name: p.name, from: old, to: v });
  });
  res.json(await partyRow(pool, id));
});

// ------------------------------------------------------------------ المهن ونسب العجز
r.put('/tasks', PARTIES, async (req, res) => {
  const list = Array.isArray(req.body.tasks) ? req.body.tasks : [];
  await gtx(req, async (db) => {
    for (const [i, t] of list.entries()) {
      const name = str(t.name, 'اسم المهنة', { required: true, max: 60 });
      const pct = optPct(t.loss_pct, `نسبة عجز ${name}`) ?? 0;
      const active = t.active !== false;
      if (t.id) await db.query('update gd_tasks set name=$2, loss_pct=$3, sort=$4, active=$5 where id=$1', [int(t.id), name, pct, i + 1, active]).catch(dupName);
      else await db.query('insert into gd_tasks(name, loss_pct, sort, active) values ($1,$2,$3,$4)', [name, pct, i + 1, active]).catch(dupName);
    }
    if (req.body.price !== undefined && req.body.price !== '') {
      await db.query(`insert into settings(key, value, updated_by) values ('gd_gram_price', to_jsonb($1::numeric), $2)
        on conflict (key) do update set value = excluded.value, updated_at = now(), updated_by = excluded.updated_by`, [money(req.body.price, 'سعر الجرام'), req.user.id]);
    }
    await audit(db, req, 'golddesk.tasks', 'gd_tasks', null, { count: list.length });
  });
  res.json({ ok: true });
});

// ------------------------------------------------------------------ الحركات
/** ما بقي من الباركود عند الجهة في الجولة الحالية (منذ آخر استلام كامل): المسلَّم − المستلم جزئياً */
const STONE_KEYS = ['zircon_g', 'stone_g', 'pearl_g', 'diamond_ct'];
async function holdingOf(db, lot, partyId) {
  const h = (await db.query(`with b as (select coalesce(max(id), 0) b from gd_moves where party_id=$2 and dir='in' and lot=$1 and src_lot is null and voided_at is null)
    select ${['weight', 'pieces', ...STONE_KEYS].map((k) => `coalesce(sum(case when m.dir='out' then m.${k} else -m.${k} end), 0)::float as ${k}`).join(', ')},
      coalesce(sum(m.pieces) filter (where m.dir='out'), 0)::int as out_pieces, count(*) filter (where m.dir='in')::int as parts
    from gd_moves m, b where m.party_id=$2 and m.voided_at is null and m.id > b.b
      and ((m.dir='out' and m.lot=$1) or (m.dir='in' and m.src_lot=$1))`, [lot, partyId])).rows[0];
  const r3 = (v) => Math.round(v * 1000) / 1000;
  const out = { weight: r3(h.weight), pieces: h.out_pieces ? h.pieces : null, parts: h.parts };
  for (const k of STONE_KEYS) out[k] = r3(h[k]);
  out.gross = r3(out.weight + out.zircon_g + out.stone_g + out.pearl_g + r3(out.diamond_ct * 0.2));
  return out;
}

/** حقول الحركة من النموذج (للتسليم/الاستلام وللتعديل خلال 15 دقيقة) */
function parseMoveFields(b, { raw = false } = {}) {
  // أكثر من عيار في نفس الحركة: الوزن = مجموع الأسطر، والعيار الرئيسي = الأول، والتفصيل في details.karats
  let weight, karat, karats = null;
  if (Array.isArray(b.karats) && b.karats.length > 1) {
    if (b.karats.length > 6) throw bad('العيارات كثيرة');
    karats = b.karats.map((x) => ({ karat: optKarat(x?.karat), weight: Number(W(x?.weight, `وزن عيار ${x?.karat ?? ''}`)) }));
    if (karats.some((x) => !x.karat)) throw bad('حدد العيار لكل وزن');
    weight = (Math.round(karats.reduce((a, x) => a + x.weight, 0) * 1000) / 1000).toFixed(3);
    karat = karats[0].karat;
  } else {
    weight = W(b.weight, 'الوزن');
    karat = optKarat(b.karat);
  }
  const pieces = b.pieces === undefined || b.pieces === null || b.pieces === '' ? null : int(b.pieces, 'عدد القطع', { min: 0 });
  const note = str(b.note, 'ملاحظة', { max: 500 });
  // الأحجار (اختيارية): زركون/حجر/لؤلؤ بالجرام، ألماس بالقيراط
  // التفاصيل: اللؤلؤ (خيط/حبات) وأصناف الألماس؛ إن وُجدت فهي مصدر المجموع
  let details = stoneDetails(b.details);
  if (karats) details = { ...(details || {}), karats };
  // «خامات»: تسليم للعامل يُستهلك على دفعات — يُسجل عليه بدون رقم QR (الأرقام للقطع التي تخرج للعميل)
  if (raw) details = { ...(details || {}), raw: true };
  if (details?.pearl) b.pearl_g = (details.pearl.g1 || 0) + (details.pearl.g2 || 0) || b.pearl_g;
  if (details?.diamonds) b.diamond_ct = Math.round(details.diamonds.reduce((a, x) => a + (x.ct || 0), 0) * 1000) / 1000 || b.diamond_ct;
  const stones = [optW(b.zircon_g, 'وزن الزركون'), optW(b.stone_g, 'وزن الحجر'), optW(b.pearl_g, 'وزن اللؤلؤ'), optW(b.diamond_ct, 'قيراط الألماس')].map((v) => (v !== null && Number(v) === 0 ? null : v));
  return { weight, karat, pieces, note, details, stones };
}

/** تسليم للعامل (out = عليه) أو استلام منه (in = له) */
r.post('/moves', requirePerm('golddesk.out', 'golddesk.in'), async (req, res) => {
  const b = req.body;
  const partyId = int(b.party_id, 'العامل');
  const dir = oneOf(b.dir, ['out', 'in'], 'نوع الحركة');
  if (!has(req, dir === 'out' ? 'golddesk.out' : 'golddesk.in')) throw forbidden(dir === 'out' ? 'ليست لديك صلاحية تسليم الذهب للعامل' : 'ليست لديك صلاحية استلام الذهب من العامل');
  const raw = dir === 'out' && !b.ref_id && (b.raw === true || b.raw === 'true');
  const { weight, karat, pieces, note, details, stones } = parseMoveFields(b, { raw });
  const refId = b.ref_id ? int(b.ref_id, 'حركة التسليم') : null;
  const transferTo = b.transfer_to ? int(b.transfer_to, 'المحوَّل إليه') : null;
  if (transferTo) {
    if (dir !== 'in') throw bad('التحويل يكون بعد الاستلام فقط');
    if (transferTo === partyId) throw bad('لا يمكن التحويل لنفس العامل');
    if (!has(req, 'golddesk.out')) throw forbidden('ليست لديك صلاحية تسليم الذهب لعامل آخر');
  }
  const insertMove = async (db, pid, d, { task: wanted, note: nt, ref, lot, srcLot = null, vals = null }) => {
    const p = (await db.query('select p.*, t.name tname, t.loss_pct tloss from gd_parties p left join gd_tasks t on t.id=p.task_id where p.id=$1 for update of p', [pid])).rows[0];
    if (!p) throw notFound('العامل غير موجود');
    if (!p.active) throw conflict(`${p.name} موقوف`);
    let task = wanted || p.tname || null;
    let pct = 0;
    if (task) {
      const t = (await db.query('select name, loss_pct from gd_tasks where name=$1', [task])).rows[0];
      if (!t) throw bad('المهنة غير معروفة');
      task = t.name; pct = Number(t.loss_pct);
    }
    // نسبة خاصة بالعامل/المكينة تتقدم على نسبة المهنة
    if (p.loss_pct !== null) pct = Number(p.loss_pct);
    const v = vals || { weight, karat, pieces, stones, details };
    const m = (await db.query(`insert into gd_moves(party_id, dir, weight, karat, task, loss_pct, pieces, note, created_by, zircon_g, stone_g, pearl_g, diamond_ct, ref_id, lot, details, src_lot)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) returning id`, [pid, d, v.weight, v.karat, task, d === 'in' ? pct : 0, v.pieces, nt, req.user.id, ...v.stones, ref, lot, v.details, srcLot])).rows[0];
    await audit(db, req, d === 'out' ? 'golddesk.out' : 'golddesk.in', 'gd_move', m.id, { party: p.name, weight, karat });
    return (await db.query(`select ${MOVE_COLS}, p.name as party_name, p.name_en as party_name_en, p.kind as party_kind ${MOVE_FROM} join gd_parties p on p.id=m.party_id where m.id=$1`, [m.id])).rows[0];
  };
  const { move, transfer, auto } = await gtx(req, async (db) => {
    // الباركود (lot): يُورث من الحركة الممسوحة، وإلا يصدر رقم جديد
    let lot, srcLot = null, fresh = false, auto = null;
    const partial = dir === 'in' && refId && (b.partial === true || b.partial === 'true');
    if (refId) {
      const r0 = (await db.query('select dir, lot, voided_at from gd_moves where id=$1', [refId])).rows[0];
      if (!r0 || r0.voided_at || !['out', 'in'].includes(r0.dir) || !r0.lot) throw bad('الباركود غير صالح');
      lot = r0.lot;
      await db.query('select pg_advisory_xact_lock(hashtext($1))', [`gdlot:${lot}`]);
      // الباركود يُستلم فقط ممن هو عنده، ولا يُصرف وهو عند جهة أخرى (إلا من عهدة مشرف تلقائياً)
      const at = (await db.query(`select m.dir, m.party_id, p.kind, p.name from gd_moves m join gd_parties p on p.id=m.party_id
        where m.lot=$1 and m.voided_at is null order by m.id desc limit 1`, [lot])).rows[0];
      if (dir === 'in' && !(at?.dir === 'out' && at.party_id === partyId)) {
        throw conflict(at?.dir === 'out' ? `الباركود ليس عند هذه الجهة — هو عند ${at.name}` : 'الباركود مستلم مسبقاً (ليس عند أي عامل أو مكينة)');
      }
      if (dir === 'out' && at?.dir === 'out' && !(at.kind === 'supervisor' && at.party_id !== partyId)) {
        throw conflict(at.party_id === partyId ? `الباركود مصروف على ${at.name} أصلاً` : `الباركود مصروف على ${at.name} — استلمه منه أولاً أو استخدم «استلام وتحويل»`);
      }
      if (partial) {
        // استلام جزئي: الجزء المستلم باركود جديد، والأصلي يبقى عند العامل بالباقي
        const h = await holdingOf(db, lot, partyId);
        if (!(h.weight > 0)) throw bad('لا يوجد باقٍ من هذا الباركود عند هذه الجهة');
        if (Number(weight) >= h.weight - 1e-9 && (h.pieces == null || !pieces || Number(pieces) >= h.pieces)) throw bad('الوزن المستلم يساوي الباقي أو أكثر — استخدم الاستلام الكامل');
        if (h.pieces != null && pieces != null && Number(pieces) > h.pieces) throw bad(`الباقي عند العامل ${h.pieces} قطعة فقط`);
        srcLot = lot; lot = Number((await db.query("select nextval('gd_lot_no') n")).rows[0].n); fresh = true;
      } else if (dir === 'out') {
        // باركود في عهدة مشرف: يُستلم منه تلقائياً بنفس الباقي ثم يُسلَّم للعامل
        const last = (await db.query(`select m.dir, m.party_id, p.kind from gd_moves m join gd_parties p on p.id=m.party_id
          where m.lot=$1 and m.voided_at is null order by m.id desc limit 1`, [lot])).rows[0];
        if (last?.dir === 'out' && last.kind === 'supervisor' && last.party_id !== partyId) {
          const h = await holdingOf(db, lot, last.party_id);
          if (h.weight > 0) {
            const src = (await db.query('select karat, details from gd_moves where id=$1', [refId])).rows[0];
            auto = await insertMove(db, last.party_id, 'in', { task: null, note: 'تحويل من عهدة المشرف', ref: refId, lot,
              vals: { weight: h.weight.toFixed(3), karat: src.karat, pieces: h.pieces, stones: STONE_KEYS.map((k) => (h[k] > 0 ? h[k].toFixed(3) : null)), details: src.details } });
          }
        }
      }
    } else if (raw) { lot = null; fresh = true; } else { lot = Number((await db.query("select nextval('gd_lot_no') n")).rows[0].n); fresh = true; }
    const mv = await insertMove(db, partyId, dir, { task: str(b.task, 'المهنة', { max: 60 }), note, ref: refId, lot, srcLot });
    mv.fresh = fresh;
    await diamondStock(db, req, mv, details, { fromStock: dir === 'out' && !refId, back: b.diamond_return === true || b.diamond_return === 'true' });
    // «استلم وحوّل»: نفس الوزن ونفس الباركود يُسلَّم مباشرة لعامل/مكينة أخرى
    const tr = transferTo ? await insertMove(db, transferTo, 'out', { task: null, note: `${note ? `${note} — ` : ''}محوّل من ${mv.party_name}`, ref: mv.id, lot }) : null;
    return { move: mv, transfer: tr, auto };
  });
  res.json({ move, transfer, auto, party: await partyRow(pool, partyId) });
});

/** تعديل حركة تسليم/استلام: لصاحبها خلال 15 دقيقة، أو للإدارة (العامل والباركود لا يتغيران) */
r.put('/moves/:id', requirePerm('golddesk.out', 'golddesk.in', 'golddesk.void'), async (req, res) => {
  const id = int(req.params.id);
  const out = await gtx(req, async (db) => {
    const m = (await db.query('select * from gd_moves where id=$1 for update', [id])).rows[0];
    if (!m) throw notFound('الحركة غير موجودة');
    if (m.voided_at) throw conflict('الحركة ملغاة');
    if (!['out', 'in'].includes(m.dir) || m.closing_id) throw conflict('هذه الحركة لا تُعدَّل');
    // مثل الإلغاء: صاحب الحركة خلال 15 دقيقة، أو من لديه صلاحية الإدارة (golddesk.void) في أي وقت
    const own = m.created_by === req.user.id && Date.now() - new Date(m.created_at).getTime() <= 15 * 60 * 1000;
    if (!own && !has(req, 'golddesk.void')) throw forbidden(m.created_by === req.user.id ? 'انتهت مهلة التعديل (15 دقيقة) — اطلب من الإدارة' : 'التعديل متاح لمن سجّل الحركة خلال 15 دقيقة، أو للإدارة');
    const b = { ...req.body };
    const f = parseMoveFields(b, { raw: !!m.details?.raw });
    // الألماس المربوط بالمخزون لا يُعدَّل هنا
    const linked = (await db.query("select 1 from stone_movements sm where gd_move_id=$1 and kind <> 'reversal' and not exists (select 1 from stone_movements r where r.reverses_id=sm.id) limit 1", [id])).rowCount;
    const same = (x, y) => Math.abs(Number(x || 0) - Number(y || 0)) < 1e-9;
    if (linked && (!same(f.stones[3], m.diamond_ct) || JSON.stringify(f.details?.diamonds || null) !== JSON.stringify(m.details?.diamonds || null)))
      throw conflict('الألماس مربوط بمخزون الألماس — لتعديله ألغِ الحركة وسجّلها من جديد');
    let task = m.task, pct = Number(m.loss_pct || 0);
    if (b.task !== undefined && (b.task || null) !== m.task) {
      const p = (await db.query('select loss_pct from gd_parties where id=$1', [m.party_id])).rows[0];
      task = null; pct = 0;
      if (b.task) {
        const t = (await db.query('select name, loss_pct from gd_tasks where name=$1', [str(b.task, 'المهنة', { max: 60 })])).rows[0];
        if (!t) throw bad('المهنة غير معروفة');
        task = t.name; pct = Number(t.loss_pct);
      }
      if (p?.loss_pct !== null && p?.loss_pct !== undefined) pct = Number(p.loss_pct);
    }
    await db.query(`update gd_moves set weight=$2, karat=$3, pieces=$4, note=$5, zircon_g=$6, stone_g=$7, pearl_g=$8, diamond_ct=$9, details=$10, task=$11, loss_pct=$12 where id=$1`,
      [id, f.weight, f.karat, f.pieces, f.note, ...f.stones, f.details, task, m.dir === 'in' ? pct : 0]);
    await audit(db, req, 'golddesk.edit', 'gd_move', id, { before: { weight: m.weight, karat: m.karat, pieces: m.pieces, note: m.note, zircon_g: m.zircon_g, stone_g: m.stone_g, pearl_g: m.pearl_g, diamond_ct: m.diamond_ct, task: m.task },
      after: { weight: f.weight, karat: f.karat, pieces: f.pieces, note: f.note, stones: f.stones, task } });
    return (await db.query(`select ${MOVE_COLS}, p.name as party_name, p.name_en as party_name_en, p.kind as party_kind ${MOVE_FROM} join gd_parties p on p.id=m.party_id where m.id=$1`, [id])).rows[0];
  });
  res.json({ move: out, party: await partyRow(pool, out.party_id) });
});

/** إلغاء حركة خاطئة (لا حذف): صاحب الحركة خلال 15 دقيقة، أو من لديه صلاحية الإدارة */
r.post('/moves/:id/void', requirePerm('golddesk.out', 'golddesk.in', 'golddesk.void'), async (req, res) => {
  const id = int(req.params.id);
  const reason = str(req.body.reason, 'سبب الإلغاء', { required: true, max: 300 });
  const out = await gtx(req, async (db) => {
    const m = (await db.query('select * from gd_moves where id=$1 for update', [id])).rows[0];
    if (!m) throw notFound('الحركة غير موجودة');
    if (m.voided_at) throw conflict('الحركة ملغاة مسبقاً');
    if (m.closing_id) throw conflict('لا يمكن إلغاء تسوية جرد');
    const own = m.created_by === req.user.id && Date.now() - new Date(m.created_at).getTime() < 15 * 60 * 1000;
    if (!own && !has(req, 'golddesk.void')) throw forbidden('إلغاء الحركة متاح لصاحبها خلال 15 دقيقة، أو للإدارة');
    await db.query('update gd_moves set voided_at=now(), voided_by=$2, void_reason=$3 where id=$1', [id, req.user.id, reason]);
    // عكس أثرها على مخزون الألماس
    for (const sm of (await db.query("select * from stone_movements m where gd_move_id=$1 and kind <> 'reversal' and not exists (select 1 from stone_movements r where r.reverses_id=m.id)", [id])).rows) {
      await db.query(`insert into stone_movements(lot_id, kind, carats, count, reverses_id, gd_party_id, gd_move_id, note, created_by) values ($1,'reversal',$2,$3,$4,$5,$6,$7,$8)`,
        [sm.lot_id, sm.carats, sm.count, sm.id, sm.gd_party_id, id, `إلغاء حركة الذهب: ${reason}`, req.user.id]);
    }
    await audit(db, req, 'golddesk.void', 'gd_move', id, { no: m.no, weight: m.weight, dir: m.dir, reason });
    return m.party_id;
  });
  res.json({ ok: true, party: await partyRow(pool, out) });
});

/** إرجاع حركة ملغاة (للإدارة): تعود كما كانت، ويُعاد أثرها على مخزون الألماس؛ يُرفض إن كان يُفسد تسلسل الباركود */
r.post('/moves/:id/unvoid', requirePerm('golddesk.void'), async (req, res) => {
  const id = int(req.params.id);
  const out = await gtx(req, async (db) => {
    const m = (await db.query('select * from gd_moves where id=$1 for update', [id])).rows[0];
    if (!m) throw notFound('الحركة غير موجودة');
    if (!m.voided_at) throw conflict('الحركة ليست ملغاة');
    if (!['out', 'in'].includes(m.dir)) throw conflict('يمكن إرجاع حركات التسليم والاستلام فقط');
    if (m.lot) await db.query('select pg_advisory_xact_lock(hashtext($1))', [`gdlot:${m.lot}`]);
    const before = m.lot ? (await lotErrors(db)).filter((e) => e.lot === m.lot).length : 0;
    await db.query('update gd_moves set voided_at=null, voided_by=null, void_reason=null where id=$1', [id]);
    if (m.lot) {
      const errs = (await lotErrors(db)).filter((e) => e.lot === m.lot);
      if (errs.length > before) {
        const e = errs.find((x) => x.move_id === id) || errs[0];
        throw conflict(e.type === 'wrong_receive' ? `لا يمكن الإرجاع: الباركود وقتها كان عند ${e.actual.name} وليس ${e.recorded.name}`
          : e.type === 'double_receive' ? 'لا يمكن الإرجاع: الباركود مستلم بحركة أخرى' : `لا يمكن الإرجاع: الباركود مصروف على ${e.actual?.name || 'جهة أخرى'} في نفس الوقت`);
      }
    }
    // إعادة أثر الألماس: نسخة جديدة من كل حركة ألماس عكسها الإلغاء
    for (const sm of (await db.query(`select o.* from stone_movements o where o.gd_move_id=$1 and o.kind <> 'reversal'
        and exists (select 1 from stone_movements r where r.reverses_id=o.id)`, [id])).rows) {
      await db.query(`insert into stone_movements(lot_id, kind, carats, count, gd_party_id, gd_move_id, note, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [sm.lot_id, sm.kind, sm.carats, sm.count, sm.gd_party_id, id, `${sm.note || ''} — إرجاع الحركة الملغاة`, req.user.id]);
    }
    await audit(db, req, 'golddesk.unvoid', 'gd_move', id, { no: m.no, weight: m.weight, dir: m.dir, was_reason: m.void_reason });
    return m.party_id;
  });
  res.json({ ok: true, party: await partyRow(pool, out) });
});

/** البحث برقم الحركة أو بمسح الباركود (G10327) */
r.get('/moves/lookup', USE, async (req, res) => {
  const code = normalizeScan(req.query.code).toUpperCase();
  const sel = `select ${MOVE_COLS}, p.name as party_name, p.name_en as party_name_en, p.kind as party_kind ${MOVE_FROM} join gd_parties p on p.id=m.party_id`;
  let m;
  const legacy = code.match(/^G-?(\d{3,9})$/);
  if (legacy) m = await one(`${sel} where m.no=$1`, [Number(legacy[1])]);
  else {
    // رقم القطعة (QR: GD-000001، أو الرقم فقط): آخر حركة سارية عليه (عند من هي الآن)
    const mm = code.match(/^(?:GD-?)?(\d{1,9})$/);
    if (!mm) throw bad('رمز غير صالح');
    m = await one(`${sel} where m.lot=$1 and m.voided_at is null order by m.id desc limit 1`, [Number(mm[1])]);
    // كل حركاته ملغاة: تُعرض آخر حركة ملغاة (يمكن إرجاعها من الكشف)
    if (!m) m = await one(`${sel} where m.lot=$1 order by m.id desc limit 1`, [Number(mm[1])]);
  }
  if (!m) throw notFound(`لا توجد حركة بالباركود ${code}`);
  if (m.dir === 'out' && m.lot && !m.voided_at) m.holding = await holdingOf(pool, m.lot, m.party_id);
  res.json(m);
});

/** عهدة المشرف للباركود العام: جهة خاصة به تُنشأ عند أول استخدام */
r.get('/my-party', requirePerm('golddesk.out'), async (req, res) => {
  let p = await one("select id from gd_parties where user_id=$1 and kind='supervisor'", [req.user.id]);
  if (!p) {
    const name = `عهدة ${req.user.full_name || req.user.username}`;
    p = await one("insert into gd_parties(name, kind, user_id) values ($1,'supervisor',$2) on conflict do nothing returning id", [name, req.user.id])
      || await one('select id from gd_parties where lower(name)=lower($1)', [name]);
    if (p) await pool.query("update gd_parties set kind='supervisor', user_id=$2 where id=$1", [p.id, req.user.id]);
  }
  res.json(await partyRow(pool, p.id));
});

/** كشف عجز العمال بالباركود (للإدارة): لكل استلام كامل لباركود = المسلَّم في الجولة − المستلم (الأجزاء + الأخير) */
r.get('/loss', requirePerm('golddesk.loss'), async (req, res) => {
  const from = dateArg(req.query.from, 'من'), to = dateArg(req.query.to, 'إلى');
  const party = req.query.party ? int(req.query.party, 'العامل') : null;
  const rows = await many(`select c.id, c.no, c.lot, c.party_id, p.name as party_name, p.kind as party_kind, c.task, c.loss_pct::float, c.created_at, c.pieces, c.note,
      x.out_w::float, x.in_w::float, x.parts, x.first_at, x.out_pieces
    from gd_moves c join gd_parties p on p.id=c.party_id
    cross join lateral (select coalesce(max(id), 0) b from gd_moves z where z.party_id=c.party_id and z.dir='in' and z.lot=c.lot and z.src_lot is null and z.voided_at is null and z.id < c.id) bb
    cross join lateral (select coalesce(sum(y.weight) filter (where y.dir='out' and y.lot=c.lot), 0) out_w,
        coalesce(sum(y.weight) filter (where y.dir='in' and y.src_lot=c.lot), 0) + c.weight in_w,
        count(*) filter (where y.dir='in' and y.src_lot=c.lot)::int parts, min(y.created_at) filter (where y.dir='out') first_at,
        sum(y.pieces) filter (where y.dir='out' and y.lot=c.lot)::int out_pieces
      from gd_moves y where y.party_id=c.party_id and y.voided_at is null and y.id > bb.b and y.id <= c.id and (y.lot=c.lot or y.src_lot=c.lot)) x
    where c.dir='in' and c.lot is not null and c.src_lot is null and c.voided_at is null and p.kind <> 'supervisor' and x.out_w > 0
      and ($1::date is null or ${LOCAL('c.created_at')}::date >= $1::date) and ($2::date is null or ${LOCAL('c.created_at')}::date <= $2::date)
      and ($3::int is null or c.party_id = $3)
    order by c.created_at desc limit 2000`, [from, to, party]);
  const r3 = (v) => Math.round(v * 1000) / 1000;
  for (const x of rows) {
    x.loss = r3(x.out_w - x.in_w);
    x.loss_pct_actual = x.out_w ? Math.round((x.loss / x.out_w) * 10000) / 100 : 0;
    x.allowed = r3((x.in_w * (x.loss_pct || 0)) / 100);
    x.excess = r3(x.loss - x.allowed);
  }
  const by = new Map();
  for (const x of rows) {
    const t = by.get(x.party_id) || { party_id: x.party_id, party_name: x.party_name, count: 0, out_w: 0, in_w: 0, loss: 0, allowed: 0, excess: 0 };
    t.count++; for (const k of ['out_w', 'in_w', 'loss', 'allowed', 'excess']) t[k] = r3(t[k] + x[k]);
    by.set(x.party_id, t);
  }
  res.json({ rows, parties: [...by.values()].sort((a, b) => b.loss - a.loss) });
});

/** قائمة الباركودات (القطع): آخر حالة لكل قطعة، مع فلتر «عند العمال/مستلمة/الكل» والبحث بالرقم أو الاسم أو الملاحظة */
r.get('/lots', USE, async (req, res) => {
  const status = oneOf(req.query.status || 'open', ['open', 'done', 'all'], 'الحالة');
  const q = String(req.query.q || '').trim().replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/^GD-?/i, '');
  const num = /^\d{1,9}$/.test(q) ? Number(q) : null;
  const sort = oneOf(req.query.sort || 'desc', ['asc', 'desc', 'recent'], 'الترتيب');
  const rows = await many(`with l as (
      select lot, max(id) filter (where voided_at is null) last_id, min(id) filter (where voided_at is null) first_id, count(*) filter (where voided_at is null)::int as moves
      from gd_moves where lot is not null group by lot)
    select l.lot, l.moves, f.created_at as first_at, f.note, f.pieces,
      (select g.stage from gd_lot_stages g where g.lot = l.lot order by g.id desc limit 1) as stage,
      m.id, m.dir, m.party_id, p.name as party_name, p.kind as party_kind, m.task, m.karat, m.details, m.weight::float, m.gross::float,
      m.zircon_g::float, m.stone_g::float, m.pearl_g::float, m.diamond_ct::float, m.created_at as last_at
    from l join gd_moves m on m.id = l.last_id join gd_moves f on f.id = l.first_id join gd_parties p on p.id = m.party_id
    where ($1 = 'all' or ($1 = 'open') = (m.dir = 'out'))
      and ($2 = '' or l.lot = $3::int or p.name ilike '%' || $2 || '%' or coalesce(f.note, '') ilike '%' || $2 || '%'
           or exists (select 1 from gd_moves x join gd_parties xp on xp.id = x.party_id where x.lot = l.lot and x.voided_at is null and xp.name ilike '%' || $2 || '%'))
    order by case when $4 = 'recent' then extract(epoch from m.created_at) end desc nulls last, case when $4 = 'desc' then l.lot end desc nulls last, l.lot
    limit 1000`, [status, q, num, sort]);
  const open = (await one(`select count(*)::int n, coalesce(sum(m.gross), 0)::float g from (select max(id) filter (where voided_at is null) id from gd_moves where lot is not null group by lot) l
    join gd_moves m on m.id = l.id where m.dir = 'out'`));
  res.json({ rows, open });
});

/** تتبع القطعة برقمها: كل الحركات بالترتيب (المراحل بين العمال والمكائن) وعند من هي الآن */
r.get('/lots/:lot', USE, async (req, res) => {
  const lot = int(req.params.lot, 'رقم القطعة');
  const moves = await many(`select ${MOVE_COLS}, p.name as party_name, p.name_en as party_name_en, p.kind as party_kind ${MOVE_FROM} join gd_parties p on p.id=m.party_id
    where m.lot=$1 or m.src_lot=$1 order by m.id`, [lot]);
  if (!moves.length) throw notFound(`لا توجد قطعة بالرقم ${String(lot).padStart(6, '0')}`);
  const live = moves.filter((m) => !m.voided_at && m.lot === lot);
  const last = live[live.length - 1] || null;
  if (last?.dir === 'out') last.holding = await holdingOf(pool, lot, last.party_id);
  const stages = await many(`select g.id, g.stage, g.created_at, u.full_name as by_name from gd_lot_stages g left join users u on u.id=g.created_by
    where g.lot=$1 order by g.id desc`, [lot]);
  res.json({ lot, moves, last, holder: last?.dir === 'out' ? { id: last.party_id, name: last.party_name, kind: last.party_kind } : null, stage: stages[0] || null, stages });
});

/** تغيير مرحلة القطعة: يُسجَّل من غيّرها ومتى */
r.post('/lots/:lot/stage', requirePerm('golddesk.out', 'golddesk.in'), async (req, res) => {
  const lot = int(req.params.lot, 'رقم القطعة');
  const stage = oneOf(req.body.stage, ['made', 'checked', 'ready'], 'المرحلة');
  if (!(await one('select 1 from gd_moves where lot=$1 limit 1', [lot]))) throw notFound('القطعة غير موجودة');
  const row = await gtx(req, async (db) => {
    const g = (await db.query('insert into gd_lot_stages(lot, stage, created_by) values ($1,$2,$3) returning id', [lot, stage, req.user.id])).rows[0];
    await audit(db, req, 'golddesk.stage', 'gd_lot', lot, { stage });
    return g;
  });
  res.json(await one(`select g.id, g.stage, g.created_at, u.full_name as by_name from gd_lot_stages g left join users u on u.id=g.created_by where g.id=$1`, [row.id]));
});

/** حركات يوم واحد لكل العمال */
r.get('/moves', USE, async (req, res) => {
  const day = dateArg(req.query.day, 'التاريخ');
  res.json(await many(`select ${MOVE_COLS}, p.name as party_name, p.kind as party_kind ${MOVE_FROM} join gd_parties p on p.id=m.party_id
    where ${LOCAL('m.created_at')}::date = coalesce($1::date, ${TODAY}) order by m.id desc`, [day]));
});

/** كشف حساب عامل: الرصيد السابق + الحركات بالرصيد الجاري + الإجماليات + الجرد */
async function statement(db, id, from, to) {
  const party = await partyRow(db, id);
  const opening = Number((await db.query(`select coalesce(sum(${DELTA}), 0) v from gd_moves m where m.party_id=$1 and m.voided_at is null
    and ($2::date is not null and ${LOCAL('m.created_at')}::date < $2::date)`, [id, from])).rows[0].v);
  const moves = (await db.query(`select ${MOVE_COLS} ${MOVE_FROM} where m.party_id=$1
    and ($2::date is null or ${LOCAL('m.created_at')}::date >= $2::date) and ($3::date is null or ${LOCAL('m.created_at')}::date <= $3::date)
    order by m.created_at, m.id`, [id, from, to])).rows;
  let bal = opening;
  const tot = { out: 0, in: 0, normal: 0, adjust: 0 };
  const STONES = ['zircon_g', 'stone_g', 'pearl_g', 'diamond_ct'];
  const stonesOut = Object.fromEntries(STONES.map((k) => [k, 0])), stonesIn = Object.fromEntries(STONES.map((k) => [k, 0]));
  for (const m of moves) {
    if (m.voided_at) { m.balance = null; continue; }
    const d = m.dir === 'out' ? m.weight : m.dir === 'in' ? -m.weight : m.weight;
    bal = Math.round((bal + d) * 1000) / 1000;
    m.balance = bal;
    if (m.dir === 'out') tot.out += m.weight;
    else if (m.dir === 'in') { tot.in += m.weight; tot.normal += (m.weight * m.loss_pct) / 100; } else tot.adjust += m.weight;
    for (const k of STONES) if (m[k]) { if (m.dir === 'out') stonesOut[k] += m[k]; else if (m.dir === 'in') stonesIn[k] += m[k]; }
  }
  for (const k of Object.keys(tot)) tot[k] = Math.round(tot[k] * 1000) / 1000;
  const r3 = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Math.round(v * 1000) / 1000]));
  // رصيد الأحجار عند العامل (كل الفترات): المسلَّم − المستلم
  const sb = (await db.query(`select ${STONES.map((k) => `coalesce(sum(case m.dir when 'out' then m.${k} when 'in' then -m.${k} else 0 end), 0)::float as ${k}`).join(', ')}
    from gd_moves m where m.party_id=$1 and m.voided_at is null`, [id])).rows[0];
  tot.stones_out = r3(stonesOut); tot.stones_in = r3(stonesIn);
  const closings = (await db.query(`select c.*, c.balance::float, c.counted::float, c.shortage::float, c.normal::float, c.abnormal::float, c.price::float, c.amount::float,
      u.full_name as by_name from gd_closings c left join users u on u.id=c.created_by where c.party_id=$1 order by c.id desc limit 24`, [id])).rows;
  return { party, opening, closing: bal, moves, totals: tot, closings, stones_balance: r3(sb) };
}

r.get('/parties/:id/statement', USE, async (req, res) => {
  res.json(await statement(pool, int(req.params.id), dateArg(req.query.from, 'من'), dateArg(req.query.to, 'إلى')));
});

const DIRS = { out: 'تسليم (عليه)', in: 'استلام (له)', opening: 'رصيد افتتاحي', adjust: 'تسوية جرد' };
r.get('/parties/:id/statement.xlsx', USE, async (req, res) => {
  const from = dateArg(req.query.from, 'من'), to = dateArg(req.query.to, 'إلى');
  const s = await statement(pool, int(req.params.id), from, to);
  const fmt = (d) => new Date(d).toLocaleString('en-GB', { timeZone: 'Asia/Riyadh', hour12: false }).replace(',', '');
  const rows = s.moves.map((m) => ({ ...m, at: fmt(m.created_at), kind: DIRS[m.dir], code: m.lot ? String(m.lot).padStart(6, '0') : '', from_code: m.src_lot ? String(m.src_lot).padStart(6, '0') : '', o: m.dir === 'out' ? m.weight : m.dir !== 'in' && m.weight > 0 ? m.weight : '',
    i: m.dir === 'in' ? m.weight : m.dir !== 'out' && m.weight < 0 ? -m.weight : '', gross: (m.dir === 'out' || m.dir === 'in') && m.gross !== m.weight ? m.gross : '', st: m.voided_at ? `ملغاة: ${m.void_reason || ''}` : '' }));
  await sendXlsx(res, `كشف ${s.party.name}`, [['الرقم', 'no'], ['الباركود', 'code'], ['جزء من باركود', 'from_code'], ['التاريخ', 'at'], ['الحركة', 'kind'], ['عليه ذهب (تسليم)', 'o'], ['له ذهب (استلام)', 'i'], ['الرصيد (ذهب)', 'balance'], ['الوزن مع الأحجار', 'gross'],
    ['العيار', 'karat'], ['المهنة', 'task'], ['عدد القطع', 'pieces'], ['زركون (جم)', 'zircon_g'], ['حجر (جم)', 'stone_g'], ['لؤلؤ (جم)', 'pearl_g'], ['ألماس (قيراط)', 'diamond_ct'], ['ملاحظة', 'note'], ['بواسطة', 'by_name'], ['الحالة', 'st']], rows, `gold-statement-${s.party.id}.xlsx`, {
    downloadName: `كشف-${s.party.name}.xlsx`,
    info: [['العامل', s.party.name], ['الفترة', `${from || 'البداية'} — ${to || 'اليوم'}`], ['الرصيد السابق', s.opening], ['إجمالي عليه', s.totals.out], ['إجمالي له', s.totals.in],
      ['الرصيد الحالي', s.closing], ['العجز الطبيعي للفترة', s.totals.normal]],
  });
});

// ------------------------------------------------------------------ الجرد
r.post('/parties/:id/close', CLOSE, async (req, res) => {
  const id = int(req.params.id);
  const counted = W(req.body.counted, 'الذهب الموجود عند العامل', { allowZero: true });
  const note = str(req.body.note, 'ملاحظة', { max: 500 });
  const out = await gtx(req, async (db) => {
    await db.query('select 1 from gd_parties where id=$1 for update', [id]);
    const p = await partyRow(db, id);
    const price = req.body.price !== undefined && req.body.price !== '' ? Number(money(req.body.price, 'سعر الجرام')) : await gramPrice(db);
    const balance = Math.round(p.balance * 1000) / 1000;
    const normal = Math.round(p.normal * 1000) / 1000;
    const shortage = Math.round((balance - Number(counted)) * 1000) / 1000;
    const abnormal = Math.round((shortage - normal) * 1000) / 1000;
    const amount = abnormal > 0 ? Math.round(abnormal * price * 100) / 100 : 0;
    const c = (await db.query(`insert into gd_closings(party_id, since, balance, counted, shortage, normal, abnormal, price, amount, note, created_by)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id`, [id, p.last_close_at, balance, counted, shortage, normal, abnormal, price, amount, note, req.user.id])).rows[0];
    // الرصيد يصبح الموجود فعلياً: تسوية بالفارق
    if (shortage !== 0) {
      await db.query(`insert into gd_moves(party_id, dir, weight, note, closing_id, created_by) values ($1,'adjust',$2,$3,$4,$5)`,
        [id, -shortage, `تسوية جرد: ${shortage > 0 ? 'عجز' : 'زيادة'} ${Math.abs(shortage).toFixed(3)} جم`, c.id, req.user.id]);
    }
    await audit(db, req, 'golddesk.close', 'gd_party', id, { balance, counted, shortage, normal, abnormal, amount });
    return { id: c.id, balance, counted: Number(counted), shortage, normal, abnormal, price, amount };
  });
  res.json({ closing: out, party: await partyRow(pool, id) });
});

/** تقرير الجرد لكل العمال (مثل ورقة «جرد العمال») */
r.get('/closings', USE, async (req, res) => {
  const month = req.query.month && /^\d{4}-\d{2}$/.test(req.query.month) ? `${req.query.month}-01` : null;
  res.json(await many(`select c.id, c.party_id, p.name as party_name, p.kind, c.created_at, c.balance::float, c.counted::float, c.shortage::float, c.normal::float,
      c.abnormal::float, c.price::float, c.amount::float, c.note, u.full_name as by_name
    from gd_closings c join gd_parties p on p.id=c.party_id left join users u on u.id=c.created_by
    where ($1::date is null or date_trunc('month', ${LOCAL('c.created_at')})::date = $1::date) order by c.id desc limit 500`, [month]));
});

// ------------------------------------------------------------------ استيراد الأرصدة من ملف الإكسل الحالي
const sheetUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 },
  fileFilter: (_req, f, cb) => (/\.xlsx$/i.test(f.originalname) ? cb(null, true) : cb(bad('ارفع ملف Excel بصيغة xlsx'))) });

const cellVal = (v) => { if (v && typeof v === 'object' && !(v instanceof Date)) v = v.result ?? v.text ?? (v.richText ? v.richText.map((t) => t.text).join('') : null); return v; };
const num = (v) => { v = cellVal(v); if (typeof v === 'number') return v; const s = String(v ?? '').trim().replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace('٫', '.').replace(/,/g, ''); return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : null; };
const txt = (v) => { v = cellVal(v); return v == null ? '' : String(v).trim(); };

/** يقرأ كل ورقة فيها عمود «عليه/عليها» و«له/لها»: الرصيد = مجموع عليه − مجموع له (قراءة متدفقة سريعة للملفات الكبيرة) */
/** تطبيع الاسم للمقارنة: الهمزات والتاء المربوطة والياء والمسافات */
const normName = (x) => String(x || '').trim().toLowerCase().replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/[ىئ]/g, 'ي').replace(/ؤ/g, 'و').replace(/^ال/, '').replace(/\s+/g, ' ');
function lev(a, b) {
  const m = a.length, n = b.length; if (!m) return n; if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) { const cur = [i]; for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = cur; }
  return prev[n];
}
/** أقرب الأسماء الموجودة لاسم جديد (نفس النوع) */
function similar(name, kind, parties) {
  const a = normName(name), a1 = a.split(' ')[0];
  return parties.filter((p) => p.kind === kind).map((p) => {
    const b = normName(p.name), b1 = b.split(' ')[0];
    let d = lev(a, b);
    if (a1.length >= 3 && (a1 === b1 || lev(a1, b1) <= 1)) d = Math.min(d, a1 === b1 ? 0.5 : 1);
    return { id: p.id, name: p.name, d };
  }).filter((x) => x.d <= Math.max(1, Math.floor(a.length / 4)) || x.d <= 1).sort((x, y) => x.d - y.d).slice(0, 3);
}

/** قارئ ExcelJS المتدفق يتعثر أحياناً (حسب التوقيت) إذا وصلت ورقة قبل بيانات المصنف: نعيد المحاولة */
export async function parseLedgerWorkbook(buffer, taskNames) {
  for (let i = 0; ; i++) {
    try { return await parseLedgerOnce(buffer, taskNames); } catch (e) {
      if (i >= 4 || !(e instanceof TypeError) || !/sheets/.test(e.message)) throw e;
    }
  }
}

async function parseLedgerOnce(buffer, taskNames) {
  const reader = new ExcelJS.stream.xlsx.WorkbookReader(Readable.from(buffer), { sharedStrings: 'cache', worksheets: 'emit', hyperlinks: 'ignore', styles: 'ignore', entries: 'emit' });
  const out = [];
  for await (const ws of reader) {
    let head = null, machine = false, hasTask = false, i2 = null, j2 = '', a1 = '';
    let sumOut = 0, sumIn = 0, rows = 0, skip = false, summary = false, sum = null, decided = false;
    const tasks = new Map();
    for await (const row of ws) {
      if (skip) continue;
      const n = row.number;
      if (!decided) {
        decided = true;
        const b1 = n === 1 ? txt(row.getCell(2).value) : '', c1 = n === 1 ? txt(row.getCell(3).value) : '';
        if (!/^علي(ه|ها)/.test(b1) || !/^(له|لها)/.test(c1)) { summary = true; }
        else { head = true; machine = /عليها/.test(b1); hasTask = /المهنة/.test(txt(row.getCell(4).value)); a1 = txt(row.getCell(1).value); continue; }
      }
      if (summary) {
        // ملف مختصر: عمود «اسم العامل/اسم المكينة» وبجانبه الرصيد، ويتوقف عند «الاجمالي»
        if (n > 3000) { skip = true; continue; }
        const vals = row.values || [];
        for (let c = 1; c < vals.length; c++) {
          const t = txt(vals[c]);
          if (/^اسم\s*(ال)?(عامل|مكينة|ماكينة|مكينه|ماكينه)/.test(t)) { sum = { col: c, kind: /عامل/.test(t) ? 'worker' : 'machine' }; break; }
        }
        if (!sum || txt(vals[sum.col]).startsWith('اسم')) continue;
        const nm = txt(vals[sum.col]).replace(/\s+/g, ' ');
        if (!nm || /^(ال)?[اإ]جمال[يى]/.test(nm)) continue;
        const bal = num(vals[sum.col + 1]);
        if (bal === null || bal === undefined || !Number.isFinite(Number(bal))) continue;
        out.push({ key: `${ws.name}:${nm}`, sheet: ws.name, name: nm, full_name: null, kind: sum.kind, task: null, loss_pct: null, rows: 1, summary: true,
          out: Math.max(Number(bal), 0), in: Math.max(-Number(bal), 0), balance: Math.round(Number(bal) * 1000) / 1000 });
        continue;
      }
      if (!head) { skip = true; continue; }
      if (n === 2) { i2 = num(row.getCell(9).value); j2 = txt(row.getCell(10).value); continue; }
      const o = num(row.getCell(2).value), x = num(row.getCell(3).value);
      if (o) sumOut += o;
      if (x) sumIn += x;
      if (o || x) rows++;
      if (hasTask) { const t = txt(row.getCell(4).value); if (t) tasks.set(t, (tasks.get(t) || 0) + 1); }
    }
    if (!head || !rows) continue;
    const top = [...tasks.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
    // نسبة العجز التقريبية للمكائن مكتوبة في الخانة I2 (كسر عشري)
    const lossPct = machine && i2 && /العجز/.test(j2) ? Math.round(i2 * 100 * 1000) / 1000 : null;
    out.push({
      key: ws.name, sheet: ws.name, name: ws.name.trim(), full_name: a1 || null, kind: machine ? 'machine' : 'worker',
      task: top && taskNames.includes(top.trim()) ? top.trim() : null, loss_pct: lossPct, rows,
      out: Math.round(sumOut * 1000) / 1000, in: Math.round(sumIn * 1000) / 1000, balance: Math.round((sumOut - sumIn) * 1000) / 1000,
    });
  }
  return out;
}

/** تصفير كل العمليات (الحركات والجرد)، واختيارياً العمال والمكائن؛ تُحفظ نسخة كاملة في gd_resets قبل الحذف */
/** تصحيح العمليات القديمة: قبل «الوزن الإجمالي من الميزان» كان المشرف يكتب وزن الميزان (ذهب + أحجار) في خانة الوزن.
 *  التصحيح: وزن الذهب = الوزن − (زركون + حجر + لؤلؤ + ألماس × 0.2)، مرة واحدة لكل حركة (يُحفظ الوزن القديم في details.gold_fix) */
const STONE_G = `(coalesce(m.zircon_g,0) + coalesce(m.stone_g,0) + coalesce(m.pearl_g,0) + round(coalesce(m.diamond_ct,0) * 0.2, 3))`;
const FIX_WHERE = `m.dir in ('out','in') and m.voided_at is null and m.closing_id is null and not (coalesce(m.details,'{}'::jsonb) ? 'gold_fix') and ${STONE_G} > 0 and m.weight > ${STONE_G}`;
r.get('/fix-gold/preview', requirePerm('golddesk.reset'), async (req, res) => {
  const before = req.query.before ? new Date(String(req.query.before)) : null;
  if (before && Number.isNaN(before.getTime())) throw bad('التاريخ غير صالح');
  res.json(await many(`select m.id, m.no, m.dir, m.lot, m.created_at, p.name as party_name, m.weight::float, ${STONE_G}::float as stones,
      (m.weight - ${STONE_G})::float as gold, m.zircon_g::float, m.stone_g::float, m.pearl_g::float, m.diamond_ct::float
    from gd_moves m join gd_parties p on p.id=m.party_id where ${FIX_WHERE} and ($1::timestamptz is null or m.created_at < $1) order by m.created_at`, [before]));
});
/** فحص تسلسل كل باركود: استلام من جهة ليس عندها، أو صرف وهو عند جهة أخرى (أخطاء قبل منع ذلك) */
async function lotErrors(db) {
  const rows = (await db.query(`select m.id, m.lot, m.dir, m.src_lot, m.party_id, m.weight::float, m.created_at, p.name, p.kind, u.full_name as by_name
    from gd_moves m join gd_parties p on p.id=m.party_id left join users u on u.id=m.created_by
    where m.lot is not null and m.voided_at is null order by m.lot, m.id`)).rows;
  const out = [];
  let lot = null, holder = null;
  for (const m of rows) {
    if (m.lot !== lot) { lot = m.lot; holder = null; if (m.dir === 'in') continue; } // باركود يبدأ باستلام (جديد أو جزئي)
    if (m.dir === 'in') {
      if (!holder || holder.party_id !== m.party_id) {
        out.push({ type: holder ? 'wrong_receive' : 'double_receive', move_id: m.id, lot: m.lot, weight: m.weight, at: m.created_at, by_name: m.by_name,
          recorded: { id: m.party_id, name: m.name, kind: m.kind }, actual: holder ? { id: holder.party_id, name: holder.name, kind: holder.kind } : null,
          fixable: !!holder });
      }
      holder = null;
    } else {
      if (holder && holder.party_id !== m.party_id && holder.kind !== 'supervisor') {
        out.push({ type: 'deliver_while_held', move_id: m.id, lot: m.lot, weight: m.weight, at: m.created_at, by_name: m.by_name,
          recorded: { id: m.party_id, name: m.name, kind: m.kind }, actual: { id: holder.party_id, name: holder.name, kind: holder.kind }, fixable: false });
      }
      holder = m;
    }
  }
  return out;
}

r.get('/lot-errors', requirePerm('golddesk.reset'), async (_req, res) => res.json(await lotErrors(pool)));

/** تصحيح «استلام من جهة ليس عندها الباركود»: الاستلام يُنقل لمن كان الباركود عنده فعلاً (بنسبة عجزه ومهنته) */
r.post('/lot-errors/fix', requirePerm('golddesk.reset'), async (req, res) => {
  const ids = Array.isArray(req.body.ids) ? req.body.ids.map((x) => int(x, 'الحركة')) : [];
  if (!ids.length) throw bad('اختر الحركات');
  const fixed = await gtx(req, async (db) => {
    await db.query('lock table gd_moves in share row exclusive mode');
    const errs = new Map((await lotErrors(db)).filter((e) => e.type === 'wrong_receive').map((e) => [e.move_id, e]));
    let n = 0;
    for (const id of ids) {
      const e = errs.get(id);
      if (!e) continue;
      const p = (await db.query('select p.loss_pct, t.name tname, t.loss_pct tloss from gd_parties p left join gd_tasks t on t.id=p.task_id where p.id=$1', [e.actual.id])).rows[0];
      const pct = p.loss_pct !== null ? Number(p.loss_pct) : Number(p.tloss || 0);
      await db.query(`update gd_moves set party_id=$2, task=$3, loss_pct=$4,
          details = coalesce(details, '{}'::jsonb) || jsonb_build_object('lot_fix', jsonb_build_object('from_party', $5::int, 'from_name', $6::text, 'at', now()))
        where id=$1`, [id, e.actual.id, p.tname, pct, e.recorded.id, e.recorded.name]);
      await audit(db, req, 'golddesk.lot_fix', 'gd_move', id, { lot: e.lot, from: e.recorded.name, to: e.actual.name, weight: e.weight });
      n++;
    }
    return n;
  });
  res.json({ fixed, remaining: await lotErrors(pool) });
});

r.post('/fix-gold', requirePerm('golddesk.reset'), async (req, res) => {
  const ids = (Array.isArray(req.body.ids) ? req.body.ids : []).map((x) => int(x, 'الحركة'));
  if (!ids.length) throw bad('اختر الحركات المراد تصحيحها');
  if (ids.length > 5000) throw bad('عدد كبير جداً');
  const done = await gtx(req, async (db) => {
    const rows = (await db.query(`select m.id, m.weight, m.details, ${STONE_G} as stones from gd_moves m where m.id = any($1) and ${FIX_WHERE} for update`, [ids])).rows;
    const fixed = [];
    for (const m of rows) {
      const gold = Math.round((Number(m.weight) - Number(m.stones)) * 1000) / 1000;
      const d = { ...(m.details || {}), gold_fix: { old_weight: Number(m.weight), stones: Number(m.stones), at: new Date().toISOString() } };
      // أكثر من عيار: الفرق يُخصم من العيار الأول (الرئيسي)
      if (d.karats?.length > 1) d.karats = d.karats.map((k, i) => (i === 0 ? { ...k, weight: Math.round((Number(k.weight) - Number(m.stones)) * 1000) / 1000 } : k));
      if (d.karats?.length > 1 && d.karats[0].weight <= 0) continue;
      await db.query('update gd_moves set weight=$2, details=$3 where id=$1', [m.id, gold.toFixed(3), d]);
      fixed.push(m.id);
    }
    await audit(db, req, 'golddesk.fix_gold', 'gd_move', null, { count: fixed.length, ids: fixed });
    return fixed.length;
  });
  res.json({ fixed: done });
});

r.post('/reset', requirePerm('golddesk.reset'), async (req, res) => {
  if (String(req.body.confirm || '').trim() !== 'تصفير') throw bad('اكتب كلمة «تصفير» للتأكيد');
  const withParties = req.body.with_parties === true || req.body.with_parties === 'true';
  const out = await gtx(req, async (db) => {
    await db.query('lock table gd_moves, gd_closings, gd_parties in exclusive mode');
    const rows = async (t) => (await db.query(`select coalesce(jsonb_agg(to_jsonb(x) order by x.id), '[]') j from ${t} x`)).rows[0].j;
    const backup = { moves: await rows('gd_moves'), closings: await rows('gd_closings'), parties: await rows('gd_parties'), lot_stages: await rows('gd_lot_stages') };
    const r0 = (await db.query('insert into gd_resets(with_parties, moves, closings, parties, backup, created_by) values ($1,$2,$3,$4,$5,$6) returning id',
      [withParties, backup.moves.length, backup.closings.length, withParties ? backup.parties.length : 0, backup, req.user.id])).rows[0];
    // الحركات تشير للجرد وللحركات السابقة (ref_id)، فتُحذف معاً
    await db.query('update gd_moves set ref_id = null, closing_id = null');
    await db.query('delete from gd_moves');
    await db.query('delete from gd_closings');
    await db.query('delete from gd_lot_stages');
    if (withParties) await db.query('delete from gd_parties');
    await db.query("select setval('gd_move_no', 10000, false), setval('gd_lot_no', 1, false)");
    await audit(db, req, 'golddesk.reset', 'gd_reset', r0.id, { moves: backup.moves.length, closings: backup.closings.length, with_parties: withParties });
    return { id: r0.id, moves: backup.moves.length, closings: backup.closings.length, parties: withParties ? backup.parties.length : 0 };
  });
  res.json(out);
});

r.post('/import', IMPORT, sheetUpload.single('file'), async (req, res) => {
  if (!req.file) throw bad('ارفع ملف الإكسل');
  const tasks = await many('select id, name from gd_tasks');
  const sheets = await parseLedgerWorkbook(req.file.buffer, tasks.map((t) => t.name));
  if (!sheets.length) throw bad('لم أجد في الملف أوراق عمال (عمود «عليه» و«له») ولا جدول «اسم العامل» مع الرصيد');
  const parties = await many(`select p.id, p.name, p.kind, lower(p.name) k, exists(select 1 from gd_moves m where m.party_id=p.id and m.dir='opening' and m.voided_at is null) as has_opening from gd_parties p`);
  const byName = new Map(parties.map((p) => [p.k, p]));
  const byId = new Map(parties.map((p) => [p.id, p]));
  // ربط يدوي من المعاينة: «المفتاح=رقم العامل الموجود»
  const map = new Map(String(req.body?.map || '').split('\n').filter(Boolean).map((l) => { const i = l.lastIndexOf('='); return [l.slice(0, i), Number(l.slice(i + 1))]; }));
  const inFile = new Set(sheets.map((s) => s.name.toLowerCase()));
  for (const s of sheets) {
    const p = map.has(s.key) ? byId.get(map.get(s.key)) : byName.get(s.name.toLowerCase());
    s.party_id = p?.id || null; s.party_name = p?.name || null; s.has_opening = !!p?.has_opening;
    // اسم جديد قريب من اسم موجود (ليس في الملف) ← اقتراح ربط بدل إنشاء عامل مكرر
    if (!p) s.suggest = similar(s.name, s.kind, parties.filter((x) => !inFile.has(x.k)));
  }
  if (req.query.commit !== '1') return res.json({ sheets });
  const skip = new Set(String(req.body.skip || '').split('\n').filter(Boolean));
  const replace = new Set(String(req.body.replace || '').split('\n').filter(Boolean));
  const prune = req.body.prune === '1' || req.body.prune === 'true';
  const result = await gtx(req, async (db) => {
    let created = 0, opened = 0, replaced = 0, removed = 0, stopped = 0;
    for (const s of sheets) {
      if (skip.has(s.key)) continue;
      if (s.has_opening) {
        // استبدال الرصيد الافتتاحي فقط إذا طُلب صراحة
        if (!replace.has(s.key)) continue;
        await db.query("update gd_moves set voided_at=now(), voided_by=$2, void_reason='استبدال الرصيد الافتتاحي من ملف الإكسل' where party_id=$1 and dir='opening' and voided_at is null", [s.party_id, req.user.id]);
        replaced++;
      }
      let pid = s.party_id;
      const taskId = s.task ? tasks.find((t) => t.name === s.task)?.id : null;
      if (!pid) {
        pid = (await db.query('insert into gd_parties(name, kind, task_id, loss_pct, note) values ($1,$2,$3,$4,$5) returning id',
          [s.name, s.kind, taskId || null, s.loss_pct, s.full_name && s.full_name !== s.name ? s.full_name : null])).rows[0].id;
        created++;
      }
      if (s.balance !== 0) {
        await db.query(`insert into gd_moves(party_id, dir, weight, note, created_by) values ($1,'opening',$2,$3,$4)`,
          [pid, s.balance, s.summary ? 'رصيد افتتاحي من ملف الإكسل' : `رصيد افتتاحي من ملف الإكسل (عليه ${s.out} − له ${s.in})`, req.user.id]);
        opened++;
      }
    }
    if (prune) {
      // العمال والمكائن غير الموجودين في الملف: يُحذف من ليس له أي حركة، ويوقف من له حركات (لحفظ السجل)
      const keep = sheets.flatMap((s) => [s.name.toLowerCase(), (s.party_name || '').toLowerCase()]).filter(Boolean);
      removed = (await db.query('delete from gd_parties p where not (lower(p.name) = any($1)) and not exists (select 1 from gd_moves m where m.party_id=p.id) and not exists (select 1 from gd_closings c where c.party_id=p.id)', [keep])).rowCount;
      stopped = (await db.query('update gd_parties p set active=false where not (lower(p.name) = any($1)) and active', [keep])).rowCount;
    }
    await audit(db, req, 'golddesk.import', 'gd_parties', null, { file: req.file.originalname, created, opened, replaced, removed, stopped });
    return { created, opened, replaced, removed, stopped };
  });
  res.json({ ...result, sheets });
});

export default r;
