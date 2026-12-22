-- أجور إضافية للقطعة فوق أجرة الذهب: أجرة الجنيه/السبيكة (للقطعة) وأجرة اللؤلؤ (عدد الحبات × أجرة الحبة)، قبل الضريبة
alter table products add column if not exists bullion_labor numeric(10,2) check (bullion_labor is null or bullion_labor >= 0);
alter table products add column if not exists pearl_count int check (pearl_count is null or pearl_count >= 0);
alter table products add column if not exists pearl_labor numeric(10,2) check (pearl_labor is null or pearl_labor >= 0);
alter table orders add column if not exists bullion_labor numeric(10,2);
alter table orders add column if not exists pearl_count int;
alter table orders add column if not exists pearl_labor numeric(10,2);
