-- تسليم واستلام الذهب (نظام مبسط مثل دفتر الإكسل): لكل عامل/مكينة حساب «عليه / له / الرصيد»،
-- مع العجز الطبيعي حسب المهنة، والجرد الدوري، وباركود لكل وزن.
create table if not exists gd_tasks (
  id        serial primary key,
  name      text not null unique,
  loss_pct  numeric(6,3) not null default 0 check (loss_pct >= 0 and loss_pct < 100), -- العجز الطبيعي % من المستلم
  sort      int not null default 0,
  active    boolean not null default true
);
insert into gd_tasks(name, loss_pct, sort) values
  ('تشبيك', 0.15, 1), ('تركيب', 0.5, 2), ('تفنيش', 0.7, 3), ('اسماء', 1.2, 4),
  ('عراوي', 0, 5), ('لولو', 0, 6), ('صيانات', 0, 7), ('تصفية', 0, 8)
on conflict (name) do nothing;

create table if not exists gd_parties (
  id         serial primary key,
  name       text not null,
  kind       text not null default 'worker' check (kind in ('worker','machine')),
  code       text,                                   -- رقم العامل
  task_id    int references gd_tasks(id),            -- المهنة الافتراضية
  loss_pct   numeric(6,3) check (loss_pct is null or (loss_pct >= 0 and loss_pct < 100)), -- نسبة خاصة (للمكائن مثلاً)
  user_id    int references users(id),
  note       text,
  active     boolean not null default true,
  created_at timestamptz not null default now()
);
create unique index if not exists gd_parties_name on gd_parties (lower(name));

create sequence if not exists gd_move_no start 10000;
create table if not exists gd_moves (
  id          serial primary key,
  no          int not null unique default nextval('gd_move_no'),
  party_id    int not null references gd_parties(id),
  dir         text not null check (dir in ('out','in','opening','adjust')), -- out=عليه (تسليم للعامل)، in=له (استلام منه)
  weight      numeric(14,3) not null,
  karat       int check (karat is null or karat in (18, 21, 22, 24)),
  task        text,
  loss_pct    numeric(6,3) not null default 0,       -- نسبة العجز الطبيعي وقت الاستلام
  pieces      int check (pieces is null or pieces >= 0),
  note        text,
  closing_id  int,
  created_by  int references users(id),
  created_at  timestamptz not null default now(),
  voided_at   timestamptz,
  voided_by   int references users(id),
  void_reason text,
  check (dir in ('opening','adjust') or weight > 0)
);
create index if not exists gd_moves_party on gd_moves(party_id, created_at);
create index if not exists gd_moves_day on gd_moves(created_at);

create table if not exists gd_closings (
  id          serial primary key,
  party_id    int not null references gd_parties(id),
  since       timestamptz,
  balance     numeric(14,3) not null,   -- الرصيد في النظام
  counted     numeric(14,3) not null,   -- الموجود فعلياً عند العامل
  shortage    numeric(14,3) not null,   -- الفارق = الرصيد - الموجود
  normal      numeric(14,3) not null,   -- العجز الطبيعي المسموح
  abnormal    numeric(14,3) not null,   -- العجز غير الطبيعي
  price       numeric(12,2),
  amount      numeric(14,2),
  note        text,
  created_by  int references users(id),
  created_at  timestamptz not null default now()
);

insert into permissions(code, name, grp) values
  ('golddesk.use', 'تسليم واستلام الذهب (الدفتر المبسط)', 'تسليم واستلام الذهب'),
  ('golddesk.manage', 'إدارة الدفتر: العمال والمهن، إلغاء الحركات، الجرد، الاستيراد', 'تسليم واستلام الذهب')
on conflict (code) do nothing;
insert into role_permissions(role_code, perm_code)
select distinct rp.role_code, 'golddesk.use' from role_permissions rp where rp.perm_code in ('custody.issue', 'custody.receive')
on conflict do nothing;
insert into role_permissions(role_code, perm_code)
select distinct rp.role_code, 'golddesk.manage' from role_permissions rp where rp.perm_code = 'custody.reverse'
on conflict do nothing;
insert into role_permissions(role_code, perm_code) values ('admin', 'golddesk.use'), ('admin', 'golddesk.manage') on conflict do nothing;

-- قائمة العمال تُبنى من استيراد ملف الإكسل أو بالإضافة اليدوية (أسماء الإكسل قد تختلف عن أسماء حسابات النظام)
