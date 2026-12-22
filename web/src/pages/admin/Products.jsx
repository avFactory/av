import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, fileUrl } from '../../api.js';
import { useAuth } from '../../auth.jsx';
import { COLORS, METHODS, fmtW, fmtMoney } from '../../format.js';
import BullionPick from '../../components/BullionPick.jsx';
import { Btn, Field, Input, Loader, Modal, Page, Select, Table, Textarea, useAction, useFetch, Badge, FilePicker, askConfirm, showAlert } from '../../ui.jsx';

const AV = { available: 'متوفر', made_to_order: 'حسب الطلب', unavailable: 'غير متوفر' };

export default function Products() {
  const { lookups } = useAuth();
  const { data, reload } = useFetch('/catalog/products');
  // التصفية والبحث محفوظة في الرابط (تبقى عند الرجوع أو المشاركة)
  const [sp, setSp] = useSearchParams();
  const flt = Object.fromEntries(['q', 'show', 'type', 'karat', 'color', 'avail', 'cat', 'img', 'wmin', 'wmax', 'sort'].map((k) => [k, sp.get(k) || '']));
  const show = flt.show || 'all';
  const setFlt = (patch) => { const n = new URLSearchParams(sp); for (const [k, v] of Object.entries(patch)) { if (v) n.set(k, v); else n.delete(k); } setSp(n, { replace: true }); setLimit(100); };
  const setShow = (v) => setFlt({ show: v === 'all' ? '' : v });
  const [limit, setLimit] = useState(100);
  const list = useMemo(() => filterProducts(data || [], flt), [data, sp]); // eslint-disable-line react-hooks/exhaustive-deps
  const allTypes = useMemo(() => [...new Set((data || []).map((p) => p.product_type).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ar')), [data]);
  const anyFilter = ['q', 'type', 'karat', 'color', 'avail', 'cat', 'img', 'wmin', 'wmax'].some((k) => flt[k]);
  const [imp, setImp] = useState(null);
  // حذف جميع المنتجات: بعد تصديرها فقط وبكتابة عبارة التأكيد
  const [wipe, setWipe] = useState(null);
  const [exported, setExported] = useState(false);
  const PHRASE = 'حذف جميع المنتجات';
  const [f, setF] = useState(null);
  const [run, busy] = useAction();
  const { data: types } = useFetch('/catalog/product-types');
  // معاينة رقم المنتج التالي عند اختيار نوع القطعة لمنتج جديد
  const [nextSku, setNextSku] = useState('');
  useEffect(() => {
    if (!f || f.id || !f.product_type) { setNextSku(''); return; }
    api.get(`/catalog/next-sku?type=${encodeURIComponent(f.product_type)}`).then((r) => setNextSku(r.sku)).catch(() => setNextSku(''));
  }, [f?.id, f?.product_type, !!f]); // eslint-disable-line react-hooks/exhaustive-deps
  const toggle = (k, v) => { const a = f[k] || []; setF({ ...f, [k]: a.includes(v) ? a.filter((x) => x !== v) : [...a, v] }); };
  const save = () => run(async () => {
    const fd = new FormData();
    for (const [k, v] of Object.entries(f)) {
      if (['files', 'media', 'id', 'diamonds', 'has_diamonds', 'main', 'restricted'].includes(k) || k.startsWith('show_') || v == null) continue;
      fd.append(k, Array.isArray(v) ? v.join(',') : v);
    }
    fd.append('diamonds', JSON.stringify(f.has_diamonds === false ? [] : (f.diamonds || []).filter((d) => d.lot_id)));
    for (const k of ['pearl_weight', 'stone_weight', 'zircon_weight', 'bullion_type', 'bullion_weight', 'bullion_labor', 'pearl_count', 'pearl_labor']) if (f[k] == null) fd.append(k, '');
    // اللؤلؤ غير مفعّل: لا عدد حبات ولا أجرة
    const pearlOn = f.show_pearl_weight ?? (f.pearl_weight != null && f.pearl_weight !== '');
    if (!pearlOn) { fd.set('pearl_count', ''); fd.set('pearl_labor', ''); }
    if (!isRestricted(f)) { fd.set('allowed_customer_ids', ''); fd.set('allowed_tier_ids', ''); }
    for (const x of f.files || []) fd.append('files', x);
    if (f.main?.new != null) fd.append('main_new', String(f.main.new)); else if (f.main?.media) fd.append('main_media', String(f.main.media));
    if (f.id) await api.put(`/catalog/products/${f.id}`, fd); else await api.post('/catalog/products', fd);
    setF(null); reload();
  }, 'تم حفظ المنتج');
  const remove = async (p) => {
    if (!await askConfirm(`حذف المنتج "${p.name}" (${p.sku})؟\nإذا كان مرتبطاً بطلبات سابقة سيُخفى ويُؤرشف بدل الحذف النهائي.`)) return;
    run(async () => {
      const r = await api.del(`/catalog/products/${p.id}`);
      setF(null); reload();
      return r;
    }, 'تم حذف المنتج').catch(() => {});
  };
  const doImport = () => run(async () => {
    const fd = new FormData();
    fd.append('file', imp.file); fd.append('product_type', imp.product_type || ''); fd.append('name_prefix', imp.name_prefix || '');
    for (const k of imp.karats || []) fd.append('karats', k);
    const r = await api.post('/catalog/products/import-draft', fd);
    setImp(null); setShow('off'); reload();
    await showAlert(`أُضيف ${r.created} منتجاً كمسودة مخفية عن المتجر.${r.skipped.length ? `\nتخطّي ${r.skipped.length}: ${r.skipped.slice(0, 5).map((x) => x.reason).join('، ')}` : ''}\n\nافتح كل منتج وأكمل الاسم والنوع والوزن والأجرة، ثم فعّل «ظاهر في المتجر».`, { title: 'تم الاستيراد' });
  });
  if (!data) return <Loader />;
  return (
    <Page title="منتجات المتجر" actions={<div className="d-flex gap-2">
      <a className="btn btn-outline-secondary" download href="/api/catalog/products/export.zip" onClick={() => setExported(true)}>⬇ تصدير المنتجات (ZIP)</a>
      <Btn kind="ghost" className="text-danger" onClick={() => setWipe('')}>🗑 حذف جميع المنتجات</Btn>
      <Btn kind="ghost" onClick={() => setImp({ product_type: 'تعليقة', karats: [21] })}>⬆ استيراد صور منتجات (مسودات)</Btn>
      <Btn onClick={() => setF({ karats: [21], colors: ['yellow'], sizes: [], availability: 'made_to_order', active: true, labor_method: 'per_gram' })}>منتج جديد</Btn></div>}>
      <div className="chips mb-2">{[['all', `الكل (${data.length})`], ['on', `الظاهرة في المتجر (${data.filter((p) => p.active).length})`], ['off', `المخفية / المسودات (${data.filter((p) => !p.active).length})`]].map(([k, l]) => (
        <button key={k} type="button" className={`chip ${show === k ? 'on' : ''}`} onClick={() => setShow(k)}>{l}</button>))}</div>
      <div className="card card-body mb-2 prod-filters">
        <Input className="pf-q" value={flt.q} onChange={(e) => setFlt({ q: e.target.value })} placeholder="🔍 ابحث بالاسم أو رقم المنتج أو النوع أو الوصف…" />
        <Select value={flt.type} onChange={(e) => setFlt({ type: e.target.value })} placeholder="كل الأنواع" options={allTypes.map((t) => [t, `${t} (${data.filter((p) => p.product_type === t).length})`])} />
        <Select value={flt.cat} onChange={(e) => setFlt({ cat: e.target.value })} placeholder="كل الأصناف" options={[['gold', 'ذهب'], ['diamond', 'ألماس مخبري'], ['pearl', 'لؤلؤ'], ['stone', 'أحجار'], ['bullion', 'سبائك / جنيهات'], ['restricted', '🔒 مخصص لعملاء']]} />
        <Select value={flt.karat} onChange={(e) => setFlt({ karat: e.target.value })} placeholder="كل العيارات" options={[['18', 'عيار 18'], ['21', 'عيار 21'], ['24', 'عيار 24']]} />
        <Select value={flt.color} onChange={(e) => setFlt({ color: e.target.value })} placeholder="كل الألوان" options={Object.entries(COLORS)} />
        <Select value={flt.avail} onChange={(e) => setFlt({ avail: e.target.value })} placeholder="كل حالات التوفر" options={[...Object.entries(AV), ['in_stock', 'في المخزون (كمية > 0)']]} />
        <Select value={flt.img} onChange={(e) => setFlt({ img: e.target.value })} placeholder="الصور والبيانات" options={[['noimg', 'بدون صورة'], ['noweight', 'بدون وزن'], ['nolabor', 'بدون أجرة خاصة'], ['draft', 'مسودات مستوردة']]} />
        <span className="pf-w"><Input inputMode="decimal" value={flt.wmin} onChange={(e) => setFlt({ wmin: e.target.value.replace(/[^\d.]/g, '') })} placeholder="وزن من" /><Input inputMode="decimal" value={flt.wmax} onChange={(e) => setFlt({ wmax: e.target.value.replace(/[^\d.]/g, '') })} placeholder="إلى (جم)" /></span>
        <Select value={flt.sort} onChange={(e) => setFlt({ sort: e.target.value })} placeholder="الأحدث أولاً" options={[['old', 'الأقدم أولاً'], ['name', 'الاسم (أ-ي)'], ['sku', 'رقم المنتج'], ['wdesc', 'الأثقل وزناً'], ['wasc', 'الأخف وزناً'], ['stock', 'الأكثر مخزوناً']]} />
        <div className="pf-foot"><span className="small text-body-secondary">النتائج: <b>{list.length}</b> منتج{anyFilter ? ` من ${data.filter((p) => show === 'all' || (show === 'on' ? p.active : !p.active)).length}` : ''}</span>
          {anyFilter && <button type="button" className="btn btn-link btn-sm p-0" onClick={() => setSp(show === 'all' ? {} : { show }, { replace: true })}>✕ مسح التصفية</button>}</div>
      </div>
      <div className="card"><Table rows={list.slice(0, limit)} empty="لا توجد منتجات مطابقة" onRow={(p) => setF({ ...p, karats: p.karats, colors: p.colors, sizes: p.sizes, files: null })} columns={[
        ['', (p) => (p.media[0] ? <img src={fileUrl(p.media[0].path, 400)} alt="" style={{ width: 58, height: 58, objectFit: 'cover', borderRadius: 10, background: '#fff' }} loading="lazy" /> : null)],
        ['رقم المنتج', 'sku'], ['الاسم', (p) => <><b>{p.name}</b>{isRestricted(p) && <div><Badge tone="warn">🔒 مخصص لعملاء محددين</Badge></div>}</>], ['النوع', 'product_type'], ['العيارات', (p) => p.karats.join('، ')], ['الألوان', (p) => p.colors.map((c) => COLORS[c]).join('، ')],
        ['الوزن', (p) => fmtW(p.final_weight || p.approx_weight)], ['الأجرة', (p) => (p.labor_method ? `${fmtMoney(p.labor_rate)} ${METHODS[p.labor_method]}` : 'حسب القواعد')], ['المخزون', 'stock_qty'],
        ['التوفر', (p) => AV[p.availability]],
        ['', (p) => <span className="d-inline-flex gap-2 align-items-center" onClick={(e) => e.stopPropagation()}>
          <label className="form-check form-switch m-0 d-inline-flex align-items-center gap-2 text-nowrap small" title={p.active ? 'ظاهر في المتجر — اضغط للإخفاء' : 'مخفي — اضغط للإظهار'}>
            <input className="form-check-input m-0" type="checkbox" role="switch" checked={!!p.active} disabled={busy}
              onChange={(e) => run(async () => { await api.post(`/catalog/products/${p.id}/visibility`, { active: e.target.checked }); reload(); }, e.target.checked ? 'ظهر المنتج في المتجر' : 'أُخفي المنتج من المتجر')} />
            <span className={p.active ? 'text-success' : 'text-body-secondary'}>{p.active ? 'ظاهر في المتجر' : 'مخفي'}</span>
          </label>
          <button type="button" className="btn btn-sm btn-outline-danger" onClick={() => remove(p)} title="حذف المنتج">حذف</button>
        </span>],
      ]} /></div>
      {list.length > limit && <div className="text-center mt-2"><Btn kind="ghost" onClick={() => setLimit(limit + 100)}>عرض المزيد ({list.length - limit} متبقٍ) ↓</Btn></div>}
      <Modal open={wipe !== null} onClose={() => setWipe(null)} title="حذف جميع المنتجات والبدء من جديد">
        <div className="d-grid gap-2">
          <div className="alert alert-warning small mb-0">
            <b>قبل الحذف صدّر المنتجات واحفظ الملف</b> — يحتوي Excel بكل التفاصيل وكل الصور. الحذف لا يتم إلا خلال 24 ساعة من آخر تصدير.
          </div>
          <a className="btn btn-outline-dark" download href="/api/catalog/products/export.zip" onClick={() => setExported(true)}>⬇ 1) تصدير المنتجات (ZIP){exported ? ' ✓' : ''}</a>
          <ul className="small mb-0">
            <li>المنتج الذي لم يُطلب أبداً يُحذف نهائياً.</li>
            <li>المنتج المرتبط بطلبات سابقة يُؤرشف (يختفي من المتجر والقائمة، ويبقى في الطلبات والفواتير القديمة برقم يبدأ بـ OLD-).</li>
            <li>المنتج الذي له مخزون جاهز لا يُحذف — اصرفه أولاً.</li>
            <li>ترقيم المنتجات الجديدة يبدأ من 1.</li>
          </ul>
          <Field label={`2) للتأكيد اكتب: ${PHRASE}`}><Input value={wipe || ''} onChange={(e) => setWipe(e.target.value)} /></Field>
          <Btn kind="danger" loading={busy} disabled={(wipe || '').trim() !== PHRASE} onClick={() => run(async () => {
            const r = await api.post('/catalog/products/delete-all', { confirm: wipe.trim() });
            setWipe(null); reload();
            await showAlert(`حُذف ${r.deleted} منتجاً نهائياً، وأُرشف ${r.archived} مرتبط بطلبات سابقة.${r.skipped.length ? `\nلم يُحذف ${r.skipped.length} لوجود مخزون جاهز:\n${r.skipped.slice(0, 10).join('\n')}` : ''}\n\nيمكنك الآن إضافة المنتجات من جديد.`, { title: 'تم حذف المنتجات' });
          })}>🗑 حذف جميع المنتجات نهائياً</Btn>
        </div>
      </Modal>
      <Modal open={!!imp} onClose={() => setImp(null)} title="استيراد صور منتجات كمسودات">
        {imp && <div className="d-grid gap-2">
          <div className="small text-body-secondary">ارفع ملف ZIP فيه صور المنتجات (كل صورة منتج، والصور بنفس الاسم مع _0 و _1 لنفس المنتج، أو ملف products.json). المنتجات تُضاف <b>مخفية عن المتجر</b> باسم مؤقت حتى تكمل تفاصيلها وتظهرها.</div>
          <Field label="ملف ZIP *"><Input type="file" accept=".zip" onChange={(e) => setImp({ ...imp, file: e.target.files[0] })} /></Field>
          <div className="grid g2">
            <Field label="نوع القطعة الافتراضي"><Input value={imp.product_type} onChange={(e) => setImp({ ...imp, product_type: e.target.value })} /></Field>
            <Field label="بادئة الاسم المؤقت (اختياري)"><Input value={imp.name_prefix || ''} onChange={(e) => setImp({ ...imp, name_prefix: e.target.value })} placeholder="مثال: إطار جنيه" /></Field>
          </div>
          <Field label="العيارات"><div className="chips">{[18, 21, 24].map((k) => <button key={k} type="button" className={`chip ${imp.karats.includes(k) ? 'on' : ''}`} onClick={() => setImp({ ...imp, karats: imp.karats.includes(k) ? imp.karats.filter((x) => x !== k) : [...imp.karats, k] })}>{k}</button>)}</div></Field>
          <Btn loading={busy} disabled={!imp.file} onClick={doImport}>استيراد كمسودات</Btn>
        </div>}
      </Modal>
      <Modal open={!!f} onClose={() => setF(null)} title={f?.id ? 'تعديل منتج' : 'منتج جديد'} wide>
        {f && <>
          <div className="grid g3">
            <Field label="نوع القطعة *"><Select value={f.product_type || ''} onChange={(e) => setF({ ...f, product_type: e.target.value })} placeholder="اختر نوع القطعة"
              options={[...(types || []).map((t) => [t.name, `${t.name} (${t.prefix})`]), ...(f.product_type && !(types || []).some((t) => t.name === f.product_type) ? [[f.product_type, f.product_type]] : [])]} /></Field>
            {f.id
              ? <Field label="رقم المنتج *"><Input value={f.sku || ''} onChange={(e) => setF({ ...f, sku: e.target.value })} dir="ltr" /></Field>
              : <Field label="رقم المنتج" hint="يُولَّد تلقائياً عند الحفظ حسب نوع القطعة"><Input value={nextSku || ''} readOnly dir="ltr" placeholder="اختر نوع القطعة أولاً" className="form-control bg-body-tertiary" /></Field>}
            <Field label="اسم المنتج *"><Input value={f.name || ''} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
            <Field label="وزن الذهب التقريبي (جم)" hint={f.bullion_type && Number(f.bullion_weight) > 0 ? `الوزن الإجمالي في المتجر: ${(Number(f.final_weight || f.approx_weight || 0) + Number(f.bullion_weight)).toFixed(3)} جم (مع ${f.bullion_type === 'coin' ? 'الجنيه' : 'السبيكة'})` : 'بدون الجنيه/السبيكة — تُضاف تلقائياً للوزن الإجمالي'}><Input dir="ltr" value={f.approx_weight || ''} onChange={(e) => setF({ ...f, approx_weight: e.target.value })} /></Field>
            <Field label="وزن الذهب النهائي (جم)"><Input dir="ltr" value={f.final_weight || ''} onChange={(e) => setF({ ...f, final_weight: e.target.value })} /></Field>
            <Field label="المقاسات (مفصولة بفاصلة)"><Input value={(f.sizes || []).join(',')} onChange={(e) => setF({ ...f, sizes: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) })} /></Field>
            <Field label="طريقة الأجرة"><Select value={f.labor_method || ''} onChange={(e) => setF({ ...f, labor_method: e.target.value })} placeholder="حسب قواعد الأجور" options={Object.entries(METHODS).filter(([k]) => k !== 'manual')} /></Field>
            <Field label="أجرة التصنيع (ر.س)"><Input dir="ltr" value={f.labor_rate || ''} onChange={(e) => setF({ ...f, labor_rate: e.target.value })} /></Field>
            <Field label="التوفر"><Select value={f.availability} onChange={(e) => setF({ ...f, availability: e.target.value })} options={Object.entries(AV)} /></Field>
            <Field label="مسار الإنتاج"><Select value={f.route_id || ''} onChange={(e) => setF({ ...f, route_id: e.target.value })} placeholder="تلقائي" options={(lookups?.routes || []).map((r) => [r.id, r.name])} /></Field>
          </div>
          <StonesSection f={f} setF={setF} />
          <AudienceSection f={f} setF={setF} />
          <Field label="العيارات"><div className="chips">{[18, 21, 24].map((k) => <button type="button" key={k} className={`chip ${(f.karats || []).includes(k) ? 'on' : ''}`} onClick={() => toggle('karats', k)}>{k}</button>)}</div></Field>
          <Field label="الألوان"><div className="chips">{Object.entries(COLORS).map(([k, v]) => <button type="button" key={k} className={`chip ${(f.colors || []).includes(k) ? 'on' : ''}`} onClick={() => toggle('colors', k)}>{v}</button>)}</div></Field>
          <Field label="الوصف"><Textarea value={f.description || ''} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
          <FilePicker label="الصور والفيديو" accept="image/*,video/*" value={f.files || []} hint="أضف صورة بعد صورة — تُرفع كلها عند الحفظ. اضغط ★ لتحديد الصورة الرئيسية"
            onChange={(files) => setF({ ...f, files, main: f.main?.new != null && f.main.new >= files.length ? null : f.main })}
            main={f.main?.new ?? (!f.main && !f.media?.length && f.files?.length ? 0 : null)} onMain={(i) => setF({ ...f, main: { new: i } })} />
          {f.media?.length > 0 && <div className="files">{f.media.map((m, i) => {
            const isMain = f.main ? f.main.media === m.id : i === 0;
            return (
              <span key={m.id} className={`media-item ${isMain ? 'main' : ''}`}>
                {m.kind === 'video' ? <span className="doc">فيديو</span> : <img src={fileUrl(m.path, 400)} alt="" />}
                {isMain ? <span className="media-main-tag">★ الرئيسية</span> : <button type="button" className="link small" onClick={() => setF({ ...f, main: { media: m.id } })}>☆ تعيين رئيسية</button>}
                <button type="button" className="link small text-danger" onClick={() => setF({ ...f, remove_media: [...(f.remove_media || []), m.id], media: f.media.filter((x) => x.id !== m.id), main: f.main?.media === m.id ? null : f.main })}>حذف</button>
              </span>
            );
          })}</div>}
          <div className="hrow end gap">
            {f.id && <Btn kind="danger" loading={busy} onClick={() => remove(f)}>حذف المنتج</Btn>}
            <Btn loading={busy} disabled={!f.product_type || !f.name} onClick={save}>حفظ</Btn>
          </div>
        </>}
      </Modal>
    </Page>
  );
}

const isRestricted = (f) => f.restricted ?? ((f.allowed_customer_ids || []).length > 0 || (f.allowed_tier_ids || []).length > 0);

/** تخصيص المنتج: الافتراضي متاح لكل العملاء، أو يظهر فقط لعملاء محددين بالاسم و/أو فئات عملاء */
function AudienceSection({ f, setF }) {
  const { data } = useFetch('/catalog/audience');
  const [q, setQ] = useState('');
  const on = isRestricted(f);
  const cids = (f.allowed_customer_ids || []).map(Number);
  const tids = (f.allowed_tier_ids || []).map(Number);
  const tog = (k, list, id) => setF({ ...f, restricted: true, [k]: list.includes(id) ? list.filter((x) => x !== id) : [...list, id] });
  const customers = data?.customers || [];
  const byId = new Map(customers.map((c) => [c.id, c]));
  const hits = q.trim() ? customers.filter((c) => !cids.includes(c.id) && `${c.shop_name} ${c.owner_name || ''} ${c.city || ''}`.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 8) : [];
  return (
    <div className="card mb-3">
      <div className="card-header bg-transparent py-2"><b>من يرى المنتج في المتجر؟</b></div>
      <div className="card-body d-grid gap-3">
        <div className="d-flex flex-wrap gap-2">
          <button type="button" className={`chip ${!on ? 'on' : ''}`} onClick={() => setF({ ...f, restricted: false, allowed_customer_ids: [], allowed_tier_ids: [] })}>🌐 كل العملاء (افتراضي)</button>
          <button type="button" className={`chip ${on ? 'on' : ''}`} onClick={() => setF({ ...f, restricted: true })}>🔒 مخصص لعملاء أو فئات محددة</button>
        </div>
        {on && <>
          <Field label="فئات العملاء" hint="يظهر لكل عملاء الفئة المختارة">
            <div className="d-flex flex-wrap gap-2">
              {(data?.tiers || []).map((t) => <button key={t.id} type="button" className={`chip ${tids.includes(t.id) ? 'on' : ''}`} onClick={() => tog('allowed_tier_ids', tids, t.id)}>{t.name}</button>)}
              {data && !data.tiers.length && <span className="small text-body-secondary">لا توجد فئات</span>}
            </div>
          </Field>
          <Field label="عملاء بالاسم">
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={data ? 'ابحث باسم المحل أو المالك أو المدينة…' : 'جارٍ التحميل…'} />
            {hits.length > 0 && (
              <div className="list-group mt-1">
                {hits.map((c) => <button key={c.id} type="button" className="list-group-item list-group-item-action py-1" onClick={() => { tog('allowed_customer_ids', cids, c.id); setQ(''); }}>
                  {c.shop_name}{c.owner_name ? <span className="small text-body-secondary"> — {c.owner_name}</span> : null}{c.city ? <span className="small text-body-secondary"> · {c.city}</span> : null}</button>)}
              </div>
            )}
            {cids.length > 0 && <div className="d-flex flex-wrap gap-2 mt-2">
              {cids.map((id) => <span key={id} className="chip on">{byId.get(id)?.shop_name || `عميل #${id}`} <button type="button" className="btn-close btn-close-sm ms-1" style={{ fontSize: 9 }} aria-label="إزالة" onClick={() => tog('allowed_customer_ids', cids, id)} /></span>)}
            </div>}
          </Field>
          {!cids.length && !tids.length && <div className="small text-danger">اختر فئة أو عميلاً واحداً على الأقل، وإلا سيبقى المنتج متاحاً لكل العملاء.</div>}
          <div className="small text-body-secondary">يظهر المنتج فقط للعملاء المختارين بالاسم ولعملاء الفئات المختارة، ولا يراه غيرهم في المتجر.</div>
        </>}
      </div>
    </div>
  );
}

// الأجرة الافتراضية للقطعة (ر.س قبل الضريبة)
const BULLION_LABOR = { coin: '37', bar: '27' };
const STONE_FIELDS = [['pearl_weight', 'اللؤلؤ', 'وزن اللؤلؤ (جم)'], ['stone_weight', 'الحجر', 'وزن الحجر (جم)'], ['zircon_weight', 'الزركون', 'وزن الزركون (جم)']];

/** تفاصيل أحجار المنتج: الألماس يُختار من مخزون الألماس ويُحجز عند اعتماد الطلب، والباقي للعرض فقط */
function StonesSection({ f, setF }) {
  const { data: lots } = useFetch('/catalog/diamond-lots');
  const has = f.has_diamonds ?? (f.diamonds || []).length > 0;
  const list = f.diamonds || [];
  const setList = (l) => setF({ ...f, diamonds: l, has_diamonds: true });
  const upd = (i, k, v) => setList(list.map((d, j) => (j === i ? { ...d, [k]: v } : d)));
  const num = (v) => String(v ?? '').replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[^\d.]/g, '');
  const opts = (lots || []).map((l) => [l.id, `${l.shape_name} — ${l.size_label || ''}${l.color ? ` ${l.color}` : ''}${l.clarity ? ` ${l.clarity}` : ''} ${l.stock_carats != null ? ` (متوفر ${Number(l.stock_carats)} ct)` : l.available ? ' (متوفر)' : ' (غير متوفر حالياً)'}`]);
  const shown = (k) => f[`show_${k}`] ?? (f[k] != null && f[k] !== '');
  return (
    <div className="card mb-3">
      <div className="card-header bg-transparent py-2"><b>تفاصيل الأحجار والسبائك</b> <span className="small text-body-secondary">(اختياري — لكل قطعة)</span></div>
      <div className="card-body d-grid gap-3">
        <div className="d-flex flex-wrap gap-2">
          <button type="button" className={`chip ${has ? 'on' : ''}`} onClick={() => setF({ ...f, has_diamonds: !has, diamonds: !has && !list.length ? [{ lot_id: '', carats: '', count: '' }] : list })}>💎 الألماس المخبري</button>
          {STONE_FIELDS.map(([k, l]) => <button key={k} type="button" className={`chip ${shown(k) ? 'on' : ''}`} onClick={() => setF({ ...f, [`show_${k}`]: !shown(k), [k]: shown(k) ? null : f[k], ...(k === 'pearl_weight' && !shown(k) && f.pearl_labor == null ? { pearl_labor: '3' } : {}) })}>{l}</button>)}
          <button type="button" className={`chip ${f.bullion_type ? 'on' : ''}`} onClick={() => setF({ ...f, bullion_type: f.bullion_type ? null : 'coin', bullion_weight: f.bullion_type ? null : f.bullion_weight, bullion_labor: f.bullion_type ? null : (f.bullion_labor ?? BULLION_LABOR.coin) })}>🪙 السبائك</button>
        </div>
        {has && (
          <div className="d-grid gap-2">
            {list.map((d, i) => (
              <div key={i} className="grid g3 align-items-end">
                <Field label={`نوع الألماس المخبري ${list.length > 1 ? i + 1 : ''}`}><Select value={d.lot_id || ''} onChange={(e) => upd(i, 'lot_id', e.target.value)} placeholder={lots ? 'اختر من مخزون الألماس المخبري' : 'جارٍ التحميل…'} options={opts} /></Field>
                <Field label="الوزن (قيراط)"><Input dir="ltr" inputMode="decimal" value={d.carats ?? ''} onChange={(e) => upd(i, 'carats', num(e.target.value))} /></Field>
                <div className="d-flex gap-2 align-items-end">
                  <Field label="عدد الحبات" className="flex-grow-1"><Input dir="ltr" inputMode="numeric" value={d.count ?? ''} onChange={(e) => upd(i, 'count', e.target.value.replace(/\D/g, ''))} /></Field>
                  <Btn kind="ghost" size="sm" onClick={() => setList(list.filter((_, j) => j !== i))}>حذف</Btn>
                </div>
              </div>
            ))}
            <div><Btn kind="ghost" size="sm" onClick={() => setList([...list, { lot_id: '', carats: '', count: '' }])}>+ نوع ألماس مخبري آخر</Btn></div>
            <div className="small text-body-secondary">عند اعتماد أي طلب لهذا المنتج يُخصم الألماس المخبري من المخزون (الوزن × عدد القطع) ويُحجز للطلب، ويُعاد للمخزون إذا أُلغي الطلب.</div>
          </div>
        )}
        {f.bullion_type && <>
          <BullionPick f={f} setF={(nf) => {
            // الأجرة الافتراضية تتبع النوع (سبيكة 27، جنيه 37) ما لم تُعدَّل يدوياً
            const dflt = (t) => BULLION_LABOR[t];
            if (nf.bullion_type !== f.bullion_type && (nf.bullion_labor == null || nf.bullion_labor === '' || String(nf.bullion_labor) === dflt(f.bullion_type))) nf = { ...nf, bullion_labor: dflt(nf.bullion_type) };
            setF(nf);
          }} />
          <div className="grid g2">
            <Field label={`أجرة ${f.bullion_type === 'coin' ? 'الجنيه' : 'السبيكة'} للقطعة (ر.س قبل الضريبة)`} hint="تُضاف لأجور القطعة وتظهر بنداً مستقلاً في الفاتورة">
              <Input dir="ltr" inputMode="decimal" value={f.bullion_labor ?? ''} onChange={(e) => setF({ ...f, bullion_labor: num(e.target.value) })} placeholder={BULLION_LABOR[f.bullion_type]} /></Field>
          </div>
        </>}
        {STONE_FIELDS.some(([k]) => shown(k)) && (
          <div className="grid g3">
            {STONE_FIELDS.filter(([k]) => shown(k)).map(([k, , label]) => <Field key={k} label={label} hint="للعرض فقط"><Input dir="ltr" inputMode="decimal" value={f[k] ?? ''} onChange={(e) => setF({ ...f, [k]: num(e.target.value) })} /></Field>)}
          </div>
        )}
        {shown('pearl_weight') && (
          <div className="grid g3">
            <Field label="عدد حبات اللؤلؤ في القطعة"><Input dir="ltr" inputMode="numeric" value={f.pearl_count ?? ''} onChange={(e) => setF({ ...f, pearl_count: e.target.value.replace(/\D/g, '') })} /></Field>
            <Field label="أجرة حبة اللؤلؤ (ر.س قبل الضريبة)"><Input dir="ltr" inputMode="decimal" value={f.pearl_labor ?? ''} onChange={(e) => setF({ ...f, pearl_labor: num(e.target.value) })} placeholder="3" /></Field>
            <Field label="أجور اللؤلؤ للقطعة"><div className="form-control bg-body-tertiary">{Number(f.pearl_count) > 0 && Number(f.pearl_labor) > 0 ? `${f.pearl_count} × ${Number(f.pearl_labor)} = ${(Number(f.pearl_count) * Number(f.pearl_labor)).toFixed(2)} ر.س` : '—'}</div></Field>
          </div>
        )}
      </div>
    </div>
  );
}

/** توحيد الكتابة العربية للبحث (أ/إ/آ، ى/ي، ة/ه) */
const norm = (t) => String(t || '').toLowerCase().replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/[\u064B-\u0652]/g, '');
const isRestricted0 = (p) => (p.allowed_customer_ids || []).length > 0 || (p.allowed_tier_ids || []).length > 0;

/** تصفية وترتيب منتجات المتجر */
function filterProducts(data, f) {
  const words = norm(f.q).split(/\s+/).filter(Boolean);
  const w = (p) => Number(p.final_weight || p.approx_weight || 0);
  const cat = (p) => ({
    diamond: Array.isArray(p.diamonds) && p.diamonds.length > 0, pearl: Number(p.pearl_weight) > 0, stone: Number(p.stone_weight) > 0 || Number(p.zircon_weight) > 0,
    bullion: !!p.bullion_type, restricted: isRestricted0(p),
    gold: !(Array.isArray(p.diamonds) && p.diamonds.length) && !(Number(p.pearl_weight) > 0) && !p.bullion_type,
  });
  let r = data.filter((p) => {
    if (f.show === 'on' && !p.active) return false;
    if (f.show === 'off' && p.active) return false;
    if (words.length) { const hay = norm(`${p.name} ${p.sku} ${p.product_type} ${p.description || ''}`); if (!words.every((x) => hay.includes(x))) return false; }
    if (f.type && p.product_type !== f.type) return false;
    if (f.karat && !(p.karats || []).map(Number).includes(Number(f.karat))) return false;
    if (f.color && !(p.colors || []).includes(f.color)) return false;
    if (f.avail === 'in_stock' ? !(Number(p.stock_qty) > 0) : f.avail && p.availability !== f.avail) return false;
    if (f.cat && !cat(p)[f.cat]) return false;
    if (f.img === 'noimg' && (p.media || []).length) return false;
    if (f.img === 'noweight' && w(p) > 0) return false;
    if (f.img === 'nolabor' && p.labor_method) return false;
    if (f.img === 'draft' && !/^مسودة مستوردة/.test(p.description || '')) return false;
    if (f.wmin && w(p) < Number(f.wmin)) return false;
    if (f.wmax && w(p) > Number(f.wmax)) return false;
    return true;
  });
  const by = { old: (a, b) => a.id - b.id, name: (a, b) => a.name.localeCompare(b.name, 'ar'), sku: (a, b) => String(a.sku).localeCompare(String(b.sku)),
    wdesc: (a, b) => w(b) - w(a), wasc: (a, b) => w(a) - w(b), stock: (a, b) => Number(b.stock_qty) - Number(a.stock_qty) }[f.sort] || ((a, b) => b.id - a.id);
  r = [...r].sort(by);
  return r;
}
