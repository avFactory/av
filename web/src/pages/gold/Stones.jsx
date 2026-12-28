import { useEffect, useRef, useState } from 'react';

/** أرقام فقط (مع تحويل الأرقام العربية والفاصلة العربية) */
const num = (v, int = false) => {
  const s = String(v ?? '').replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace('٫', '.');
  return int ? s.replace(/\D/g, '') : s.replace(/[^\d.]/g, '');
};
const n = (v) => Number(v) || 0;
const r3 = (v) => Math.round(v * 1000) / 1000;

/** أشكال الألماس ومقاساتها الشائعة مع الوزن التقريبي للحبة (قيراط) */
export const DIAMOND_SHAPES = [
  ['heart', 'قلب', [['3×3', 0.1], ['3.5×3.5', 0.15], ['4×4', 0.25], ['4.5×4.5', 0.33], ['5×5', 0.5], ['5.5×5.5', 0.6], ['6×6', 0.75], ['6.5×6.5', 1]]],
  ['round', 'راوند', [['0.8', 0.003], ['0.9', 0.004], ['1.0', 0.005], ['1.1', 0.006], ['1.2', 0.008], ['1.3', 0.01], ['1.4', 0.011], ['1.5', 0.015], ['1.6', 0.017], ['1.7', 0.02], ['1.8', 0.025], ['1.9', 0.028], ['2.0', 0.03], ['2.2', 0.04], ['2.4', 0.05], ['2.5', 0.06], ['2.7', 0.07], ['3.0', 0.1], ['3.25', 0.14], ['3.5', 0.17], ['3.8', 0.2], ['4.1', 0.25], ['4.5', 0.33], ['4.8', 0.4], ['5.2', 0.5], ['5.5', 0.6], ['5.8', 0.7], ['6.0', 0.75], ['6.5', 1]]],
  ['pear', 'دمعة', [['4×3', 0.12], ['5×3', 0.15], ['5×4', 0.25], ['6×4', 0.33], ['7×5', 0.5], ['8×5', 0.65], ['9×6', 1], ['10×7', 1.5]]],
  ['oval', 'اوفال', [['4×3', 0.15], ['5×3', 0.2], ['5×4', 0.33], ['6×4', 0.45], ['7×5', 0.75], ['8×6', 1], ['9×7', 1.5]]],
  ['marquise', 'ماركيز', [['4×2', 0.07], ['5×2.5', 0.12], ['6×3', 0.2], ['7×3.5', 0.3], ['8×4', 0.4], ['10×5', 0.75], ['12×6', 1.25]]],
  ['square', 'مربع', [['1.5', 0.03], ['2.0', 0.06], ['2.5', 0.12], ['3.0', 0.2], ['3.5', 0.3], ['4.0', 0.4], ['4.5', 0.55], ['5.0', 0.75], ['5.5', 1]]],
];
const SHAPE = Object.fromEntries(DIAMOND_SHAPES.map(([k, l, sizes]) => [k, { l, sizes: Object.fromEntries(sizes) }]));
export const shapeName = (k) => SHAPE[k]?.l || k;

export const emptyStones = () => ({ zircon_g: '', stone_g: '', pearl: { cm: '', g1: '', n: '', g2: '' }, dia: [], diaTotal: '' });

/** تعبئة الأحجار من حركة سابقة (عند مسح الباركود) */
export function stonesFromMove(m) {
  const s = emptyStones();
  const s2 = (v) => (v ? String(v) : '');
  s.zircon_g = s2(m.zircon_g); s.stone_g = s2(m.stone_g);
  const d = m.details || {};
  if (d.pearl) s.pearl = { cm: s2(d.pearl.cm), g1: s2(d.pearl.g1), n: s2(d.pearl.n), g2: s2(d.pearl.g2) };
  else if (m.pearl_g) s.pearl.g2 = s2(m.pearl_g);
  if (Array.isArray(d.diamonds) && d.diamonds.length) s.dia = d.diamonds.map((x) => ({ shape: x.shape, size: x.size, n: s2(x.n), ct: s2(x.ct) }));
  else s.diaTotal = s2(m.diamond_ct);
  return s;
}

export const pearlG = (v) => r3(n(v.pearl.g1) + n(v.pearl.g2));
export const diamondCt = (v) => (v.dia.length ? r3(v.dia.reduce((a, x) => a + n(x.ct), 0)) : n(v.diaTotal));

/** ما يُرسل للخادم: المجاميع + التفاصيل */
export function stonesPayload(v) {
  const p = v.pearl;
  const pearl = p.cm || p.g1 || p.n || p.g2 ? { cm: n(p.cm) || null, g1: n(p.g1) || null, n: n(p.n) || null, g2: n(p.g2) || null } : null;
  const diamonds = v.dia.filter((x) => n(x.ct) > 0 || n(x.n) > 0).map((x) => ({ shape: x.shape, size: x.size, n: n(x.n) || null, ct: n(x.ct) || null }));
  return {
    zircon_g: v.zircon_g, stone_g: v.stone_g, pearl_g: pearlG(v) || '', diamond_ct: diamondCt(v) || '',
    details: pearl || diamonds.length ? { ...(pearl ? { pearl } : {}), ...(diamonds.length ? { diamonds } : {}) } : null,
  };
}

/** تفاصيل الأحجار نصاً (للكشف والنافذة) */
export function detailsText(d) {
  if (!d) return '';
  const out = [];
  if (d.pearl) {
    const p = d.pearl;
    if (p.cm || p.g1) out.push(`لؤلؤ خيط ${p.cm ? `${p.cm} سم` : ''}${p.g1 ? ` ${p.g1}g` : ''}`.trim());
    if (p.n || p.g2) out.push(`لؤلؤ حبات ${p.n ? `${p.n}` : ''}${p.g2 ? ` ${p.g2}g` : ''}`.trim());
  }
  for (const x of d.diamonds || []) out.push(`${shapeName(x.shape)} ${x.size}${x.n ? ` ×${x.n}` : ''}${x.ct ? ` ${x.ct}ct` : ''}`);
  return out.join(' · ');
}

function Sizes({ shape, onPick, onClose }) {
  const ref = useRef(null);
  useEffect(() => {
    const h = (e) => { if (ref.current && !ref.current.parentElement.contains(e.target)) onClose(); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [onClose]);
  const [, l, sizes] = DIAMOND_SHAPES.find(([k]) => k === shape);
  return (
    <div className="gd-sizes" ref={ref}>
      <div className="gd-sizes-h">مقاسات {l} (مم)</div>
      {sizes.map(([s, ct]) => (
        <button key={s} type="button" onClick={() => onPick(s)}><span dir="ltr">{s}</span><small dir="ltr">≈ {ct} ct</small></button>
      ))}
    </div>
  );
}

/** خانات الزركون والحجر واللؤلؤ والألماس */
export function StonesBox({ value: v, onChange }) {
  const [shape, setShape] = useState(null);
  const [adding, setAdding] = useState(true);
  useEffect(() => { if (!v.dia.length) setAdding(true); }, [v.dia.length]);
  const set = (patch) => onChange({ ...v, ...patch });
  const setP = (k, x) => set({ pearl: { ...v.pearl, [k]: num(x, k === 'n') } });
  const setD = (i, patch) => set({ dia: v.dia.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
  const pick = (size) => { set({ dia: [...v.dia, { shape, size, n: '', ct: '' }], diaTotal: '' }); setShape(null); setAdding(false); };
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
        <input className="form-control gd-st-big" dir="ltr" inputMode="decimal" placeholder="0" readOnly={v.dia.length > 0}
          value={v.dia.length ? (ct ? String(ct) : '') : v.diaTotal} onChange={(e) => set({ diaTotal: num(e.target.value) })} title={v.dia.length ? 'مجموع الأصناف' : ''} />
        {v.dia.map((x, i) => (
          <div key={i} className="gd-dia">
            <span className="gd-dia-n">{shapeName(x.shape)} <small dir="ltr">{x.size}</small></span>
            <input className="form-control form-control-sm" dir="ltr" inputMode="numeric" placeholder="عدد" value={x.n} onChange={(e) => setD(i, { n: num(e.target.value, true) })} />
            <input className="form-control form-control-sm" dir="ltr" inputMode="decimal" value={x.ct} onChange={(e) => setD(i, { ct: num(e.target.value) })}
              placeholder={n(x.n) && SHAPE[x.shape]?.sizes[x.size] ? `≈${r3(n(x.n) * SHAPE[x.shape].sizes[x.size])} ct` : 'قيراط'} />
            <button type="button" className="btn-x" title="حذف" onClick={() => set({ dia: v.dia.filter((_, j) => j !== i) })}>×</button>
          </div>
        ))}
        {adding ? (
          <div className="gd-shapes">
            {DIAMOND_SHAPES.map(([k, l]) => (
              <span key={k} className="gd-shape-w">
                <button type="button" className={`chip sm ${shape === k ? 'on' : ''}`} onClick={() => setShape(shape === k ? null : k)}>{l}</button>
                {shape === k && <Sizes shape={k} onPick={pick} onClose={() => setShape(null)} />}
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
