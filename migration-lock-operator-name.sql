-- Kunci nama operator: satu orang hanya bisa laporan dengan satu nama
-- yang sama, yaitu nama akunnya yang disetujui admin saat mendaftar.
-- Berlaku untuk laporan Folder Glue, laporan TJ-1060B, dan riwayat menu
-- TJ-1060B. Riwayat lama tidak diubah; aturan ini berlaku saat laporan
-- baru disimpan atau laporan diubah.

create or replace function public.lock_operator_name()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  v_nama text;
begin
  select nama into v_nama from public.profiles where id = new.operator_id;
  if v_nama is null or trim(v_nama) = '' then
    raise exception 'Nama operator akun ini belum disetujui admin';
  end if;
  new.operator_name := trim(v_nama);
  return new;
end;
$$;

revoke all on function public.lock_operator_name() from public, anon, authenticated;

drop trigger if exists zzz_lock_operator_name on public.reports;
create trigger zzz_lock_operator_name
  before insert or update on public.reports
  for each row execute function public.lock_operator_name();

drop trigger if exists zzz_lock_operator_name on public.tj_reports;
create trigger zzz_lock_operator_name
  before insert or update on public.tj_reports
  for each row execute function public.lock_operator_name();

drop trigger if exists zzz_lock_operator_name on public.tj_menu_records;
create trigger zzz_lock_operator_name
  before insert or update on public.tj_menu_records
  for each row execute function public.lock_operator_name();

-- Satu nama yang disetujui hanya untuk satu akun.
create unique index if not exists profiles_approved_nama_uidx
  on public.profiles (lower(trim(nama)))
  where status = 'approved';
