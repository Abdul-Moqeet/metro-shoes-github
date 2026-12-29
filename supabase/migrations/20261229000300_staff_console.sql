create table if not exists public.stock_movements (
  id bigint generated always as identity primary key,
  product_id text not null references public.products(id) on delete cascade,
  change integer not null,
  reason text not null check (reason in ('Supplier','Store sale','Damage','Loss','Correction','Return')),
  note text not null default '',
  changed_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists public.order_contact_log (
  id bigint generated always as identity primary key,
  order_id text not null references public.orders(id) on delete cascade,
  method text not null default 'Phone',
  note text not null default '',
  outcome text not null default 'Contact attempted',
  staff_user_id uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists public.store_settings (
  setting_key text primary key,
  setting_value jsonb not null,
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);

create table if not exists public.promotion_codes (
  code text primary key,
  discount_type text not null check (discount_type in ('percent','fixed')),
  amount numeric(10,2) not null check (amount > 0),
  minimum_spend numeric(10,2) not null default 0 check (minimum_spend >= 0),
  use_limit integer not null default 0 check (use_limit >= 0),
  per_customer_limit integer not null default 1 check (per_customer_limit >= 0),
  starts_at timestamptz,
  ends_at timestamptz,
  active boolean not null default true,
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);

create table if not exists public.staff_activity (
  id bigint generated always as identity primary key,
  staff_user_id uuid references auth.users(id) on delete set null,
  action text not null,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

alter table public.stock_movements enable row level security;
alter table public.order_contact_log enable row level security;
alter table public.store_settings enable row level security;
alter table public.promotion_codes enable row level security;
alter table public.staff_activity enable row level security;

revoke all on public.stock_movements, public.order_contact_log, public.store_settings,
  public.promotion_codes, public.staff_activity from anon, authenticated;
grant all on public.stock_movements, public.order_contact_log, public.store_settings,
  public.promotion_codes, public.staff_activity to service_role;
grant usage, select on all sequences in schema public to service_role;

insert into public.store_settings(setting_key,setting_value) values
  ('tax_rates', '{"PK":0,"UK":0}'::jsonb),
  ('exchange_rate', '{"GBP_PKR":375}'::jsonb)
on conflict (setting_key) do nothing;

create or replace function public.staff_adjust_stock(
  p_product_id text, p_delta integer, p_reason text, p_note text, p_staff_user_id uuid
)
returns public.products
language plpgsql security definer set search_path = public, auth
as $$
declare v_product public.products%rowtype;
begin
  if p_delta = 0 then raise exception 'Enter a stock change.'; end if;
  if p_reason not in ('Supplier','Store sale','Damage','Loss','Correction','Return') then
    raise exception 'Choose a valid stock movement reason.';
  end if;
  select * into v_product from public.products where id = p_product_id for update;
  if not found then raise exception 'Product not found.'; end if;
  if v_product.stock + p_delta < 0 then raise exception 'Stock cannot be less than zero.'; end if;
  update public.products set stock = stock + p_delta, updated_at = now()
    where id = p_product_id returning * into v_product;
  insert into public.stock_movements(product_id,change,reason,note,changed_by)
    values (p_product_id,p_delta,p_reason,coalesce(p_note,''),p_staff_user_id);
  insert into public.staff_activity(staff_user_id,action,details)
    values (p_staff_user_id,'stock_adjusted',jsonb_build_object('product_id',p_product_id,'change',p_delta,'reason',p_reason));
  return v_product;
end;
$$;
revoke all on function public.staff_adjust_stock(text, integer, text, text, uuid) from public, anon, authenticated;
grant execute on function public.staff_adjust_stock(text, integer, text, text, uuid) to service_role;
