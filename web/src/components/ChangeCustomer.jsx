import { useState } from 'react';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import { Btn, Field, Input, Modal, SearchSelect, useAction } from '../ui.jsx';

/** تعديل عميل الطلب (وفرعه) لكل منتجات الطلب */
export default function ChangeCustomer({ o, onClose, onDone }) {
  const { lookups } = useAuth();
  const [f, setF] = useState({ customer_id: o.customer_id || '', branch_id: o.branch_id || '', reason: '' });
  const [run, busy] = useAction();
  const cust = (lookups?.customers || []).find((c) => String(c.id) === String(f.customer_id));
  const needBranch = cust?.branches_only && cust.branches?.length && !f.branch_id;
  const same = String(f.customer_id || '') === String(o.customer_id || '') && String(f.branch_id || '') === String(o.branch_id || '');
  const save = () => run(async () => { await api.post(`/orders/${o.id}/customer`, f); onDone?.(); onClose(); }, 'تم تعديل العميل');
  return (
    <Modal open onClose={onClose} title={`تعديل عميل الطلب ${o.cart_ref || o.order_no}`}>
      <div className="small text-body-secondary mb-2">يُطبَّق على كل منتجات الطلب، ويُسجَّل في سجل الطلب. الأجرة المحسوبة تبقى كما هي (عدّلها من «تعديل الأجرة» إن لزم).</div>
      <Field label="العميل (فارغ = طلب داخلي)">
        <SearchSelect value={f.customer_id} onChange={(v) => setF({ ...f, customer_id: v, branch_id: '' })} emptyLabel="طلب داخلي" placeholder="ابحث باسم العميل…" options={(lookups?.customers || []).map((c) => [c.id, c.shop_name])} />
      </Field>
      {cust?.branches?.length > 0 && (
        <Field label={`فرع ${cust.shop_name}${cust.branches_only ? ' *' : ''}`} className="mt">
          <div className="chips">
            {!cust.branches_only && <button type="button" className={`chip ${!f.branch_id ? 'on' : ''}`} onClick={() => setF({ ...f, branch_id: '' })}>المحل الرئيسي</button>}
            {cust.branches.map((b) => <button key={b.id} type="button" className={`chip ${String(f.branch_id) === String(b.id) ? 'on' : ''}`} onClick={() => setF({ ...f, branch_id: b.id })}>{b.name}{b.city ? <small className="opacity-75"> · {b.city}</small> : null}</button>)}
          </div>
        </Field>
      )}
      <Field label="سبب التعديل" className="mt"><Input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="مثلاً: سُجّل على عميل خطأ" /></Field>
      <div className="hrow end mt"><Btn loading={busy} disabled={same || needBranch} onClick={save}>حفظ العميل</Btn></div>
    </Modal>
  );
}
