-- مرحلة قطعة الذهب (برقمها): تم التصنيع / تم التشييك / جاهز للاستلام — سجل بمن غيّرها ومتى
create table if not exists gd_lot_stages (
  id         serial primary key,
  lot        int not null,
  stage      text not null check (stage in ('made', 'checked', 'ready')),
  created_by int references users(id),
  created_at timestamptz not null default now()
);
create index if not exists gd_lot_stages_lot on gd_lot_stages(lot, id desc);
