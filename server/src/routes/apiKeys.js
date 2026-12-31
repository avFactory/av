// إدارة مفاتيح API للقراءة فقط: إنشاء (يُعرض المفتاح مرة واحدة)، عرض، إيقاف
import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import { pool, many, one } from '../db.js';
import { requirePerm } from '../lib/auth.js';
import { bad, notFound, int, str } from '../lib/http.js';
import { audit } from '../lib/audit.js';
import { SCOPES, hashKey, catalog } from './apiV1.js';

const r = Router();
r.use(requirePerm('api_keys.manage'));

r.get('/', async (_req, res) => {
  const keys = await many(`select k.id, k.name, k.prefix, k.scopes, k.created_at, k.last_used_at, k.uses::int, k.revoked_at,
      u.full_name as created_by_name, ru.full_name as revoked_by_name
    from api_keys k left join users u on u.id=k.created_by left join users ru on ru.id=k.revoked_by order by k.revoked_at nulls first, k.id desc`);
  res.json({ keys, scopes: Object.entries(SCOPES).map(([code, s]) => ({ code, name: s.name })), endpoints: catalog() });
});

r.post('/', async (req, res) => {
  const name = str(req.body.name, 'اسم المفتاح', { required: true, max: 80 });
  const scopes = [...new Set((Array.isArray(req.body.scopes) ? req.body.scopes : []).map(String))];
  if (!scopes.length) throw bad('اختر نطاقاً واحداً على الأقل');
  if (scopes.some((s) => !SCOPES[s])) throw bad('نطاق غير معروف');
  const key = `avk_${randomBytes(24).toString('base64url')}`;
  const k = await one('insert into api_keys(name, prefix, key_hash, scopes, created_by) values ($1,$2,$3,$4,$5) returning id', [name, key.slice(0, 10), hashKey(key), scopes, req.user.id]);
  await audit(pool, req, 'api_keys.create', 'api_key', k.id, { name, scopes });
  res.json({ id: k.id, key });
});

r.post('/:id/revoke', async (req, res) => {
  const id = int(req.params.id);
  const k = await one('update api_keys set revoked_at=now(), revoked_by=$2 where id=$1 and revoked_at is null returning id, name', [id, req.user.id]);
  if (!k) throw notFound('المفتاح غير موجود أو موقوف مسبقاً');
  await audit(pool, req, 'api_keys.revoke', 'api_key', id, { name: k.name });
  res.json({ ok: true });
});

export default r;
