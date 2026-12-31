// واجهة API للقراءة فقط للأدوات الخارجية (مثل الذكاء الاصطناعي): /api/v1
// الدخول بمفتاح API (Authorization: Bearer avk_… أو X-API-Key)، وكل مفتاح له نطاقات (gold / orders / stones).
// لا توجد أي عملية كتابة: GET فقط، ومسارات محددة بالاسم تُمرَّر إلى نفس منطق الموقع بصلاحيات قراءة.
import { createHash } from 'node:crypto';
import { Router } from 'express';
import { pool } from '../db.js';
import goldDeskRoutes from './goldDesk.js';
import orderRoutes from './orders.js';
import stoneRoutes from './stones.js';

export const SCOPES = {
  gold: { name: 'تسليم واستلام الذهب', perms: ['golddesk.view', 'golddesk.loss'] },
  orders: { name: 'الطلبات', perms: ['orders.view'] },
  stones: { name: 'مخزون الألماس والأحجار', perms: ['stones.view'] },
};

export const hashKey = (k) => createHash('sha256').update(String(k)).digest('hex');

// المسارات المتاحة: [المسار في v1، النطاق، الراوتر، المسار الداخلي، الوصف، معاملات الاستعلام]
const ROUTES = [
  ['/gold-desk/summary', 'gold', goldDeskRoutes, '/summary', 'ملخص: الذهب عند العمال والمكائن والإجمالي وحركات اليوم', []],
  ['/gold-desk/parties', 'gold', goldDeskRoutes, '/parties', 'العمال والمكائن مع الرصيد (ذهب) والوزن القائم (إجمالي مع الأحجار)', [['all', '1 لإظهار الموقوفين']]],
  ['/gold-desk/parties/:id/statement', 'gold', goldDeskRoutes, '/parties/:id/statement', 'كشف حساب عامل/مكينة بالحركات والرصيد الجاري', [['from', 'YYYY-MM-DD'], ['to', 'YYYY-MM-DD']]],
  ['/gold-desk/moves', 'gold', goldDeskRoutes, '/moves', 'حركات يوم (تسليم/استلام)', [['day', 'YYYY-MM-DD (افتراضي اليوم)']]],
  ['/gold-desk/moves/lookup', 'gold', goldDeskRoutes, '/moves/lookup', 'آخر حركة على باركود قطعة', [['code', 'رقم الباركود مثل 000123 أو GD-000123']]],
  ['/gold-desk/lots', 'gold', goldDeskRoutes, '/lots', 'الباركودات (القطع) وحالتها', [['status', 'open | done | all'], ['q', 'بحث'], ['sort', 'desc | asc | recent']]],
  ['/gold-desk/lots/:lot', 'gold', goldDeskRoutes, '/lots/:lot', 'تتبع قطعة بالكامل (المراحل والحركات ومن عنده الآن)', []],
  ['/gold-desk/loss', 'gold', goldDeskRoutes, '/loss', 'عجز العمال بالباركود (المسلَّم − المستلم، والمسموح والزائد)', [['from', 'YYYY-MM-DD'], ['to', 'YYYY-MM-DD'], ['party', 'رقم العامل']]],
  ['/gold-desk/tasks', 'gold', goldDeskRoutes, '/tasks', 'المهن ونسب العجز الطبيعي', []],
  ['/orders', 'orders', orderRoutes, '/', 'الطلبات وأوامر الإنتاج', [['status', 'الحالة'], ['customer_id', 'رقم العميل']]],
  ['/orders/:id', 'orders', orderRoutes, '/:id', 'تفاصيل طلب', []],
  ['/stones', 'stones', stoneRoutes, '/', 'أصناف الألماس والأحجار مع المخزون وما عند العمال', []],
  ['/stones/:id', 'stones', stoneRoutes, '/:id', 'تفاصيل صنف وحركاته', []],
].map(([path, scope, router, inner, desc, query]) => ({
  path, scope, router, inner, desc, query,
  re: new RegExp(`^${path.replace(/:(\w+)/g, '(?<$1>[^/]+)')}/?$`),
}));

export function catalog() {
  return ROUTES.map(({ path, scope, desc, query }) => ({ method: 'GET', path: `/api/v1${path}`, scope, description: desc, query: Object.fromEntries(query) }));
}

function openapi(base) {
  const paths = {};
  for (const r of ROUTES) {
    const p = r.path.replace(/:(\w+)/g, '{$1}');
    const params = [...r.path.matchAll(/:(\w+)/g)].map((m) => ({ name: m[1], in: 'path', required: true, schema: { type: 'string' } }))
      .concat(r.query.map(([n, d]) => ({ name: n, in: 'query', required: n === 'code', description: d, schema: { type: 'string' } })));
    paths[p] = { get: { summary: r.desc, operationId: `get_${r.path.replace(/[/:-]+/g, '_').replace(/^_|_$/g, '')}`, tags: [r.scope], parameters: params,
      responses: { 200: { description: 'JSON' }, 401: { description: 'مفتاح غير صالح' }, 403: { description: 'المفتاح لا يملك هذا النطاق' } } } };
  }
  return {
    openapi: '3.0.3',
    info: { title: 'AV Factory read-only API', version: '1.0.0', description: 'واجهة قراءة فقط لبيانات المصنع: تسليم واستلام الذهب، الطلبات، مخزون الألماس. الأوزان بالجرام والألماس بالقيراط.' },
    servers: [{ url: `${base}/api/v1` }],
    components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } } },
    security: [{ bearer: [] }],
    paths,
  };
}

const r = Router();

// حد للطلبات لكل مفتاح
const hits = new Map();
setInterval(() => hits.clear(), 60_000).unref();

r.get('/openapi.json', (req, res) => res.json(openapi(`${req.protocol}://${req.get('host')}`)));

r.use(async (req, res, next) => {
  if (req.method !== 'GET') return res.status(405).json({ error: 'هذه الواجهة للقراءة فقط (GET)' });
  const auth = String(req.headers.authorization || '');
  const key = (auth.match(/^Bearer\s+(\S+)$/i)?.[1] || req.headers['x-api-key'] || '').toString().trim();
  if (!key) return res.status(401).json({ error: 'مفتاح API مطلوب: Authorization: Bearer avk_…' });
  const k = (await pool.query('select id, name, scopes from api_keys where key_hash=$1 and revoked_at is null', [hashKey(key)])).rows[0];
  if (!k) return res.status(401).json({ error: 'مفتاح API غير صالح أو موقوف' });
  const n = (hits.get(k.id) || 0) + 1;
  hits.set(k.id, n);
  if (n > 120) { res.setHeader('Retry-After', '60'); return res.status(429).json({ error: 'طلبات كثيرة (120 في الدقيقة لكل مفتاح)' }); }
  pool.query('update api_keys set last_used_at=now(), uses=uses+1 where id=$1', [k.id]).catch(() => {});
  // مستخدم افتراضي بصلاحيات القراءة للنطاقات المسموحة فقط (بدون جلسة الموقع)
  const perms = new Set(k.scopes.flatMap((s) => SCOPES[s]?.perms || []));
  req.user = { id: null, username: `api:${k.name}`, full_name: `API: ${k.name}`, perms, api_key_id: k.id };
  req.apiScopes = k.scopes;
  next();
});

r.get('/', (req, res) => res.json({ name: 'AV Factory read-only API', scopes: req.apiScopes, endpoints: catalog().filter((e) => req.apiScopes.includes(e.scope)), openapi: '/api/v1/openapi.json' }));

r.use((req, res, next) => {
  const path = req.path;
  const route = ROUTES.find((x) => x.re.test(path));
  if (!route) return res.status(404).json({ error: 'المسار غير متاح في واجهة القراءة — راجع GET /api/v1' });
  if (!req.apiScopes.includes(route.scope)) return res.status(403).json({ error: `المفتاح لا يملك نطاق ${route.scope}` });
  const m = path.match(route.re);
  let inner = route.inner;
  for (const [name, v] of Object.entries(m.groups || {})) inner = inner.replace(`:${name}`, encodeURIComponent(decodeURIComponent(v)));
  const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
  req.url = inner + qs;
  return route.router(req, res, next);
});

export default r;
