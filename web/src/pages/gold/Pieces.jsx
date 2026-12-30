import { useState } from 'react';
import { api } from '../../api.js';
import { fmtW, fmtDT } from '../../format.js';
import { useScanner } from '../../useScanner.js';
import { Page, ScanInput, Table, Loader, ErrorBox, useFetch, useToast, Btn } from '../../ui.jsx';
import { moveCode } from '../../goldLabel.js';
import PieceTrack, { stageName } from './PieceTrack.jsx';
import { karatLabel } from './Stones.jsx';

const STONES = [['zircon_g', 'زركون', 'g'], ['diamond_ct', 'ألماس', 'ct'], ['pearl_g', 'لؤلؤ', 'g'], ['stone_g', 'حجر', 'g']];
const stonesOf = (m) => STONES.filter(([k]) => Number(m[k]) > 0).map(([k, l, u]) => `${l} ${Number(m[k])}${u}`).join(' · ');
const ago = (d) => {
  const h = (Date.now() - new Date(d).getTime()) / 36e5;
  return h < 1 ? 'الآن' : h < 24 ? `${Math.floor(h)} ساعة` : `${Math.floor(h / 24)} يوم`;
};
const FILTERS = [['open', 'عند العمال والمكائن'], ['done', 'مستلمة'], ['all', 'الكل']];

/** متابعة الباركودات: كل القطع وعند من هي الآن، والتفاصيل والمراحل بمسح QR */
export default function Pieces() {
  const [status, setStatus] = useState('open');
  const [q, setQ] = useState('');
  const [sort, setSort] = useState('desc');
  const [track, setTrack] = useState(null);
  const toast = useToast();
  const { data, loading, error, reload } = useFetch(`/gold-desk/lots?${new URLSearchParams({ status, q: q.trim(), sort })}`);
  const open = async (lot) => {
    try { setTrack(await api.get(`/gold-desk/lots/${lot}`)); window.scrollTo({ top: 0, behavior: 'smooth' }); } catch (e) { toast(e.message, 'bad'); }
  };
  const scan = async (code) => {
    try {
      const m = await api.get(`/gold-desk/moves/lookup?code=${encodeURIComponent(String(code).trim())}`);
      if (!m.lot) throw new Error('هذه حركة قديمة بدون رقم قطعة');
      await open(m.lot);
    } catch (e) { toast(e.message, 'bad'); }
  };
  useScanner(scan);
  return (
    <Page title="متابعة الباركودات" subtitle="امسح QR القطعة لمعرفة تفاصيلها ومراحلها، أو تابع القطع الموجودة عند العمال والمكائن">
      <ScanInput onScan={scan} placeholder="امسح QR القطعة أو اكتب رقمها" />
      {track && (
        <div className="pc-track">
          <button type="button" className="btn-x pc-close" title="إغلاق" onClick={() => setTrack(null)}>×</button>
          <PieceTrack t={track} onStage={reload} />
        </div>
      )}
      <div className="pc-bar mt">
        <div className="chips">
          {FILTERS.map(([k, l]) => <button key={k} type="button" className={`chip ${status === k ? 'on' : ''}`} onClick={() => setStatus(k)}>{l}</button>)}
        </div>
        <select className="form-select pc-sort" value={sort} onChange={(e) => setSort(e.target.value)} title="الترتيب">
          <option value="desc">بالرقم تنازلي (الأحدث رقماً أولاً)</option>
          <option value="asc">بالرقم تصاعدي (000001 أولاً)</option>
          <option value="recent">آخر حركة أولاً</option>
        </select>
        <input className="form-control pc-q" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="بحث بالرقم أو اسم العامل أو الملاحظة" />
        <Btn kind="ghost" onClick={reload}>تحديث</Btn>
      </div>
      {data?.open && (
        <div className="pc-sum">
          عند العمال والمكائن الآن: <b>{data.open.n}</b> قطعة بوزن إجمالي <b dir="ltr">{fmtW(data.open.g)}</b> جم
        </div>
      )}
      {error ? <ErrorBox error={error} /> : loading && !data ? <Loader /> : (
        <Table rows={data?.rows} onRow={(r) => open(r.lot)} empty="لا توجد قطع"
          rowClass={(r) => (r.dir === 'out' && Date.now() - new Date(r.last_at).getTime() > 3 * 864e5 ? 'pc-old' : '')}
          columns={[
            ['الرقم', (r) => <b dir="ltr">{moveCode({ lot: r.lot })}</b>],
            ['الحالة', (r) => (r.dir === 'out'
              ? <span className="pc-st out">لدى {r.party_name}</span>
              : <span className="pc-st in">مستلمة من {r.party_name}</span>)],
            ['مرحلة القطعة', (r) => (r.stage ? <span className={`pc-stage s-${r.stage}`}>{stageName(r.stage)}</span> : '—')],
            ['المهنة', (r) => r.task || '—'],
            ['الوزن الإجمالي', (r) => <b dir="ltr">{fmtW(r.gross)}</b>, { className: 'num' }],
            ['الذهب', (r) => <span dir="ltr">{fmtW(r.weight)}</span>, { className: 'num' }],
            ['العيار', (r) => karatLabel(r) || '—'],
            ['الأحجار', (r) => <span className="small">{stonesOf(r) || '—'}</span>],
            ['العدد', (r) => r.pieces ?? '—'],
            ['ملاحظة', (r) => <span className="small">{r.note || ''}</span>],
            ['المراحل', 'moves', { className: 'num' }],
            ['آخر حركة', (r) => <span className="small" title={fmtDT(r.last_at)}>منذ {ago(r.last_at)}</span>],
          ]} />
      )}
    </Page>
  );
}
