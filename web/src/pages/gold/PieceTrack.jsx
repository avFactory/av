import { Link } from 'react-router-dom';
import { fmtW } from '../../format.js';
import { useAuth } from '../../auth.jsx';
import { Card, LinkBtn, Badge } from '../../ui.jsx';
import { moveCode } from '../../goldLabel.js';
import { detailsText, karatLabel, shapeName } from './Stones.jsx';

const full = (d) => new Date(d).toLocaleString('ar-SA-u-nu-latn', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
const days = (a, b) => { const h = (new Date(b) - new Date(a)) / 36e5; return h < 24 ? `${Math.max(0, Math.round(h))} ساعة` : `${Math.round(h / 24)} يوم`; };
const r3 = (v) => Math.round(v * 1000) / 1000;
const signed = (v) => (v > 0 ? `+${fmtW(v)}` : v < 0 ? `−${fmtW(-v)}` : '0.000');

/** بيانات القطعة: الحالة الآن، الأوزان، العيارات، الأحجار بالتفصيل، والفرق منذ أول تسليم */
function PieceInfo({ t, live }) {
  const first = live[0], last = t.last || first;
  if (!last) return null;
  const d = last.details || {};
  const gross = (m) => m.gross ?? m.weight;
  const dG = r3(gross(last) - gross(first)), dGold = r3(last.weight - first.weight);
  const ks = d.karats?.length > 1 ? d.karats : last.karat ? [{ karat: last.karat, weight: last.weight }] : [];
  const p = d.pearl;
  const parties = [...new Set(live.map((m) => m.party_name))];
  const row = (k, v, cls = '') => (v === null || v === undefined || v === '' ? null : <div className={`pi-row ${cls}`}><span>{k}</span><b>{v}</b></div>);
  return (
    <div className="pi">
      <div className="pi-hero">
        <div><span>الوزن الإجمالي الآن</span><b dir="ltr">{fmtW(gross(last))} g</b></div>
        <div><span>وزن الذهب</span><b dir="ltr">{fmtW(last.weight)} g</b></div>
        <div><span>العدد</span><b>{last.pieces ?? first.pieces ?? '—'}</b></div>
      </div>
      <div className="pi-sec">
        <h6>الحالة</h6>
        {row('عند', t.holder ? `${t.holder.name} (${t.holder.kind === 'machine' ? 'مكينة' : 'عامل'})` : `مستلمة من ${last.party_name}`, t.holder ? 'warn' : 'ok')}
        {row('المهنة الحالية', last.task)}
        {row('آخر حركة', `${full(last.created_at)} · ${last.by_name || ''}`)}
        {row('أول تسليم', `${full(first.created_at)} إلى ${first.party_name}`)}
        {row('المدة منذ أول تسليم', days(first.created_at, new Date()))}
        {row('عدد المراحل', `${live.length} حركة · ${parties.length} ${parties.length === 1 ? 'جهة' : 'جهات'}`)}
        {row('مرّت على', parties.join('، '))}
      </div>
      <div className="pi-sec">
        <h6>الأوزان</h6>
        {row('الإجمالي عند أول تسليم', <span dir="ltr">{fmtW(gross(first))} g</span>)}
        {row('الإجمالي الآن', <span dir="ltr">{fmtW(gross(last))} g</span>)}
        {row('فرق الإجمالي', <span dir="ltr">{signed(dG)} g</span>, dG < 0 ? 'bad' : dG > 0 ? 'ok' : '')}
        {row('فرق الذهب', <span dir="ltr">{signed(dGold)} g</span>, dGold < 0 ? 'bad' : dGold > 0 ? 'ok' : '')}
        {ks.map((k) => row(`ذهب عيار ${k.karat}`, <span dir="ltr">{fmtW(k.weight)} g</span>))}
      </div>
      {(Number(last.zircon_g) > 0 || Number(last.stone_g) > 0 || Number(last.pearl_g) > 0 || Number(last.diamond_ct) > 0) && (
        <div className="pi-sec">
          <h6>الأحجار</h6>
          {Number(last.zircon_g) > 0 && row('زركون', <span dir="ltr">{fmtW(last.zircon_g)} g</span>)}
          {Number(last.stone_g) > 0 && row('حجر', <span dir="ltr">{fmtW(last.stone_g)} g</span>)}
          {Number(last.pearl_g) > 0 && row('لؤلؤ', <span dir="ltr">{fmtW(last.pearl_g)} g</span>)}
          {p && (p.cm || p.g1) && row('— خيط', [p.cm ? `${p.cm} سم` : '', p.g1 ? `${p.g1} جم` : ''].filter(Boolean).join(' · '))}
          {p && (p.n || p.g2) && row('— حبات', [p.n ? `${p.n} حبة` : '', p.g2 ? `${p.g2} جم` : ''].filter(Boolean).join(' · '))}
          {Number(last.diamond_ct) > 0 && row('ألماس', `${Number(last.diamond_ct)} قيراط = ${fmtW(last.diamond_ct * 0.2)} جم`)}
          {(d.diamonds || []).map((x, i) => row(`— ${shapeName(x.shape)} ${x.size || ''}`, [x.n ? `${x.n} حبة` : '', x.ct ? `${x.ct} قيراط` : ''].filter(Boolean).join(' · ')))}
        </div>
      )}
      {(first.note || last.note) && (
        <div className="pi-sec">
          <h6>الملاحظة</h6>
          <div className="pi-note">{first.note || last.note}{last.note && first.note && last.note !== first.note ? ` — ${last.note}` : ''}</div>
        </div>
      )}
    </div>
  );
}

const when = (d) => new Date(d).toLocaleString('ar-SA-u-nu-latn', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const stones = (m) => [['zircon_g', 'زركون', 'g'], ['diamond_ct', 'ألماس', 'ct'], ['pearl_g', 'لؤلؤ', 'g'], ['stone_g', 'حجر', 'g']]
  .filter(([k]) => Number(m[k]) > 0).map(([k, l, u]) => `${l} ${Number(m[k])}${u}`).join(' · ');

/** تتبع قطعة الذهب برقمها: مراحلها بين العمال والمكائن، وعند من هي الآن */
export default function PieceTrack({ t }) {
  const { can } = useAuth();
  const code = moveCode({ lot: t.lot });
  const live = t.moves.filter((m) => !m.voided_at);
  const first = live[0];
  return (
    <Card className="mt" title={<span>قطعة رقم <b dir="ltr">{code}</b></span>}
      actions={t.holder ? <Badge tone="gold">لدى {t.holder.name}</Badge> : <Badge tone="ok">في المخزن / مستلمة</Badge>}>
      <div className="pt-grid">
      <div>
      <h6 className="pt-h">المراحل</h6>
      <ol className="pt-steps">
        {t.moves.map((m) => (
          <li key={m.id} className={`${m.dir} ${m.voided_at ? 'void' : ''}`}>
            <span className="pt-dot">{m.dir === 'out' ? '📤' : '📥'}</span>
            <div>
              <b>{m.dir === 'out' ? 'تسليم إلى' : 'استلام من'} {m.party_name}</b>{m.task ? <span className="pt-task">{m.task}</span> : null}
              <div className="small"><b dir="ltr">{fmtW(m.gross ?? m.weight)} g</b>{stones(m) ? ` (ذهب ${fmtW(m.weight)})` : ''}{m.karat ? ` · عيار ${karatLabel(m)}` : ''}{stones(m) ? ` · ${stones(m)}` : ''}{m.details ? ` · ${detailsText(m.details)}` : ''}</div>
              <div className="small text-body-secondary">{when(m.created_at)} · {m.by_name || ''}{m.voided_at ? ` · ملغاة: ${m.void_reason || ''}` : ''}</div>
            </div>
          </li>
        ))}
      </ol>
      </div>
      <PieceInfo t={t} live={live} />
      </div>
      <div className="hrow gap wrap mt">
        {t.holder && can('golddesk.in') && <LinkBtn kind="ok" to={`/gold/${t.holder.id}?${new URLSearchParams({ dir: 'in', ref: code })}`}>استلامها من {t.holder.name}</LinkBtn>}
        {!t.holder && t.last && can('golddesk.out') && <LinkBtn kind="primary" to={`/gold?code=${code}`}>تسليمها لعامل</LinkBtn>}
        {t.last && <Link className="link" to={`/gold/${t.last.party_id}`}>كشف {t.last.party_name}</Link>}
      </div>
    </Card>
  );
}
