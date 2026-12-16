import { useState } from 'react';
import { api, fileUrl } from '../api.js';
import { COLORS } from '../format.js';
import { Btn, Field, FilePicker, Input, Modal, SearchSelect, Select, Textarea, WeightInput, useAction, useFetch, showAlert } from '../ui.jsx';

const blank = { product_id: '', title: '', product_type: '', karat: '21', color: 'yellow', quantity: '1', approx_weight: '', size: '', notes: '', images: [] };

/** إضافة منتج على طلب قائم: بند جديد بنفس رقم الطلب والعميل والموعد، مع صوره */
export default function AddOrderItem({ o, onClose, onDone }) {
  const { data: products } = useFetch('/catalog/products');
  const [it, setIt] = useState(() => ({ ...blank, karat: String(o.karat || 21), color: o.color || 'yellow' }));
  const [run, busy] = useAction();
  const set = (patch) => setIt((x) => ({ ...x, ...patch }));
  const pick = (id) => {
    const p = products?.find((x) => String(x.id) === String(id));
    set({ product_id: id, title: p?.name || it.title, product_type: p?.product_type || it.product_type, approx_weight: p?.approx_weight || it.approx_weight });
  };
  const opts = (products || []).map((p) => [p.id, `${p.sku} - ${p.name}`, p.product_type, fileUrl((p.media || []).find((m) => m.kind === 'image')?.path, 160)]);
  const save = () => {
    if (!it.title.trim() && !it.product_type.trim()) { showAlert('اكتب وصف المنتج أو نوعه'); return; }
    run(async () => {
      const { images, ...body } = it;
      const r = await api.post(`/orders/${o.id}/add-item`, { ...body, title: body.title || body.product_type });
      if (images.length) {
        const fd = new FormData();
        for (const x of images) fd.append('files', x);
        fd.append('kind', 'reference');
        fd.append('customer_visible', 'false');
        try { await api.post(`/orders/${r.id}/files`, fd); } catch (e) { await showAlert(`أُضيف المنتج ${r.order_no} لكن تعذر رفع الصور — ارفعها من صفحته: ${e.message}`); }
      }
      onDone?.(r); onClose();
    }, 'أُضيف المنتج للطلب');
  };
  return (
    <Modal open onClose={onClose} title={`إضافة منتج على الطلب ${o.cart_ref || o.order_no}`} wide>
      <div className="small text-body-secondary mb-2">يُضاف كمنتج جديد بنفس رقم الطلب{o.shop_name ? ` وللعميل ${o.shop_name}${o.branch_name ? ` — ${o.branch_name}` : ''}` : ''} وبنفس موعد التسليم.</div>
      <div className="grid g3">
        <Field label="منتج من الكتالوج (اختياري)"><SearchSelect value={it.product_id} onChange={pick} emptyLabel="— بدون منتج" placeholder="ابحث باسم المنتج أو رقمه…" options={opts} /></Field>
        <Field label="الوصف *"><Input value={it.title} onChange={(e) => set({ title: e.target.value })} autoFocus /></Field>
        <Field label="نوع القطعة"><Input value={it.product_type} onChange={(e) => set({ product_type: e.target.value })} placeholder="خاتم، سلسال، أسورة…" /></Field>
        <Field label="العيار"><Select value={it.karat} onChange={(e) => set({ karat: e.target.value })} options={[['18', '18'], ['21', '21'], ['24', '24']]} /></Field>
        <Field label="اللون"><Select value={it.color} onChange={(e) => set({ color: e.target.value })} options={Object.entries(COLORS)} /></Field>
        <Field label="الكمية"><Input inputMode="numeric" value={it.quantity} onChange={(e) => set({ quantity: e.target.value })} /></Field>
        <Field label="الوزن التقريبي (جم)"><WeightInput value={it.approx_weight} onChange={(v) => set({ approx_weight: v })} /></Field>
        <Field label="المقاس"><Input value={it.size} onChange={(e) => set({ size: e.target.value })} /></Field>
      </div>
      <Field label="ملاحظات" className="mt"><Textarea value={it.notes} onChange={(e) => set({ notes: e.target.value })} /></Field>
      <div className="mt"><FilePicker label="صور المنتج (مرجع للتصنيع — يراها العميل في طلبه)" value={it.images} onChange={(v) => set({ images: v })} accept="image/*" max={20} globalPaste /></div>
      <div className="hrow end mt"><Btn loading={busy} onClick={save}>إضافة المنتج للطلب</Btn></div>
    </Modal>
  );
}
