import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api, qs, fileUrl } from '../../api.js';
import { useAuth } from '../../auth.jsx';
import PrintLabelsBtn from '../../components/PrintLabelsBtn.jsx';
import { OrderPreviewModal } from '../../components/OrderPreview.jsx';
import { fmtW, fmtDate, fmtDT, STATUS, DESIGN_STATUS } from '../../format.js';
import { Btn, LinkBtn, Loader, Page, Search, Select, StatusBadge, Table, useAction, useFetch, Badge, showAlert } from '../../ui.jsx';

/** تجميع بنود الطلب الواحد (نفس رقم الطلب من السلة أو بعد التقسيم) في صف واحد قابل للفتح */
function groupRows(data, open) {
  const groups = new Map();
  for (const o of data) {
    const k = o.cart_ref || `#${o.id}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(o);
  }
  const out = [];
  for (const [k, items] of groups) {
    if (items.length === 1) { out.push(items[0]); continue; }
    items.sort((a, b) => a.id - b.id);
    out.push({ id: `g:${k}`, group: true, ref: k, items, open: !!open[k] });
    if (open[k]) for (const o of items) out.push({ ...o, child: true });
  }
  return out;
}

export default function Orders() {
  const nav = useNavigate();
  const { can, lookups } = useAuth();
  const [sp, setSp] = useSearchParams();
  const [q, setQ] = useState('');
  const [preview, setPreview] = useState(null);
  const f = { status: sp.get('status') || '', stage_id: sp.get('stage_id') || '', late: sp.get('late') || '', q };
  const PAGE = 300;
  const { data: first } = useFetch(`/orders${qs({ ...f, limit: PAGE })}`, { live: ['orders'] });
  // «تحميل المزيد»: صفحات أقدم تُضاف تحت الأحدث (مناسب لآلاف الطلبات)
  const [more, setMore] = useState({ key: '', rows: [], done: false });
  const fkey = qs(f);
  const extra = more.key === fkey ? more.rows : [];
  const data = first ? [...first, ...extra.filter((x) => !first.some((y) => y.id === x.id))] : null;
  const canMore = first && first.length === PAGE && !(more.key === fkey && more.done);
  const [loadingMore, setLoadingMore] = useState(false);
  const loadMore = async () => {
    setLoadingMore(true);
    try {
      const last = data[data.length - 1]?.id;
      const r = await api.get(`/orders${qs({ ...f, limit: PAGE, before_id: last })}`);
      setMore({ key: fkey, rows: [...extra, ...r], done: r.length < PAGE });
    } finally { setLoadingMore(false); }
  };
  const set = (k, v) => { const n = new URLSearchParams(sp); if (v) n.set(k, v); else n.delete(k); setSp(n); };
  const [sel, setSel] = useState([]);
  const [open, setOpen] = useState({});
  const [run, busy] = useAction();
  const startAll = (g) => run(async () => {
    const r = await api.post('/orders/group/start', { ref: g.ref });
    if (r.skipped?.length) showAlert(`بدأ إنتاج ${r.started.length} بند.\nلم يبدأ:\n${r.skipped.map((x) => `${x.order_no}: ${x.reason}`).join('\n')}`);
  }, 'تم بدء إنتاج الطلب');
  const rows = data ? groupRows(data, open) : null;
  const G = (fn, gfn) => (o) => (o.group ? gfn(o) : fn(o));
  // قيمة مشتركة لبنود الطلب (أو القيم المختلفة مفصولة)
  const uniq = (items, k) => [...new Set(items.map((o) => o[k]).filter(Boolean))].join('، ');
  return (
    <Page title="الطلبات وأوامر الإنتاج" actions={<>
      {sel.length > 0 && <PrintLabelsBtn ids={sel}>طباعة ملصقات ({sel.length})</PrintLabelsBtn>}
      {can('orders.manage', 'orders.create') && <LinkBtn to="/orders/new" kind="primary">طلب تصنيع جديد</LinkBtn>}
    </>}>
      <div className="hrow gap wrap mb">
        <Search value={q} onChange={setQ} placeholder="رقم الطلب، الوصف، المحل" />
        <Select value={f.status} onChange={(e) => set('status', e.target.value)} placeholder="كل الحالات" options={Object.entries(STATUS).map(([k, v]) => [k, v[0]])} style={{ width: 180 }} />
        <Select value={f.stage_id} onChange={(e) => set('stage_id', e.target.value)} placeholder="كل المراحل" options={(lookups?.stages || []).map((s) => [s.id, s.name])} style={{ width: 200 }} />
        <label className="check"><input type="checkbox" checked={!!f.late} onChange={(e) => set('late', e.target.checked ? '1' : '')} /> المتأخرة فقط</label>
      </div>
      {!data ? <Loader /> : (
        <div className="card orders-list"><Table rows={rows} onRow={(o) => (o.group ? setOpen((x) => ({ ...x, [o.ref]: !x[o.ref] })) : nav(`/orders/${o.id}`))}
          rowClass={(o) => (o.group ? `row-group ${o.open ? 'open' : ''}` : `${o.child ? 'row-child' : ''} ${o.late ? 'row-warn' : ''}`)} columns={[
          ['', G((o) => <input type="checkbox" checked={sel.includes(o.id)} onClick={(e) => e.stopPropagation()} onChange={(e) => setSel((s) => (e.target.checked ? [...s, o.id] : s.filter((x) => x !== o.id)))} />,
            (g) => { const ids = g.items.map((o) => o.id); const all = ids.every((i) => sel.includes(i)); return <input type="checkbox" checked={all} onClick={(e) => e.stopPropagation()} onChange={(e) => setSel((s) => (e.target.checked ? [...new Set([...s, ...ids])] : s.filter((x) => !ids.includes(x))))} />; })],
          ['', G((o) => (o.thumb ? <img src={fileUrl(o.thumb, 400)} alt="" className="order-thumb" loading="lazy" /> : <span className="order-thumb empty" aria-hidden="true">◇</span>),
            (g) => { const t = g.items.find((o) => o.thumb)?.thumb; return t ? <img src={fileUrl(t, 400)} alt="" className="order-thumb" loading="lazy" /> : <span className="order-thumb empty" aria-hidden="true">◇</span>; })],
          ['رقم الطلب', G((o) => <b className={`text-nowrap ${o.child ? 'child-no' : ''}`}>{o.child && <span aria-hidden="true">↳ </span>}{o.order_no}</b>,
            (g) => <span className="d-inline-flex align-items-center gap-2"><span className="grp-caret" aria-hidden="true">{g.open ? '▾' : '◂'}</span><b className="text-nowrap">{g.ref}</b><Badge tone="gold">{g.items.length} بنود</Badge></span>)],
          ['تاريخ الطلب', G((o) => <span className="text-nowrap small" title={fmtDT(o.created_at)}>{fmtDate(o.created_at)}</span>,
            (g) => { const d = g.items.map((o) => o.created_at).filter(Boolean).sort()[0]; return <span className="text-nowrap small" title={d ? fmtDT(d) : ''}>{d ? fmtDate(d) : '—'}</span>; })],
          ['الوصف', G((o) => <span className="one-line" title={o.title}>{o.title}</span>, (g) => { const t = g.items.map((o) => `${o.title} ×${o.quantity}`).join('، '); return <span className="one-line small" title={t}>{t}</span>; })],
          ['العميل', G((o) => (o.shop_name ? <span className="one-line md" title={`${o.shop_name}${o.branch_name ? ` — ${o.branch_name}` : ''}`}>{o.shop_name}{o.branch_name && <span className="small text-body-secondary"> · {o.branch_name}</span>}</span> : <span className="muted">داخلي</span>),
            (g) => (g.items[0].shop_name ? <span className="one-line md" title={`${g.items[0].shop_name}${g.items[0].branch_name ? ` — ${g.items[0].branch_name}` : ''}`}>{g.items[0].shop_name}{g.items[0].branch_name && <span className="small text-body-secondary"> · {g.items[0].branch_name}</span>}</span> : <span className="muted">داخلي</span>))],
          ['الحالة', G((o) => <StatusBadge map={STATUS} value={o.status} />, (g) => {
            const c = {}; g.items.forEach((o) => { c[o.status] = (c[o.status] || 0) + 1; });
            const ks = Object.keys(c);
            return ks.length === 1 ? <StatusBadge map={STATUS} value={ks[0]} /> : <span className="d-flex flex-wrap gap-1">{ks.map((k) => <span key={k} className="small"><StatusBadge map={STATUS} value={k} /> {c[k]}</span>)}</span>;
          })],
          ['المرحلة', G((o) => <span className="one-line sm" title={o.stage_name || ''}>{o.stage_name || '—'}</span>, (g) => <span className="one-line sm" title={uniq(g.items, 'stage_name')}>{uniq(g.items, 'stage_name') || '—'}</span>)], ['استعراض', G((o) => <Btn size="sm" kind="ghost" onClick={(e) => { e.stopPropagation(); setPreview(o.id); }}>👁 استعراض</Btn>,
            (g) => <Btn size="sm" kind="ghost" onClick={(e) => { e.stopPropagation(); setPreview(g.items[0].id); }}>👁 استعراض</Btn>)],
          ['التصميم', G((o) => (o.design_status !== 'not_required' ? <Badge tone={o.design_status === 'approved' ? 'ok' : 'warn'}>{DESIGN_STATUS[o.design_status]}</Badge> : '—'), () => '')],
          ['الوزن', G((o) => <span className="n">{fmtW(o.final_weight || o.approx_weight)}</span>, (g) => { const w = g.items.reduce((a, o) => a + Number(o.final_weight || o.approx_weight || 0), 0); return <span className="n">{w > 0 ? fmtW(w) : '—'}</span>; })],
          ['موعد التسليم', G((o) => (o.late ? <Badge tone="bad">{fmtDate(o.due_date)}</Badge> : fmtDate(o.due_date)),
            (g) => {
              const due = g.items.map((o) => o.due_date).filter(Boolean).sort()[0];
              const late = g.items.some((o) => o.late);
              return <span className="d-grid gap-1" onClick={(e) => e.stopPropagation()}>
                {due ? (late ? <Badge tone="bad">{fmtDate(due)}</Badge> : fmtDate(due)) : '—'}
                {can('orders.manage') && g.items.some((o) => ['pending_review', 'approved'].includes(o.status)) && <Btn size="sm" loading={busy} onClick={() => startAll(g)}>بدء إنتاج الطلب</Btn>}
              </span>;
            })],
        ]} /></div>
      )}
      {data && (
        <div className="d-flex justify-content-between align-items-center mt-2 small text-body-secondary">
          <span>يُعرض {data.length} بند{canMore ? ' (الأحدث أولاً)' : ''}</span>
          {canMore && <Btn kind="ghost" loading={loadingMore} onClick={loadMore}>تحميل المزيد ↓</Btn>}
        </div>
      )}
      {preview && <OrderPreviewModal id={preview} onClose={() => setPreview(null)} />}
    </Page>
  );
}
