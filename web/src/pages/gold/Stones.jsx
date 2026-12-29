import { useEffect, useRef, useState } from 'react';
import { useFetch } from '../../ui.jsx';

/** أرقام فقط (مع تحويل الأرقام العربية والفاصلة العربية) */
const num = (v, int = false) => {
  const s = String(v ?? '').replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace('٫', '.');
  return int ? s.replace(/\D/g, '') : s.replace(/[^\d.]/g, '');
};
const n = (v) => Number(v) || 0;
const r3 = (v) => Math.round(v * 1000) / 1000;

/** أسماء الأشكال القديمة (حركات قبل الربط بالمخزون) */
const MM = (list) => list.map((x) => `${x} mm`);
export const DIAMOND_SHAPES = [
  ['round', 'راوند', [...MM(['1.1', '1.2', '1.3', '1.4', '1.5', '1.6', '1.7', '1.8', '1.9', '2', '2.8']), '0.1', '0.15', '0.25', '0.5', '1']],
  ['oval', 'اوفال', ['0.25', '0.5', '1', '2', '3', '4', '5']],
  ['pear', 'دمعة', ['0.1', '0.16', '0.25', '0.3', '0.5', '1', '2', '2.5', '3', '5', '6']],
  ['heart', 'قلب', ['0.25', '0.5', '1', '2', '3']],
  ['marquise', 'ماركيز', ['0.25', '0.5', '1', '2', '3', '5']],
  ['square', 'مربع', ['1', '2']],
];
const SHAPE = Object.fromEntries(DIAMOND_SHAPES.map(([k, l]) => [k, { l }]));
export const shapeName = (k) => SHAPE[k]?.l || k;

export const emptyStones = () => ({ zircon_g: '', stone_g: '', pearl: { cm: '', g1: '', n: '', g2: '' }, dia: [], diaTotal: '', diaBack: false });

/** تعبئة الأحجار من حركة سابقة (عند مسح الباركود) */
export function stonesFromMove(m) {
  const s = emptyStones();
  const s2 = (v) => (v ? String(v) : '');
  s.zircon_g = s2(m.zircon_g); s.stone_g = s2(m.stone_g);
  const d = m.details || {};
  if (d.pearl) s.pearl = { cm: s2(d.pearl.cm), g1: s2(d.pearl.g1), n: s2(d.pearl.n), g2: s2(d.pearl.g2) };
  else if (m.pearl_g) s.pearl.g2 = s2(m.pearl_g);
  if (Array.isArray(d.diamonds) && d.diamonds.length) s.dia = d.diamonds.map((x) => ({ lot_id: x.lot_id || null, shape: x.shape, size: x.size, n: s2(x.n), ct: s2(x.ct) }));
  else s.diaTotal = s2(m.diamond_ct);
  return s;
}

export const pearlG = (v) => r3(n(v.pearl.g1) + n(v.pearl.g2));
export const diamondCt = (v) => (v.dia.length ? r3(v.dia.reduce((a, x) => a + n(x.ct), 0)) : n(v.diaTotal));

/** ما يُرسل للخادم: المجاميع + التفاصيل */
export function stonesPayload(v) {
  const p = v.pearl;
  const pearl = p.cm || p.g1 || p.n || p.g2 ? { cm: n(p.cm) || null, g1: n(p.g1) || null, n: n(p.n) || null, g2: n(p.g2) || null } : null;
  const diamonds = v.dia.filter((x) => n(x.ct) > 0 || n(x.n) > 0).map((x) => ({ lot_id: x.lot_id || null, shape: x.shape, size: x.size, n: n(x.n) || null, ct: n(x.ct) || null }));
  return {
    zircon_g: v.zircon_g, stone_g: v.stone_g, pearl_g: pearlG(v) || '', diamond_ct: diamondCt(v) || '',
    diamond_return: !!v.diaBack,
    details: pearl || diamonds.length ? { ...(pearl ? { pearl } : {}), ...(diamonds.length ? { diamonds } : {}) } : null,
  };
}

/** العيار نصاً: «18» أو «18+21» عند أكثر من عيار في نفس الحركة */
export const karatLabel = (m) => (m?.details?.karats?.length > 1 ? m.details.karats.map((k) => k.karat).join('+') : m?.karat || '');

/** تفاصيل الأحجار نصاً (للكشف والنافذة) */
export function detailsText(d) {
  if (!d) return '';
  const out = [];
  if (d.karats?.length > 1) out.push(d.karats.map((k) => `عيار ${k.karat}: ${Number(k.weight).toFixed(3)}g`).join(' + '));
  if (d.pearl) {
    const p = d.pearl;
    if (p.cm || p.g1) out.push(`لؤلؤ خيط ${p.cm ? `${p.cm} سم` : ''}${p.g1 ? ` ${p.g1}g` : ''}`.trim());
    if (p.n || p.g2) out.push(`لؤلؤ حبات ${p.n ? `${p.n}` : ''}${p.g2 ? ` ${p.g2}g` : ''}`.trim());
  }
  for (const x of d.diamonds || []) out.push(`${shapeName(x.shape)} ${x.size}${x.n ? ` ×${x.n}` : ''}${x.ct ? ` ${x.ct}ct` : ''}`);
  return out.join(' · ');
}

function Sizes({ shape, lots, onPick, onClose }) {
  const ref = useRef(null);
  useEffect(() => {
    const h = (e) => { if (ref.current && !ref.current.parentElement.contains(e.target)) onClose(); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [onClose]);
  const list = lots.filter((l) => l.shape === shape);
  return (
    <div className="gd-sizes" ref={ref}>
      <div className="gd-sizes-h">مقاسات {shape} — من مخزون الألماس</div>
      {list.map((l) => (
        <button key={l.id} type="button" className={l.stock > 0 ? '' : 'empty'} onClick={() => onPick(l)}>
          <span>{shape} <b dir="ltr">{l.size_label}</b></span><small dir="ltr">{l.stock > 0 ? `${r3(l.stock)} ct` : 'نفد'}</small>
        </button>
      ))}
    </div>
  );
}

/** خانات الزركون والحجر واللؤلؤ والألماس */
export function StonesBox({ value: v, onChange, dir }) {
  const { data: lots } = useFetch('/gold-desk/diamond-lots');
  const shapes = [...new Set((lots || []).map((l) => l.shape))];
  const lotOf = (id) => (lots || []).find((l) => l.id === id);
  const [shape, setShape] = useState(null);
  const [adding, setAdding] = useState(true);
  useEffect(() => { if (!v.dia.length) setAdding(true); }, [v.dia.length]);
  const set = (patch) => onChange({ ...v, ...patch });
  const setP = (k, x) => set({ pearl: { ...v.pearl, [k]: num(x, k === 'n') } });
  const setD = (i, patch) => set({ dia: v.dia.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
  const pick = (l) => { set({ dia: [...v.dia, { lot_id: l.id, shape: l.shape, size: l.size_label, n: '', ct: '' }], diaTotal: '' }); setShape(null); setAdding(false); };
  const one = (k, label) => (
    <div className="gd-st">
      <label>{label}</label>
      <input className="form-control gd-st-big" dir="ltr" inputMode="decimal" placeholder="0" value={v[k]} onChange={(e) => set({ [k]: num(e.target.value) })} />
    </div>
  );
  const ct = diamondCt(v);
  return (
    <div className="gd-stones">
      {one('zircon_g', 'زركون (جرام)')}
      {one('stone_g', 'حجر (جرام)')}
      <div className="gd-st">
        <label>لؤلؤ</label>
        <div className="gd-pearl">
          {[['cm', 'طول', 'سم', 'decimal', 'طول الخيط'], ['n', 'عدد', 'حبة', 'numeric', 'عدد الحبات'], ['g1', 'وزن', 'جم', 'decimal', 'وزن الخيط'], ['g2', 'وزن', 'جم', 'decimal', 'وزن الحبات']].map(([k, ph, u, im, t]) => (
            <span key={k} className="gd-u" data-u={u} title={t}>
              <input className="form-control" dir="ltr" inputMode={im} placeholder={ph} value={v.pearl[k]} onChange={(e) => setP(k, e.target.value)} />
            </span>
          ))}
        </div>
      </div>
      <div className="gd-st">
        <label>ألماس (قيراط)</label>
        {!v.dia.length && n(v.diaTotal) > 0 && (
          <div className="gd-dia-old">ألماس مسجّل سابقاً: <b dir="ltr">{v.diaTotal} ct</b> <button type="button" className="btn-x" onClick={() => set({ diaTotal: '' })}>×</button></div>
        )}
        {v.dia.map((x, i) => (
          <div key={i} className="gd-dia">
            <span className="gd-dia-n">{shapeName(x.shape)} <small dir="ltr">{x.size}</small></span>
            <input className="form-control form-control-sm" dir="ltr" inputMode="numeric" placeholder="عدد" value={x.n} onChange={(e) => setD(i, { n: num(e.target.value, true) })} />
            <input className="form-control form-control-sm" dir="ltr" inputMode="decimal" value={x.ct} onChange={(e) => setD(i, { ct: num(e.target.value) })}
              placeholder="قيراط" />
            <button type="button" className="btn-x" title="حذف" onClick={() => set({ dia: v.dia.filter((_, j) => j !== i) })}>×</button>
            {dir === 'out' && x.lot_id && lotOf(x.lot_id) && n(x.ct) > lotOf(x.lot_id).stock && <div className="gd-dia-warn">المتوفر في المخزون {r3(lotOf(x.lot_id).stock)} ct فقط</div>}
          </div>
        ))}
        {dir === 'in' && v.dia.some((x) => x.lot_id) && (
          <label className="gd-dia-back"><input type="checkbox" className="form-check-input" checked={!!v.diaBack} onChange={(e) => set({ diaBack: e.target.checked })} /> غير مركّب — يرجع للمخزن</label>
        )}
        {v.dia.length > 1 && <div className="gd-dia-sum">المجموع: <b dir="ltr">{ct} ct</b></div>}
        {adding ? (
          <div className="gd-shapes">
            {!lots && <small className="text-body-secondary">…</small>}
            {lots && !shapes.length && <small className="text-body-secondary">لا توجد أصناف في مخزون الألماس</small>}
            {shapes.map((k) => (
              <span key={k} className="gd-shape-w">
                <button type="button" className={`chip sm ${shape === k ? 'on' : ''}`} onClick={() => setShape(shape === k ? null : k)}>{k}</button>
                {shape === k && <Sizes shape={k} lots={lots} onPick={pick} onClose={() => setShape(null)} />}
              </span>
            ))}
          </div>
        ) : (
          <button type="button" className="gd-add-line" onClick={() => setAdding(true)}>+ أضف صنف آخر</button>
        )}
      </div>
    </div>
  );
}
