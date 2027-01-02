// ربط «تسليم واستلام الذهب» بمخزون الذهب (gold_ledger) بالمطابقة: بعد أي تغيير في الحركات (إضافة/تعديل/إلغاء/جرد/استيراد/حذف)
// يُحسب ما يجب أن يكون عند العمال والمكائن لكل عيار ويُقيد الفرق فقط، فتبقى الخزنة متطابقة مهما كان نوع التغيير.
//   - تسليم/استلام بعد بدء الربط  : الخزنة ↔ العمال والمكائن   (kind gd_flow)
//   - الأرصدة قبل الربط والافتتاحية : خارج المصنع ↔ العمال والمكائن (kind gd_opening) — لا تمس الخزنة
//   - تسويات الجرد (عجز/زيادة)     : العمال والمكائن ↔ فروقات الجرد (kind gd_loss)
import * as ledger from './ledger.js';

export async function linkFrom(db) {
  const v = (await db.query("select value from settings where key='gd_vault_link'")).rows[0]?.value;
  return v && Number.isFinite(Number(v.from_move_id)) ? Number(v.from_move_id) : null;
}

const COUNTER = { gd_flow: 'vault', gd_opening: 'external', gd_loss: 'variance' };

/** يعيد مزامنة موقع 'gd' في مخزون الذهب؛ يرجع رصيد الخزنة للعيارات التي أصبحت سالبة (للتنبيه) */
export async function syncGdVault(db, userId = null) {
  const from = await linkFrom(db);
  if (from === null) return { linked: false, negative: [] };
  await db.query("select pg_advisory_xact_lock(hashtext('gd_vault_sync'))");
  const rows = (await db.query(`
    with mats as (  -- مادة الذهب الأساسية لكل عيار (بدون لون، ثم الأصفر)
      select distinct on (karat) karat, id from materials where metal='gold' order by karat, (color is null) desc, (color='yellow') desc, id),
    lines as (
      select m.id, m.dir,
        case when m.dir in ('out','in') and m.id > $1 then 'gd_flow' when m.dir='adjust' and m.id > $1 then 'gd_loss' else 'gd_opening' end as kind,
        case m.dir when 'in' then -1 else 1 end as sgn,
        coalesce((k->>'karat')::int, m.karat, 18) as karat,
        case when k is null then m.weight
             else m.weight * (k->>'weight')::numeric / nullif((select sum((x->>'weight')::numeric) from jsonb_array_elements(m.details->'karats') x), 0) end as w
      from gd_moves m
      left join lateral jsonb_array_elements(case when jsonb_typeof(m.details->'karats')='array' then m.details->'karats' end) k on true
      where m.voided_at is null),
    want as (select l.kind, mt.id as material_id, round(sum(l.sgn * l.w), 4) as w from lines l join mats mt on mt.karat=l.karat group by 1, 2),
    have as (select kind, material_id, sum(case when to_type='gd' then weight else -weight end) as w
             from gold_ledger where kind in ('gd_flow','gd_opening','gd_loss') group by 1, 2)
    select coalesce(w.kind, h.kind) kind, coalesce(w.material_id, h.material_id) material_id,
      (coalesce(w.w, 0) - coalesce(h.w, 0))::numeric(18,4)::text as diff
    from want w full join have h on h.kind=w.kind and h.material_id=w.material_id
    where coalesce(w.w, 0) <> coalesce(h.w, 0)`, [from])).rows;
  const touched = new Set();
  for (const r of rows) {
    const d = Number(r.diff);
    const other = COUNTER[r.kind];
    await ledger.post(db, {
      kind: r.kind, material_id: r.material_id, weight: Math.abs(d).toFixed(4),
      from: d > 0 ? [other, null] : ['gd', null], to: d > 0 ? ['gd', null] : [other, null],
      reason: 'مطابقة تسليم واستلام الذهب', user_id: userId,
    });
    if (r.kind === 'gd_flow') touched.add(r.material_id);
  }
  const negative = touched.size ? (await db.query(`select m.name, b.balance::float as balance from gold_balance_totals b join materials m on m.id=b.material_id
      where b.loc_type='vault' and b.material_id = any($1) and b.balance < 0`, [[...touched]])).rows : [];
  return { linked: true, negative };
}

export const vaultWarning = (s) => (s?.negative?.length
  ? `تنبيه: رصيد الخزنة لا يكفي — ${s.negative.map((n) => `${n.name}: ${n.balance.toFixed(3)} جم`).join('، ')}` : null);

/** ذهب «تسليم واستلام الذهب» بالصافي عيار 24 (والوزن القائم) لنوع جهة معينة؛ kinds مثل ['worker','supervisor'] أو ['machine'] أو null للكل.
 *  يُقرأ من الحركات مباشرة (لا يعتمد على بدء الربط بالخزنة) */
export const gdGoldSql = (kinds) => `(select coalesce(sum(x.sgn * x.w * x.karat / 24.0), 0)::numeric(16,4) from (
    select case m.dir when 'in' then -1 else 1 end as sgn, coalesce((k->>'karat')::int, m.karat, 18) as karat,
      case when k is null then m.weight
           else m.weight * (k->>'weight')::numeric / nullif((select sum((z->>'weight')::numeric) from jsonb_array_elements(m.details->'karats') z), 0) end as w
    from gd_moves m join gd_parties p on p.id = m.party_id
    left join lateral jsonb_array_elements(case when jsonb_typeof(m.details->'karats')='array' then m.details->'karats' end) k on true
    where m.voided_at is null${kinds ? ` and p.kind in (${kinds.map((k) => `'${k}'`).join(',')})` : ''}) x)`;
