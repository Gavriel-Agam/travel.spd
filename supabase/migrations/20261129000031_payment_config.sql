-- Payment methods people can rename, re-icon, give a currency, delete and
-- reorder (0031), built-ins included.
--
-- trips.payment_config: the trip's methods in order, as
--   [{ "key": "card" }, { "key": "Revolut", "name": "Revolut EUR", "icon": "💶", "currency": "EUR" }, ...]
-- `key` is what expenses store (unchanged by a rename). A deleted method that
-- was renamed stays with "deleted": true so past expenses still show its name.
-- Null: never edited (the built-ins, then payment_methods). Older app versions
-- keep reading payment_methods, which the app still writes.

alter table public.trips add column if not exists payment_config jsonb;

alter table public.trips drop constraint if exists trips_payment_config_check;
alter table public.trips add constraint trips_payment_config_check check (
  payment_config is null
  or (
    jsonb_typeof(payment_config) = 'array'
    and jsonb_array_length(payment_config) <= 40
    and octet_length(payment_config::text) <= 8000
  )
);

grant update (payment_config) on public.trips to authenticated;
