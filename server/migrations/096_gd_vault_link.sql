-- ربط «تسليم واستلام الذهب» بمخزون الذهب: موقع جديد 'gd' = الذهب لدى العمال والمكائن (حسب العيار).
-- يبدأ الربط من الإعداد gd_vault_link (يضبطه deploy/delete-old-gold.sql بعد تصفير المخزون القديم).
alter table gold_ledger drop constraint if exists gold_ledger_from_type_check;
alter table gold_ledger drop constraint if exists gold_ledger_to_type_check;
alter table gold_ledger add constraint gold_ledger_from_type_check check (from_type in
  ('external','vault','order','worker','scrap','loss_normal','loss_suspense','loss_abnormal','delivered','variance','finished','findings','transit','gd'));
alter table gold_ledger add constraint gold_ledger_to_type_check check (to_type in
  ('external','vault','order','worker','scrap','loss_normal','loss_suspense','loss_abnormal','delivered','variance','finished','findings','transit','gd'));
