import { Link } from 'react-router-dom';
import { fmtW } from '../../format.js';
import { useAuth } from '../../auth.jsx';
import { Card, LinkBtn, Badge } from '../../ui.jsx';
import { moveCode } from '../../goldLabel.js';
import { detailsText, karatLabel } from './Stones.jsx';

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
      {first && (
        <div className="small text-body-secondary mb-2">
          {first.pieces ? `العدد ${first.pieces} · ` : ''}{stones(t.last || first) || ''}{first.note ? ` · ${first.note}` : ''}
        </div>
      )}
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
      <div className="hrow gap wrap mt">
        {t.holder && can('golddesk.in') && <LinkBtn kind="ok" to={`/gold/${t.holder.id}?${new URLSearchParams({ dir: 'in', ref: code })}`}>استلامها من {t.holder.name}</LinkBtn>}
        {!t.holder && t.last && can('golddesk.out') && <LinkBtn kind="primary" to={`/gold?code=${code}`}>تسليمها لعامل</LinkBtn>}
        {t.last && <Link className="link" to={`/gold/${t.last.party_id}`}>كشف {t.last.party_name}</Link>}
      </div>
    </Card>
  );
}
