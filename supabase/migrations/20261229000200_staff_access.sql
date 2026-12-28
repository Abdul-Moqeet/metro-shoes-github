create table if not exists public.staff_roles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  role text not null check (role in ('order_handler', 'warehouse_dispatch', 'administrator')),
  created_at timestamptz not null default now()
);

alter table public.staff_roles enable row level security;
revoke all on public.staff_roles from anon, authenticated;

create table if not exists public.order_status_history (
  id bigint generated always as identity primary key,
  order_id text not null references public.orders(id) on delete cascade,
  old_status text,
  new_status text not null,
  changed_by uuid references auth.users(id) on delete set null,
  changed_at timestamptz not null default now()
);

alter table public.order_status_history enable row level security;
revoke all on public.order_status_history from anon, authenticated;

create or replace function public.staff_transition_order(
  p_order_id text,
  p_expected_status text,
  p_new_status text,
  p_changed_by uuid,
  p_restock boolean default false
)
returns public.orders
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_order public.orders%rowtype;
begin
  select * into v_order from public.orders where id = p_order_id for update;
  if not found then raise exception 'Order not found.'; end if;
  if v_order.status <> p_expected_status then raise exception 'Order status changed. Refresh and try again.'; end if;
  if not (
    (p_expected_status = 'Awaiting confirmation' and p_new_status in ('Confirmed', 'Cancelled')) or
    (p_expected_status = 'Confirmed' and p_new_status in ('Picking / packing', 'Cancelled')) or
    (p_expected_status = 'Picking / packing' and p_new_status = 'Dispatched') or
    (p_expected_status = 'Dispatched' and p_new_status = 'Out for delivery') or
    (p_expected_status = 'Out for delivery' and p_new_status = 'Delivered') or
    (p_expected_status = 'Delivered' and p_new_status = 'Return requested') or
    (p_expected_status = 'Return requested' and p_new_status = 'Return received')
  ) then raise exception 'This order cannot move to that status.'; end if;

  if p_new_status = 'Cancelled' and p_expected_status in ('Awaiting confirmation', 'Confirmed') then
    perform public.release_stock(v_order.items);
  elsif p_new_status = 'Return received' and p_restock then
    perform public.release_stock(v_order.items);
  end if;

  update public.orders set status = p_new_status where id = p_order_id returning * into v_order;
  insert into public.order_status_history(order_id, old_status, new_status, changed_by)
    values (p_order_id, p_expected_status, p_new_status, p_changed_by);
  return v_order;
end;
$$;

revoke all on function public.staff_transition_order(text, text, text, uuid, boolean) from public, anon, authenticated;
grant execute on function public.staff_transition_order(text, text, text, uuid, boolean) to service_role;
