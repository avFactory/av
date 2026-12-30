import { useEffect, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { api } from '../../api.js';
import { fmtW, fmtDate, fmtDT } from '../../format.js';
import { Loader, ErrorBox } from '../../ui.jsx';
import { useAuth } from '../../auth.jsx';
import { nameEn } from '../../translit.js';
import { moveCode } from '../../goldLabel.js';
import { detailsText, karatLabel } from './Stones.jsx';

const DIRS = { out: 'تسليم', in: 'استلام', opening: 'رصيد افتتاحي', adjust: 'تسوية جرد' };
const STONES = [['zircon_g', 'زركون', 'g'], ['stone_g', 'حجر', 'g'], ['pearl_g', 'لؤلؤ', 'g'], ['diamond_ct', 'ألماس', 'ct']];
const stonesOf = (m) => STONES.filter(([k]) => Number(m[k]) > 0).map(([k, l, u]) => `${l} ${Number(m[k])}${u}`).join(' · ');
const w3 = (v) => (v === '' || v == null ? '' : fmtW(v));

/** كشف حساب «تسليم واستلام الذهب» للطباعة: A4 أفقي بأقل هامش تطبعه أغلب الطابعات (4 ملم)، بالترتيب الزمني والملغاة مستبعدة */
export default function GoldStatementPrint() {
  const { id } = useParams();
  const [sp] = useSearchParams();
  const { lookups, me } = useAuth();
  const [st, setSt] = useState(null);
  const [err, setErr] = useState(null);
  const from = sp.get('from') || '', to = sp.get('to') || '';
  useEffect(() => { api.get(`/gold-desk/parties/${id}/statement?${new URLSearchParams({ from, to })}`).then(setSt).catch(setErr); }, [id, from, to]);
  useEffect(() => {
    if (!st || sp.get('auto') !== '1') return undefined;
    const after = () => { try { window.parent.postMessage('page-printed', location.origin); } catch { /* */ } };
    window.addEventListener('afterprint', after, { once: true });
    const t = setTimeout(() => window.print(), 500);
    return () => clearTimeout(t);
  }, [st, sp]);
  if (err) return <ErrorBox error={err} />;
  if (!st) return <Loader />;
  const p = st.party;
  const company = lookups?.settings?.company?.name || 'مصنع AV للمجوهرات';
  const moves = st.moves.filter((m) => !m.voided_at);
  const voided = st.moves.length - moves.length;
  const machine = p.kind === 'machine';
  const pct = p.loss_pct ?? p.task_loss;
  const sb = st.stones_balance || {};
  const stonesLeft = STONES.filter(([k]) => Number(sb[k]) > 0).map(([k, l, u]) => `${l} ${Number(sb[k])}${u}`).join(' · ');
  const gross = (m) => m.gross ?? m.weight;
  return (
    <div className="stmt-print gd-print" dir="rtl">
      <style>{'@page { size: A4 landscape; margin: 4mm; }'}</style>
      <header className="sp-head">
        <div className="sp-brand"><img src="/logo.png" alt="" /><div><b>{company}</b><small>تسليم واستلام الذهب</small></div></div>
        <div className="sp-title"><h1>كشف حساب {machine ? 'مكينة' : 'عامل'}</h1><small>طُبع {fmtDT(new Date())} · بواسطة {me?.full_name || ''}</small></div>
      </header>
      <section className="sp-info">
        <div><span>{machine ? 'المكينة' : 'العامل'}</span><b>{p.name}</b><small dir="ltr">{nameEn(p)}</small></div>
        <div><span>المهنة</span><b>{p.task_name || '—'}</b></div>
        <div><span>نسبة العجز الطبيعي</span><b dir="ltr">{pct != null ? `${pct}%` : '—'}</b></div>
        <div><span>الفترة</span><b>{from || to ? `${from ? fmtDate(from) : 'البداية'} — ${to ? fmtDate(to) : 'اليوم'}` : 'كل الفترات'}</b></div>
        <div><span>عدد الحركات</span><b>{moves.length}</b></div>
      </section>
      <div className="stmt-sum">
        <div><span>الرصيد السابق</span><b dir="ltr">{fmtW(st.opening)}</b><small>{from ? `قبل ${fmtDate(from)}` : 'بداية الحساب'}</small></div>
        <div className="cre"><span>إجمالي عليه (تسليم)</span><b dir="ltr">{fmtW(st.totals.out)}</b><small>الوزن الإجمالي</small></div>
        <div className="deb"><span>إجمالي له (استلام)</span><b dir="ltr">{fmtW(st.totals.in)}</b><small>الوزن الإجمالي</small></div>
        <div><span>العجز الطبيعي للفترة</span><b dir="ltr">{fmtW(st.totals.normal)}</b><small>على الذهب فقط</small></div>
        <div className="fin"><span>الرصيد الحالي</span><b dir="ltr">{fmtW(st.closing)}</b><small>جرام</small></div>
      </div>
      <table className="stmt-table gd-pt">
        <thead>
          <tr>
            <th>الرقم</th><th>رقم القطعة</th><th>التاريخ</th><th>الحركة</th>
            <th className="n">عليه</th><th className="n">له</th><th className="n">الرصيد</th><th className="n">منها ذهب</th>
            <th>العيار</th><th>المهنة</th><th>القطع</th><th>الأحجار والتفاصيل</th><th>ملاحظة</th><th>بواسطة</th>
          </tr>
        </thead>
        <tbody>
          <tr className="gd-pt-open"><td colSpan={6}>الرصيد السابق</td><td className="n bal">{fmtW(st.opening)}</td><td colSpan={7} /></tr>
          {moves.map((m) => {
            const isOut = m.dir === 'out' || (m.dir !== 'in' && m.weight > 0);
            const v = m.dir === 'out' || m.dir === 'in' ? gross(m) : Math.abs(m.weight);
            return (
              <tr key={m.id}>
                <td dir="ltr">{m.no}</td>
                <td dir="ltr">{m.lot ? moveCode(m) : ''}</td>
                <td className="nw">{fmtDT(m.created_at)}</td>
                <td>{DIRS[m.dir]}</td>
                <td className="n cre">{isOut ? w3(v) : ''}</td>
                <td className="n deb">{!isOut ? w3(v) : ''}</td>
                <td className="n bal">{fmtW(m.balance)}</td>
                <td className="n">{(m.dir === 'out' || m.dir === 'in') && gross(m) !== m.weight ? fmtW(m.weight) : ''}</td>
                <td>{karatLabel(m)}</td>
                <td>{m.task || ''}</td>
                <td>{m.pieces ?? ''}</td>
                <td className="sm">{[stonesOf(m), m.details ? detailsText(m.details) : ''].filter(Boolean).join(' — ')}</td>
                <td className="sm">{m.note || ''}</td>
                <td className="sm nw">{m.by_name || ''}</td>
              </tr>
            );
          })}
        </tbody>
        <tfoot>
          <tr><td colSpan={4}>الإجمالي</td><td className="n cre">{fmtW(st.totals.out)}</td><td className="n deb">{fmtW(st.totals.in)}</td><td className="n bal">{fmtW(st.closing)}</td><td colSpan={7} /></tr>
        </tfoot>
      </table>
      <section className="sp-final">
        <span>الرصيد الحالي لدى <b>{p.name}</b>: <b dir="ltr">{fmtW(st.closing)}</b> جم</span>
        {stonesLeft && <span>منها أحجار لديه: {stonesLeft}</span>}
        {voided > 0 && <span className="text-body-secondary">({voided} حركة ملغاة غير مدرجة)</span>}
      </section>
      <section className="sp-sign">
        <div><span>توقيع {machine ? 'المسؤول عن المكينة' : 'العامل'}</span></div>
        <div><span>توقيع المشرف</span></div>
        <div><span>اعتماد الإدارة</span></div>
      </section>
      <footer className="sp-foot">عليه = ذهب سُلِّم له · له = ذهب استُلم منه · الأوزان إجمالية (الذهب + الأحجار؛ الألماس بالقيراط × 0.2) · العجز الطبيعي يُحسب على الذهب فقط</footer>
    </div>
  );
}
