import { useState } from 'react';
import { fmtW, fmtDT } from '../../format.js';
import { Page, Table, Loader, ErrorBox, useFetch, SearchSelect } from '../../ui.jsx';
import { moveCode } from '../../goldLabel.js';

const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const PERIODS = [['month', 'هذا الشهر'], ['prev', 'الشهر الماضي'], ['30', 'آخر 30 يوم'], ['all', 'الكل']];
function range(p) {
  const n = new Date();
  if (p === 'month') return [iso(new Date(n.getFullYear(), n.getMonth(), 1)), ''];
  if (p === 'prev') return [iso(new Date(n.getFullYear(), n.getMonth() - 1, 1)), iso(new Date(n.getFullYear(), n.getMonth(), 0))];
  if (p === '30') return [iso(new Date(n.getTime() - 29 * 864e5)), ''];
  return ['', ''];
}
const pct = (v) => `${Number(v || 0).toFixed(2)}%`;
const over = (v) => (v > 0 ? <b className="text-danger" dir="ltr">{fmtW(v)}</b> : <span className="text-success">ضمن المسموح</span>);

/** كشف عجز العمال بالباركود (للإدارة): لكل باركود استُلم كاملاً = المسلَّم − المستلم، والمسموح والزائد */
export default function GoldLossReport() {
  const [period, setPeriod] = useState('month');
  const [party, setParty] = useState('');
  const [from, to] = range(period);
  const { data: parties } = useFetch('/gold-desk/parties?all=1');
  const { data, loading, error } = useFetch(`/gold-desk/loss?${new URLSearchParams({ from, to, party })}`);
  const tot = (data?.parties || []).reduce((a, x) => ({ out_w: a.out_w + x.out_w, in_w: a.in_w + x.in_w, loss: a.loss + x.loss, allowed: a.allowed + x.allowed, excess: a.excess + x.excess, count: a.count + x.count }),
    { out_w: 0, in_w: 0, loss: 0, allowed: 0, excess: 0, count: 0 });
  return (
    <Page title="كشف عجز العمال بالباركود" subtitle="لكل باركود استُلم كاملاً من العامل أو المكينة: الذهب المسلَّم − المستلم (مع الاستلامات الجزئية) = العجز، مقارنة بالعجز الطبيعي المسموح">
      <div className="pc-bar">
        <div className="chips">{PERIODS.map(([k, l]) => <button key={k} type="button" className={`chip ${period === k ? 'on' : ''}`} onClick={() => setPeriod(k)}>{l}</button>)}</div>
        <div style={{ minWidth: 260 }}>
          <SearchSelect value={party} onChange={(v) => setParty(v || '')} placeholder="كل العمال والمكائن"
            options={[{ value: '', label: 'كل العمال والمكائن' }, ...(parties || []).filter((p) => p.kind !== 'supervisor').map((p) => ({ value: String(p.id), label: p.name }))]} />
        </div>
      </div>
      {error ? <ErrorBox error={error} /> : loading && !data ? <Loader /> : (
        <>
          <div className="gl-sum">
            <div><span>باركودات مستلمة</span><b>{tot.count}</b></div>
            <div><span>الذهب المسلَّم</span><b dir="ltr">{fmtW(tot.out_w)}</b></div>
            <div><span>الذهب المستلم</span><b dir="ltr">{fmtW(tot.in_w)}</b></div>
            <div className="bad"><span>إجمالي العجز</span><b dir="ltr">{fmtW(tot.loss)}</b><small>{pct(tot.out_w ? (tot.loss / tot.out_w) * 100 : 0)}</small></div>
            <div><span>المسموح (الطبيعي)</span><b dir="ltr">{fmtW(tot.allowed)}</b></div>
            <div className={tot.excess > 0 ? 'bad' : 'ok'}><span>الزائد عن المسموح</span><b>{tot.excess > 0 ? fmtW(tot.excess) : 'ضمن المسموح'}</b></div>
          </div>
          {!party && (data?.parties || []).length > 0 && (
            <>
              <h2 className="gd-h mt">حسب العامل</h2>
              <Table rows={data.parties} onRow={(r) => setParty(String(r.party_id))} rowClass={(r) => (r.excess > 0 ? 'gl-over' : '')}
                columns={[
                  ['العامل / المكينة', (r) => <b>{r.party_name}</b>],
                  ['الباركودات', 'count', { className: 'num' }],
                  ['المسلَّم', (r) => fmtW(r.out_w), { className: 'num' }],
                  ['المستلم', (r) => fmtW(r.in_w), { className: 'num' }],
                  ['العجز', (r) => <b className="text-danger">{fmtW(r.loss)}</b>, { className: 'num' }],
                  ['النسبة', (r) => pct(r.out_w ? (r.loss / r.out_w) * 100 : 0), { className: 'num' }],
                  ['المسموح', (r) => fmtW(r.allowed), { className: 'num' }],
                  ['الزائد', (r) => over(r.excess), { className: 'num' }],
                ]} />
            </>
          )}
          <h2 className="gd-h mt">حسب الباركود</h2>
          <Table rows={data?.rows} empty="لا توجد باركودات مستلمة كاملة في هذه الفترة" rowClass={(r) => (r.excess > 0 ? 'gl-over' : '')}
            columns={[
              ['الباركود', (r) => <b dir="ltr">{moveCode({ lot: r.lot })}</b>],
              ['العامل / المكينة', 'party_name'],
              ['المهنة', (r) => r.task || '—'],
              ['التسليم', (r) => <span className="small">{fmtDT(r.first_at)}</span>],
              ['الاستلام الكامل', (r) => <span className="small">{fmtDT(r.created_at)}</span>],
              ['القطع', (r) => r.out_pieces ?? '—', { className: 'num' }],
              ['المسلَّم', (r) => fmtW(r.out_w), { className: 'num' }],
              ['المستلم', (r) => <>{fmtW(r.in_w)}{r.parts ? <small className="d-block text-body-secondary">منها {r.parts} جزئي</small> : null}</>, { className: 'num' }],
              ['العجز', (r) => <b className={r.loss > 0 ? 'text-danger' : 'text-success'}>{fmtW(r.loss)}</b>, { className: 'num' }],
              ['النسبة', (r) => pct(r.loss_pct_actual), { className: 'num' }],
              ['المسموح', (r) => <span title={`${r.loss_pct || 0}%`}>{fmtW(r.allowed)}</span>, { className: 'num' }],
              ['الزائد', (r) => over(r.excess), { className: 'num' }],
              ['ملاحظة', (r) => <span className="small">{r.note || ''}</span>],
            ]} />
        </>
      )}
    </Page>
  );
}
