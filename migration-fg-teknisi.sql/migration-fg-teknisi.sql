-- ============================================================
-- Migrasi: peran Teknisi khusus Folder Glue (teknisi_fg)
-- Jalankan di Supabase Dashboard > SQL Editor. Idempoten.
--
-- Tabel profiles dipakai bersama aplikasi TJ-1060B. Nilai role
-- 'teknisi' adalah teknisi TJ-1060B (Fiki) dan tidak diubah.
-- Teknisi Folder Glue memakai nilai terpisah 'teknisi_fg'
-- dengan label "Teknisi" di aplikasi Folder Glue, supaya:
--   * Fiki tidak menjadi Teknisi Folder Glue;
--   * Ibnu/Aldi tidak menjadi teknisi TJ-1060B.
-- Teknisi Folder Glue bisa mengisi dan mengedit semua laporan
-- Folder Glue (termasuk laporan operator lain), tetapi tidak
-- bisa menghapus laporan/foto dan tidak melihat Panel admin.
-- Hanya admin yang bisa menghapus; policy delete tidak diubah.
-- ============================================================

alter table public.profiles drop constraint if exists profiles_role_check;
alter table public.profiles add constraint profiles_role_check
  check (role in ('admin', 'operator', 'teknisi', 'teknisi_fg'));

create or replace function public.is_fg_teknisi()
returns boolean
language sql stable security definer set search_path to 'public'
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and status = 'approved' and role = 'teknisi_fg'
  );
$$;
grant execute on function public.is_fg_teknisi() to authenticated;

create or replace function public.can_edit_report(p_report_id uuid)
returns boolean
language sql stable security definer set search_path to 'public'
as $$
  select public.is_approved_member()
    and exists (
      select 1 from public.reports r
      where r.id = p_report_id
        and (r.operator_id = auth.uid() or public.is_admin() or public.is_fg_teknisi())
    );
$$;

drop policy if exists reports_update_fg_teknisi on public.reports;
create policy reports_update_fg_teknisi on public.reports
  for update to authenticated
  using (public.is_fg_teknisi())
  with check (public.is_fg_teknisi());

-- Jadikan Ibnu dan Aldi Teknisi Folder Glue (hanya profil approved).
update public.profiles set role = 'teknisi_fg', updated_at = now()
where status = 'approved'
  and lower(email) in ('ibnufahmi8@gmail.com', 'juandialdi598@gmail.com');
