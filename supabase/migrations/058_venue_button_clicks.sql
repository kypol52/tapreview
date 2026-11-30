begin;

create table if not exists public.venue_button_clicks (
  dedupe_key text primary key,
  business_id bigint not null references public.businesses (id) on delete cascade,
  card_id bigint references public.cards (id) on delete set null,
  destination text not null,
  source text not null check (source in ('nfc', 'qr', 'direct')),
  visitor_hash text not null,
  created_at timestamptz not null default now()
);

create index if not exists venue_button_clicks_business_created_idx
  on public.venue_button_clicks (business_id, created_at desc);
create index if not exists venue_button_clicks_card_idx
  on public.venue_button_clicks (card_id) where card_id is not null;

alter table public.venue_button_clicks enable row level security;
revoke all on public.venue_button_clicks from public, anon, authenticated;
grant select, insert on public.venue_button_clicks to service_role;

create or replace function public.venue_button_stats(
  p_ids bigint[], p_card_id bigint, p_from timestamptz, p_to timestamptz
)
returns jsonb
language sql
stable
set search_path = ''
as $fn$
  select coalesce(jsonb_agg(to_jsonb(button)), '[]'::jsonb)
  from (
    select e.business_id, e.destination, count(*) as events
    from public.venue_button_clicks e
    where e.business_id = any (p_ids)
      and (p_card_id is null or e.card_id = p_card_id)
      and e.created_at >= p_from and e.created_at < p_to
    group by e.business_id, e.destination
  ) button;
$fn$;

revoke all on function public.venue_button_stats(bigint[], bigint, timestamptz, timestamptz)
  from public, anon, authenticated;
grant execute on function public.venue_button_stats(bigint[], bigint, timestamptz, timestamptz)
  to service_role;

notify pgrst, 'reload schema';

commit;
