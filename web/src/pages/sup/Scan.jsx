import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useScanner } from '../../useScanner.js';
import { api, fileUrl } from '../../api.js';
import { useAuth } from '../../auth.jsx';
import { fmtW, DESIGN_STATUS } from '../../format.js';
import OrderGroupItems from '../../components/OrderGroupItems.jsx';
import { Card, Page, ScanInput, useToast, Kv, LinkBtn, Badge, FileLink } from '../../ui.jsx';

/** مسح QR الطلب للوصول المباشر لبياناته (مع تطبيق الصلاحيات في الخادم) */
export default function Scan() {
  const { can } = useAuth();
  const toast = useToast();
  const [o, setO] = useState(null);
  const nav = useNavigate();
  const scan = async (code) => {
    // باركود وزن من «تسليم واستلام الذهب» (G + الرقم)
    if (/^G-?\d{3,9}$/i.test(String(code).trim()) && can('golddesk.view', 'golddesk.out', 'golddesk.in', 'golddesk.void', 'golddesk.close', 'golddesk.parties', 'golddesk.import')) { nav(`/gold?code=${encodeURIComponent(String(code).trim())}`); return; }
    try { setO(await api.get(`/sup/lookup?code=${encodeURIComponent(code)}`)); } catch (e) { setO(null); toast(e.message, 'bad'); } };
  const [sp] = useSearchParams();
  useEffect(() => { if (sp.get('code')) scan(sp.get('code')); }, [sp]); // eslint-disable-line react-hooks/exhaustive-deps
  useScanner(scan);
  return (
    <Page title="مسح QR" subtitle="امسح ملصق الطلب بالكاميرا أو قارئ الباركود">
      <ScanInput onScan={scan} />
      {o && (
        <Card className="mt" title={<span>{o.group?.length > 1 ? <>{o.cart_ref} <span className="small text-body-secondary">— الطلب كامل ({o.group.length} أصناف)</span></> : <>{o.order_no} — {o.title}</>}</span>} actions={<Badge tone="gold">{o.stage_name || o.status}</Badge>}>
          {o.thumb && <FileLink path={o.thumb} image className="order-hero mb-3" style={{ maxWidth: 360 }}><img src={fileUrl(o.thumb, 800)} alt={o.title} /></FileLink>}
          <Kv items={[['المادة', o.material_name], ['الكمية', o.quantity], ['رصيد ذهب الطلب', `${fmtW(o.order_balance)} جم`], ['حالة التصميم', DESIGN_STATUS[o.design_status]],
            ['لدى العمال', o.open_custodies.map((c) => `${c.full_name} (${fmtW(c.weight_issued)})`).join('، ') || '—']]} />
          <div className="hrow gap wrap mt">
            {can('orders.view') && <LinkBtn to={`/orders/${o.id}`} kind="dark">فتح الطلب</LinkBtn>}
            {can('custody.issue', 'custody.receive', 'orders.advance') && <LinkBtn to={`/sup/casting?order=${o.id}`} kind="primary">الصب</LinkBtn>}
            {can('custody.issue') && o.handles_gold && !o.open_custodies.length && <LinkBtn to={`/sup/issue?order=${o.id}`} kind="primary">تسليم لعامل</LinkBtn>}
            {can('custody.receive') && o.open_custodies.map((c) => <LinkBtn key={c.id} to={`/sup/receive?worker=${c.worker_id}`}>استلام من {c.full_name}</LinkBtn>)}
            {!can('orders.view') && <Link to="/" className="link">رجوع</Link>}
          </div>
        </Card>
      )}
      {o?.group?.length > 1 && (
        <div className="mt"><OrderGroupItems items={o.group} current={o.id} link={can('orders.view') ? (x) => `/orders/${x.id}` : null} /></div>
      )}
    </Page>
  );
}
