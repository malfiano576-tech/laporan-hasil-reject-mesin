-- ============================================================
-- MONITORING FOLDER GLUE — skema Supabase yang aman
-- Jalankan seluruh file ini di Supabase Dashboard > SQL Editor.
-- Prinsip keamanan:
--   * Operator DAFTAR SENDIRI memakai email dan kata sandinya sendiri
--     (pendaftaran publik DINYALAKAN, konfirmasi email WAJIB aktif —
--     lihat README). Akun baru berstatus 'pending'.
--   * Akun pending/rejected TIDAK bisa membaca/menulis laporan,
--     penyebab reject, foto, atau storage. Mereka hanya bisa membaca
--     profilnya sendiri (untuk layar "Menunggu persetujuan admin").
--   * Hanya email admin malfiano576@gmail.com yang otomatis menjadi
--     admin + approved lewat trigger di bawah. Alfiano mendaftar
--     pertama memakai email itu. Konfirmasi email wajib aktif supaya
--     orang lain tidak bisa mengklaim email admin tersebut.
--   * Operator approved: lihat semua laporan, tambah laporan atas nama
--     sendiri, ubah laporan sendiri. Tidak bisa hapus laporan/foto,
--     tidak bisa menyetujui diri sendiri atau mengubah role/status.
--   * Admin approved: menyetujui/menolak operator, mengubah
--     status/shift/role operator lain, serta mengubah dan MENGHAPUS
--     semua laporan/foto. Admin tidak bisa menurunkan/menonaktifkan
--     dirinya sendiri lewat aplikasi.
--   * Foto di bucket PRIVAT, dibuka lewat signed URL setelah login
--     sebagai pengguna approved.
-- ============================================================

create extension if not exists pgcrypto;

-- ---------- Tabel profiles ----------
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text,
  nama text not null check (length(trim(nama)) > 0),
  role text not null default 'operator' check (role in ('admin', 'operator', 'teknisi', 'teknisi_fg')),
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'rejected')),
  shift_default text check (shift_default in ('pagi', 'malam')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Migrasi dari skema lama (login username buatan admin): tambah kolom
-- email/status/updated_at bila belum ada, buang kolom username.
alter table public.profiles add column if not exists email text;
alter table public.profiles add column if not exists updated_at timestamptz;

do $$
begin
  -- Kolom status baru: pengguna lama yang sudah terdaftar di skema lama
  -- dianggap sudah disetujui (mereka dulu dibuatkan admin), sedangkan
  -- pendaftar baru sesudah ini mulai sebagai 'pending'.
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'profiles'
      and column_name = 'status'
  ) then
    alter table public.profiles add column status text;
    update public.profiles set status = 'approved' where status is null;
  end if;
end;
$$;

update public.profiles set status = 'pending' where status is null;
alter table public.profiles alter column status set default 'pending';
alter table public.profiles alter column status set not null;
update public.profiles set updated_at = coalesce(updated_at, created_at, now());
alter table public.profiles alter column updated_at set default now();
alter table public.profiles alter column updated_at set not null;

-- Isi email profil lama dari auth.users.
update public.profiles p
set email = lower(u.email)
from auth.users u
where u.id = p.id and (p.email is null or p.email = '');

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'profiles_status_check'
      and conrelid = 'public.profiles'::regclass
  ) then
    alter table public.profiles
      add constraint profiles_status_check
      check (status in ('pending', 'approved', 'rejected'));
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'profiles_role_check'
      and conrelid = 'public.profiles'::regclass
  ) then
    alter table public.profiles
      add constraint profiles_role_check
      check (role in ('admin', 'operator', 'teknisi', 'teknisi_fg'));
  end if;
end;
$$;

create unique index if not exists profiles_email_lower_uidx
  on public.profiles (lower(email))
  where email is not null;

-- Buang sisa login username lama.
drop trigger if exists profiles_normalize_username on public.profiles;
drop function if exists public.normalize_profile_username();
drop index if exists public.profiles_username_lower_uidx;
alter table public.profiles drop column if exists username;

-- ---------- Trigger: profil otomatis saat mendaftar ----------
-- Hanya email admin persis ini yang otomatis admin + approved.
-- Semua pendaftar lain: operator + pending sampai disetujui admin.
create or replace function public.handle_new_user()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  v_email text := lower(trim(coalesce(new.email, '')));
  v_nama text := trim(coalesce(new.raw_user_meta_data ->> 'nama', ''));
  v_shift text := new.raw_user_meta_data ->> 'shift_default';
  v_is_admin boolean := (v_email = 'malfiano576@gmail.com');
begin
  if v_nama = '' then
    v_nama := split_part(v_email, '@', 1);
  end if;
  if v_shift not in ('pagi', 'malam') then
    v_shift := null;
  end if;
  insert into public.profiles (id, email, nama, role, status, shift_default)
  values (
    new.id,
    nullif(v_email, ''),
    v_nama,
    case when v_is_admin then 'admin' else 'operator' end,
    case when v_is_admin then 'approved' else 'pending' end,
    v_shift
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Jaga email profil tetap sama bila email Auth berubah.
create or replace function public.handle_user_email_change()
returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  update public.profiles
  set email = lower(trim(new.email)), updated_at = now()
  where id = new.id;
  return new;
end;
$$;

drop trigger if exists on_auth_user_email_changed on auth.users;
create trigger on_auth_user_email_changed
  after update of email on auth.users
  for each row execute function public.handle_user_email_change();

-- Backfill: pengguna Auth yang sudah terdaftar sebelum skema ini
-- dijalankan juga dibuatkan profilnya dengan aturan yang sama.
insert into public.profiles (id, email, nama, role, status, shift_default)
select
  u.id,
  nullif(lower(trim(coalesce(u.email, ''))), ''),
  coalesce(
    nullif(trim(coalesce(u.raw_user_meta_data ->> 'nama', '')), ''),
    split_part(lower(coalesce(u.email, '')), '@', 1)
  ),
  case when lower(trim(coalesce(u.email, ''))) = 'malfiano576@gmail.com'
    then 'admin' else 'operator' end,
  case when lower(trim(coalesce(u.email, ''))) = 'malfiano576@gmail.com'
    then 'approved' else 'pending' end,
  case when u.raw_user_meta_data ->> 'shift_default' in ('pagi', 'malam')
    then u.raw_user_meta_data ->> 'shift_default' else null end
from auth.users u
on conflict (id) do nothing;

-- ---------- Penjaga perubahan profil ----------
-- Lewat aplikasi (auth.uid() tidak null):
--   * hanya admin approved yang boleh mengubah profil;
--   * tidak ada yang boleh mengubah profilnya sendiri, sehingga admin
--     tidak bisa menurunkan/menonaktifkan dirinya sendiri dan operator
--     tidak bisa menyetujui diri sendiri / menaikkan role sendiri;
--   * id dan email profil tidak boleh diubah.
-- SQL Editor / service role (auth.uid() null) tetap bisa untuk perbaikan
-- manual oleh pemilik project.
create or replace function public.guard_profile_update()
returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  new.updated_at := now();
  if auth.uid() is null then
    return new;
  end if;
  -- Sinkronisasi email dari trigger Auth diizinkan bila hanya email yang
  -- berubah dan email baru sama persis dengan email di auth.users.
  if new.id = old.id
     and new.nama = old.nama and new.role = old.role
     and new.status = old.status
     and new.shift_default is not distinct from old.shift_default
     and exists (
       select 1 from auth.users u
       where u.id = old.id
         and lower(coalesce(u.email, '')) = lower(coalesce(new.email, ''))
     ) then
    return new;
  end if;
  if new.id <> old.id
     or lower(coalesce(new.email, '')) <> lower(coalesce(old.email, '')) then
    raise exception 'ID dan email profil tidak boleh diubah';
  end if;
  if old.id = auth.uid() then
    raise exception 'Anda tidak bisa mengubah role/status akun Anda sendiri';
  end if;
  if not exists (
    select 1 from public.profiles
    where id = auth.uid() and role = 'admin' and status = 'approved'
  ) then
    raise exception 'Hanya admin yang bisa mengubah profil pengguna';
  end if;
  return new;
end;
$$;

drop trigger if exists profiles_guard_update on public.profiles;
create trigger profiles_guard_update
  before update on public.profiles
  for each row execute function public.guard_profile_update();

-- ---------- Tabel laporan ----------
create table if not exists public.reports (
  id uuid primary key default gen_random_uuid(),
  report_date date not null default (timezone('Asia/Jakarta', now()))::date,
  shift text not null check (shift in ('pagi', 'malam')),
  operator_id uuid not null references public.profiles (id),
  operator_name text not null,
  machine text not null check (length(trim(machine)) > 0),
  product text not null check (length(trim(product)) > 0),
  good_qty integer not null default 0 check (good_qty >= 0),
  reject_qty integer not null default 0 check (reject_qty >= 0),
  remaining_qty integer not null default 0 check (remaining_qty >= 0),
  material_type text not null default '',
  glue_type text not null default '',
  glue_temperature numeric(6,2) not null default 0 check (glue_temperature >= 0),
  incoming_qty integer not null default 0 check (incoming_qty >= 0),
  additional_qty integer not null default 0 check (additional_qty >= 0),
  status text not null default 'berjalan' check (status in ('berjalan', 'selesai')),
  has_next_additional boolean not null default false,
  client_request_id uuid,
  notes text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.reject_causes (
  id uuid primary key default gen_random_uuid(),
  report_id uuid not null references public.reports (id) on delete cascade,
  cause text not null check (length(trim(cause)) > 0),
  qty integer not null check (qty > 0),
  created_at timestamptz not null default now()
);
create unique index if not exists reject_causes_report_cause_uidx
  on public.reject_causes (report_id, lower(trim(cause)));
create index if not exists reports_date_idx on public.reports (report_date desc);
create index if not exists reports_product_idx on public.reports (lower(product));
create index if not exists reject_causes_report_idx on public.reject_causes (report_id);

create table if not exists public.report_photos (
  id uuid primary key default gen_random_uuid(),
  report_id uuid not null references public.reports (id) on delete cascade,
  storage_path text not null unique,
  uploaded_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now()
);
create index if not exists report_photos_report_idx on public.report_photos (report_id);

-- Migrasi MONITORING FOLDER GLUE untuk database lama (idempoten).
-- ---------- Kolom baru (default aman untuk laporan lama) ----------
alter table public.reports
  add column if not exists material_type text not null default '';
alter table public.reports
  add column if not exists glue_type text not null default '';
alter table public.reports
  add column if not exists glue_temperature numeric(6,2) not null default 0;
alter table public.reports
  add column if not exists incoming_qty integer not null default 0;
alter table public.reports
  add column if not exists additional_qty integer not null default 0;
alter table public.reports
  add column if not exists status text not null default 'berjalan';
alter table public.reports
  add column if not exists has_next_additional boolean not null default false;
alter table public.reports
  add column if not exists client_request_id uuid;

-- ---------- Backfill laporan lama ----------
-- Laporan lama belum punya barang datang/tambahan: barang datang
-- diturunkan dari hasil + reject + sisa yang sudah tercatat, supaya
-- rumus sisa tetap konsisten. Baris aplikasi baru yang angkanya
-- sudah konsisten tidak diubah.
update public.reports
set incoming_qty = good_qty + reject_qty + remaining_qty
where incoming_qty = 0
  and additional_qty = 0
  and (good_qty + reject_qty) > 0;

update public.reports
set status = case
  when remaining_qty = 0 and not has_next_additional then 'selesai'
  else 'berjalan'
end
where status is null
   or status not in ('berjalan', 'selesai')
   or (remaining_qty = 0 and not has_next_additional and status = 'berjalan'
       and incoming_qty > 0 and client_request_id is null);

-- ---------- Constraint nilai aman ----------
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'reports_status_check'
      and conrelid = 'public.reports'::regclass
  ) then
    alter table public.reports
      add constraint reports_status_check
      check (status in ('berjalan', 'selesai'));
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'reports_glue_temperature_check'
      and conrelid = 'public.reports'::regclass
  ) then
    alter table public.reports
      add constraint reports_glue_temperature_check
      check (glue_temperature >= 0);
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'reports_incoming_qty_check'
      and conrelid = 'public.reports'::regclass
  ) then
    alter table public.reports
      add constraint reports_incoming_qty_check
      check (incoming_qty >= 0);
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'reports_additional_qty_check'
      and conrelid = 'public.reports'::regclass
  ) then
    alter table public.reports
      add constraint reports_additional_qty_check
      check (additional_qty >= 0);
  end if;
end;
$$;

-- Anti-dobel: satu client_request_id hanya boleh jadi satu laporan.
create unique index if not exists reports_client_request_id_uidx
  on public.reports (client_request_id)
  where client_request_id is not null;
create index if not exists reports_status_idx
  on public.reports (status, report_date desc);



-- ---------- Fungsi bantu RLS ----------
-- is_member()/is_approved_member(): hanya pengguna yang SUDAH DISETUJUI
-- admin. Akun pending/rejected mengembalikan false.
create or replace function public.is_fg_teknisi() returns boolean language sql stable security definer set search_path to 'public' as $$ select exists(select 1 from public.profiles where id = auth.uid() and status = 'approved' and role = 'teknisi_fg'); $$; grant execute on function public.is_fg_teknisi() to authenticated; create or replace function public.is_approved_member()
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and status = 'approved'
  );
$$;

create or replace function public.is_member()
returns boolean
language sql stable security definer set search_path = public
as $$
  select public.is_approved_member();
$$;

create or replace function public.is_admin()
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role = 'admin' and status = 'approved'
  );
$$;

create or replace function public.can_edit_report(p_report_id uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select public.is_approved_member() and exists (
    select 1 from public.reports r
    where r.id = p_report_id
      and (r.operator_id = auth.uid() or public.is_admin() or public.is_fg_teknisi())
  );
$$;

revoke all on function public.is_approved_member() from public;
revoke all on function public.is_member() from public;
revoke all on function public.is_admin() from public;
revoke all on function public.can_edit_report(uuid) from public;
grant execute on function public.is_approved_member() to authenticated;
grant execute on function public.is_member() to authenticated;
grant execute on function public.is_admin() to authenticated;
grant execute on function public.can_edit_report(uuid) to authenticated;

-- ---------- Trigger laporan: operator manual + sisa/status konsisten ----------
-- Nama operator manual dari form dipertahankan; nama profil hanya
-- dipakai bila form kosong. Mesin kosong memakai default folder glue
-- agar kolom/fitur lama tetap ada. Barang sisa dan status selalu
-- dihitung konsisten di server:
--   sisa = barang datang + tambahan - hasil produksi - reject
--   sisa 0 + tidak ada tambahan berikutnya = selesai, selain itu berjalan.
create or replace function public.set_operator_name()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  v_nama text;
  v_sisa integer;
begin
  select nama into v_nama from public.profiles where id = new.operator_id;
  if v_nama is null then
    raise exception 'Operator tidak ditemukan di profiles';
  end if;
  if new.operator_name is null or trim(new.operator_name) = '' then
    new.operator_name := v_nama;
  else
    new.operator_name := trim(new.operator_name);
  end if;
  new.machine := coalesce(nullif(trim(coalesce(new.machine, '')), ''), 'Rolam 1100 LC-S');
  new.product := trim(new.product);
  new.material_type := trim(coalesce(new.material_type, ''));
  new.glue_type := trim(coalesce(new.glue_type, ''));
  new.glue_temperature := coalesce(new.glue_temperature, 0);
  new.incoming_qty := coalesce(new.incoming_qty, 0);
  new.additional_qty := coalesce(new.additional_qty, 0);
  new.has_next_additional := coalesce(new.has_next_additional, false);
  v_sisa := new.incoming_qty + new.additional_qty - new.good_qty - new.reject_qty;
  if v_sisa < 0 then
    raise exception 'Barang sisa tidak boleh minus (%): barang datang + tambahan lebih kecil dari hasil + reject', v_sisa;
  end if;
  new.remaining_qty := v_sisa;
  new.status := case
    when v_sisa = 0 and not new.has_next_additional then 'selesai'
    else 'berjalan'
  end;
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists reports_set_operator_name on public.reports;
create trigger reports_set_operator_name
  before insert or update on public.reports
  for each row execute function public.set_operator_name();


-- ---------- Trigger: total rincian penyebab tidak boleh melebihi reject ----------
create or replace function public.check_cause_total()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  v_report_id uuid;
  v_reject integer;
  v_total integer;
begin
  v_report_id := coalesce(new.report_id, old.report_id);
  select reject_qty into v_reject from public.reports where id = v_report_id;
  if v_reject is null then
    return coalesce(new, old);
  end if;
  select coalesce(sum(qty), 0) into v_total
  from public.reject_causes where report_id = v_report_id;
  if v_total > v_reject then
    raise exception 'Total rincian penyebab reject (%) melebihi jumlah reject (%)', v_total, v_reject;
  end if;
  return coalesce(new, old);
end;
$$;

drop trigger if exists reject_causes_check_total on public.reject_causes;
create trigger reject_causes_check_total
  after insert or update on public.reject_causes
  for each row execute function public.check_cause_total();

create or replace function public.check_report_reject_not_below_causes()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare v_total integer;
begin
  select coalesce(sum(qty), 0) into v_total
  from public.reject_causes where report_id = new.id;
  if new.reject_qty < v_total then
    raise exception 'Jumlah reject (%) lebih kecil dari total rincian penyebab (%)', new.reject_qty, v_total;
  end if;
  return new;
end;
$$;

drop trigger if exists reports_check_reject_total on public.reports;
create trigger reports_check_reject_total
  before update of reject_qty on public.reports
  for each row execute function public.check_report_reject_not_below_causes();

-- ---------- Aktifkan RLS ----------
alter table public.profiles enable row level security;
alter table public.reports enable row level security;
alter table public.reject_causes enable row level security;
alter table public.report_photos enable row level security;

-- Cabut akses bawaan, lalu beri hanya yang perlu. RLS tetap menjadi penjaga.
-- Profil hanya dibuat trigger saat mendaftar: tidak ada insert/delete
-- profil lewat aplikasi.
revoke all on public.profiles, public.reports, public.reject_causes, public.report_photos from anon;
revoke all on public.profiles, public.reports, public.reject_causes, public.report_photos from authenticated;
grant select, update on public.profiles to authenticated;
grant select, insert, update, delete on public.reports to authenticated;
grant select, insert, update, delete on public.reject_causes to authenticated;
grant select, insert, update, delete on public.report_photos to authenticated;

-- ---------- Policy profiles ----------
-- Pending/rejected hanya bisa membaca profilnya sendiri. Admin approved
-- bisa membaca semua profil dan mengubah profil operator lain
-- (status/shift/role). Tidak ada policy insert/delete profil.
drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles
  for select to authenticated
  using (id = auth.uid() or public.is_admin());

drop policy if exists profiles_admin_insert on public.profiles;
drop policy if exists profiles_admin_update on public.profiles;
create policy profiles_admin_update on public.profiles
  for update to authenticated
  using (public.is_admin() and id <> auth.uid())
  with check (public.is_admin() and id <> auth.uid());

drop policy if exists profiles_admin_delete on public.profiles;

-- ---------- Policy reports (hanya pengguna approved) ----------
drop policy if exists reports_select_member on public.reports;
create policy reports_select_member on public.reports
  for select to authenticated
  using (public.is_approved_member());

drop policy if exists reports_insert_own on public.reports;
create policy reports_insert_own on public.reports
  for insert to authenticated
  with check (public.is_approved_member() and operator_id = auth.uid());

drop policy if exists reports_update_own on public.reports;
create policy reports_update_own on public.reports
  for update to authenticated
  using (public.is_approved_member() and operator_id = auth.uid())
  with check (public.is_approved_member() and operator_id = auth.uid());

drop policy if exists reports_update_admin on public.reports;
create policy reports_update_admin on public.reports
  for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());

-- Hanya admin approved yang bisa menghapus laporan.
drop policy if exists reports_delete_admin on public.reports;
drop policy if exists reports_update_fg_teknisi on public.reports; create policy reports_update_fg_teknisi on public.reports for update to authenticated using (public.is_fg_teknisi()) with check (public.is_fg_teknisi()); create policy reports_delete_admin on public.reports
  for delete to authenticated
  using (public.is_admin());

-- ---------- Policy reject_causes (hanya pengguna approved) ----------
drop policy if exists causes_select_member on public.reject_causes;
create policy causes_select_member on public.reject_causes
  for select to authenticated
  using (public.is_approved_member());

drop policy if exists causes_insert_editor on public.reject_causes;
create policy causes_insert_editor on public.reject_causes
  for insert to authenticated
  with check (public.can_edit_report(report_id));

drop policy if exists causes_update_editor on public.reject_causes;
create policy causes_update_editor on public.reject_causes
  for update to authenticated
  using (public.can_edit_report(report_id))
  with check (public.can_edit_report(report_id));

drop policy if exists causes_delete_editor on public.reject_causes;
create policy causes_delete_editor on public.reject_causes
  for delete to authenticated
  using (public.can_edit_report(report_id));

-- ---------- Policy report_photos (metadata, hanya approved) ----------
drop policy if exists photos_select_member on public.report_photos;
create policy photos_select_member on public.report_photos
  for select to authenticated
  using (public.is_approved_member());

drop policy if exists photos_insert_editor on public.report_photos;
create policy photos_insert_editor on public.report_photos
  for insert to authenticated
  with check (
    uploaded_by = auth.uid()
    and public.can_edit_report(report_id)
    and split_part(storage_path, '/', 1) = report_id::text
    and split_part(storage_path, '/', 2) = auth.uid()::text
  );

-- Hanya admin approved yang bisa menghapus metadata foto.
drop policy if exists photos_delete_admin on public.report_photos;
create policy photos_delete_admin on public.report_photos
  for delete to authenticated
  using (public.is_admin());

-- ---------- Bucket foto privat + policy storage ----------
insert into storage.buckets (id, name, public)
values ('report-photos', 'report-photos', false)
on conflict (id) do update set public = false;

drop policy if exists report_photos_storage_select on storage.objects;
create policy report_photos_storage_select on storage.objects
  for select to authenticated
  using (bucket_id = 'report-photos' and public.is_approved_member());

drop policy if exists report_photos_storage_insert on storage.objects;
create policy report_photos_storage_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'report-photos'
    and (storage.foldername(name))[2] = auth.uid()::text
    and public.can_edit_report(((storage.foldername(name))[1])::uuid)
  );

-- Hanya admin approved yang bisa menghapus file foto.
drop policy if exists report_photos_storage_delete_admin on storage.objects;
create policy report_photos_storage_delete_admin on storage.objects
  for delete to authenticated
  using (bucket_id = 'report-photos' and public.is_admin());

-- Tidak ada policy update storage: file foto tidak bisa ditimpa/diubah.
