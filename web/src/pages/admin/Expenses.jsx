import { useMemo, useState } from 'react';
import { api } from '../../api.js';
import { useAuth } from '../../auth.jsx';
import { fmtMoney, fmtDate, fmtDT } from '../../format.js';
import { Badge, Btn, Field, FileLink, FilePicker, Input, Loader, Modal, Page, ReasonModal, Select, Table, Tabs, Textarea, useAction, useFetch, askConfirm } from '../../ui.jsx';

// الفواتير المتكررة (إيجار، كهرباء، رواتب…) ومستحقاتها مع التنبيه والسداد، وسجل المصروفات
const FREQ = [['month:1', 'شهري'], ['month:2', 'كل شهرين'], ['month:3', 'ربع سنوي (كل 3 أشهر)'], ['month:6', 'نصف سنوي'], ['year:1', 'سنوي'], ['week:1', 'أسبوعي'], ['week:2', 'كل أسبوعين'], ['once:1', 'مرة واحدة'], ['custom', 'مخصص…']];
const UNIT = { week: 'أسبوع', month: 'شهر', year: 'سنة' };
const METHODS = ['تحويل بنكي', 'سداد', 'خصم تلقائي', 'بطاقة', 'نقداً', 'شيك'];
const STATE = { overdue: ['bad', 'متأخر'], due_soon: ['warn', 'مستحق قريباً'], upcoming: ['info', 'قادم'], paid: ['ok', 'مسدد'], skipped: ['muted', 'متخطى'] };
const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const freqLabel = (b) => {
  if (b.freq_unit === 'once') return 'مرة واحدة';
  const k = `${b.freq_unit}:${b.freq_every}`;
  return FREQ.find(([v]) => v === k)?.[1] || `كل ${b.freq_every} ${UNIT[b.freq_unit]}`;
};
const daysText = (d) => (d === 0 ? 'اليوم' : d === 1 ? 'غداً' : d > 0 ? `بعد ${d} يوم` : `متأخر ${-d} يوم`);

export default function Expenses() {
  const { can } = useAuth();
  const manage = can('expenses.manage');
  const [tab, setTab] = useState('due');
  const { data: dash, reload: reloadDash } = useFetch('/finance/bills/dashboard', { live: ['bill_occurrences', 'recurring_bills'] });
  const { data: billsData, reload: reloadBills } = useFetch('/finance/bills', { live: ['recurring_bills'] });
  const { data: expenses, reload: reloadExp } = useFetch('/finance/expenses', { live: ['expenses'] });
  const reload = () => { reloadDash(); reloadBills(); reloadExp(); };
  const [bill, setBill] = useState(null);       // نموذج فاتورة متكررة
  const [pay, setPay] = useState(null);         // نموذج سداد استحقاق
  const [edit, setEdit] = useState(null);       // تعديل مبلغ استحقاق
  const [skip, setSkip] = useState(null);
  const [unpay, setUnpay] = useState(null);
  const [hist, setHist] = useState(null);
  const [exp, setExp] = useState(null);         // مصروف لمرة واحدة
  const [filter, setFilter] = useState('open');
  const [run, busy] = useAction();
  if (!dash || !billsData || !expenses) return <Loader />;
  const s = dash.summary;
  const occ = dash.occurrences.filter((o) => (filter === 'open' ? o.status === 'pending' : filter === 'all' ? true : o.state === filter));
  return (
    <Page title="الفواتير المتكررة والمصروفات" subtitle="الإيجار والكهرباء والرواتب والاشتراكات… مع تنبيه بموعد كل سداد"
      actions={manage && <div className="d-flex gap-2 flex-wrap">
        <Btn onClick={() => setBill({ freq: 'month:1', first_due: today(), remind_days: 3, amount: '', vat_amount: '', category: billsData.categories[0] })}>+ فاتورة متكررة</Btn>
        <Btn kind="ghost" onClick={() => setExp({ expense_date: today() })}>مصروف لمرة واحدة</Btn>
      </div>}>
      <div className="bills-stats">
        <button type="button" className={`bs bad ${s.overdue.count ? '' : 'zero'}`} onClick={() => { setTab('due'); setFilter('overdue'); }}><span>متأخرة السداد</span><b>{s.overdue.count}</b><small>{fmtMoney(s.overdue.total)}</small></button>
        <button type="button" className="bs warn" onClick={() => { setTab('due'); setFilter('open'); }}><span>تستحق خلال 7 أيام</span><b>{s.week.count}</b><small>{fmtMoney(s.week.total)}</small></button>
        <div className="bs"><span>خلال 30 يوماً</span><b>{s.next30.count}</b><small>{fmtMoney(s.next30.total)}</small></div>
        <div className="bs ok"><span>المسدد هذا الشهر</span><b>{s.paidMonth.count}</b><small>{fmtMoney(s.paidMonth.total)}</small></div>
      </div>
      <Tabs value={tab} onChange={setTab} tabs={[['due', `المستحقات${s.overdue.count ? ` (${s.overdue.count} متأخرة)` : ''}`], ['bills', `الفواتير المتكررة (${billsData.bills.filter((b) => b.active).length})`], ['log', 'سجل المصروفات']]} />

      {tab === 'due' && <>
        <div className="chips mb-2">{[['open', 'غير المسددة'], ['overdue', 'المتأخرة'], ['due_soon', 'المستحقة قريباً'], ['paid', 'المسددة'], ['skipped', 'المتخطاة'], ['all', 'الكل']].map(([k, l]) => (
          <button key={k} type="button" className={`chip ${filter === k ? 'on' : ''}`} onClick={() => setFilter(k)}>{l}</button>))}</div>
        <div className="card"><Table rows={occ} empty={billsData.bills.length ? 'لا توجد مستحقات في هذا التصنيف' : 'أضف أول فاتورة متكررة (إيجار، كهرباء، رواتب…) لتظهر مستحقاتها هنا'} rowClass={(o) => `bill-${o.state}`} columns={[
          ['الحالة', (o) => <Badge tone={STATE[o.state][0]}>{STATE[o.state][1]}</Badge>],
          ['الفاتورة', (o) => <div><b>{o.name}</b><div className="small text-body-secondary">{[o.category, o.payee, o.account_ref && `رقم ${o.account_ref}`].filter(Boolean).join(' · ')}</div></div>],
          ['الاستحقاق', (o) => <div><span className="text-nowrap">{fmtDate(o.due_date)}</span>{o.status === 'pending' && <div className={`small ${o.days < 0 ? 'text-danger fw-semibold' : 'text-body-secondary'}`}>{daysText(o.days)}</div>}</div>],
          ['المبلغ', (o) => (o.status === 'paid'
            ? <div><b className="n">{fmtMoney(o.paid_amount)}</b>{Number(o.paid_vat) > 0 && <div className="small text-body-secondary">ضريبة {fmtMoney(o.paid_vat)}</div>}</div>
            : <div><b className="n">{fmtMoney(o.amount)}</b>{o.variable && !o.custom_amount && <div className="small text-warning">تقديري — حدّث عند وصول الفاتورة</div>}</div>)],
          ['التفاصيل', (o) => (o.status === 'paid'
            ? <div className="small">سُدد {fmtDate(o.paid_at)}{o.method ? ` · ${o.method}` : ''}{o.reference ? ` · مرجع ${o.reference}` : ''}{o.paid_by_name ? ` · ${o.paid_by_name}` : ''}{o.receipt_path && <> · <FileLink path={o.receipt_path} image>الإيصال</FileLink></>}</div>
            : o.status === 'skipped' ? <div className="small text-body-secondary">تُخطي: {o.skip_reason}</div>
              : o.note ? <div className="small text-body-secondary">{o.note}</div> : null)],
          ['', (o) => manage && <div className="d-flex gap-1 flex-wrap justify-content-end" onClick={(e) => e.stopPropagation()}>
            {o.status === 'pending' && <>
              <Btn size="sm" kind={o.state === 'overdue' ? 'danger' : undefined} onClick={() => setPay({ id: o.id, name: o.name, due_date: o.due_date, paid_amount: o.amount, paid_vat: Number(o.vat_amount) ? o.vat_amount : '', paid_at: today(), method: o.bill_method || 'تحويل بنكي', reference: '', note: '', receipt: [] })}>✓ تم السداد</Btn>
              <Btn size="sm" kind="ghost" onClick={() => setEdit({ id: o.id, name: o.name, amount: o.amount, vat_amount: o.vat_amount, due_date: String(o.due_date).slice(0, 10) })}>تعديل</Btn>
              <Btn size="sm" kind="ghost" onClick={() => setSkip(o)}>تخطي</Btn>
            </>}
            {o.status === 'paid' && <Btn size="sm" kind="ghost" onClick={() => setUnpay(o)}>إلغاء السداد</Btn>}
            {o.status === 'skipped' && <Btn size="sm" kind="ghost" onClick={() => run(async () => { await api.post(`/finance/bills/occurrences/${o.id}/skip`, { undo: true }); reload(); }, 'أُعيد الاستحقاق')}>تراجع</Btn>}
          </div>],
        ]} /></div>
      </>}

      {tab === 'bills' && <div className="card"><Table rows={billsData.bills} empty="لا توجد فواتير متكررة بعد" rowClass={(b) => (b.active ? '' : 'text-body-secondary')} columns={[
        ['الفاتورة', (b) => <div><b>{b.name}</b> {!b.active && <Badge tone="muted">موقوفة</Badge>} {b.overdue > 0 && <Badge tone="bad">{b.overdue} متأخر</Badge>}<div className="small text-body-secondary">{[b.category, b.payee, b.account_ref && `رقم ${b.account_ref}`].filter(Boolean).join(' · ')}</div></div>],
        ['المبلغ', (b) => <div><span className="n">{fmtMoney(b.amount)}</span>{b.variable && <div className="small text-body-secondary">متغير</div>}</div>],
        ['التكرار', (b) => <div>{freqLabel(b)}<div className="small text-body-secondary">من {fmtDate(b.first_due)}{b.end_date ? ` حتى ${fmtDate(b.end_date)}` : ''} · تنبيه قبل {b.remind_days} يوم</div></div>],
        ['الاستحقاق القادم', (b) => (b.next_due ? fmtDate(b.next_due) : '—')],
        ['آخر سداد', (b) => (b.last_paid ? fmtDate(b.last_paid) : '—')],
        ['المدفوع هذا العام', (b) => <span className="n">{fmtMoney(b.paid_year)}</span>],
        ['', (b) => <div className="d-flex gap-1 flex-wrap justify-content-end">
          <Btn size="sm" kind="ghost" onClick={() => setHist(b)}>السجل</Btn>
          {manage && <>
            <Btn size="sm" kind="ghost" onClick={() => setBill({ ...b, freq: FREQ.some(([v]) => v === `${b.freq_unit}:${b.freq_every}`) ? `${b.freq_unit}:${b.freq_every}` : 'custom', first_due: String(b.first_due).slice(0, 10), end_date: b.end_date ? String(b.end_date).slice(0, 10) : '', vat_amount: Number(b.vat_amount) ? b.vat_amount : '' })}>تعديل</Btn>
            <Btn size="sm" kind="ghost" onClick={() => run(async () => { await api.post(`/finance/bills/${b.id}/active`, { active: !b.active }); reload(); }, b.active ? 'أُوقفت الفاتورة' : 'فُعّلت الفاتورة')}>{b.active ? 'إيقاف' : 'تفعيل'}</Btn>
            <Btn size="sm" kind="ghost" className="text-danger" onClick={async () => { if (await askConfirm(`حذف الفاتورة «${b.name}» ومستحقاتها غير المسددة؟`, { danger: true })) run(async () => { await api.del(`/finance/bills/${b.id}`); reload(); }, 'حُذفت'); }}>حذف</Btn>
          </>}
        </div>],
      ]} /></div>}

      {tab === 'log' && <div className="card"><Table rows={expenses} empty="لا توجد مصروفات" columns={[['التاريخ', (e) => fmtDate(e.expense_date)], ['التصنيف', 'category'], ['الوصف', (e) => <span>{e.bill_occurrence_id ? '🔁 ' : ''}{e.description}</span>], ['المستفيد', 'paid_to'], ['المبلغ', (e) => fmtMoney(e.amount)], ['الضريبة', (e) => fmtMoney(e.vat_amount)], ['بواسطة', 'created_by_name'],
        ['', (e) => manage && !e.bill_occurrence_id && <Btn size="sm" kind="ghost" onClick={async () => await askConfirm('حذف المصروف؟') && run(async () => { await api.del(`/finance/expenses/${e.id}`); reloadExp(); }, 'تم الحذف')}>حذف</Btn>]]} />
        <div className="small text-body-secondary p-2">🔁 = سداد فاتورة متكررة (يُلغى من تبويب «المستحقات»). المجموع: <b>{fmtMoney(expenses.reduce((a, e) => a + Number(e.amount), 0))}</b></div></div>}

      {bill && <BillForm f={bill} setF={setBill} categories={billsData.categories} busy={busy} onSave={() => run(async () => {
        const [u, e] = bill.freq === 'custom' ? [bill.freq_unit || 'month', bill.freq_every || 1] : bill.freq.split(':');
        const body = { ...bill, freq_unit: u, freq_every: Number(e), end_date: bill.end_date || null };
        if (bill.id) await api.put(`/finance/bills/${bill.id}`, body); else await api.post('/finance/bills', body);
        setBill(null); reload();
      }, bill.id ? 'حُفظت الفاتورة' : 'أُضيفت الفاتورة — ستظهر مستحقاتها ويصلك تنبيه قبل كل موعد')} />}

      <Modal open={!!pay} onClose={() => setPay(null)} title={pay ? `سداد: ${pay.name}` : ''}>
        {pay && <div className="d-grid gap-2">
          <div className="small text-body-secondary">الاستحقاق: {fmtDate(pay.due_date)} — يُسجَّل السداد تلقائياً في المصروفات.</div>
          <div className="grid g2">
            <Field label="المبلغ المدفوع *"><Input inputMode="decimal" value={pay.paid_amount} onChange={(e) => setPay({ ...pay, paid_amount: e.target.value })} /></Field>
            <Field label="منه ضريبة القيمة المضافة"><Input inputMode="decimal" value={pay.paid_vat} onChange={(e) => setPay({ ...pay, paid_vat: e.target.value })} placeholder="0" /></Field>
            <Field label="تاريخ السداد"><Input type="date" value={pay.paid_at} max={today()} onChange={(e) => setPay({ ...pay, paid_at: e.target.value })} /></Field>
            <Field label="طريقة الدفع"><Select value={pay.method} onChange={(e) => setPay({ ...pay, method: e.target.value })} options={METHODS.map((m) => [m, m])} /></Field>
          </div>
          <Field label="رقم العملية / المرجع"><Input value={pay.reference} onChange={(e) => setPay({ ...pay, reference: e.target.value })} placeholder="رقم الحوالة أو رقم السداد" /></Field>
          <Field label="ملاحظة"><Input value={pay.note} onChange={(e) => setPay({ ...pay, note: e.target.value })} /></Field>
          <FilePicker label="صورة الإيصال (اختياري)" value={pay.receipt} onChange={(v) => setPay({ ...pay, receipt: v.slice(-1) })} accept="image/*,application/pdf" max={1} globalPaste />
          <Btn kind="ok" loading={busy} disabled={!(Number(pay.paid_amount) > 0)} onClick={() => run(async () => {
            const fd = new FormData();
            ['paid_amount', 'paid_vat', 'paid_at', 'method', 'reference', 'note'].forEach((k) => fd.append(k, pay[k] ?? ''));
            if (!pay.paid_vat) fd.set('paid_vat', '0');
            if (pay.receipt[0]) fd.append('receipt', pay.receipt[0]);
            await api.post(`/finance/bills/occurrences/${pay.id}/pay`, fd);
            setPay(null); reload();
          }, 'تم تسجيل السداد')}>✓ تأكيد السداد</Btn>
        </div>}
      </Modal>

      <Modal open={!!edit} onClose={() => setEdit(null)} title={edit ? `تعديل استحقاق: ${edit.name}` : ''}>
        {edit && <div className="d-grid gap-2">
          <div className="small text-body-secondary">مثلاً: وصلت فاتورة الكهرباء بالمبلغ الفعلي، أو تغيّر موعد هذا الاستحقاق فقط.</div>
          <div className="grid g2">
            <Field label="المبلغ"><Input inputMode="decimal" value={edit.amount} onChange={(e) => setEdit({ ...edit, amount: e.target.value })} /></Field>
            <Field label="الضريبة"><Input inputMode="decimal" value={edit.vat_amount} onChange={(e) => setEdit({ ...edit, vat_amount: e.target.value })} /></Field>
          </div>
          <Field label="تاريخ الاستحقاق"><Input type="date" value={edit.due_date} onChange={(e) => setEdit({ ...edit, due_date: e.target.value })} /></Field>
          <Btn loading={busy} onClick={() => run(async () => { await api.put(`/finance/bills/occurrences/${edit.id}`, edit); setEdit(null); reload(); }, 'حُفظ')}>حفظ</Btn>
        </div>}
      </Modal>

      <ReasonModal open={!!skip} title={skip ? `تخطي استحقاق ${skip.name} (${fmtDate(skip.due_date)})` : ''} label="سبب التخطي (مثلاً: لم تصدر فاتورة هذا الشهر)" busy={busy} onClose={() => setSkip(null)}
        onSubmit={(reason) => run(async () => { await api.post(`/finance/bills/occurrences/${skip.id}/skip`, { reason }); setSkip(null); reload(); }, 'تُخطي الاستحقاق')} />
      <ReasonModal open={!!unpay} danger title={unpay ? `إلغاء سداد ${unpay.name}` : ''} label="سبب الإلغاء (يُحذف المصروف المرتبط ويعود الاستحقاق غير مسدد)" busy={busy} onClose={() => setUnpay(null)}
        onSubmit={(reason) => run(async () => { await api.post(`/finance/bills/occurrences/${unpay.id}/unpay`, { reason }); setUnpay(null); reload(); }, 'أُلغي السداد')} />
      {hist && <History bill={hist} onClose={() => setHist(null)} />}

      <Modal open={!!exp} onClose={() => setExp(null)} title="مصروف لمرة واحدة">
        {exp && <>
          {[['category', 'التصنيف *', 'صيانة، مستلزمات…'], ['description', 'الوصف'], ['paid_to', 'المستفيد'], ['amount', 'المبلغ *'], ['vat_amount', 'ضريبة المدخلات']].map(([k, l, ph]) => <Field key={k} label={l}><Input value={exp[k] || ''} placeholder={ph} onChange={(e) => setExp({ ...exp, [k]: e.target.value })} /></Field>)}
          <Field label="التاريخ"><Input type="date" value={exp.expense_date} onChange={(e) => setExp({ ...exp, expense_date: e.target.value })} /></Field>
          <Btn loading={busy} onClick={() => run(async () => { await api.post('/finance/expenses', exp); setExp(null); reloadExp(); }, 'تم الحفظ')}>حفظ</Btn>
        </>}
      </Modal>
    </Page>
  );
}

/** نموذج الفاتورة المتكررة مع معاينة المواعيد القادمة */
function BillForm({ f, setF, categories, busy, onSave }) {
  const set = (k) => (e) => setF({ ...f, [k]: e?.target ? (e.target.type === 'checkbox' ? e.target.checked : e.target.value) : e });
  const preview = useMemo(() => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f.first_due || '')) return [];
    const [u, n] = f.freq === 'custom' ? [f.freq_unit || 'month', Number(f.freq_every) || 1] : [f.freq.split(':')[0], Number(f.freq.split(':')[1])];
    const out = [];
    for (let i = 0; i < (u === 'once' ? 1 : 4); i++) {
      const d = new Date(`${f.first_due}T00:00:00Z`);
      if (u === 'week') d.setUTCDate(d.getUTCDate() + 7 * n * i);
      if (u === 'month' || u === 'year') {
        const m = u === 'month' ? n * i : 12 * n * i;
        const day = d.getUTCDate(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + m);
        d.setUTCDate(Math.min(day, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()));
      }
      const iso = d.toISOString().slice(0, 10);
      if (f.end_date && iso > f.end_date) break;
      out.push(iso);
    }
    return out;
  }, [f.first_due, f.freq, f.freq_unit, f.freq_every, f.end_date]);
  const ok = f.name && f.category && f.first_due && f.amount !== '' && Number(f.amount) >= 0;
  return (
    <Modal open onClose={() => setF(null)} wide title={f.id ? `تعديل: ${f.name}` : 'فاتورة متكررة جديدة'}>
      <div className="grid g3">
        <Field label="اسم الفاتورة *"><Input value={f.name || ''} onChange={set('name')} placeholder="إيجار المصنع، كهرباء، رواتب…" autoFocus /></Field>
        <Field label="التصنيف *"><Input list="bill-cats" value={f.category || ''} onChange={set('category')} /><datalist id="bill-cats">{categories.map((c) => <option key={c} value={c} />)}</datalist></Field>
        <Field label="الجهة / المستفيد"><Input value={f.payee || ''} onChange={set('payee')} placeholder="المؤجر، شركة الكهرباء…" /></Field>
        <Field label="رقم الحساب / العقد / العداد"><Input value={f.account_ref || ''} onChange={set('account_ref')} dir="ltr" /></Field>
        <Field label={f.variable ? 'المبلغ التقديري *' : 'المبلغ *'}><Input inputMode="decimal" value={f.amount ?? ''} onChange={set('amount')} /></Field>
        <Field label="منه ضريبة القيمة المضافة"><Input inputMode="decimal" value={f.vat_amount ?? ''} onChange={set('vat_amount')} placeholder="0" /></Field>
        <Field label="التكرار *"><Select value={f.freq} onChange={set('freq')} options={FREQ} /></Field>
        {f.freq === 'custom' && <Field label="كل"><div className="d-flex gap-2"><Input inputMode="numeric" value={f.freq_every || ''} onChange={set('freq_every')} style={{ maxWidth: 80 }} /><Select value={f.freq_unit || 'month'} onChange={set('freq_unit')} options={Object.entries(UNIT)} /></div></Field>}
        <Field label={f.freq === 'once:1' ? 'تاريخ الاستحقاق *' : 'تاريخ أول استحقاق *'}><Input type="date" value={f.first_due || ''} onChange={set('first_due')} /></Field>
        {f.freq !== 'once:1' && <Field label="ينتهي في (اختياري)" hint="مثلاً نهاية عقد الإيجار"><Input type="date" value={f.end_date || ''} onChange={set('end_date')} /></Field>}
        <Field label="التنبيه قبل الموعد (أيام)"><Input inputMode="numeric" value={f.remind_days ?? 3} onChange={set('remind_days')} /></Field>
        <Field label="طريقة الدفع المعتادة"><Select value={f.method || ''} onChange={set('method')} placeholder="—" options={METHODS.map((m) => [m, m])} /></Field>
      </div>
      <label className="check mt"><input type="checkbox" checked={!!f.variable} onChange={set('variable')} /> المبلغ يتغير كل مرة (كهرباء، ماء…) — يُعدَّل مبلغ كل استحقاق عند وصول فاتورته</label>
      <Field label="ملاحظات" className="mt"><Textarea value={f.notes || ''} onChange={set('notes')} rows={2} /></Field>
      {preview.length > 0 && <div className="small text-body-secondary mt">المواعيد: {preview.map(fmtDate).join(' ← ')}{preview.length > 1 ? ' …' : ''}</div>}
      <div className="hrow end mt"><Btn loading={busy} disabled={!ok} onClick={onSave}>{f.id ? 'حفظ التعديل' : 'إضافة الفاتورة'}</Btn></div>
    </Modal>
  );
}

/** سجل استحقاقات فاتورة واحدة */
function History({ bill, onClose }) {
  const { data } = useFetch(`/finance/bills/${bill.id}/history`);
  return (
    <Modal open onClose={onClose} wide title={`سجل: ${bill.name}`}>
      {!data ? <Loader /> : <Table rows={data} empty="لا يوجد سجل" columns={[
        ['الاستحقاق', (o) => fmtDate(o.due_date)], ['المبلغ', (o) => fmtMoney(o.amount)],
        ['الحالة', (o) => (o.status === 'paid' ? <Badge tone="ok">مسدد</Badge> : o.status === 'skipped' ? <Badge tone="muted">متخطى</Badge> : <Badge tone="warn">غير مسدد</Badge>)],
        ['السداد', (o) => (o.status === 'paid' ? <span className="small">{fmtDate(o.paid_at)} · {fmtMoney(o.paid_amount)}{o.method ? ` · ${o.method}` : ''}{o.reference ? ` · ${o.reference}` : ''}{o.receipt_path && <> · <FileLink path={o.receipt_path} image>الإيصال</FileLink></>}</span> : o.skip_reason || o.note || '—')],
        ['بواسطة', (o) => o.paid_by_name || '—'], ['سُجل', (o) => fmtDT(o.created_at)],
      ]} />}
    </Modal>
  );
}
