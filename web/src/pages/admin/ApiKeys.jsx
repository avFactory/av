import { useState } from 'react';
import { api } from '../../api.js';
import { fmtDT } from '../../format.js';
import { Page, Table, Btn, Modal, Field, Input, Loader, ErrorBox, useFetch, useAction, useToast, askConfirm } from '../../ui.jsx';

const copy = async (text, toast) => {
  try { await navigator.clipboard.writeText(text); toast('تم النسخ'); } catch { toast('انسخه يدوياً', 'bad'); }
};

/** مفاتيح API للقراءة فقط: لربط الموقع بأدوات خارجية مثل الذكاء الاصطناعي */
export default function ApiKeys() {
  const { data, error, reload } = useFetch('/api-keys');
  const [add, setAdd] = useState(false);
  const [made, setMade] = useState(null);
  const [run] = useAction();
  const toast = useToast();
  const base = `${window.location.origin}/api/v1`;
  const revoke = async (k) => {
    if (!(await askConfirm(`إيقاف المفتاح «${k.name}»؟ أي أداة تستخدمه ستتوقف فوراً، ولا يمكن إعادة تشغيله.`, { danger: true, okText: 'إيقاف المفتاح' }))) return;
    await run(() => api.post(`/api-keys/${k.id}/revoke`), 'تم إيقاف المفتاح');
    reload();
  };
  const scopeName = (c) => data?.scopes.find((s) => s.code === c)?.name || c;
  return (
    <Page title="مفاتيح API (قراءة فقط)" subtitle="لربط بيانات المصنع بأداة خارجية مثل الذكاء الاصطناعي — قراءة فقط، لا يمكن لأي مفتاح تسجيل أو تعديل أو حذف شيء"
      actions={<Btn onClick={() => setAdd(true)}>+ مفتاح جديد</Btn>}>
      <ErrorBox error={error} />
      {!data ? <Loader /> : (
        <>
          <Table rows={data.keys} empty="لا توجد مفاتيح بعد" rowClass={(k) => (k.revoked_at ? 'text-body-secondary' : '')}
            columns={[
              ['الاسم', (k) => <b>{k.name}</b>],
              ['المفتاح', (k) => <code dir="ltr">{k.prefix}…</code>],
              ['النطاقات', (k) => k.scopes.map(scopeName).join('، ')],
              ['أُنشئ', (k) => <span className="small">{fmtDT(k.created_at)}<br />{k.created_by_name}</span>],
              ['آخر استخدام', (k) => <span className="small">{k.last_used_at ? fmtDT(k.last_used_at) : '—'}<br />{k.uses} طلب</span>],
              ['الحالة', (k) => (k.revoked_at ? <span className="text-danger small">موقوف {fmtDT(k.revoked_at)}</span> : <span className="text-success">فعّال</span>)],
              ['', (k) => (!k.revoked_at && <Btn size="sm" kind="danger" onClick={() => revoke(k)}>إيقاف</Btn>)],
            ]} />

          <section className="api-docs mt-4">
            <h2 className="h5">طريقة الربط</h2>
            <ol className="small">
              <li>أنشئ مفتاحاً واختر ما تحتاجه الأداة فقط (مثلاً «تسليم واستلام الذهب»).</li>
              <li>انسخ المفتاح وضعه في إعدادات الأداة الخارجية كـ <b>Bearer token</b> (أو ترويسة <code>X-API-Key</code>).</li>
              <li>إذا كانت الأداة تقبل ملف OpenAPI (مثل GPT Actions وأدوات الذكاء الاصطناعي)، أعطها هذا الرابط:
                <div className="api-url"><code dir="ltr">{base}/openapi.json</code> <Btn size="sm" kind="ghost" onClick={() => copy(`${base}/openapi.json`, toast)}>نسخ</Btn></div></li>
              <li>الحد: 120 طلباً في الدقيقة لكل مفتاح. الأوزان بالجرام، والألماس بالقيراط.</li>
            </ol>
            <div className="api-ex" dir="ltr"><code>curl -H "Authorization: Bearer avk_…" {base}/gold-desk/parties</code></div>
            <h3 className="h6 mt-3">المسارات المتاحة (GET فقط)</h3>
            <Table rows={data.endpoints} columns={[
              ['المسار', (e) => <code dir="ltr" className="small">{e.path}</code>],
              ['النطاق', (e) => scopeName(e.scope)],
              ['الوصف', 'description'],
              ['معاملات', (e) => <span className="small" dir="ltr">{Object.entries(e.query).map(([k, v]) => `${k}: ${v}`).join(' · ')}</span>],
            ]} />
          </section>
        </>
      )}
      {add && <AddKey scopes={data?.scopes || []} onClose={() => setAdd(false)} onMade={(k) => { setAdd(false); setMade(k); reload(); }} />}
      <Modal open={!!made} title="انسخ المفتاح الآن" onClose={() => setMade(null)}>
        {made && (
          <>
            <p className="text-danger small"><b>هذا المفتاح يظهر مرة واحدة فقط.</b> انسخه الآن وضعه في الأداة الخارجية. لا ترسله في محادثات عامة، ولو ضاع أوقفه وأنشئ غيره.</p>
            <div className="api-key-box" dir="ltr"><code>{made.key}</code></div>
            <div className="hrow gap mt-3"><Btn onClick={() => copy(made.key, toast)}>📋 نسخ المفتاح</Btn><Btn kind="ghost" onClick={() => setMade(null)}>تم</Btn></div>
          </>
        )}
      </Modal>
    </Page>
  );
}

function AddKey({ scopes, onClose, onMade }) {
  const [name, setName] = useState('');
  const [sel, setSel] = useState(new Set(['gold']));
  const [run, busy] = useAction();
  const save = (e) => {
    e.preventDefault();
    run(async () => onMade(await api.post('/api-keys', { name, scopes: [...sel] })));
  };
  return (
    <Modal open title="مفتاح API جديد (قراءة فقط)" onClose={onClose}>
      <form onSubmit={save}>
        <Field label="اسم المفتاح (لمن أو لأي أداة)"><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="مثال: مساعد الذكاء الاصطناعي" autoFocus required maxLength={80} /></Field>
        <Field label="ما الذي يستطيع قراءته">
          {scopes.map((s) => (
            <label key={s.code} className="form-check">
              <input type="checkbox" className="form-check-input" checked={sel.has(s.code)}
                onChange={() => setSel((x) => { const n = new Set(x); if (n.has(s.code)) n.delete(s.code); else n.add(s.code); return n; })} />
              <span className="form-check-label">{s.name}</span>
            </label>
          ))}
        </Field>
        <p className="small text-body-secondary">المفتاح يقرأ فقط، ولا يستطيع التسليم أو الاستلام أو التعديل أو الحذف.</p>
        <div className="hrow gap"><Btn type="submit" loading={busy} disabled={!name.trim() || !sel.size}>إنشاء المفتاح</Btn><Btn kind="ghost" onClick={onClose}>إلغاء</Btn></div>
      </form>
    </Modal>
  );
}
