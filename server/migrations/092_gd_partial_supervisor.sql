-- الباركود وحدة مستقلة:
--  * استلام جزئي: الجزء المستلم يأخذ باركوداً جديداً (lot) ويُشار للباركود الأصلي بـ src_lot، والباقي يبقى عند العامل
--  * «باركود عام»: يبقى في عهدة المشرف نفسه (جهة من نوع supervisor) حتى يُسلَّم لعامل
--  * كشف عجز العمال بالباركود للإدارة
alter table gd_moves add column if not exists src_lot int;
create index if not exists gd_moves_lot_party on gd_moves(lot, party_id) where lot is not null;
create index if not exists gd_moves_src_lot on gd_moves(src_lot) where src_lot is not null;

alter table gd_parties drop constraint if exists gd_parties_kind_check;
alter table gd_parties add constraint gd_parties_kind_check check (kind in ('worker', 'machine', 'supervisor'));

insert into permissions(code, name, grp) values ('golddesk.loss', 'كشف عجز العمال بالباركود', 'تسليم واستلام الذهب')
on conflict (code) do nothing;
insert into role_permissions(role_code, perm_code) values ('admin', 'golddesk.loss') on conflict do nothing;
