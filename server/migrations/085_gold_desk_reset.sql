-- تصفير «تسليم واستلام الذهب» من الواجهة (للمدير)، مع نسخة احتياطية كاملة قبل الحذف
insert into permissions(code, name, grp) values
  ('golddesk.reset', 'تصفير كل العمليات (مع نسخة احتياطية) لإعادة الاستيراد', 'تسليم واستلام الذهب')
on conflict (code) do nothing;
insert into role_permissions(role_code, perm_code) values ('admin', 'golddesk.reset') on conflict do nothing;
create table if not exists gd_resets (
  id serial primary key,
  with_parties boolean not null,
  moves int not null,
  closings int not null,
  parties int not null,
  backup jsonb not null,
  created_by int references users(id),
  created_at timestamptz not null default now()
);
