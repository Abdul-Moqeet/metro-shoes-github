alter table public.orders
  add column if not exists address_line1 text not null default '',
  add column if not exists address_line2 text,
  add column if not exists city text not null default '',
  add column if not exists postal_code text not null default '';
