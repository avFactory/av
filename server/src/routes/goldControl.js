// بوابة لوحة رقابة الذهب (/gold-control/): التطبيق هو البوابة الإدارية للحاوية الداخلية gold-control.
// في كل طلب: جلسة دخول صالحة + صلاحية goldcontrol.view، ثم تُحذف أي ترويسات X-AV-* من المتصفح
// وتُضاف من الخادم فقط: السر المشترك وهوية المدير. قراءة فقط (GET)، ولا يظهر مفتاح API أو السر للمتصفح.
import { Router } from 'express';
import { sessionMiddleware, has } from '../lib/auth.js';

const r = Router();
const UPSTREAM = () => (process.env.GOLD_CONTROL_URL || '').replace(/\/+$/, '');
const PASS = ['content-type', 'cache-control', 'content-security-policy', 'x-content-type-options', 'x-frame-options', 'referrer-policy', 'allow', 'retry-after'];

r.use(sessionMiddleware);
r.use(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store, private');
  if (!req.user) return res.redirect(302, `/login?next=${encodeURIComponent(req.originalUrl)}`);
  if (req.user.must_change_password || !has(req, 'goldcontrol.view')) return res.status(403).type('text/plain; charset=utf-8').send('لوحة رقابة الذهب للإدارة فقط');
  if (req.method !== 'GET' && req.method !== 'HEAD') return res.status(405).set('Allow', 'GET').json({ error: 'READ_ONLY' });
  // /gold-control بدون شرطة: المسارات النسبية في اللوحة تحتاج الشرطة الأخيرة
  if (req.originalUrl.split('?')[0] === '/gold-control') return res.redirect(301, '/gold-control/');
  const secret = process.env.AV_PROXY_SHARED_SECRET || '';
  const base = UPSTREAM();
  if (!base || secret.length < 32) return res.status(503).type('text/plain; charset=utf-8').send('لوحة رقابة الذهب غير مفعّلة على هذا الخادم بعد');
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 30000);
  try {
    // لا تُمرَّر أي ترويسة من المتصفح (ولا الكوكي): فقط ما تحتاجه اللوحة من الخادم
    const up = await fetch(base + req.url, {
      method: 'GET',
      headers: { 'x-av-admin-proxy-secret': secret, 'x-av-admin-id': `${req.user.id}:${req.user.username}`, accept: req.headers.accept || '*/*' },
      redirect: 'manual',
      signal: ctl.signal,
    });
    res.status(up.status);
    for (const h of PASS) { const v = up.headers.get(h); if (v) res.setHeader(h, v); }
    res.send(Buffer.from(await up.arrayBuffer()));
  } catch {
    res.status(502).type('text/plain; charset=utf-8').send('تعذر الوصول إلى لوحة رقابة الذهب');
  } finally { clearTimeout(t); }
});

export default r;
