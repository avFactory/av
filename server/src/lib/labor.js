import { HttpError } from './http.js';
// أجور التصنيع فقط - لا يوجد أي ربط بسعر الذهب
export async function resolveLabor(db, { customer_id, product_id, product_type }) {
  const cust = customer_id ? (await db.query('select tier_id from customers where id=$1', [customer_id])).rows[0] : null;
  const tier = cust?.tier_id ?? null;
  const rules = (await db.query(
    `select *, (case when customer_id is not null then 100 else 0 end + case when tier_id is not null then 50 else 0 end
              + case when product_id is not null then 20 else 0 end + case when product_type is not null then 10 else 0 end) as score
     from labor_rates
     where active and scope <> 'stage'
       and (customer_id is null or customer_id = $1)
       and (tier_id is null or tier_id = $2)
       and (product_id is null or product_id = $3)
       and (product_type is null or product_type = $4)
     order by score desc, id desc`,
    [customer_id ?? null, tier, product_id ?? null, product_type ?? null]
  )).rows;
  let best = rules[0] || null;
  if (product_id) {
    const p = (await db.query('select labor_method, labor_rate from products where id=$1', [product_id])).rows[0];
    if (p?.labor_method && p.labor_rate != null && (!best || best.score < 20)) {
      best = { method: p.labor_method, rate: p.labor_rate, name: 'أجرة المنتج', score: 20 };
    }
  }
  if (!best) return null;
  return { method: best.method, rate: String(best.rate), rule: best.name, rule_id: best.id ?? null };
}

export function laborAmount(method, rate, weight, qty) {
  const r = Number(rate || 0);
  if (method === 'per_gram') return round2(r * Number(weight || 0));
  if (method === 'per_piece') return round2(r * Number(qty || 1));
  return round2(r);
}
export const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

export const METHOD_LABELS = { per_gram: 'لكل جرام', per_piece: 'لكل قطعة', fixed: 'ثابتة للطلب', manual: 'يدوية معتمدة' };

/**
 * أجور عدة منتجات دفعة واحدة (نفس قواعد resolveLabor): استعلامان فقط بدل 3 لكل منتج.
 * products: [{ id, product_type, labor_method, labor_rate }]
 */
export async function resolveLaborMany(db, customerId, products) {
  const cust = customerId ? (await db.query('select tier_id from customers where id=$1', [customerId])).rows[0] : null;
  const tier = cust?.tier_id ?? null;
  const rules = (await db.query(
    `select *, (case when customer_id is not null then 100 else 0 end + case when tier_id is not null then 50 else 0 end
              + case when product_id is not null then 20 else 0 end + case when product_type is not null then 10 else 0 end) as score
     from labor_rates where active and scope <> 'stage' and (customer_id is null or customer_id = $1) and (tier_id is null or tier_id = $2)
     order by score desc, id desc`,
    [customerId ?? null, tier]
  )).rows;
  const out = new Map();
  for (const p of products) {
    let best = rules.find((r) => (r.product_id == null || r.product_id === p.id) && (r.product_type == null || r.product_type === p.product_type)) || null;
    if (p.labor_method && p.labor_rate != null && (!best || best.score < 20)) best = { method: p.labor_method, rate: p.labor_rate, score: 20 };
    out.set(p.id, best ? { method: best.method, rate: String(best.rate) } : null);
  }
  return out;
}

/** الأجور الإضافية للقطعة الواحدة: أجرة الجنيه/السبيكة + (عدد حبات اللؤلؤ × أجرة الحبة) — قبل الضريبة */
export function extraLabor(x) {
  const bullion = x?.bullion_type ? Number(x.bullion_labor) || 0 : 0;
  const pearls = (Number(x?.pearl_count) || 0) * (Number(x?.pearl_labor) || 0);
  return round2(bullion + pearls);
}

/** قراءة حقول الأجور الإضافية من نموذج المنتج/الطلب */
export function extraLaborVals(b, bullionType) {
  const num = (v, name) => {
    if (v === undefined || v === null || v === '') return null;
    const s = String(v).trim();
    if (!/^\d{1,8}(\.\d{1,2})?$/.test(s)) throw new HttpError(400, `${name} غير صالح`);
    return s;
  };
  const cnt = b.pearl_count === undefined || b.pearl_count === null || b.pearl_count === '' ? null : Number(b.pearl_count);
  if (cnt !== null && (!Number.isInteger(cnt) || cnt < 0 || cnt > 100000)) throw new HttpError(400, 'عدد حبات اللؤلؤ غير صالح');
  return [bullionType ? num(b.bullion_labor, 'أجرة الجنيه/السبيكة') : null, cnt, num(b.pearl_labor, 'أجرة حبة اللؤلؤ')];
}
