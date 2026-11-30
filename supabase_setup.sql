-- Jalankan SQL ini di Supabase -> SQL Editor -> Run
create table if not exists public.gibran_rooms (
  room_id text primary key,
  pin_hash text not null,
  vault jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

-- Pastikan payload Realtime mengirim seluruh baris terbaru
alter table public.gibran_rooms replica identity full;

-- Aktifkan Realtime pada tabel gibran_rooms
do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'gibran_rooms'
  ) then
    alter publication supabase_realtime add table public.gibran_rooms;
  end if;
end $$;

alter table public.gibran_rooms enable row level security;

drop policy if exists "Allow anon access to gibran_rooms" on public.gibran_rooms;
create policy "Allow anon access to gibran_rooms"
on public.gibran_rooms
for all
using (true)
with check (true);
