import { useEffect, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { api, fileUrl } from '../api.js';
import { COLORS, fmtDate, fmtW } from '../format.js';
import { Btn, ErrorBox, Loader, Modal, ZoomThumb, showAlert, useToast } from '../ui.jsx';
import { orderPageImages, copyImage } from '../orderImages.js';
import { useAuth } from '../auth.jsx';
import { printUrl } from './WorkerStatement.jsx';

const PRIO = ['', 'مستعجل', 'مستعجل جداً'];

/** شبكة منتجات الطلب: صورة كل منتج بنفس مقاس بطاقات إدخال الطلب، وتحتها النوع والعيار واللون والعدد */
export function OrderPreviewGrid({ d, print = false }) {
  return (
    <div className="op-grid">
      {d.items.map((x, i) => (
        <div key={x.id} className="op-card">
          <div className="op-img">
            <span className="op-n">{i + 1}</span>
            {x.thumb ? (print ? <img src={fileUrl(x.thumb, 800)} alt="" /> : <ZoomThumb src={fileUrl(x.thumb, 800)} full={fileUrl(x.thumb)} alt={x.title} />) : <span className="op-ph">◇</span>}
          </div>
          <div className="op-body">
            <b>{x.product_type || x.title}{PRIO[x.priority] ? <span className="op-prio"> · {PRIO[x.priority]}</span> : null}</b>
            {x.title && x.title !== x.product_type && <span className="op-t">{x.title}</span>}
            <div className="op-tags"><span>عيار {x.karat}</span>{x.color && <span>{COLORS[x.color] || x.color}</span>}<span className="op-q">{x.quantity} قطعة</span></div>
            {(x.size || Number(x.final_weight || x.approx_weight)) ? <div className="op-t">{[x.size && `مقاس ${x.size}`, Number(x.final_weight || x.approx_weight) && `${fmtW(x.final_weight || x.approx_weight)} جم`].filter(Boolean).join(' · ')}</div> : null}
            {x.notes && <div className="op-t">📝 {x.notes}</div>}
            <small className="op-no" dir="ltr">{x.order_no}</small>
          </div>
        </div>
      ))}
    </div>
  );
}

function Head({ d }) {
  return (
    <div className="op-head">
      <div><span>رقم الطلب</span><b dir="ltr">{d.ref}</b></div>
      <div><span>العميل</span><b>{d.shop_name ? `${d.shop_name}${d.branch_name ? ` — ${d.branch_name}` : ''}` : 'طلب داخلي'}</b></div>
      <div><span>تاريخ الطلب</span><b>{fmtDate(d.created_at)}</b></div>
      <div><span>موعد التسليم</span><b>{fmtDate(d.due_date)}</b></div>
      <div><span>المنتجات</span><b>{d.items.length} صنف · {d.pieces} قطعة</b></div>
    </div>
  );
}

/** صور صفحات الطلب: نسخ كل صفحة (للصقها في واتساب)، ومشاركة الكل من الجوال، أو التحميل */
function CopyPages({ pages, onClose }) {
  const toast = useToast();
  const [copied, setCopied] = useState({});
  const files = pages.map((p) => new File([p.blob], p.name, { type: 'image/png' }));
  const canShare = typeof navigator.canShare === 'function' && navigator.canShare({ files });
  const copy = async (p, i) => {
    try { await copyImage(p.blob); setCopied((c) => ({ ...c, [i]: true })); toast(`نُسخت ${pages.length > 1 ? `الصفحة ${i + 1}` : 'صورة الطلب'} — الصقها في واتساب`, 'ok'); }
    catch (e) { showAlert(e.message); }
  };
  const share = async () => { try { await navigator.share({ files }); } catch (e) { if (e.name !== 'AbortError') showAlert(e.message); } };
  const download = () => pages.forEach((p, i) => setTimeout(() => { const a = document.createElement('a'); a.href = p.url; a.download = p.name; a.click(); }, i * 300));
  return (
    <div className="op-copy">
      <div className="hrow between wrap gap mb-2">
        <b>صور الطلب ({pages.length} {pages.length > 1 ? 'صفحات' : 'صفحة'}) — انسخ كل صفحة والصقها في واتساب</b>
        <div className="hrow gap">
          {canShare && <Btn kind="ok" onClick={share}>↗ مشاركة الكل (واتساب)</Btn>}
          <Btn kind="ghost" onClick={download}>⬇ تحميل الكل</Btn>
          <Btn kind="ghost" onClick={onClose}>رجوع</Btn>
        </div>
      </div>
      <div className="op-pages">
        {pages.map((p, i) => (
          <div key={p.name} className="op-page">
            <img src={p.url} alt={p.name} />
            <Btn kind={copied[i] ? 'ok' : undefined} onClick={() => copy(p, i)}>{copied[i] ? '✓ نُسخت' : `📋 نسخ${pages.length > 1 ? ` الصفحة ${i + 1}` : ''}`}</Btn>
          </div>
        ))}
      </div>
    </div>
  );
}

/** نافذة «استعراض» من شاشة الطلبات، مع طباعة الطلب كاملاً بضغطة واحدة ونسخه كصور */
export function OrderPreviewModal({ id, onClose }) {
  const toast = useToast();
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  const [pages, setPages] = useState(null);
  const [making, setMaking] = useState(false);
  useEffect(() => { api.get(`/orders/${id}/preview`).then(setD).catch(setErr); }, [id]);
  useEffect(() => () => pages?.forEach((p) => URL.revokeObjectURL(p.url)), [pages]);
  const makeImages = async () => {
    setMaking(true);
    try {
      const ps = await orderPageImages(d);
      setPages(ps);
      // صفحة واحدة: تُنسخ مباشرة
      if (ps.length === 1) { try { await copyImage(ps[0].blob); toast('نُسخت صورة الطلب — الصقها في واتساب', 'ok'); } catch { /* يبقى زر النسخ */ } }
    } catch (e) { showAlert(e.message); } finally { setMaking(false); }
  };
  return (
    <Modal open onClose={onClose} wide title={d ? `استعراض الطلب ${d.ref}` : 'استعراض الطلب'}>
      {err ? <ErrorBox error={err} /> : !d ? <Loader /> : (
        <div className="op-wrap">
          <div className="hrow between wrap gap mb-2"><Head d={d} />
            <div className="hrow gap">
              <Btn kind="ghost" loading={making} onClick={makeImages}>📋 نسخ الطلب كصور</Btn>
              <Btn onClick={() => printUrl(`/print/order/${id}`)}>🖨 طباعة الطلب كاملاً</Btn>
            </div>
          </div>
          {pages ? <CopyPages pages={pages} onClose={() => setPages(null)} /> : <OrderPreviewGrid d={d} />}
        </div>
      )}
    </Modal>
  );
}

/** صفحة الطباعة (A4): ترويسة المصنع وبيانات الطلب ثم صور المنتجات */
export default function OrderPrint() {
  const { id } = useParams();
  const [sp] = useSearchParams();
  const { lookups } = useAuth();
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  useEffect(() => { api.get(`/orders/${id}/preview`).then(setD).catch(setErr); }, [id]);
  useEffect(() => {
    if (!d || sp.get('auto') !== '1') return undefined;
    const after = () => { try { window.parent.postMessage('page-printed', location.origin); } catch { /* */ } };
    window.addEventListener('afterprint', after, { once: true });
    // انتظار تحميل كل الصور قبل الطباعة
    const imgs = [...document.querySelectorAll('.op-print img')];
    const t = setTimeout(() => Promise.all(imgs.map((im) => (im.complete ? 0 : new Promise((r) => { im.onload = r; im.onerror = r; })))).then(() => window.print()), 300);
    return () => clearTimeout(t);
  }, [d, sp]);
  if (err) return <ErrorBox error={err} />;
  if (!d) return <Loader />;
  return (
    <div className="op-print" dir="rtl">
      <style>{'@media print { @page { size: A4 portrait; margin: 10mm; } }'}</style>
      <header className="op-brand"><img src="/logo.png" alt="" /><b>{lookups?.settings?.company?.name || 'مصنع AV للمجوهرات'}</b><span>طلب تصنيع</span></header>
      <Head d={d} />
      <OrderPreviewGrid d={d} print />
      <div className="no-print hrow end mt"><Btn onClick={() => window.print()}>🖨 طباعة</Btn></div>
    </div>
  );
}
