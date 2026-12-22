import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, fileUrl, qs } from '../../api.js';
import { totalWeight, fmtW, fmtMoney } from '../../format.js';
import { Loader, Search, useFetch, Empty, LinkBtn } from '../../ui.jsx';

const PAGE = 48;
/** حالة المتجر الأخيرة في هذه الجلسة (للرجوع لنفس المكان) */
let SNAP = null;
import { useCart } from '../../components/StoreLayout.jsx';

const CATS = [['', 'الكل', '✦'], ['gold', 'ذهب', '◯'], ['diamond', 'ألماس مخبري', '💎'], ['pearl', 'لؤلؤ', '⚪'], ['bullion', 'سبائك', '🪙']];
const catBadges = (p) => [p.is_exclusive && 'خاص بك', p.has_diamond && 'ألماس مخبري', p.has_pearl && 'لؤلؤ', p.has_stone && 'أحجار', p.has_bullion && (p.bullion_type === 'coin' ? 'جنيهات' : 'سبائك'), p.is_gold && 'ذهب'].filter(Boolean);

export default function Catalog() {
  // يرجع العميل لنفس المكان (الفلاتر والمنتجات المحمّلة وموضع التمرير) بعد فتح منتج والرجوع منه
  const [f, setF] = useState(() => SNAP?.f || { q: '', type: '', karat: '', cat: '' });
  const { apiBase, approved, seller, loginUrl } = useCart();
  // الصفحة الأولى ثم تحميل المزيد تلقائياً عند الوصول لآخر القائمة
  const { data: first } = useFetch(`${apiBase}/products${qs({ ...f, limit: PAGE })}`, { deps: [apiBase] });
  const [more, setMore] = useState(() => (SNAP?.more ? { ...SNAP.more, loading: false } : { key: '', items: [], hasMore: false, loading: false }));
  const restoreY = useRef(SNAP?.yClick || 0);
  if (SNAP) SNAP.yClick = 0;
  useEffect(() => { SNAP = { ...(SNAP || {}), f, more }; }, [f, more]);

  const key = `${apiBase}${qs(f)}`;
  const items = first ? [...first.products, ...(more.key === key ? more.items : [])] : [];
  const hasMore = first ? (more.key === key && more.items.length ? more.hasMore : first.has_more) : false;
  const sentinel = useRef(null);
  const loadMore = async () => {
    if (more.loading || !hasMore) return;
    setMore((m) => ({ ...m, loading: true }));
    try {
      const r = await api.get(`${apiBase}/products${qs({ ...f, limit: PAGE, offset: items.length })}`);
      setMore((m) => ({ key, items: [...(m.key === key ? m.items : []), ...r.products], hasMore: r.has_more, loading: false }));
    } catch { setMore((m) => ({ ...m, loading: false })); }
  };
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !hasMore) return undefined;
    const io = new IntersectionObserver((e) => { if (e[0].isIntersecting) loadMore(); }, { rootMargin: '600px' });
    io.observe(el);
    return () => io.disconnect();
  });
  const data = first;
  // صنف «خاص بك» يظهر فقط لمن لديه منتجات مخصصة له
  const [excl, setExcl] = useState(() => SNAP?.excl || 0);
  useEffect(() => { if (first?.exclusive != null) { setExcl(first.exclusive); SNAP = { ...(SNAP || {}), excl: first.exclusive }; } }, [first]);
  const cats = excl ? [CATS[0], ['exclusive', 'خاص بك', '★'], ...CATS.slice(1)] : CATS;
  useEffect(() => {
    if (!first || !restoreY.current) return;
    const y = restoreY.current; restoreY.current = 0;
    requestAnimationFrame(() => requestAnimationFrame(() => window.scrollTo(0, y)));
  }, [first]);
  return (
    <div className="page">
      <div className="hero mb d-none d-md-flex">
        <div className="hrow gap"><img src="/logo-white.png" alt="AV" style={{ height: 64, width: 'auto' }} /><div><h2>مصنع AV للمجوهرات — الجملة من المصنع مباشرة</h2><p>أجور تصنيع واضحة لكل جرام أو قطعة — قيمة الذهب خارج الفاتورة.</p></div></div>
        <LinkBtn to="/store/custom" kind="primary" size="lg">اطلب تصميمك الخاص</LinkBtn>
      </div>
      {/* التصنيف حسب الخامة: الذهب يشمل القطع التي فيها زركون */}
      <div className="cat-tabs mb" role="tablist" aria-label="التصنيف">
        {cats.map(([k, label, icon]) => (
          <button key={k} type="button" role="tab" aria-selected={f.cat === k} className={`cat-tab${f.cat === k ? ' on' : ''}${k === 'exclusive' ? ' excl' : ''}`} onClick={() => setF({ ...f, cat: k })}>
            <span aria-hidden="true">{icon}</span>{label}
          </button>
        ))}
      </div>
      <div className="hrow gap wrap mb">
        <Search value={f.q} onChange={(q) => setF({ ...f, q })} placeholder="ابحث باسم المنتج أو رقمه" />
        <div className="chips">
          <button className={`chip ${!f.type ? 'on' : ''}`} onClick={() => setF({ ...f, type: '' })}>الكل</button>
          {(data?.types || []).map((t) => <button key={t} className={`chip ${f.type === t ? 'on' : ''}`} onClick={() => setF({ ...f, type: t })}>{t}</button>)}
        </div>
        <div className="chips">{['', '18', '21', '24'].map((k) => <button key={k} className={`chip ${f.karat === k ? 'on' : ''}`} onClick={() => setF({ ...f, karat: k })}>{k ? `عيار ${k}` : 'كل العيارات'}</button>)}</div>
      </div>
      {data && data.total != null && <div className="small text-body-secondary mb-2">{data.total} منتج</div>}
      {!data ? <Loader /> : !items.length ? <Empty>لا توجد منتجات مطابقة{(f.q || f.type || f.karat || f.cat) && <div className="mt-2"><button type="button" className="btn btn-sm btn-outline-secondary" onClick={() => setF({ q: '', type: '', karat: '', cat: '' })}>عرض كل المنتجات</button></div>}</Empty> : (
        <><div className="products">
          {items.map((p) => (
            <Link key={p.id} to={`/store/products/${p.id}`} className="product" onClick={() => { SNAP = { ...(SNAP || {}), yClick: window.scrollY }; }}>
              <div className="img">{p.media[0]?.kind === 'image' ? <img src={fileUrl(p.media[0].path, 400)} alt={p.name} loading="lazy" decoding="async" /> : '◇'}</div>
              <div className="info">
                <b>{p.name}</b>
                <span className="small muted">{p.sku} · {p.product_type} · عيار {p.karats.join('/')}</span>
                <span className="d-flex flex-wrap gap-1">{catBadges(p).map((c) => <span key={c} className={`badge rounded-pill fw-normal ${c === 'خاص بك' ? 'badge-excl' : 'text-bg-light border'}`}>{c === 'خاص بك' ? '★ ' : ''}{c}</span>)}</span>
                <span className="small">الوزن الإجمالي {fmtW(totalWeight(p))} جم</span>
                {p.labor && <span><span className="small muted">{p.labor.method === 'fixed' ? 'أجرة ثابتة للطلب' : 'أجرة القطعة'}</span> <b style={{ color: 'var(--gold-ink)' }}>{fmtMoney(p.labor.method === 'fixed' ? p.labor.rate : p.labor.estimate)}</b></span>}
                {!approved && !seller && <span className="small muted">أجور التصنيع تظهر بعد تسجيل الدخول</span>}
                <span className="small muted">{p.in_stock || (p.availability === 'available' && p.stock_qty > 0) ? (p.stock_qty ? `متوفر (${p.stock_qty})` : 'متوفر') : 'يصنع حسب الطلب'}</span>
              </div>
            </Link>
          ))}
        </div>
        {hasMore && <div ref={sentinel} className="text-center py-4">{more.loading ? <Loader /> : <button type="button" className="btn btn-outline-secondary" onClick={loadMore}>عرض المزيد</button>}</div>}
        </>
      )}
    </div>
  );
}
