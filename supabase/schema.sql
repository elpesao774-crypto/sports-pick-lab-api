create extension if not exists pgcrypto;

create table if not exists public.picks (
  id uuid primary key default gen_random_uuid(),
  sport text not null,
  league text,
  game_id text not null,
  game_date timestamptz,
  home_team text,
  away_team text,
  market text not null,
  pick text not null,
  probability numeric,
  american_odds text,
  projection jsonb,
  source text,
  result text not null default 'pending'
    check (result in ('pending', 'won', 'lost', 'push', 'void')),
  created_at timestamptz not null default now(),
  settled_at timestamptz,
  unique (sport, game_id, market)
);

create index if not exists picks_game_date_idx on public.picks (game_date desc);
create index if not exists picks_sport_idx on public.picks (sport);

alter table public.picks enable row level security;
