-- مفاتيح API للقراءة فقط (ربط أدوات خارجية مثل الذكاء الاصطناعي): يُحفظ هاش المفتاح فقط
create table if not exists api_keys (
  id           serial primary key,
  name         text not null,
  prefix       text not null,                 -- أول أحرف المفتاح للتعرف عليه
  key_hash     text not null unique,          -- sha256
  scopes       text[] not null default '{}',  -- gold, orders, stones
  created_by   int references users(id),
  created_at   timestamptz not null default now(),
  last_used_at timestamptz,
  uses         bigint not null default 0,
  revoked_at   timestamptz,
  revoked_by   int references users(id)
);

insert into permissions(code, name, grp) values ('api_keys.manage', 'إدارة مفاتيح API (قراءة فقط للأدوات الخارجية)', 'النظام')
on conflict (code) do nothing;
insert into role_permissions(role_code, perm_code) values ('admin', 'api_keys.manage') on conflict do nothing;
