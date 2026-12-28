-- ============================================================
-- MONITORING FOLDER GLUE — migrasi database yang aman
-- Jalankan SEKALI di Supabase Dashboard > SQL Editor pada project
-- FOLDER GLUE yang sudah punya schema lama, SEBELUM / SAAT deploy
-- versi aplikasi baru. File ini idempoten dan non-destruktif:
-- tidak menghapus tabel, kolom, laporan, foto, akun, atau policy
-- yang sudah ada. Aman dijalankan ulang.
--
-- Yang ditambahkan ke public.reports:
--   material_type, glue_type, glue_temperature,
--   incoming_qty, additional_qty, status, has_next_additional,
--   client_request_id (anti-dobel simpan).
-- Laporan lama diisi nilai aman dari angka yang sudah ada.
-- Aturan lama dipertahankan: hanya akun approved yang bisa akses
-- data, dan hanya admin yang bisa menghapus laporan/foto.
-- ============================================================

create extension if not exists pgcrypto;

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

-- ---------- Trigger laporan ----------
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

-- ---------- Tegaskan ulang aturan hapus hanya admin ----------
-- (Idempoten; policy lain yang sudah ada tidak disentuh.)
drop policy if exists reports_delete_admin on public.reports;
create policy reports_delete_admin on public.reports
  for delete to authenticated
  using (public.is_admin());

drop policy if exists photos_delete_admin on public.report_photos;
create policy photos_delete_admin on public.report_photos
  for delete to authenticated
  using (public.is_admin());

drop policy if exists report_photos_storage_delete_admin on storage.objects;
create policy report_photos_storage_delete_admin on storage.objects
  for delete to authenticated
  using (bucket_id = 'report-photos' and public.is_admin());
