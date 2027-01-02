import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api } from '../../api.js';
import { useAuth } from '../../auth.jsx';
import { useScanner } from '../../useScanner.js';
import { Btn, CameraScanner, Field, Input, Select, Modal, Loader, ErrorBox, Empty, WeightInput, ReasonModal, SearchSelect, useFetch, useAction, useToast, askConfirm } from '../../ui.jsx';
import { fmtW, fmtMoney, fmtDT } from '../../format.js';
import { printGoldLabels, loadLabelCfg, saveLabelCfg, drawGoldLabel, moveCode } from '../../goldLabel.js';
import { zebraPrinters } from '../../zebra.js';
import { nameEn } from '../../translit.js';
import { printUrl } from '../../components/WorkerStatement.jsx';
import { StonesBox, emptyStones, stonesFromMove, stonesPayload, pearlG, diamondCt, detailsText, karatLabel } from './Stones.jsx';

const KARATS = [18, 21, 24];
const KIND = { worker: 'عامل', machine: 'مكينة' };
/** الأحجار مع الحركة: [المفتاح، الاسم، الوحدة] */
const STONES = [['zircon_g', 'زركون', 'جم'], ['stone_g', 'حجر', 'جم'], ['pearl_g', 'لؤلؤ', 'جم'], ['diamond_ct', 'ألماس', 'قيراط']];
const stonesText = (m) => {
  const st = STONES.filter(([k]) => Number(m[k]) > 0).map(([k, l, u]) => `${l} ${Number(m[k])}${u === 'قيراط' ? 'ct' : 'g'}`);
  const tot = m.gross ?? m.weight;
  return st.length ? `${st.join(' · ')}${tot != null ? ` (مع الذهب ${fmtW(tot)}g)` : ''}` : '';
};
/** الوزن الإجمالي المسجل على العامل (الذهب + الأحجار) */
const grossOf = (m) => m.gross ?? m.weight;
const numOnly = (v) => String(v).replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace('٫', '.').replace(/[^\d.]/g, '');
const g = (v) => `${fmtW(v)} جم`;
const pref = (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
const setPref = (k, v) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } };
const ym = (d) => d.toISOString().slice(0, 7);
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** تسليم واستلام الذهب — دفتر مبسط مثل الإكسل */
export default function GoldDesk() {
  const { id } = useParams();
  const [sp, setSp] = useSearchParams();
  const nav = useNavigate();
  const toast = useToast();
  const [scanned, setScanned] = useState(null);
  const [printOpen, setPrintOpen] = useState(false);

  const lookup = async (code) => {
    try { setScanned(await api.get(`/gold-desk/moves/lookup?code=${encodeURIComponent(code)}`)); } catch (e) { toast(e.message, 'bad'); }
  };
  useScanner((code) => lookup(code), !scanned);
  useEffect(() => { const c = sp.get('code'); if (c) { lookup(c); sp.delete('code'); setSp(sp, { replace: true }); } }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <>
      {id ? <PartyView id={Number(id)} onPrintCfg={() => setPrintOpen(true)} /> : <Home onLookup={lookup} onPrintCfg={() => setPrintOpen(true)} />}
      <MoveModal move={scanned} onClose={() => setScanned(null)} onOpen={(pid, q) => { setScanned(null); nav(`/gold/${pid}${q || ''}`); }} />
      <PrintCfgModal open={printOpen} onClose={() => setPrintOpen(false)} />
    </>
  );
}

// ------------------------------------------------------------------ الصفحة الرئيسية: العمال والمكائن
function Home({ onLookup, onPrintCfg }) {
  const { can } = useAuth();
  const settings = can('golddesk.parties', 'golddesk.import');
  const toast = useToast();
  const { data: parties, error, reload } = useFetch('/gold-desk/parties', { live: ['gd_moves'] });
  const { data: sum, reload: reloadSum } = useFetch('/gold-desk/summary');
  const [q, setQ] = useState('');
  const [modal, setModal] = useState(null);
  const nav = useNavigate();
  const norm = (t) => String(t || '').toLowerCase().replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه');
  const list = (parties || []).filter((p) => !q || norm(p.name).includes(norm(q)) || String(p.code || '') === q.trim());
  const reloadAll = () => { reload(); reloadSum(); };
  // باركود عام: يُسجَّل في عهدة المشرف نفسه حتى يُسلَّم لعامل (بمسح الباركود في تسليم العامل)
  const general = async () => {
    try { const mp = await api.get('/gold-desk/my-party'); nav(`/gold/${mp.id}?dir=out`); } catch (e) { toast(e.message, 'bad'); }
  };
  const submitSearch = (e) => {
    e.preventDefault();
    if (/^(gd?)?-?\d{4,9}$/i.test(q.trim()) && !list.length) { onLookup(q.trim()); setQ(''); return; }
    if (list.length === 1) nav(`/gold/${list[0].id}`);
  };
  return (
    <div className="page container-fluid gd">
      <div className="page-h">
        <div><h1>تسليم واستلام الذهب</h1><p className="text-body-secondary mb-0">اختر العامل، ثم سلّم أو استلم بالوزن — وكل وزن مستلم له ملصق باركود.</p></div>
        <div className="hrow gap wrap no-print">
          {can('golddesk.out') && <Btn kind="primary" onClick={general}>➕ باركود عام</Btn>}
          <Btn kind="ghost" onClick={() => setModal('today')}>📋 حركات اليوم</Btn>
          <Btn kind="ghost" onClick={() => setModal('closings')}>⚖ تقارير الجرد</Btn>
          <Btn kind="ghost" onClick={onPrintCfg}>🖨 إعدادات الطباعة</Btn>
          {settings && <Btn kind="ghost" onClick={() => setModal('settings')}>⚙ العمال والمهن</Btn>}
        </div>
      </div>
      <ErrorBox error={error} />
      {sum && (
        <div className="gd-stats">
          <div><span>الذهب عند العمال</span><b>{g(sum.workers)}</b></div>
          <div><span>الذهب في المكائن</span><b>{g(sum.machines)}</b></div>
          <div className="em"><span>الإجمالي</span><b>{g(sum.total)}</b></div>
          <div><span>اليوم</span><b className="small-b">تسليم {fmtW(sum.today_out)} · استلام {fmtW(sum.today_in)}</b><small>{sum.today_count} حركة</small></div>
        </div>
      )}
      <form onSubmit={submitSearch} className="mb-3">
        <input className="form-control form-control-lg" value={q} onChange={(e) => setQ(e.target.value)} placeholder="ابحث باسم العامل أو رقمه، أو امسح باركود الوزن" autoFocus />
      </form>
      {!parties ? <Loader /> : !list.length ? <Empty>{q ? 'لا يوجد عامل بهذا الاسم' : 'لا يوجد عمال — أضفهم من «العمال والمهن» أو استورد ملف الإكسل'}</Empty> : (
        ['worker', 'machine'].map((k) => {
          const items = list.filter((p) => p.kind === k);
          // عهدة المشرفين: في نفس صف المكائن، أقصى اليسار
          const sups = k === 'machine' ? list.filter((p) => p.kind === 'supervisor') : [];
          if (!items.length && !sups.length) return null;
          const tile = (p, style) => (
            <Link key={p.id} to={`/gold/${p.id}`} className={`gd-tile ${p.kind === 'supervisor' ? 'sup' : ''}`} style={style}>
              <div className="gd-tile-top"><b>{p.name}</b>{p.code && <span className="gd-code">{p.code}</span>}</div>
              <div className="gd-tile-task">{p.task_name || (p.kind === 'machine' ? 'مكينة' : p.kind === 'supervisor' ? 'عهدة مشرف (باركودات عامة)' : '—')}</div>
              <div className={`gd-tile-bal ${p.balance < 0 ? 'neg' : ''}`}>{fmtW(p.balance)} <small>جم</small></div>
              <div className="gd-tile-foot">{p.today ? `اليوم ${p.today} حركة` : p.last_at ? `آخر حركة ${fmtDT(p.last_at)}` : 'لا حركات'}</div>
            </Link>
          );
          return (
            <section key={k} className="mb-4">
              <h2 className="gd-h gd-h-split">
                <span className="gd-h-t">{k === 'worker' ? 'العمال' : 'المكائن'} <span>{items.length}</span></span>
                {sups.length > 0 && <span className="gd-h-t">عهدة المشرفين <span>{sups.length}</span></span>}
              </h2>
              <div className="gd-tiles">
                {sups.map((p, i) => tile(p, { gridColumn: '-2 / -1', gridRow: i + 1 }))}
                {items.map((p) => tile(p))}
              </div>
            </section>
          );
        })
      )}
      <TodayModal open={modal === 'today'} onClose={() => setModal(null)} />
      <ClosingsModal open={modal === 'closings'} onClose={() => setModal(null)} />
      {settings && <SettingsModal open={modal === 'settings'} onClose={() => { setModal(null); reloadAll(); }} parties={parties || []} />}
    </div>
  );
}

// ------------------------------------------------------------------ صفحة العامل: تسليم/استلام + الكشف
const PERIODS = [['month', 'هذا الشهر'], ['prev', 'الشهر الماضي'], ['30', 'آخر 30 يوم'], ['all', 'الكل']];
function periodRange(p) {
  const now = new Date();
  if (p === 'month') return [iso(new Date(now.getFullYear(), now.getMonth(), 1)), ''];
  if (p === 'prev') return [iso(new Date(now.getFullYear(), now.getMonth() - 1, 1)), iso(new Date(now.getFullYear(), now.getMonth(), 0))];
  if (p === '30') return [iso(new Date(now.getTime() - 29 * 864e5)), ''];
  return ['', ''];
}

function PartyView({ id, onPrintCfg }) {
  const { can, me } = useAuth();
  const nav = useNavigate();
  const [canOut, canIn, canVoidAny, canClose, canEdit] = ['golddesk.out', 'golddesk.in', 'golddesk.void', 'golddesk.close', 'golddesk.parties'].map((x) => can(x));
  const [sp, setSp] = useSearchParams();
  const [period, setPeriod] = useState(() => pref('gd_period', 'month'));
  const [from, to] = periodRange(period);
  const url = `/gold-desk/parties/${id}/statement?from=${from}&to=${to}`;
  const { data: st, error, reload } = useFetch(url, { live: ['gd_moves'] });
  const { data: tasks } = useFetch('/gold-desk/tasks');
  const [dir, setDir] = useState(() => sp.get('dir') || null);
  const [last, setLast] = useState(null);
  const [voidM, setVoidM] = useState(null);
  const [editM, setEditM] = useState(null);
  const [closeOpen, setCloseOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [run, busy] = useAction();
  const toast = useToast();
  const p = st?.party;
  useEffect(() => { setPref('gd_period', period); }, [period]);
  useEffect(() => { setLast(null); }, [id]);

  // بيانات «تسليم هذا الوزن لعامل آخر» تُقرأ مرة واحدة قبل تنظيف الرابط
  const [prefill] = useState(() => ({ ref: sp.get('ref') || '', weight: sp.get('w') || '', karat: sp.get('k') || '', note: sp.get('note') || '', ...Object.fromEntries(STONES.map(([k]) => [k, sp.get(k) || ''])) }));
  useEffect(() => { if (sp.get('w') || sp.get('ref')) { ['ref', 'w', 'k', 'note', 'dir', ...STONES.map(([k]) => k)].forEach((k) => sp.delete(k)); setSp(sp, { replace: true }); } }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const print = async (m) => {
    try { await printGoldLabels([{ ...m, party_name: m.party_name || p?.name }]); } catch (e) { toast(e.message, 'bad'); }
  };
  const saved = async ({ move, transfer }) => {
    setLast(move);
    reload();
    // الطباعة التلقائية: إعداد مستقل للاستلام (auto) وللتسليم (autoOut)
    const c = loadLabelCfg();
    // يُطبع الباركود فقط عند صدور رقم جديد؛ الحركة على باركود موجود (ممسوح أو محوّل) لا تطبع ملصقاً ثانياً
    const list = [move].filter((m) => (m.fresh ?? !m.ref_id) && (m.dir === 'in' ? c.auto : c.autoOut) !== false).map((m) => ({ ...m, to_name: transfer?.party_name || m.to_name }));
    if (list.length) { try { await printGoldLabels(list); } catch (e) { toast(e.message, 'bad'); } }
  };
  const doVoid = (reason) => run(async () => { await api.post(`/gold-desk/moves/${voidM.id}/void`, { reason }); setVoidM(null); if (last?.id === voidM.id) setLast(null); reload(); }, 'تم إلغاء الحركة');
  const unvoid = async (m) => {
    if (!(await askConfirm(`إرجاع الحركة الملغاة ${m.no} (${fmtW(m.weight)} جم)؟ تعود للكشف والرصيد كما كانت.`))) return;
    run(async () => { await api.post(`/gold-desk/moves/${m.id}/unvoid`); reload(); }, 'تم إرجاع الحركة');
  };
  // التعديل مثل الإلغاء: لمن سجّل الحركة خلال 15 دقيقة، أو للإدارة في أي وقت
  const canEditMove = (m) => !m.voided_at && !m.closing_id && (m.dir === 'in' || m.dir === 'out') && (canVoidAny || (m.created_by === me?.id && Date.now() - new Date(m.created_at).getTime() < 15 * 60 * 1000));
  const canVoid = (m) => !m.voided_at && !m.closing_id && m.dir !== 'opening' && (canVoidAny || (m.created_by === me?.id && Date.now() - new Date(m.created_at).getTime() < 15 * 60 * 1000));

  if (error) return <div className="page container-fluid"><ErrorBox error={error} /></div>;
  if (!st) return <Loader />;
  return (
    <div className="page container-fluid gd">
      <div className="page-h">
        <div>
          <Link to="/gold" className="back">→ كل العمال</Link>
          <h1>{p.name} {p.code && <span className="gd-code">{p.code}</span>} <span className="gd-h-en" dir="ltr">{nameEn(p)}</span></h1>
          <p className="text-body-secondary mb-0">{KIND[p.kind]}{p.task_name ? ` · ${p.task_name}` : ''}{!p.active ? ' · موقوف' : ''}</p>
        </div>
        <div className="hrow gap wrap no-print">
          <Btn kind="ghost" onClick={onPrintCfg}>🖨 إعدادات الطباعة</Btn>
          {canEdit && <Btn kind="ghost" onClick={() => setEditOpen(true)}>✎ تعديل</Btn>}
          {canClose && <Btn kind="ghost" onClick={() => setCloseOpen(true)}>⚖ جرد العامل</Btn>}
        </div>
      </div>

      <div className="gd-stats">
        <div className="em"><span>الذهب عند {p.kind === 'machine' ? 'المكينة' : 'العامل'} الآن</span><b>{g(p.balance)}</b></div>
        <div><span>الوزن القائم عنده (إجمالي)</span><b>{g(p.gross_balance)}</b><small>الذهب مع الزركون والأحجار واللؤلؤ والألماس</small></div>
        <div><span>عليه في الفترة (تسليم)</span><b>{g(st.totals.out)}</b></div>
        <div><span>له في الفترة (استلام)</span><b>{g(st.totals.in)}</b></div>
        {stonesText(st.stones_balance) && <div><span>الأحجار عنده الآن</span><b className="small-b">{stonesText(st.stones_balance)}</b></div>}
      </div>

      {p.active && (canOut || canIn) && (
        <div className={`gd-actions no-print ${canOut && canIn ? '' : 'one'}`}>
          {canOut && <button type="button" className={`gd-big out ${dir === 'out' ? 'on' : ''}`} onClick={() => setDir(dir === 'out' ? null : 'out')}>
            <span>📤</span><b>تسليم ذهب للعامل</b><small>يُسجَّل «عليه» ويُطبع الباركود</small>
          </button>}
          {canIn && <button type="button" className={`gd-big in ${dir === 'in' ? 'on' : ''}`} onClick={() => setDir(dir === 'in' ? null : 'in')}>
            <span>📥</span><b>استلام ذهب من العامل</b><small>يُسجَّل «له» ويُطبع الباركود</small>
          </button>}
        </div>
      )}
      {dir && p.active && (dir === 'out' ? canOut : canIn) && <MoveForm key={`${dir}-${id}`} dir={dir} party={p} tasks={tasks || []} prefill={prefill} onSaved={saved} onCancel={() => setDir(null)} />}

      {last && (
        <div className={`gd-last ${last.dir}`}>
          <div>✓ {last.dir === 'in' ? 'تم الاستلام' : 'تم التسليم'}: <b>{g(last.weight)}</b>{last.karat ? ` · عيار ${karatLabel(last)}` : ''} — {last.details?.raw ? <b>خامات (بدون رقم QR)</b> : <>رقم <b dir="ltr">{moveCode(last)}</b></>}</div>
          <div className="hrow gap">
            <Btn size="sm" onClick={() => print(last)}>🖨 طباعة الباركود</Btn>
            {canEditMove(last) && <Btn size="sm" kind="ghost" onClick={() => setEditM(last)}>✏ تعديل</Btn>}
            {canVoid(last) && <Btn size="sm" kind="ghost" onClick={() => setVoidM(last)}>إلغاء</Btn>}
          </div>
        </div>
      )}

      <div className="card mt-3">
        <div className="card-header bg-transparent d-flex flex-wrap gap-2 align-items-center justify-content-between">
          <b>كشف الحساب</b>
          <div className="hrow gap wrap">
            <div className="chips">{PERIODS.map(([k, l]) => <button key={k} type="button" className={`chip ${period === k ? 'on' : ''}`} onClick={() => setPeriod(k)}>{l}</button>)}</div>
            <button type="button" className="btn btn-sm btn-outline-secondary" onClick={() => printUrl(`/print/gold-statement/${id}?${new URLSearchParams({ from, to })}`)}>🖨 طباعة الكشف</button>
            <a className="btn btn-sm btn-outline-secondary" href={`/api/gold-desk/parties/${id}/statement.xlsx?from=${from}&to=${to}`}>⬇ Excel</a>
          </div>
        </div>
        <div className="table-responsive">
          <table className="table align-middle mb-0 gd-table">
            <thead><tr><th>الرقم</th><th>الباركود</th><th>التاريخ</th><th className="num">عليه</th><th className="num">له</th><th className="num">الرصيد</th><th>العيار</th><th>المهنة</th><th>القطع</th><th>الأحجار</th><th>ملاحظة</th><th>بواسطة</th><th /></tr></thead>
            <tbody>
              {!st.moves.length && <tr><td colSpan={13} className="text-center text-body-secondary py-4">لا حركات في هذه الفترة</td></tr>}
              {/* الأحدث أولاً (الرصيد الجاري محسوب بالترتيب الزمني) */}
              {[...st.moves].reverse().map((m) => (
                <tr key={m.id} className={m.voided_at ? 'gd-void' : m.dir === 'opening' || m.dir === 'adjust' ? 'gd-adj' : ''}>
                  <td dir="ltr" className="text-nowrap">{m.no}</td>
                  <td dir="ltr" className="text-nowrap">{m.lot ? <b className="gd-lot" title={m.src_lot ? `استلام جزئي من ${moveCode({ lot: m.src_lot })}` : ''}>{moveCode(m)}{m.src_lot ? '*' : ''}</b> : m.details?.raw ? <span className="gd-raw-t">خامات</span> : ''}</td>
                  <td className="text-nowrap small">{fmtDT(m.created_at)}</td>
                  <td className="num out">{m.dir === 'out' ? fmtW(m.weight) : m.dir !== 'in' && m.weight > 0 ? fmtW(m.weight) : ''}</td>
                  <td className="num in">{m.dir === 'in' ? fmtW(m.weight) : m.dir !== 'out' && m.weight < 0 ? fmtW(-m.weight) : ''}</td>
                  <td className="num"><b>{m.balance == null ? '—' : fmtW(m.balance)}</b></td>
                  <td>{karatLabel(m)}</td>
                  <td>{m.task || (m.dir === 'opening' ? 'رصيد افتتاحي' : m.dir === 'adjust' ? 'تسوية جرد' : '')}</td>
                  <td>{m.pieces ?? ''}</td>
                  <td className="small">{stonesText(m)}{m.details && <div className="text-body-secondary">{detailsText(m.details)}</div>}</td>
                  <td className="small">{m.note}{m.voided_at && <div className="text-danger">ملغاة: {m.void_reason}</div>}</td>
                  <td className="small text-nowrap">{m.by_name}</td>
                  <td className="text-nowrap no-print">
                    {(m.dir === 'in' || m.dir === 'out') && !m.voided_at && <button type="button" className="btn btn-sm btn-link p-0 me-2" title="طباعة الباركود" onClick={() => print(m)}>🖨</button>}
                    {canEditMove(m) && <button type="button" className="btn btn-sm btn-link p-0 me-2" onClick={() => setEditM(m)}>✏ تعديل</button>}
                    {canVoid(m) && <button type="button" className="btn btn-sm btn-link text-danger p-0" onClick={() => setVoidM(m)}>إلغاء</button>}
                    {canVoidAny && m.voided_at && (m.dir === 'in' || m.dir === 'out') && <button type="button" className="btn btn-sm btn-link text-success p-0" onClick={() => unvoid(m)}>↩ إرجاع</button>}
                  </td>
                </tr>
              ))}
            {from && <tr className="gd-open"><td colSpan={5}>الرصيد السابق (قبل {from})</td><td className="num"><b>{fmtW(st.opening)}</b></td><td colSpan={7} /></tr>}
            </tbody>
            <tfoot><tr><th colSpan={3}>الإجمالي</th><th className="num">{fmtW(st.totals.out)}</th><th className="num">{fmtW(st.totals.in)}</th><th className="num">{fmtW(st.closing)}</th><th colSpan={7} className="small text-body-secondary fw-normal">العجز الطبيعي للمستلم في الفترة: {g(st.totals.normal)}</th></tr></tfoot>
          </table>
        </div>
      </div>

      {st.closings.length > 0 && (
        <div className="card mt-3">
          <div className="card-header bg-transparent"><b>الجرد السابق</b></div>
          <ClosingsTable rows={st.closings} />
        </div>
      )}

      {editM && <EditMoveModal move={editM} tasks={tasks || []} onClose={() => setEditM(null)} onSaved={(mv) => { setEditM(null); if (last?.id === mv.id) setLast(mv); reload(); }} />}
      <ReasonModal open={!!voidM} title={voidM ? `إلغاء الحركة ${voidM.no} (${g(voidM.weight)})` : ''} label="سبب الإلغاء" danger busy={busy} onClose={() => setVoidM(null)} onSubmit={doVoid} />
      {canClose && <CloseModal open={closeOpen} party={p} onClose={() => setCloseOpen(false)} onDone={() => { setCloseOpen(false); reload(); }} />}
      {canEdit && <PartyModal open={editOpen} party={p} tasks={tasks || []} onClose={() => setEditOpen(false)} onSaved={() => { setEditOpen(false); reload(); }} onDeleted={(t) => { setEditOpen(false); nav(t?.id ? `/gold/${t.id}` : '/gold'); }} />}
    </div>
  );
}

/** تعديل حركة خلال 15 دقيقة (لصاحبها): الأوزان والعيار والعدد والملاحظة والمهنة — العامل والباركود ثابتان */
function EditMoveModal({ move: m, tasks, onClose, onSaved }) {
  const d = m.details || {};
  const [lines, setLines] = useState(() => (d.karats?.length > 1 ? d.karats : [{ karat: m.karat || 18, weight: m.weight }]).map((x) => ({ karat: String(x.karat || 18), weight: String(x.weight) })));
  const [f, setF] = useState({ pieces: m.pieces ?? '', note: m.note || '', task: m.task || '', zircon_g: m.zircon_g || '', stone_g: m.stone_g || '', pearl_g: m.pearl_g || '', diamond_ct: m.diamond_ct || '' });
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e?.target ? e.target.value : e }));
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const left = Math.max(0, Math.ceil((15 * 60 * 1000 - (Date.now() - new Date(m.created_at).getTime())) / 60000));
  const gold = lines.reduce((a, x) => a + (Number(x.weight) || 0), 0);
  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const ls = lines.filter((x) => Number(x.weight) > 0);
      if (!ls.length) throw new Error('أدخل وزن الذهب');
      const rest = { ...d }; delete rest.karats;
      const body = { ...f, pieces: f.pieces === '' ? null : f.pieces, task: f.task || null, details: Object.keys(rest).length ? rest : null,
        ...(ls.length > 1 ? { karats: ls } : { weight: ls[0].weight, karat: ls[0].karat }) };
      const r = await api.put(`/gold-desk/moves/${m.id}`, body);
      toast('تم تعديل الحركة');
      onSaved(r.move);
    } catch (err) { toast(err.message, 'bad'); } finally { setBusy(false); }
  };
  return (
    <Modal open title={`تعديل ${m.dir === 'in' ? 'الاستلام' : 'التسليم'} ${m.no} — ${m.party_name || ''}`} onClose={onClose}>
      <form onSubmit={save} className="gd-edit">
        <p className="text-body-secondary small mb-2">{left > 0 ? `متاح لصاحب الحركة ${left} دقيقة فقط من وقت التسجيل. ` : 'تعديل إداري — يُسجَّل في سجل العمليات بالقيم قبل وبعد. '}العامل ورقم الباركود لا يتغيران — لتغييرهما ألغِ الحركة وسجّلها من جديد.</p>
        <div className="gd-edit-lines">
          {lines.map((x, i) => (
            <div key={i} className="hrow gap mb-2">
              <KaratSelect value={x.karat} onChange={(v) => setLines((l) => l.map((y, j) => (j === i ? { ...y, karat: v } : y)))} />
              <Input type="number" step="0.001" min="0" inputMode="decimal" value={x.weight} placeholder="وزن الذهب (جم)" autoFocus={i === 0}
                onChange={(e) => setLines((l) => l.map((y, j) => (j === i ? { ...y, weight: e.target.value } : y)))} />
              {lines.length > 1 && <button type="button" className="btn-x" onClick={() => setLines((l) => l.filter((_, j) => j !== i))}>×</button>}
            </div>
          ))}
          <div className="hrow gap"><Btn size="sm" kind="ghost" onClick={() => setLines((l) => [...l, { karat: '24', weight: '' }])}>+ عيار آخر</Btn><b className="ms-auto">وزن الذهب: {fmtW(gold)} جم</b></div>
        </div>
        <div className="row g-2 mt-1">
          <div className="col-6 col-md-3"><Field label="زركون (جم)"><Input type="number" step="0.001" min="0" value={f.zircon_g} onChange={set('zircon_g')} /></Field></div>
          <div className="col-6 col-md-3"><Field label="حجر (جم)"><Input type="number" step="0.001" min="0" value={f.stone_g} onChange={set('stone_g')} /></Field></div>
          <div className="col-6 col-md-3"><Field label="لؤلؤ (جم)" hint={d.pearl ? 'من تفصيل اللؤلؤ' : ''}><Input type="number" step="0.001" min="0" value={f.pearl_g} onChange={set('pearl_g')} disabled={!!d.pearl} /></Field></div>
          <div className="col-6 col-md-3"><Field label="ألماس (قيراط)" hint={d.diamonds ? 'من مخزون الألماس' : ''}><Input type="number" step="0.001" min="0" value={f.diamond_ct} onChange={set('diamond_ct')} disabled={!!d.diamonds} /></Field></div>
          <div className="col-6 col-md-3"><Field label="عدد القطع"><Input type="number" min="0" value={f.pieces} onChange={set('pieces')} /></Field></div>
          <div className="col-6 col-md-3"><Field label="المهنة"><Select value={f.task} onChange={set('task')} placeholder="—" options={tasks.map((t) => [t.name, t.name])} /></Field></div>
          <div className="col-12 col-md-6"><Field label="ملاحظة"><Input value={f.note} onChange={set('note')} maxLength={500} /></Field></div>
        </div>
        <div className="hrow gap mt-3"><Btn type="submit" kind="primary" busy={busy}>حفظ التعديل</Btn><Btn kind="ghost" onClick={onClose}>إغلاق</Btn></div>
      </form>
    </Modal>
  );
}

function KaratSelect({ value, onChange, big }) {
  const opts = KARATS.includes(Number(value)) || !value ? KARATS : [...KARATS, Number(value)];
  return (
    <select className={`form-select gd-ksel ${big ? 'big' : ''}`} value={value} onChange={(e) => onChange(e.target.value)} title="العيار">
      {opts.map((k) => <option key={k} value={k}>عيار {k}</option>)}
    </select>
  );
}

function MoveForm({ dir, party, tasks, prefill, onSaved, onCancel }) {
  const [weight, setWeight] = useState(prefill.weight || '');
  const [karat, setKarat] = useState(() => prefill.karat || '18');
  // عيارات إضافية في نفس الحركة: [{ karat, weight }]
  const [extra, setExtra] = useState([]);
  const setX = (i, patch) => setExtra((xs) => xs.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const extraW = extra.reduce((a, x) => a + (Number(x.weight) || 0), 0);
  const [task, setTask] = useState(party.task_name || '');
  const [pieces, setPieces] = useState('');
  const [note, setNote] = useState(prefill.note || '');
  const [st, setSt] = useState(() => ({ ...emptyStones(), zircon_g: prefill.zircon_g || '', stone_g: prefill.stone_g || '', diaTotal: prefill.diamond_ct || '', pearl: { ...emptyStones().pearl, g2: prefill.pearl_g || '' } }));
  // المشرف يكتب الوزن الإجمالي من الميزان؛ السبائك (العيارات الإضافية) والأحجار تُخصم منه فيبقى وزن الذهب
  const r3 = (v) => Math.round(v * 1000) / 1000;
  const total = Number(weight) || 0;
  const stonesW = r3((Number(st.zircon_g) || 0) + (Number(st.stone_g) || 0) + pearlG(st) + r3(diamondCt(st) * 0.2));
  const mainGold = r3(total - extraW - stonesW);
  const gold = r3(mainGold + extraW);
  const autoKey = dir === 'in' ? 'auto' : 'autoOut';
  const [auto, setAuto] = useState(() => loadLabelCfg()[autoKey] !== false);
  const [run, busy] = useAction();
  const ref = useRef(null);
  const codeRef = useRef(null);
  const toast = useToast();
  const { can } = useAuth();
  // الاستلام مقابل باركود التسليم: يُملأ الوزن والعيار والأحجار من حركة التسليم ويمكن تعديلها
  const [code, setCode] = useState('');
  const [refMove, setRefMove] = useState(null);
  const [trOpen, setTrOpen] = useState(false);
  const [partial, setPartial] = useState(false);
  const [raw, setRaw] = useState(false);
  const [cam, setCam] = useState(false);
  const [trQ, setTrQ] = useState('');
  const { data: all } = useFetch(trOpen ? '/gold-desk/parties' : null);
  useEffect(() => { (dir === 'in' ? codeRef : ref).current?.focus(); }, [dir]);
  const [code0] = useState(prefill.ref || '');
  useEffect(() => { if (code0) scan(null, code0); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const active = tasks.filter((t) => t.active);
  const scan = (e, given) => {
    e?.preventDefault();
    const c = (given || code).trim();
    if (!c) return;
    run(async () => {
      const m = await api.get(`/gold-desk/moves/lookup?code=${encodeURIComponent(c)}`);
      if (m.voided_at) throw new Error(`حركة الباركود ${c} ملغاة (${m.party_name}) — ارجعها من كشف ${m.party_name} بزر «↩ إرجاع»`);
      if (dir === 'in' && !(m.dir === 'out' && m.party_id === party.id)) toast(m.dir === 'out' ? `انتبه: هذا الباركود مسلّم إلى ${m.party_name} وليس ${party.name}` : `انتبه: هذا الباركود مستلم من ${m.party_name} ولم يُسلَّم لـ ${party.name}`, 'bad');
      if (dir === 'out' && m.dir === 'out' && m.party_kind !== 'supervisor') toast(`انتبه: هذا الباركود ما زال عند ${m.party_name} ولم يُستلم منه`, 'bad');
      setRefMove(m); setCode('');
      const ks = m.details?.karats;
      setWeight(String(m.gross ?? m.weight));
      if (ks?.length > 1) { setKarat(String(ks[0].karat)); setExtra(ks.slice(1).map((k) => ({ karat: String(k.karat), weight: String(k.weight) }))); }
      else { if (m.karat) setKarat(String(m.karat)); setExtra([]); }
      if (dir === 'in' && m.task && party.kind === 'worker' && m.party_id === party.id) setTask(m.task);
      setPieces(m.pieces ? String(m.pieces) : '');
      // الملاحظة تنتقل مع القطعة (بدون «محوّل من …») ويمكن تعديلها
      setNote(String(m.note || '').replace(/\s*—\s*محوّل من .*$/, ''));
      setSt(stonesFromMove(m));
      setPartial(false);
      // بعد استلام جزئي سابق: يُعبّأ الباقي عند العامل
      const h = m.holding;
      if (dir === 'in' && h && h.parts > 0) {
        setWeight(String(h.gross)); setExtra([]); setPieces(h.pieces != null ? String(h.pieces) : '');
        setSt({ ...emptyStones(), zircon_g: h.zircon_g ? String(h.zircon_g) : '', stone_g: h.stone_g ? String(h.stone_g) : '',
          pearl: { ...emptyStones().pearl, g2: h.pearl_g ? String(h.pearl_g) : '' }, diaTotal: h.diamond_ct ? String(h.diamond_ct) : '' });
      }
      setTimeout(() => ref.current?.select?.() || ref.current?.focus(), 0);
    });
  };
  const submit = (e, to = null) => {
    e?.preventDefault();
    if (!(total > 0)) { ref.current?.focus(); return; }
    if (mainGold < 0) { toast('السبائك والأحجار أكثر من الوزن الإجمالي — راجع الأوزان', 'bad'); ref.current?.focus(); return; }
    setTrOpen(false);
    run(async () => {
      saveLabelCfg({ ...loadLabelCfg(), [autoKey]: auto });
      const more = extra.filter((x) => Number(x.weight) > 0);
      const lines = [...(mainGold > 0 ? [{ karat, weight: mainGold.toFixed(3) }] : []), ...more];
      if (!lines.length) throw new Error('لا يوجد وزن ذهب بعد خصم الأحجار');
      const one = lines.length === 1 ? lines[0] : null;
      const r = await api.post('/gold-desk/moves', { party_id: party.id, dir, weight: one ? one.weight : gold.toFixed(3), karat: (one || lines[0]).karat || null,
        karats: one ? undefined : lines, partial: canPartial && partial, raw: dir === 'out' && !refMove && raw, task: task || null, pieces,
        note, ref_id: refMove?.id || null, transfer_to: to?.id || null, ...stonesPayload(st) });
      setPartial(false); setRaw(false); setWeight(''); setExtra([]); setPieces(''); setNote(''); setRefMove(null); setSt(emptyStones());
      (dir === 'in' ? codeRef : ref).current?.focus();
      onSaved(r);
    }, to ? `تم الاستلام والتحويل إلى ${to.name}` : dir === 'in' ? 'تم الاستلام' : 'تم التسليم');
  };
  // الاستلام من باركود عند العامل: الباقي عنده، والاستلام الجزئي يعطي الجزء المستلم باركوداً جديداً
  const hold = dir === 'in' && refMove?.dir === 'out' && refMove.party_id === party.id ? refMove.holding : null;
  const canPartial = !!hold;
  useEffect(() => { if (hold?.pieces && pieces !== '' && Number(pieces) < hold.pieces) setPartial(true); }, [pieces]); // eslint-disable-line react-hooks/exhaustive-deps
  const diff = refMove && weight !== '' && !partial ? Math.round((gold - (hold ? hold.weight : refMove.weight)) * 1000) / 1000 : null;
  const targets = (all || []).filter((x) => x.active && x.id !== party.id && (!trQ || x.name.includes(trQ.trim()) || nameEn(x).toLowerCase().includes(trQ.trim().toLowerCase()) || (x.code || '').includes(trQ.trim())));

  // الوزن الإجمالي = الذهب + الزركون + الحجر + اللؤلؤ + الألماس (القيراط = 0.2 جم)
  // رصيد العامل بالذهب فقط
  const after = dir === 'out' ? party.balance + gold : party.balance - gold;
  return (
    <form onSubmit={submit} className={`gd-form ${dir}`}>
      <div className="gd-form-h">
        <span className="gd-who-wrap">
          <span className="gd-who">
            <small>{dir === 'out' ? '📤 تسليم ذهب إلى' : '📥 استلام ذهب من'}</small>
            <b>{party.name}</b>
            <span className="gd-who-en" dir="ltr">{dir === 'out' ? 'Deliver to' : 'Receive from'} {nameEn(party)}</span>
          </span>
          {dir === 'out' && !refMove && (
            <button type="button" className={`gd-raw ${raw ? 'on' : ''}`} onClick={() => setRaw((v) => !v)}
              title="خامات يستهلكها العامل على دفعات: تُسجَّل عليه ويُطبع ملصقها بدون رقم QR">
              {raw ? '✓ ' : ''}خامات
              <small>{raw ? 'بدون رقم QR' : 'تسجيل بدون رقم'}</small>
            </button>
          )}
        </span>
        {(
          <span className="gd-scanf">
            <small>{dir === 'in' ? 'امسح QR القطعة (اختياري)' : 'امسح QR القطعة إن كان عليها ملصق (اختياري)'}</small>
            <span className="gd-scan-wrap">
              <input ref={codeRef} className="form-control" dir="ltr" value={code} onChange={(e) => setCode(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') scan(e); }} />
              {!code && <button type="button" className="gd-cam-btn" title="فتح الكاميرا لقراءة QR" onClick={() => setCam(true)}>📷 امسح هنا</button>}
            </span>
            {cam && <CameraScanner onClose={() => setCam(false)} onScan={(c) => { setCam(false); scan(null, c); }} />}
            {refMove && (
              <span className="gd-ref">
                رقم <b dir="ltr">{moveCode(refMove)}</b> · {hold ? <>الباقي عند العامل {fmtW(hold.weight)}{hold.pieces != null ? ` · ${hold.pieces} قطعة` : ''}</> : <>الذهب السابق {fmtW(refMove.weight)}</>}
                {diff !== null && diff !== 0 && <b className={diff > 0 ? 'up' : 'down'}> · {diff > 0 ? 'زيادة' : 'نقص'} {fmtW(Math.abs(diff))}</b>}
                <button type="button" className="btn-x" title="إلغاء الربط" onClick={() => { setRefMove(null); setPartial(false); }}>×</button>
              </span>
            )}
            {canPartial && (
              <span className={`gd-partial ${partial ? 'on' : ''}`}>
                <label><input type="checkbox" className="form-check-input" checked={partial} onChange={(e) => setPartial(e.target.checked)} /> استلام جزئي — الباقي يبقى عند العامل</label>
                {partial && <small>يبقى عند العامل: <b dir="ltr">{fmtW(Math.max(0, hold.weight - gold))}</b> ذهب{hold.pieces != null && pieces !== '' ? ` · ${Math.max(0, hold.pieces - Number(pieces))} قطعة` : ''} — والمستلم يأخذ باركوداً جديداً</small>}
              </span>
            )}
          </span>
        )}
        <span className="gd-total">
          <small>وزن الذهب{extra.length ? ` عيار ${karat}` : ''}</small>
          <b className={mainGold < 0 ? 'text-danger' : ''}>{g(mainGold)}</b>
          {(extraW > 0 || stonesW > 0) && <small className="gd-total-sub">من {fmtW(total)}{extraW > 0 ? ` − سبائك ${fmtW(extraW)}` : ''}{stonesW > 0 ? ` − أحجار ${fmtW(stonesW)}` : ''}</small>}
        </span>
      </div>
      <div className="gd-form-grid">
        <Field label="العيار والوزن الإجمالي من الميزان (جرام)" className="gd-w">
          <div className="gd-kw">
            <KaratSelect value={karat} onChange={setKarat} big />
            <WeightInput big value={weight} onChange={setWeight} ref={ref} />
          </div>
        </Field>
        <div className="gd-more-k">
          {extra.map((x, i) => (
            <div key={i} className="gd-kw sm">
              <KaratSelect value={x.karat} onChange={(v) => setX(i, { karat: v })} />
              <WeightInput value={x.weight} onChange={(v) => setX(i, { weight: v })} autoFocus />
              <button type="button" className="btn-x" title="حذف" onClick={() => setExtra((xs) => xs.filter((_, j) => j !== i))}>×</button>
            </div>
          ))}
          {extra.length < 5 && <button type="button" className="gd-add-k" onClick={() => setExtra((xs) => [...xs, { karat: '24', weight: '' }])}>+ سبائك / عيار آخر</button>}
        </div>
        {party.kind === 'worker' && active.length > 0 && (
          <Field label="المهنة">
            <div className="chips">{active.map((t) => <button key={t.id} type="button" className={`chip ${task === t.name ? 'on' : ''}`} onClick={() => setTask(task === t.name ? '' : t.name)}>{t.name}</button>)}</div>
          </Field>
        )}
        <StonesBox value={st} onChange={setSt} dir={dir} />
        <Field label="عدد القطع"><Input inputMode="numeric" dir="ltr" value={pieces} onChange={(e) => setPieces(e.target.value.replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/\D/g, ''))} /></Field>
        <Field label="ملاحظة" className="gd-note"><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="مثال: عقود الملاذ، سلاسل…" /></Field>
      </div>
      <div className="gd-form-f">
        <div className="small text-body-secondary">الرصيد بعد الحفظ: <b>{g(after)}</b></div>
        <div className="hrow gap gd-mid">
          <label className="form-check m-0"><input type="checkbox" className="form-check-input" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> <span className="form-check-label">طباعة الباركود تلقائياً</span></label>
          {dir === 'in' && can('golddesk.out') && (
            <div className="gd-tr">
              <Btn kind="ghost" type="button" onClick={() => { setTrOpen(!trOpen); setTrQ(''); }}>🔁 استلم وحوّل إلى ▾</Btn>
              {trOpen && (
                <div className="gd-tr-menu">
                  <input className="form-control form-control-sm" autoFocus placeholder="ابحث باسم العامل أو المكينة" value={trQ} onChange={(e) => setTrQ(e.target.value)} />
                  {!all && <div className="p-2 small">…</div>}
                  {['worker', 'machine'].map((k) => targets.some((x) => x.kind === k) && (
                    <div key={k}>
                      <div className="gd-tr-g">{k === 'worker' ? 'العمال' : 'المكائن'}</div>
                      {targets.filter((x) => x.kind === k).map((x) => (
                        <button key={x.id} type="button" onClick={() => submit(null, x)}>
                          <span>{x.name} <small dir="ltr">{nameEn(x)}</small></span><small>{x.task_name || ''}</small>
                        </button>
                      ))}
                    </div>
                  ))}
                  {all && !targets.length && <div className="p-2 small text-body-secondary">لا نتائج</div>}
                </div>
              )}
            </div>
          )}
        </div>
        <div className="hrow gap">
          <Btn kind="ghost" type="button" onClick={onCancel}>إغلاق</Btn>
          <Btn type="submit" size="lg" loading={busy} kind={dir === 'out' ? 'primary' : 'ok'}>{dir === 'out' ? 'حفظ التسليم' : 'حفظ الاستلام'}</Btn>
        </div>
      </div>
    </form>
  );
}

// ------------------------------------------------------------------ مسح باركود وزن
function MoveModal({ move, onClose, onOpen }) {
  const { can } = useAuth();
  const { data: parties } = useFetch(move ? '/gold-desk/parties' : null);
  const [next, setNext] = useState('');
  const toast = useToast();
  useEffect(() => setNext(''), [move]);
  if (!move) return null;
  const forward = () => onOpen(Number(next), `?${new URLSearchParams({ dir: 'out', ref: moveCode(move) })}`);
  return (
    <Modal open onClose={onClose} title={`باركود ${moveCode(move)}`}>
      {move.voided_at && <div className="alert alert-danger mb-0">هذه الحركة ملغاة: {move.void_reason}</div>}
      <div className="gd-scan">
        <div className="gd-scan-w">{g(grossOf(move))}</div>
        <div>{move.dir === 'in' ? 'مستلم من' : 'مسلّم إلى'} <b>{move.party_name}</b>{move.karat ? ` · عيار ${karatLabel(move)}` : ''}{move.task ? ` · ${move.task}` : ''}</div>
        <div className="small text-body-secondary">{fmtDT(move.created_at)} · بواسطة {move.by_name || '—'}{move.pieces ? ` · ${move.pieces} قطعة` : ''}</div>
        {stonesText(move) && <div className="fw-semibold">{stonesText(move)}</div>}
        {move.details && <div className="small">{detailsText(move.details)}</div>}
        {move.note && <div className="small">{move.note}</div>}
      </div>
      <div className="hrow gap wrap">
        <Btn kind="ghost" onClick={() => onOpen(move.party_id)}>فتح كشف {move.party_name}</Btn>
        <Btn kind="ghost" onClick={async () => { try { await printGoldLabels([move]); } catch (e) { toast(e.message, 'bad'); } }}>🖨 إعادة طباعة</Btn>
      </div>
      {!move.voided_at && move.dir === 'out' && can('golddesk.in') && (
        <div className="gd-forward">
          <b>القطعة الآن عند {move.party_name}</b>
          <Btn kind="ok" onClick={() => onOpen(move.party_id, `?${new URLSearchParams({ dir: 'in', ref: moveCode(move) })}`)}>📥 استلامها من {move.party_name} ←</Btn>
        </div>
      )}
      {!move.voided_at && move.dir === 'in' && can('golddesk.out') && (
        <div className="gd-forward">
          <b>تسليم هذا الوزن لعامل آخر</b>
          <SearchSelect value={next} onChange={setNext} placeholder="اختر العامل أو المكينة" options={(parties || []).filter((x) => x.id !== move.party_id).map((x) => [x.id, `${x.name}${x.kind === 'machine' ? ' (مكينة)' : ''}`])} />
          <Btn disabled={!next} onClick={forward}>متابعة التسليم ←</Btn>
        </div>
      )}
    </Modal>
  );
}

// ------------------------------------------------------------------ الجرد
function CloseModal({ open, party, onClose, onDone }) {
  const [counted, setCounted] = useState('');
  const [price, setPrice] = useState('');
  const [note, setNote] = useState('');
  const { data: sum } = useFetch(open ? '/gold-desk/summary' : null);
  const [run, busy] = useAction();
  useEffect(() => { if (open) { setCounted(''); setNote(''); } }, [open]);
  useEffect(() => { if (sum?.price && !price) setPrice(String(sum.price)); }, [sum]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!open) return null;
  const c = Number(counted);
  const has = counted !== '' && Number.isFinite(c);
  const shortage = has ? Math.round((party.balance - c) * 1000) / 1000 : null;
  const abnormal = has ? Math.round((shortage - party.normal) * 1000) / 1000 : null;
  const amount = abnormal > 0 ? abnormal * Number(price || 0) : 0;
  const submit = () => run(async () => {
    if (!(await askConfirm(`تأكيد جرد ${party.name}: الموجود ${fmtW(c)} جم؟ سيصبح رصيده ${fmtW(c)} جم.`))) return;
    await api.post(`/gold-desk/parties/${party.id}/close`, { counted, price, note });
    onDone();
  }, 'تم حفظ الجرد');
  return (
    <Modal open onClose={onClose} title={`جرد ${party.name}`}>
      <div className="gd-close-grid">
        <div><span>الرصيد في الدفتر</span><b>{g(party.balance)}</b></div>
        <div><span>العجز الطبيعي المسموح</span><b>{g(party.normal)}</b></div>
      </div>
      <Field label="الذهب الموجود فعلاً عند العامل (بعد الوزن)"><WeightInput big value={counted} onChange={setCounted} autoFocus /></Field>
      {has && (
        <div className="gd-close-grid">
          <div><span>{shortage >= 0 ? 'إجمالي العجز' : 'زيادة'}</span><b>{g(Math.abs(shortage))}</b></div>
          <div className={abnormal > 0 ? 'bad' : 'ok'}><span>العجز غير الطبيعي</span><b>{abnormal > 0 ? g(abnormal) : 'ضمن المسموح ✓'}</b></div>
          {abnormal > 0 && <div className="bad"><span>القيمة</span><b>{fmtMoney(amount)}</b></div>}
        </div>
      )}
      <div className="grid g2">
        <Field label="سعر الجرام لحساب العجز (ر.س)"><Input dir="ltr" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value.replace(/[^\d.]/g, ''))} /></Field>
        <Field label="ملاحظة"><Input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      </div>
      <div className="small text-body-secondary">بعد الحفظ يصبح رصيد العامل = الموجود فعلاً، ويبدأ حساب العجز الطبيعي من جديد.</div>
      <div className="hrow gap justify-content-end"><Btn kind="ghost" onClick={onClose}>إلغاء</Btn><Btn disabled={!has} loading={busy} onClick={submit}>حفظ الجرد</Btn></div>
    </Modal>
  );
}

function ClosingsTable({ rows, showName }) {
  return (
    <div className="table-responsive">
      <table className="table align-middle mb-0 gd-table">
        <thead><tr>{showName && <th>العامل</th>}<th>التاريخ</th><th className="num">الرصيد</th><th className="num">الموجود</th><th className="num">إجمالي العجز</th><th className="num">الطبيعي</th><th className="num">غير الطبيعي</th><th className="num">بالريال</th><th>بواسطة</th></tr></thead>
        <tbody>
          {rows.map((c) => (
            <tr key={c.id}>
              {showName && <td><Link to={`/gold/${c.party_id}`} className="link">{c.party_name}</Link></td>}
              <td className="small text-nowrap">{fmtDT(c.created_at)}</td>
              <td className="num">{fmtW(c.balance)}</td><td className="num">{fmtW(c.counted)}</td><td className="num">{fmtW(c.shortage)}</td><td className="num">{fmtW(c.normal)}</td>
              <td className={`num ${c.abnormal > 0 ? 'text-danger fw-bold' : 'text-success'}`}>{c.abnormal > 0 ? fmtW(c.abnormal) : 'ضمن المسموح'}</td>
              <td className="num">{c.amount > 0 ? fmtMoney(c.amount) : '—'}</td>
              <td className="small">{c.by_name}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ClosingsModal({ open, onClose }) {
  const [month, setMonth] = useState(() => ym(new Date()));
  const { data } = useFetch(open ? `/gold-desk/closings?month=${month}` : null);
  if (!open) return null;
  const tot = (data || []).reduce((a, c) => ({ s: a.s + c.shortage, n: a.n + c.normal, ab: a.ab + Math.max(c.abnormal, 0), m: a.m + (c.amount || 0) }), { s: 0, n: 0, ab: 0, m: 0 });
  return (
    <Modal open wide onClose={onClose} title="تقارير الجرد (عجوزات العمال)">
      <div className="hrow gap"><Field label="الشهر"><Input type="month" value={month} onChange={(e) => setMonth(e.target.value)} /></Field></div>
      {!data ? <Loader /> : !data.length ? <Empty>لا يوجد جرد في هذا الشهر — افتح صفحة العامل واضغط «جرد العامل»</Empty> : (
        <>
          <ClosingsTable rows={data} showName />
          <div className="gd-close-grid">
            <div><span>إجمالي العجز</span><b>{g(tot.s)}</b></div><div><span>الطبيعي</span><b>{g(tot.n)}</b></div>
            <div className="bad"><span>غير الطبيعي</span><b>{g(tot.ab)}</b></div><div className="bad"><span>بالريال</span><b>{fmtMoney(tot.m)}</b></div>
          </div>
        </>
      )}
    </Modal>
  );
}

function TodayModal({ open, onClose }) {
  const [day, setDay] = useState(() => iso(new Date()));
  const { data } = useFetch(open ? `/gold-desk/moves?day=${day}` : null, { live: ['gd_moves'] });
  if (!open) return null;
  const live = (data || []).filter((m) => !m.voided_at);
  const out = live.filter((m) => m.dir === 'out').reduce((a, m) => a + m.weight, 0);
  const inn = live.filter((m) => m.dir === 'in').reduce((a, m) => a + m.weight, 0);
  return (
    <Modal open wide onClose={onClose} title="حركات اليوم">
      <div className="hrow gap wrap align-items-end">
        <Field label="اليوم"><Input type="date" value={day} onChange={(e) => setDay(e.target.value)} /></Field>
        <div className="gd-close-grid flex-grow-1"><div><span>إجمالي التسليم</span><b>{g(out)}</b></div><div><span>إجمالي الاستلام</span><b>{g(inn)}</b></div></div>
      </div>
      {!data ? <Loader /> : !data.length ? <Empty>لا حركات في هذا اليوم</Empty> : (
        <div className="table-responsive">
          <table className="table align-middle mb-0 gd-table">
            <thead><tr><th>الرقم</th><th>الوقت</th><th>العامل</th><th className="num">تسليم</th><th className="num">استلام</th><th>العيار</th><th>المهنة</th><th>ملاحظة</th><th>بواسطة</th></tr></thead>
            <tbody>{data.map((m) => (
              <tr key={m.id} className={m.voided_at ? 'gd-void' : ''}>
                <td dir="ltr">{m.no}</td><td className="small">{new Date(m.created_at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}</td>
                <td><Link to={`/gold/${m.party_id}`} className="link" onClick={onClose}>{m.party_name}</Link></td>
                <td className="num out">{m.dir === 'out' ? fmtW(m.weight) : ''}</td><td className="num in">{m.dir === 'in' ? fmtW(m.weight) : ''}</td>
                <td>{karatLabel(m)}</td><td>{m.task || (m.dir === 'adjust' ? 'تسوية جرد' : m.dir === 'opening' ? 'افتتاحي' : '')}</td><td className="small">{m.note}</td><td className="small">{m.by_name}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </Modal>
  );
}

// ------------------------------------------------------------------ الإعدادات: العمال والمهن والاستيراد
function PartyModal({ open, party, tasks, onClose, onSaved, onDeleted }) {
  const [f, setF] = useState({});
  const [run, busy] = useAction();
  const [into, setInto] = useState('');
  const { data: others } = useFetch(open && party ? '/gold-desk/parties?all=1' : null);
  useEffect(() => setInto(''), [open, party]);
  const merge = async () => {
    const t = (others || []).find((x) => String(x.id) === String(into));
    if (!t || !(await askConfirm(`دمج «${party.name}» في «${t.name}»؟\nتنتقل كل حركاته (${fmtW(party.balance)} جم) إلى «${t.name}» ثم يُحذف «${party.name}».`, { ok: 'دمج' }))) return;
    run(async () => { await api.post(`/gold-desk/parties/${party.id}/merge`, { into: t.id }); (onDeleted || onSaved)(t); }, 'تم الدمج');
  };
  useEffect(() => { if (open) setF(party ? { ...party, loss_pct: party.loss_pct ?? '' } : { kind: 'worker', name: '', code: '', task_id: '', loss_pct: '', note: '', active: true }); }, [open, party]);
  if (!open) return null;
  const del = async () => {
    const ok = await askConfirm(`حذف «${party.name}» نهائياً مع كل حركاته وتقارير جرده؟${party.balance ? `\nرصيده الحالي ${fmtW(party.balance)} جم سيُحذف من الإجمالي.` : ''}\n(تُحفظ نسخة احتياطية قبل الحذف)`, { danger: true, ok: 'حذف' });
    if (!ok) return;
    run(async () => { await api.del(`/gold-desk/parties/${party.id}`); (onDeleted || onSaved)(null); }, 'تم الحذف');
  };
  const save = () => run(async () => {
    if (party && String(f.opening ?? '') !== String(party.opening ?? 0)) await api.put(`/gold-desk/parties/${party.id}/opening`, { weight: f.opening });
    const body = { name: f.name, name_en: f.name_en, kind: f.kind, code: f.code, task_id: f.task_id || null, loss_pct: f.loss_pct, note: f.note, active: f.active !== false };
    const r = party ? await api.put(`/gold-desk/parties/${party.id}`, body) : await api.post('/gold-desk/parties', body);
    onSaved(r);
  }, 'تم الحفظ');
  return (
    <Modal open onClose={onClose} title={party ? `تعديل ${party.name}` : 'إضافة عامل أو مكينة'}>
      <div className="chips">{Object.entries(KIND).map(([k, l]) => <button key={k} type="button" className={`chip ${f.kind === k ? 'on' : ''}`} onClick={() => setF({ ...f, kind: k })}>{l}</button>)}</div>
      <div className="grid g2">
        <Field label="الاسم"><Input value={f.name || ''} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus /></Field>
        <Field label="الاسم بالإنجليزي" hint="يُكتب تلقائياً إن تُرك فارغاً"><Input dir="ltr" value={f.name_en || ''} placeholder={nameEn({ name: f.name })} onChange={(e) => setF({ ...f, name_en: e.target.value })} /></Field>
        <Field label="رقم العامل (اختياري)"><Input dir="ltr" value={f.code || ''} onChange={(e) => setF({ ...f, code: e.target.value })} /></Field>
        {f.kind === 'worker' && <Field label="المهنة"><Select value={f.task_id || ''} onChange={(e) => setF({ ...f, task_id: e.target.value })} placeholder="—" options={tasks.map((t) => [t.id, `${t.name} (${t.loss_pct}%)`])} /></Field>}
        <Field label="نسبة عجز خاصة % (اختياري)" hint={f.kind === 'machine' ? 'العجز الطبيعي للمكينة من الوزن المستلم' : 'تتقدم على نسبة المهنة'}><Input dir="ltr" inputMode="decimal" value={f.loss_pct ?? ''} onChange={(e) => setF({ ...f, loss_pct: e.target.value.replace(/[^\d.]/g, '') })} /></Field>
      </div>
      <Field label="ملاحظة"><Input value={f.note || ''} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
      {party && (
        <Field label="الرصيد الافتتاحي (جرام)" hint="تعديله يغيّر الرصيد الحالي بنفس الفرق؛ القيمة السابقة تبقى في الكشف كحركة ملغاة">
          <Input dir="ltr" inputMode="decimal" value={f.opening ?? ''} onChange={(e) => setF({ ...f, opening: e.target.value.replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace('٫', '.').replace(/[^\d.-]/g, '') })} />
        </Field>
      )}
      {party && <label className="form-check"><input type="checkbox" className="form-check-input" checked={f.active !== false} onChange={(e) => setF({ ...f, active: e.target.checked })} /> <span className="form-check-label">نشط (يظهر في القائمة)</span></label>}
      {party && (
        <div className="gd-merge">
          <b>دمج مع عامل/مكينة أخرى</b> <small className="text-body-secondary">(للأسماء المكررة: تنتقل الحركات والرصيد ويُحذف هذا الاسم)</small>
          <div className="hrow gap">
            <SearchSelect value={into} onChange={setInto} placeholder="اختر الاسم الصحيح" options={(others || []).filter((x) => x.id !== party.id && x.kind === party.kind).map((x) => [x.id, `${x.name} — ${fmtW(x.balance)} جم`])} />
            <Btn kind="ghost" disabled={!into} onClick={merge}>دمج</Btn>
          </div>
        </div>
      )}
      <div className="hrow gap justify-content-between">
        {party ? <Btn kind="danger" onClick={del}>🗑 حذف {party.kind === 'machine' ? 'المكينة' : 'العامل'}</Btn> : <span />}
        <div className="hrow gap"><Btn kind="ghost" onClick={onClose}>إلغاء</Btn><Btn loading={busy} onClick={save}>حفظ</Btn></div>
      </div>
    </Modal>
  );
}

function SettingsModal({ open, onClose, parties }) {
  const { can } = useAuth();
  const canEdit = can('golddesk.parties');
  const { data: tasks0, reload } = useFetch(open ? '/gold-desk/tasks' : null);
  const { data: sum } = useFetch(open ? '/gold-desk/summary' : null);
  const [tasks, setTasks] = useState([]);
  const [price, setPrice] = useState('');
  const [add, setAdd] = useState(false);
  const [edit, setEdit] = useState(null);
  const [showOff, setShowOff] = useState(false);
  const { data: all, reload: reloadAll } = useFetch(open && showOff ? '/gold-desk/parties?all=1' : null);
  const [run, busy] = useAction();
  useEffect(() => { if (tasks0) setTasks(tasks0.map((t) => ({ ...t }))); }, [tasks0]);
  useEffect(() => { if (sum) setPrice(String(sum.price)); }, [sum]);
  if (!open) return null;
  const upd = (i, k, v) => setTasks(tasks.map((t, j) => (j === i ? { ...t, [k]: v } : t)));
  const saveTasks = () => run(async () => { await api.put('/gold-desk/tasks', { tasks, price }); reload(); }, 'تم حفظ المهن ونسب العجز');
  const list = showOff ? all || [] : parties;
  return (
    <Modal open wide onClose={onClose} title="العمال والمهن">
      {can('golddesk.import') && <ImportBox onDone={() => { reloadAll(); onClose(); }} />}
      {can('golddesk.reset') && <LotErrorsBox onDone={reloadAll} />}
      {can('golddesk.reset') && <FixGoldBox onDone={reloadAll} />}
      {can('golddesk.reset') && <ResetBox onDone={() => { reloadAll(); onClose(); }} />}
      {canEdit && <>
      <div className="card">
        <div className="card-header bg-transparent d-flex justify-content-between align-items-center"><b>العمال والمكائن</b>
          <div className="hrow gap"><label className="form-check m-0 small"><input type="checkbox" className="form-check-input" checked={showOff} onChange={(e) => setShowOff(e.target.checked)} /> <span className="form-check-label">إظهار الموقوفين</span></label>
            <Btn size="sm" onClick={() => setAdd(true)}>+ إضافة</Btn></div></div>
        <div className="table-responsive" style={{ maxHeight: 300 }}>
          <table className="table table-sm align-middle mb-0">
            <thead><tr><th>الاسم</th><th>النوع</th><th>المهنة</th><th>نسبة خاصة</th><th className="num">الافتتاحي</th><th className="num">الرصيد</th><th /></tr></thead>
            <tbody>{list.map((p) => (
              <tr key={p.id} className={p.active ? '' : 'text-body-secondary'}>
                <td>{p.name}{!p.active && ' (موقوف)'}</td><td>{KIND[p.kind]}</td><td>{p.task_name || '—'}</td><td>{p.loss_pct != null ? `${p.loss_pct}%` : '—'}</td>
                <td className="num">{fmtW(p.opening)}</td><td className="num">{fmtW(p.balance)}</td><td><button type="button" className="btn btn-sm btn-link p-0" onClick={() => setEdit(p)}>تعديل</button></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      </div>
      <div className="card">
        <div className="card-header bg-transparent"><b>المهن ونسبة العجز الطبيعي</b> <span className="small text-body-secondary">(% من الوزن المستلم)</span></div>
        <div className="card-body d-grid gap-2">
          {tasks.map((t, i) => (
            <div key={t.id || `n${i}`} className="hrow gap align-items-center">
              <Input value={t.name} onChange={(e) => upd(i, 'name', e.target.value)} style={{ maxWidth: 200 }} />
              <div className="input-group" style={{ maxWidth: 150 }}><input className="form-control" dir="ltr" inputMode="decimal" value={t.loss_pct} onChange={(e) => upd(i, 'loss_pct', e.target.value.replace(/[^\d.]/g, ''))} /><span className="input-group-text">%</span></div>
              <label className="form-check m-0 small"><input type="checkbox" className="form-check-input" checked={t.active !== false} onChange={(e) => upd(i, 'active', e.target.checked)} /> <span className="form-check-label">مفعلة</span></label>
            </div>
          ))}
          <div><Btn size="sm" kind="ghost" onClick={() => setTasks([...tasks, { name: '', loss_pct: '0', active: true }])}>+ مهنة</Btn></div>
          <Field label="سعر جرام الذهب لحساب العجز غير الطبيعي (ر.س)"><Input dir="ltr" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value.replace(/[^\d.]/g, ''))} style={{ maxWidth: 180 }} /></Field>
          <div><Btn loading={busy} onClick={saveTasks}>حفظ المهن والسعر</Btn></div>
        </div>
      </div>
      </>}
      <PartyModal open={add || !!edit} party={edit} tasks={tasks0 || []} onClose={() => { setAdd(false); setEdit(null); }} onSaved={() => { setAdd(false); setEdit(null); reloadAll(); onClose(); }} />
    </Modal>
  );
}

/** تصحيح العمليات القديمة إلى وزن الذهب فقط: كان المشرف يكتب وزن الميزان (ذهب + أحجار) في خانة الوزن قبل 30/12/2026 */
const FIX_CUTOFF = '2026-12-30T10:46'; // وقت إضافة «الوزن الإجمالي من الميزان» (بتوقيت الرياض)
function FixGoldBox({ onDone }) {
  const [open, setOpen] = useState(false);
  const [before, setBefore] = useState(FIX_CUTOFF);
  const { data: rows, reload, loading } = useFetch(open ? `/gold-desk/fix-gold/preview?before=${encodeURIComponent(before ? new Date(before).toISOString() : '')}` : null);
  const [off, setOff] = useState(new Set());
  const [run, busy] = useAction();
  const sel = (rows || []).filter((r) => !off.has(r.id));
  const go = () => run(async () => {
    const r = await api.post('/gold-desk/fix-gold', { ids: sel.map((x) => x.id) });
    setOff(new Set()); reload(); onDone();
    return r;
  }, 'تم تصحيح الأوزان إلى وزن الذهب');
  const stonesTxt = (r) => [r.zircon_g && `زركون ${r.zircon_g}`, r.stone_g && `حجر ${r.stone_g}`, r.pearl_g && `لؤلؤ ${r.pearl_g}`, r.diamond_ct && `ألماس ${r.diamond_ct}ct`].filter(Boolean).join(' · ');
  return (
    <div className="gd-reset gd-fixgold">
      {!open ? <Btn kind="ghost" onClick={() => setOpen(true)}>⚖ تصحيح العمليات القديمة إلى وزن الذهب</Btn> : (
        <div className="card-body">
          <b>تصحيح العمليات القديمة إلى وزن الذهب فقط</b>
          <p className="small mb-2">قبل تحديث «الوزن الإجمالي من الميزان» كان وزن الميزان (ذهب + أحجار) يُكتب في خانة الوزن، فيظهر في الكشف أكبر من الذهب. التصحيح يخصم الأحجار (الألماس × 0.2 جم) من الوزن، مرة واحدة لكل حركة، ويُحفظ الوزن القديم في السجل. راجع القائمة وأزل علامة أي حركة صحيحة أصلاً.</p>
          <Field label="الحركات المسجلة قبل"><Input type="datetime-local" value={before} onChange={(e) => { setBefore(e.target.value); setOff(new Set()); }} /></Field>
          {loading && !rows ? <Loader /> : !rows?.length ? <p className="text-success small">لا توجد حركات تحتاج تصحيح في هذه الفترة ✓</p> : (
            <div className="gd-fix-list">
              <table className="table table-sm mb-2">
                <thead><tr><th><input type="checkbox" className="form-check-input" checked={!off.size} onChange={(e) => setOff(e.target.checked ? new Set() : new Set(rows.map((r) => r.id)))} /></th><th>الرقم</th><th>التاريخ</th><th>العامل</th><th>الحركة</th><th className="num">الوزن الحالي</th><th>الأحجار</th><th className="num">وزن الذهب بعد التصحيح</th></tr></thead>
                <tbody>{rows.map((r) => (
                  <tr key={r.id} className={off.has(r.id) ? 'text-body-secondary' : ''}>
                    <td><input type="checkbox" className="form-check-input" checked={!off.has(r.id)} onChange={() => setOff((s0) => { const n = new Set(s0); if (n.has(r.id)) n.delete(r.id); else n.add(r.id); return n; })} /></td>
                    <td dir="ltr">{r.no}</td><td className="small text-nowrap">{fmtDT(r.created_at)}</td><td>{r.party_name}</td><td>{r.dir === 'out' ? 'تسليم' : 'استلام'}</td>
                    <td className="num">{fmtW(r.weight)}</td><td className="small">{stonesTxt(r)}</td><td className="num"><b>{fmtW(r.gold)}</b></td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
          <div className="hrow gap"><Btn kind="ghost" onClick={() => setOpen(false)}>إغلاق</Btn><Btn kind="primary" loading={busy} disabled={!sel.length} onClick={go}>تصحيح {sel.length} حركة</Btn></div>
        </div>
      )}
    </div>
  );
}

const KIND_AR = { machine: 'مكينة', worker: 'عامل', supervisor: 'مشرف' };
/** أخطاء تسلسل الباركود القديمة: استلام من جهة ليس عندها الباركود (يُصحح بنقله لمن كان عنده)، وغيرها للمراجعة */
function LotErrorsBox({ onDone }) {
  const [open, setOpen] = useState(false);
  const { data: errs, reload, loading } = useFetch(open ? '/gold-desk/lot-errors' : null);
  const [run, busy] = useAction();
  const machineFix = (errs || []).filter((e) => e.fixable && e.recorded.kind === 'machine');
  const workerFix = (errs || []).filter((e) => e.fixable && e.recorded.kind !== 'machine');
  const other = (errs || []).filter((e) => !e.fixable);
  const fix = (list, msg) => run(async () => { await api.post('/gold-desk/lot-errors/fix', { ids: list.map((e) => e.move_id) }); reload(); onDone(); }, msg);
  const rowsOf = (list) => (
    <table className="table table-sm mb-2">
      <thead><tr><th>الباركود</th><th>الوقت</th><th>سُجل الاستلام من</th><th>الباركود كان عند</th><th>الوزن</th><th>سجّلها</th></tr></thead>
      <tbody>{list.map((e) => (
        <tr key={e.move_id}><td dir="ltr">{String(e.lot).padStart(6, '0')}</td><td className="small text-nowrap">{fmtDT(e.at)}</td>
          <td>{e.recorded.name} <span className="small text-body-secondary">({KIND_AR[e.recorded.kind]})</span></td>
          <td>{e.actual ? <>{e.actual.name} <span className="small text-body-secondary">({KIND_AR[e.actual.kind]})</span></> : '—'}</td>
          <td className="num">{fmtW(e.weight)}</td><td className="small">{e.by_name || ''}</td></tr>
      ))}</tbody>
    </table>
  );
  const TYPE = { double_receive: 'استلام باركود مستلم مسبقاً', deliver_while_held: 'صرف باركود وهو عند جهة أخرى' };
  return (
    <div className="gd-reset gd-fixgold">
      {!open ? <Btn kind="ghost" onClick={() => setOpen(true)}>🔎 فحص أخطاء الباركود (استلام من غير صاحبه)</Btn> : (
        <div className="card-body">
          <b>أخطاء تسلسل الباركود</b>
          <p className="small mb-2">استلام مسجل من جهة لم يكن الباركود عندها. التصحيح ينقل الاستلام لمن كان الباركود عنده فعلاً، فيرجع رصيد الجهة الخطأ ويُخصم من الجهة الصحيحة. يُحفظ في سجل العمليات.</p>
          {loading && !errs ? <Loader /> : !errs?.length ? <p className="text-success small">لا توجد أخطاء ✓</p> : <>
            <h6 className="mt-2">المكائن ({machineFix.length})</h6>
            {machineFix.length ? <>{rowsOf(machineFix)}<Btn kind="primary" loading={busy} onClick={() => fix(machineFix, 'تم تصحيح أخطاء المكائن')}>تصحيح أخطاء المكائن ({machineFix.length})</Btn></> : <p className="small text-success">لا توجد ✓</p>}
            <h6 className="mt-3">العمال ({workerFix.length})</h6>
            {workerFix.length ? <>{rowsOf(workerFix)}<Btn kind="dark" loading={busy} onClick={() => fix(workerFix, 'تم تصحيح أخطاء العمال')}>تصحيح أخطاء العمال ({workerFix.length})</Btn></> : <p className="small text-success">لا توجد ✓</p>}
            {other.length > 0 && <><h6 className="mt-3">للمراجعة فقط ({other.length})</h6>
              <ul className="small">{other.map((e) => <li key={e.move_id}>{TYPE[e.type]}: باركود <b dir="ltr">{String(e.lot).padStart(6, '0')}</b> — {e.recorded.name}{e.actual ? ` (كان عند ${e.actual.name})` : ''} · {fmtW(e.weight)} g · {fmtDT(e.at)}</li>)}</ul></>}
          </>}
          <div className="hrow gap"><Btn kind="ghost" onClick={() => setOpen(false)}>إغلاق</Btn></div>
        </div>
      )}
    </div>
  );
}

function ResetBox({ onDone }) {
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState('');
  const [withParties, setWithParties] = useState(false);
  const [run, busy] = useAction();
  const go = () => run(async () => {
    const r = await api.post('/gold-desk/reset', { confirm, with_parties: withParties });
    setOpen(false); setConfirm('');
    onDone();
    return r;
  }, 'تم التصفير — النسخة الاحتياطية محفوظة');
  return (
    <div className="gd-reset">
      {!open ? <Btn kind="danger" onClick={() => setOpen(true)}>🗑 تصفير كل العمليات</Btn> : (
        <div className="card-body">
          <b className="text-danger">تصفير كل عمليات التسليم والاستلام والجرد</b>
          <p className="small mb-2">تُحذف كل الحركات والأرصدة الافتتاحية وتقارير الجرد، ويبدأ ترقيم الباركود من 000001. تُحفظ نسخة احتياطية كاملة داخل قاعدة البيانات قبل الحذف. المهن ونسب العجز وسعر الجرام تبقى كما هي.</p>
          <label className="form-check mb-2"><input type="checkbox" className="form-check-input" checked={withParties} onChange={(e) => setWithParties(e.target.checked)} /> <span className="form-check-label">حذف العمال والمكائن أيضاً (تُنشأ من جديد عند استيراد الإكسل)</span></label>
          <Field label="للتأكيد اكتب: تصفير"><Input value={confirm} onChange={(e) => setConfirm(e.target.value)} /></Field>
          <div className="hrow gap"><Btn kind="ghost" onClick={() => setOpen(false)}>إلغاء</Btn><Btn kind="danger" loading={busy} disabled={confirm.trim() !== 'تصفير'} onClick={go}>تصفير الآن</Btn></div>
        </div>
      )}
    </div>
  );
}

function ImportBox({ onDone }) {
  const [file, setFile] = useState(null);
  const [prev, setPrev] = useState(null);
  const [skip, setSkip] = useState(new Set());
  const [prune, setPrune] = useState(false);
  const [link, setLink] = useState({});
  const [run, busy] = useAction();
  const toast = useToast();
  const send = (commit) => run(async () => {
    const fd = new FormData();
    fd.append('file', file);
    if (commit) {
      fd.append('skip', [...skip].join('\n'));
      const linked = Object.entries(link).filter(([, v]) => v);
      fd.append('map', linked.map(([k, v]) => `${k}=${v}`).join('\n'));
      fd.append('replace', [...prev.filter((s) => s.has_opening && !skip.has(s.key)).map((s) => s.key), ...linked.map(([k]) => k)].join('\n'));
      fd.append('prune', prune ? '1' : '0');
    }
    const r = await api.post(`/gold-desk/import${commit ? '?commit=1' : ''}`, fd);
    if (commit) {
      toast(`تم: ${r.created} جديد، ${r.opened} رصيد${r.replaced ? `، ${r.replaced} استبدال` : ''}${r.removed ? `، حذف ${r.removed}` : ''}${r.stopped ? `، إيقاف ${r.stopped}` : ''}`);
      setPrev(null); setFile(null); onDone(); return;
    }
    setPrev(r.sheets);
    setSkip(new Set(r.sheets.filter((s) => s.has_opening).map((s) => s.key)));
    // اسم قريب من اسم موجود: يُربط به افتراضياً بدل إنشاء عامل مكرر
    setLink(Object.fromEntries(r.sheets.filter((s) => s.suggest?.length).map((s) => [s.key, String(s.suggest[0].id)])));
  });
  const chosen = (prev || []).filter((s) => !skip.has(s.key));
  const summary = (prev || []).some((s) => s.summary);
  return (
    <div className="card">
      <div className="card-header bg-transparent"><b>استيراد الأرصدة من ملف الإكسل</b></div>
      <div className="card-body d-grid gap-2">
        <div className="small text-body-secondary">يقبل نوعين: ملف مختصر فيه عمود «اسم العامل» أو «اسم المكينة» وبجانبه الرصيد، أو ملف «نظام المصنع» (كل ورقة فيها «عليه» و«له»). الرصيد يُسجَّل رصيداً افتتاحياً.</div>
        <div className="hrow gap wrap">
          <input type="file" accept=".xlsx" className="form-control" style={{ maxWidth: 360 }} onChange={(e) => { setFile(e.target.files[0] || null); setPrev(null); }} />
          <Btn kind="ghost" disabled={!file} loading={busy && !prev} onClick={() => send(false)}>معاينة</Btn>
        </div>
        {prev && (
          <>
            <div className="table-responsive" style={{ maxHeight: 360 }}>
              <table className="table table-sm align-middle mb-0">
                <thead><tr><th /><th>الاسم</th><th>النوع</th>{!summary && <><th>المهنة</th><th className="num">عليه</th><th className="num">له</th></>}<th className="num">الرصيد</th><th>الحالة</th></tr></thead>
                <tbody>{prev.map((s) => (
                  <tr key={s.key} className={skip.has(s.key) ? 'text-body-secondary' : ''}>
                    <td><input type="checkbox" className="form-check-input" checked={!skip.has(s.key)} onChange={(e) => { const n = new Set(skip); if (e.target.checked) n.delete(s.key); else n.add(s.key); setSkip(n); }} /></td>
                    <td>{s.name}</td><td>{KIND[s.kind]}</td>
                    {!summary && <><td>{s.task || (s.loss_pct != null ? `${s.loss_pct}%` : '—')}</td><td className="num">{fmtW(s.out)}</td><td className="num">{fmtW(s.in)}</td></>}
                    <td className="num"><b>{fmtW(s.balance)}</b></td>
                    <td className="small">
                      {s.suggest?.length ? (
                        <select className={`form-select form-select-sm ${link[s.key] ? 'border-warning' : ''}`} value={link[s.key] || ''} onChange={(e) => setLink({ ...link, [s.key]: e.target.value })}>
                          {s.suggest.map((x) => <option key={x.id} value={x.id}>ربط بالموجود: {x.name}</option>)}
                          <option value="">إنشاء عامل جديد</option>
                        </select>
                      ) : s.has_opening ? (skip.has(s.key) ? 'له رصيد افتتاحي — حدّده لاستبداله' : 'يُستبدل رصيده الافتتاحي') : s.party_id ? 'موجود — يضاف رصيده' : 'جديد'}
                    </td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
            <label className="form-check m-0"><input type="checkbox" className="form-check-input" checked={prune} onChange={(e) => setPrune(e.target.checked)} /> <span className="form-check-label">حذف العمال والمكائن غير الموجودين في الملف <small className="text-body-secondary">(من له حركات يُوقف ولا يُحذف حفظاً للسجل)</small></span></label>
            <div className="hrow gap justify-content-between">
              <div className="small">المحدد: {chosen.length} — إجمالي الأرصدة <b>{g(chosen.reduce((a, s) => a + s.balance, 0))}</b></div>
              <Btn loading={busy} disabled={!chosen.length} onClick={() => send(true)}>استيراد المحدد</Btn>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ إعدادات الطباعة
function PrintCfgModal({ open, onClose }) {
  const [cfg, setCfg] = useState(loadLabelCfg);
  const [printers, setPrinters] = useState(null);
  const [zErr, setZErr] = useState('');
  const [preview, setPreview] = useState('');
  const toast = useToast();
  useEffect(() => { if (open) setCfg(loadLabelCfg()); }, [open]);
  useEffect(() => { if (open) saveLabelCfg(cfg); }, [cfg, open]);
  const sample = { no: 10327, lot: 1, dir: 'out', weight: 12.57, gross: 16.42, karat: 18, party_name: 'اسم العامل', task: 'تشبيك', pieces: 3, zircon_g: 1.2, diamond_ct: 0.75, pearl_g: 2.5, note: 'عقود الملاذ الجديدة للمعرض', created_at: new Date().toISOString() };
  useEffect(() => {
    if (!open) return;
    drawGoldLabel(sample, { dpi: 300, w: Number(cfg.w) || 50, h: Number(cfg.h) || 25 }).then((c) => setPreview(c.toDataURL()));
  }, [open, cfg.w, cfg.h]); // eslint-disable-line react-hooks/exhaustive-deps
  const find = async () => {
    setZErr('');
    try { const l = await zebraPrinters(); setPrinters(l); if (!l.length) setZErr('لم يتم العثور على طابعة Zebra.'); } catch { setPrinters([]); setZErr('برنامج Zebra Browser Print غير شغال على هذا الجهاز.'); }
  };
  useEffect(() => { if (open && cfg.mode === 'zebra' && printers === null) find(); }, [open, cfg.mode]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!open) return null;
  const set = (k) => (e) => setCfg((c) => ({ ...c, [k]: e.target.value }));
  return (
    <Modal open onClose={onClose} title="إعدادات طباعة باركود الوزن">
      <div className="chips">{[['browser', 'طباعة المتصفح'], ['zebra', 'Zebra مباشر']].map(([k, l]) => <button key={k} type="button" className={`chip ${cfg.mode === k ? 'on' : ''}`} onClick={() => setCfg({ ...cfg, mode: k })}>{l}</button>)}</div>
      <div className="grid g3">
        <Field label="عرض الملصق (مم)"><Input dir="ltr" value={cfg.w} onChange={set('w')} /></Field>
        <Field label="ارتفاع الملصق (مم)"><Input dir="ltr" value={cfg.h} onChange={set('h')} /></Field>
        {cfg.mode === 'zebra' && <Field label="دقة الطابعة"><Select value={String(cfg.dpi)} onChange={set('dpi')} options={[['203', '203 dpi'], ['300', '300 dpi'], ['600', '600 dpi']]} /></Field>}
      </div>
      {cfg.mode === 'zebra' && (
        <div className="hrow gap align-items-end">
          <Field label="الطابعة" className="flex-grow-1"><Select value={cfg.device?.uid || ''} onChange={(e) => setCfg((c) => ({ ...c, device: (printers || []).find((p) => p.uid === e.target.value) }))} placeholder={printers === null ? 'جارٍ البحث…' : 'اختر الطابعة'} options={(printers || []).map((p) => [p.uid, p.name])} /></Field>
          <Btn kind="ghost" onClick={find}>بحث</Btn>
        </div>
      )}
      {zErr && <div className="alert alert-warning small mb-0">{zErr}</div>}
      <label className="form-check"><input type="checkbox" className="form-check-input" checked={cfg.auto !== false} onChange={(e) => setCfg({ ...cfg, auto: e.target.checked })} /> <span className="form-check-label">طباعة الباركود تلقائياً بعد كل استلام</span></label>
      <label className="form-check"><input type="checkbox" className="form-check-input" checked={cfg.autoOut !== false} onChange={(e) => setCfg({ ...cfg, autoOut: e.target.checked })} /> <span className="form-check-label">طباعة الباركود تلقائياً بعد كل تسليم</span></label>
      {preview && <div className="text-center"><img src={preview} alt="معاينة الملصق" className="gd-preview" style={{ aspectRatio: `${cfg.w} / ${cfg.h}` }} /></div>}
      <div className="hrow gap justify-content-end">
        <Btn kind="ghost" onClick={async () => { try { await printGoldLabels([sample], cfg); } catch (e) { toast(e.message, 'bad'); } }}>طباعة تجربة</Btn>
        <Btn onClick={onClose}>تم</Btn>
      </div>
    </Modal>
  );
}
