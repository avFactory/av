import { createContext, useContext, useEffect, useState } from 'react';
import { NavLink, Outlet, Link, Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../auth.jsx';
import { LinkBtn, ThemeToggle } from '../ui.jsx';
import Bell from './Bell.jsx';

const CartCtx = createContext(null);
export const useCart = () => useContext(CartCtx);

function loadCart() { try { return JSON.parse(localStorage.getItem('cart') || '[]'); } catch { return []; } }

/** المتجر يتطلب تسجيل الدخول. إرسال الطلبات وعرض أجور التصنيع للعملاء المعتمدين فقط. */
export default function StoreLayout() {
  const { me, logout, can } = useAuth();
  const [cart, setCart] = useState(loadCart);
  useEffect(() => { try { localStorage.setItem('cart', JSON.stringify(cart)); } catch { /* ignore */ } }, [cart]);
  const loc = useLocation();
  const [menu, setMenu] = useState(false);
  useEffect(() => setMenu(false), [loc.pathname]);
  const isCustomer = me?.role_code === 'customer';
  const approved = isCustomer && me.customer_status === 'approved';
  // مدير المبيعات: يضيف للسلة ثم يختار العميل عند الإرسال
  const seller = !isCustomer && !!me && can('store.sales');
  const next = encodeURIComponent(loc.pathname + loc.search);
  // مصدر بيانات المنتجات: أسعار العميل الخاصة للمعتمد، والكتالوج العام لغيره
  const apiBase = approved ? '/store' : '/public';
  // المتجر لا يُتصفح بدون تسجيل دخول
  if (me === null) return <Navigate to={`/login?next=${encodeURIComponent(loc.pathname + loc.search)}`} replace />;
  const count = cart.reduce((s, i) => s + Number(i.quantity), 0);
  return (
    <CartCtx.Provider value={{ cart, setCart, approved, seller, apiBase, me, loginUrl: `/login?next=${next}` }}>
      <header className="navbar navbar-expand-lg navbar-dark bg-dark sticky-top store-top no-print" data-bs-theme="dark">
        <div className="container-fluid store-wide">
          <Link to="/store" className="navbar-brand d-flex align-items-center gap-2"><img src="/logo-white.png" alt="AV" className="brand-logo" /><span className="fw-bold">مصنع AV للمجوهرات <small className="fw-normal text-white-50">· متجر الجملة</small></span></Link>
          <button className="navbar-toggler" type="button" aria-label="القائمة" aria-expanded={menu} onClick={() => setMenu(!menu)}><span className="navbar-toggler-icon" /></button>
          <div className={`collapse navbar-collapse ${menu ? 'show' : ''}`}>
            <nav className="navbar-nav mx-lg-auto">
              <NavLink to="/store" end className="nav-link">المنتجات</NavLink>
              <NavLink to="/store/custom" className="nav-link">اطلب تصميمك</NavLink>
              {approved && <NavLink to="/store/orders" className="nav-link">طلباتي</NavLink>}
              {approved && <><NavLink to="/store/invoices" className="nav-link">الفواتير</NavLink><NavLink to="/store/statement" className="nav-link">كشف الحساب</NavLink></>}
              <NavLink to="/store/cart" className="nav-link">السلة <span className="badge rounded-pill text-bg-warning">{count}</span></NavLink>
            </nav>
            <div className="d-flex flex-wrap align-items-center gap-2 py-2 py-lg-0">
              <ThemeToggle light />
              {!me && <>
                <Link to={`/login?next=${next}`} className="btn btn-primary btn-sm">تسجيل الدخول</Link>
                <Link to="/register" className="btn btn-outline-light btn-sm">إنشاء حساب محل</Link>
              </>}
              {isCustomer && <>
                <Bell to="/store/notifications" />
                <NavLink to="/store/account" className="btn btn-outline-light btn-sm">{me.shop_name}{me.branch_name ? ` — ${me.branch_name}` : ''}</NavLink>
                <button className="btn btn-outline-light btn-sm" onClick={logout}>خروج</button>
              </>}
              {seller && <span className="badge text-bg-warning">مدير المبيعات: {me.full_name}</span>}
              {me && !isCustomer && <Link to={seller && me.role_code === 'sales_manager' ? '/orders' : '/'} className="btn btn-outline-light btn-sm">{seller && me.role_code === 'sales_manager' ? 'طلبات العملاء' : 'العودة للنظام'}</Link>}
            </div>
          </div>
        </div>
      </header>
      {seller && (
        <div className="page store-page-w" style={{ paddingBottom: 0 }}>
          <div className="alert alert-info mb-0">🛒 وضع مدير المبيعات: أضف المنتجات التي يريدها العميل إلى السلة، وعند الانتهاء افتح السلة واختر العميل ثم أرسل الطلب باسمه.</div>
        </div>
      )}
      {isCustomer && !approved && (
        <div className="page store-page-w" style={{ paddingBottom: 0 }}>
          <div className="alert alert-warning">حساب محل <b>{me.shop_name}</b> بانتظار موافقة إدارة المصنع. يمكنكم تصفح المنتجات الآن، وإرسال الطلبات بعد الاعتماد. ارفعوا مستندات المنشأة من <Link to="/store/account" className="link">صفحة الحساب</Link>.</div>
        </div>
      )}
      <div className="store-main"><Outlet /></div>
    </CartCtx.Provider>
  );
}

/** بطاقة تظهر لمن لا يستطيع إرسال الطلب: زائر أو حساب غير معتمد */
export function OrderGate({ what = 'إرسال الطلب' }) {
  const { me, loginUrl } = useCart();
  if (me?.role_code === 'customer') return <div className="alert alert-warning">حسابكم بانتظار موافقة إدارة المصنع - يمكنكم {what} بعد الاعتماد.</div>;
  if (me) return <div className="alert alert-info">أنت مسجل بحساب موظف. {what} متاح لحسابات المحلات فقط.{me.perms?.includes('store.sales') ? ' للطلب الخاص لعميل استخدم «طلب تصنيع جديد» من النظام.' : ''}</div>;
  return (
    <div className="card card-body grid" style={{ gap: 10 }}>
      <b>سجّل الدخول ل{what}</b>
      <p className="muted small">المتجر متاح للتصفح للجميع، والطلب لأصحاب محلات الذهب المسجلين. ستبقى سلتك محفوظة.</p>
      <div className="hrow gap wrap"><LinkBtn to={loginUrl} kind="primary">تسجيل الدخول</LinkBtn><LinkBtn to="/register" kind="ghost">إنشاء حساب محل جديد</LinkBtn></div>
    </div>
  );
}
