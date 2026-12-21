-- الفواتير المتكررة (إيجار، كهرباء، رواتب، اشتراكات…) واستحقاقاتها مع التنبيه والسداد.
-- سداد الاستحقاق يُسجَّل مصروفاً تلقائياً (فتبقى التقارير المالية صحيحة)، وإلغاء السداد يحذفه.
create table if not exists recurring_bills (
  id            serial primary key,
  name          text not null,
  category      text not null,
  payee         text,
  account_ref   text,                -- رقم العقد / العداد / الحساب لدى الجهة
  amount        numeric(14,2) not null check (amount >= 0),
  vat_amount    numeric(14,2) not null default 0 check (vat_amount >= 0),
  variable      boolean not null default false,   -- المبلغ يتغير كل مرة (كهرباء، ماء…)
  freq_unit     text not null check (freq_unit in ('week','month','year','once')),
  freq_every    int not null default 1 check (freq_every between 1 and 24),
  first_due     date not null,
  end_date      date,
  remind_days   int not null default 3 check (remind_days between 0 and 60),
  method        text,
  notes         text,
  active        boolean not null default true,
  created_by    int references users(id),
  created_at    timestamptz not null default now()
);

create table if not exists bill_occurrences (
  id                  serial primary key,
  bill_id             int not null references recurring_bills(id) on delete cascade,
  due_date            date not null,
  amount              numeric(14,2) not null check (amount >= 0),
  vat_amount          numeric(14,2) not null default 0,
  custom_amount       boolean not null default false,  -- عُدّل مبلغ هذا الاستحقاق يدوياً
  status              text not null default 'pending' check (status in ('pending','paid','skipped')),
  paid_at             date,
  paid_amount         numeric(14,2),
  paid_vat            numeric(14,2),
  method              text,
  reference           text,
  receipt_path        text,
  note                text,
  expense_id          int references expenses(id) on delete set null,
  paid_by             int references users(id),
  skip_reason         text,
  reminded_at         timestamptz,
  overdue_notified_at timestamptz,
  created_at          timestamptz not null default now(),
  unique (bill_id, due_date)
);
create index if not exists bill_occ_status_idx on bill_occurrences (status, due_date);
alter table expenses add column if not exists bill_occurrence_id int;
