-- باركود القطعة (لا الحركة): رقم من 000001 يصدر عند التسليم أو الاستلام بدون باركود،
-- ويبقى نفسه مع كل استلام/تسليم/تحويل لاحق بنفس الباركود.
create sequence if not exists gd_lot_no start 1;
alter table gd_moves add column if not exists lot int;
do $$
declare r record;
begin
  for r in select id, ref_id from gd_moves where dir in ('out', 'in') and lot is null order by id loop
    update gd_moves set lot = coalesce((select lot from gd_moves where id = r.ref_id), nextval('gd_lot_no')) where id = r.id;
  end loop;
end $$;
create index if not exists gd_moves_lot on gd_moves(lot);
