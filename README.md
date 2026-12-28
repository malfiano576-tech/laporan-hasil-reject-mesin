# MONITORING FOLDER GLUE — PWA

Aplikasi web yang bisa **diinstal di Android dan iPhone** (PWA), untuk operator
shift pagi dan malam mencatat barang, jenis bahan, jenis lem, suhu lem,
barang datang, tambahan bahan, hasil produksi, reject beserta keterangannya,
dan foto reject.
Semua operator memakai database yang sama, jadi data shift pagi dan malam
langsung terkumpul di satu tempat dan bisa dicari lagi (misalnya produk
"hungry" 2 bulan lalu).

Cara masuknya:

1. Operator **download/instal** aplikasi dari link hosting.
2. Operator **daftar sendiri** memakai nama, **emailnya sendiri**, kata sandi,
   dan pilihan shift pagi/malam.
3. Operator mengonfirmasi emailnya lewat tautan yang dikirim Supabase.
4. Akun operator berstatus **menunggu persetujuan**. Selama belum disetujui,
   operator **tidak bisa melihat data laporan atau foto apa pun**.
5. **Alfiano sebagai admin menyetujui** akun operator di Panel admin di dalam
   aplikasi. Setelah disetujui, operator bisa mengisi laporan.

Admin adalah **alfiano** dengan email **malfiano576@gmail.com**. Hanya email
itu yang otomatis menjadi admin dan langsung disetujui. Semua pendaftar lain
menjadi operator yang menunggu persetujuan.

Keamanan: data dijaga Row Level Security (RLS) di Supabase, hanya pengguna
yang sudah disetujui yang bisa mengakses laporan/foto, hanya admin yang bisa
menghapus laporan/foto, dan foto disimpan di bucket privat (hanya bisa dibuka
setelah login sebagai pengguna disetujui, lewat tautan sementara/signed URL).

> Jangan pernah membagikan kata sandi atau `service_role` key ke siapa pun.
> Yang boleh ditaruh di `config.js` hanya `SUPABASE_URL` dan kunci
> `anon public`.

---

## 1. Buat project Supabase (sekali saja)

1. Buka <https://supabase.com> → **Start your project** → login/daftar
   (akun pemilik project adalah alfiano).
2. **New project** → beri nama, misalnya `laporan-hasil-reject`.
3. Buat kata sandi database yang kuat dan simpan di tempat aman
   (kata sandi ini bukan untuk login aplikasi).
4. Pilih region terdekat (misalnya Singapore), lalu **Create new project**.
   Tunggu sampai project selesai dibuat.

## 2. Jalankan skema database

1. Di Supabase, buka menu **SQL Editor** → **New query**.
2. Salin seluruh isi file `schema.sql` dari folder ini, tempel,
   lalu klik **Run**.
3. Skema ini membuat tabel `profiles`, `reports`, `reject_causes`,
   `report_photos`, mengaktifkan RLS, membuat bucket foto privat bernama
   `report-photos`, dan memasang trigger yang membuat profil otomatis setiap
   ada pendaftar baru:
   - email `malfiano576@gmail.com` → **admin + langsung disetujui**;
   - email lain → **operator + menunggu persetujuan (pending)**.

Jalankan skema ini **sebelum** siapa pun mendaftar di aplikasi.

> **Database yang sudah jalan (project FOLDER GLUE):** sebelum/saat deploy
> versi MONITORING FOLDER GLUE, jalankan
> `migration-monitoring-folder-glue.sql` sekali di SQL Editor. Migration itu
> idempoten dan non-destruktif: hanya menambah kolom barang/jenis bahan/
> jenis lem/suhu lem/barang datang/tambahan/status/anti-dobel ke tabel
> `reports`, mengisi nilai aman untuk laporan lama, dan menegaskan ulang
> aturan hapus hanya admin. Data, akun, laporan, dan foto lama tidak dihapus.
> Tanpa migration ini, aplikasi baru tidak bisa menyimpan laporan baru.

## 3. Nyalakan pendaftaran + konfirmasi email (WAJIB)

Karena operator mendaftar sendiri, pendaftaran publik harus **dinyalakan**,
tetapi konfirmasi email juga **wajib dinyalakan** supaya tidak ada orang lain
yang bisa mendaftar memakai email admin alfiano.

1. Menu **Authentication** → **Sign In / Providers** (atau **Settings**).
2. Nyalakan **Allow new users to sign up**.
3. Nyalakan **Confirm email** (pengguna harus mengklik tautan konfirmasi di
   emailnya sebelum bisa masuk).
4. Jangan mematikan konfirmasi email. Tanpa konfirmasi email, orang lain bisa
   mendaftar memakai email `malfiano576@gmail.com` dan mengklaim akun admin.

## 4. Isi alamat hosting di Supabase (Site URL & Redirect URL)

Supaya tautan konfirmasi email dan lupa kata sandi kembali ke aplikasi:

1. Menu **Authentication** → **URL Configuration**.
2. **Site URL**: isi alamat hosting aplikasi, misalnya
   `https://namauser.github.io/nama-repo/` atau
   `https://nama-project.pages.dev`.
3. **Redirect URLs**: tambahkan alamat yang sama.
4. Simpan.

Alamat ini baru diketahui setelah hosting dipasang (langkah 6), jadi langkah
ini bisa dilengkapi setelah hosting aktif, **sebelum** operator mendaftar.

## 5. Isi config.js

1. Di Supabase, buka **Project Settings** → **API**.
2. Salin **Project URL** dan kunci **anon public**.
3. Buka file `config.js` di folder ini, isi:

```js
window.APP_CONFIG = {
  SUPABASE_URL: "https://xxxxxxxx.supabase.co",
  SUPABASE_ANON_KEY: "eyJhbGciOi...",
};
```

Kunci `anon public` memang dirancang untuk aplikasi web dan aman selama RLS
aktif (sudah diatur oleh `schema.sql`). **Jangan** mengisi `service_role`
key di sini — kunci itu melewati semua keamanan.

## 6. Hosting lewat HTTPS (pilih salah satu)

Aplikasi PWA hanya bisa diinstal dan login aman lewat **HTTPS**.
File di folder ini adalah web statis biasa, jadi bisa di-hosting gratis.

### Pilihan A: GitHub Pages

1. Buat repository baru di GitHub (boleh publik; data tetap aman karena
   login + persetujuan admin + RLS, dan yang ada di repo hanya tampilan
   aplikasi + anon key).
2. Unggah **isi folder ini** ke repository tersebut.
3. Repository → **Settings** → **Pages** → Source: **Deploy from a branch**,
   branch `main`, folder `/ (root)` → **Save**.
4. Tunggu beberapa menit. Alamat aplikasi berbentuk
   `https://namauser.github.io/nama-repo/`.

### Pilihan B: Cloudflare Pages

1. Buka <https://pages.cloudflare.com> → **Create a project** →
   **Upload assets**.
2. Beri nama project, lalu unggah **isi folder ini**.
3. Alamat aplikasi berbentuk `https://nama-project.pages.dev`.

Setelah hosting aktif, kembali ke langkah 4 dan isi Site URL / Redirect URL
dengan alamat hosting tersebut.

## 7. Admin mendaftar pertama

1. Buka alamat aplikasi, ketuk tab **Daftar**.
2. Alfiano mendaftar memakai email **malfiano576@gmail.com**, nama, shift
   (boleh salah satu), dan kata sandi pilihannya sendiri.
3. Periksa email, klik tautan konfirmasi, lalu **Masuk**.
4. Akun alfiano otomatis menjadi **Admin** dan langsung bisa mengakses
   aplikasi, termasuk **Panel admin — persetujuan operator**.

Lakukan ini sebelum membagikan link ke operator, supaya tidak ada jeda tanpa
admin yang bisa menyetujui.

## 8. Operator daftar sendiri, admin menyetujui

1. Bagikan link aplikasi ke operator. Operator menginstal aplikasi
   (langkah 9), membuka tab **Daftar**, lalu mengisi nama, **emailnya
   sendiri**, shift pagi/malam, dan kata sandinya sendiri.
2. Operator mengonfirmasi email lewat tautan dari Supabase, lalu masuk.
3. Operator melihat layar **Menunggu persetujuan admin** dan belum bisa
   melihat data apa pun.
4. Alfiano membuka aplikasi sebagai admin → **Panel admin** → daftar
   **Menunggu persetujuan** berisi nama, email, shift, dan tanggal daftar
   operator. Ketuk **Setujui** untuk mengaktifkan, atau **Tolak** untuk
   menolak.
5. Operator mengetuk **Periksa lagi** (atau masuk ulang) dan langsung bisa
   mengisi laporan. Nama operator terisi otomatis dari akunnya.

Di Panel admin, alfiano juga bisa mengubah shift operator, mengubah peran
operator/admin, serta **menonaktifkan** operator yang sudah disetujui dan
**mengaktifkan kembali** bila perlu. Akun admin alfiano sendiri tidak bisa
diturunkan/dinonaktifkan dari panel, supaya tidak terkunci keluar tanpa
sengaja.

Operator yang lupa kata sandi memakai **Lupa kata sandi** di layar Masuk;
tautan atur ulang dikirim ke emailnya sendiri.

## 9. Instal di HP

### Android (Chrome)

1. Buka alamat aplikasi (HTTPS) di Chrome.
2. Ketuk tombol **⬇ Instal aplikasi** di bagian atas aplikasi, atau
3. Menu **⋮** → **Instal aplikasi** / **Tambahkan ke layar utama**.
4. Ikon aplikasi muncul di layar utama seperti aplikasi biasa.

### iPhone (Safari)

1. Buka alamat aplikasi (HTTPS) di **Safari** (bukan Chrome iPhone).
2. Ketuk tombol **Bagikan** (kotak dengan panah ke atas).
3. Pilih **Tambahkan ke Layar Utama** → **Tambah**.
4. Ikon aplikasi muncul di layar utama.

Catatan iPhone: PWA di iPhone tidak punya tombol instal otomatis seperti
Android, harus lewat menu Bagikan di Safari. Kamera dan galeri foto tetap
bisa dipakai. Notifikasi push dan sinkronisasi latar di iPhone lebih
terbatas daripada Android — aplikasi ini tidak membutuhkannya.

## 10. Cara pakai singkat

1. Instal aplikasi, daftar memakai email sendiri, konfirmasi email, masuk,
   dan tunggu disetujui admin. Setelah disetujui, menu langsung tampil;
   data terbaru dimuat di belakang dan refresh latar tidak menghilangkan
   isian yang sedang diketik.
2. Isi berurutan: shift **pagi/malam**, nama **operator** (manual tiap
   shift), **barang** (barang yang pernah tercatat tetap diingat dan
   tinggal diketuk, contohnya `woke`), jenis bahan, jenis lem, suhu lem,
   barang datang, tambahan bahan datang, hasil produksi, reject produksi.
   Angka langsung bertitik saat diketik (1.000, 10.000).
3. Isi **keterangan reject** beserta jumlahnya masing-masing; tambah baris
   bila lebih dari satu macam. Total keterangan tidak boleh melebihi
   reject produksi, dan sisa yang belum dirinci ditampilkan.
4. Tambahkan **foto reject** lewat **Ambil foto** atau **Dari galeri**
   (maksimal 10 per laporan).
5. **Barang sisa** terisi otomatis di paling bawah:
   barang datang + tambahan bahan datang − hasil produksi − reject produksi.
   Pilih ada/tidak ada tambahan barang datang berikutnya, lalu tekan
   **Simpan** satu kali. Simpan dilindungi anti-dobel, jadi satu laporan
   tidak menjadi dua laporan pagi dan malam.
6. Bila barang habis dan tidak ada tambahan berikutnya, status menjadi
   **SELESAI** dan setelah disimpan menu kembali **0** semua; riwayat dan
   pilihan barang tercatat tetap ada. Bila masih sisa, status **BERJALAN**,
   shift berganti, operator dikosongkan untuk diisi manual, dan barang sisa
   menjadi barang datang shift berikutnya.
7. **Riwayat laporan** menampilkan semua isian, keterangan reject, dan foto.
   Operator bisa mengedit laporannya sendiri; admin bisa mengedit semua.
   **Hanya admin yang bisa menghapus laporan/foto** (dengan konfirmasi),
   ditegakkan di RLS Supabase dan policy Storage.
8. **Ringkasan** hari ini / 7 hari / 30 hari dan **Cari data lama**
   (nama barang, rentang tanggal, tombol **2 bulan** / **Semua waktu**)
   tetap tersedia di bawah riwayat.

## 11. Checklist verifikasi keamanan

Lakukan setelah hosting dan sebelum dipakai operator:

- [ ] Buka aplikasi **tanpa login** → hanya layar **Masuk / Daftar**, tidak
      ada data laporan.
- [ ] Di Supabase **Authentication**, **Allow new users to sign up**
      menyala dan **Confirm email** menyala.
- [ ] **Site URL** dan **Redirect URLs** berisi alamat hosting aplikasi.
- [ ] Alfiano daftar memakai `malfiano576@gmail.com`, konfirmasi email,
      masuk → menjadi **Admin**, Panel admin tampil.
- [ ] Daftar akun uji memakai email lain, konfirmasi email, masuk → layar
      **Menunggu persetujuan admin**, tidak ada data laporan/foto, dan
      percobaan membaca laporan/foto/storage lewat API langsung
      menghasilkan 0 baris/ditolak.
- [ ] Akun pending mencoba menyetujui dirinya sendiri atau mengubah
      role/status lewat API langsung → ditolak.
- [ ] Admin menyetujui akun uji di Panel admin → akun uji ketuk
      **Periksa lagi** → bisa masuk, tambah laporan atas nama sendiri,
      perbaiki laporan sendiri, **tidak ada tombol Hapus** laporan/foto,
      tidak bisa mengubah laporan operator lain, dan percobaan menghapus
      laporan/foto milik sendiri lewat API langsung juga gagal (0 baris
      terhapus) karena policy hapus hanya untuk admin.
- [ ] Admin menolak/menonaktifkan akun uji → akun uji kembali tidak bisa
      mengakses data; admin mengaktifkan kembali → bisa lagi.
- [ ] Login sebagai **admin** → bisa perbaiki dan hapus semua laporan/foto,
      dan tidak bisa menurunkan/menonaktifkan akun admin sendiri.
- [ ] Lupa kata sandi → tautan atur ulang sampai ke email dan kata sandi
      baru bisa dipakai masuk.
- [ ] Salin alamat foto (signed URL) lalu buka di browser lain/incognito
      setelah tautannya kedaluwarsa (1 jam) → foto tidak bisa dibuka.
- [ ] Di Supabase **Storage**, bucket `report-photos` berstatus **Private**.
- [ ] `config.js` hanya berisi URL + anon key, **tidak ada** service_role
      key dan tidak ada kata sandi siapa pun.
- [ ] Di HP bersama, biasakan **Keluar** setelah selesai mengisi laporan.

## 12. Catatan keamanan & batasan

- Pendaftaran publik memang dinyalakan supaya operator bisa daftar sendiri,
  tetapi akun baru tidak mendapat akses data apa pun sebelum disetujui
  admin. Orang luar yang mendaftar hanya akan berhenti di layar menunggu
  persetujuan; admin cukup mengetuk **Tolak**.
- Konfirmasi email wajib aktif. Tanpa itu, orang lain bisa mendaftar
  memakai email admin dan mengklaim peran admin.
- Bila operator berhenti bekerja, admin menonaktifkan akunnya di Panel
  admin. Laporan lamanya tetap ada atas namanya.
- Service worker menyimpan tampilan aplikasi (app shell) dengan
  cache-first supaya aplikasi langsung terbuka. Selain itu, profil dan
  riwayat pengguna yang sudah disetujui disimpan di cache lokal per
  pengguna (localStorage) supaya menu dan riwayat langsung tampil, lalu
  data terbaru dimuat di belakang. Cache dibersihkan saat logout atau
  akun tidak lagi disetujui, dan tidak ditampilkan ke akun berbeda.
  Foto tetap privat lewat signed URL; token login dikelola Supabase Auth.
- Mengisi laporan dan mengunggah foto tetap butuh internet.
- Anon key yang terlihat publik itu normal untuk Supabase; yang menjaga
  data adalah login + persetujuan admin + RLS + bucket privat.
- Backup berkala: Supabase **Database → Backups** (sesuai paket), atau
  ekspor tabel lewat **Table Editor → Export**.

## Struktur file

```
index.html              tampilan aplikasi
styles.css              gaya tampilan
app.js                  logika aplikasi
config.js               URL + anon key Supabase
manifest.webmanifest    identitas PWA untuk instal
service-worker.js       cache app shell saja
icon-192.png            ikon 192
icon-512.png            ikon 512
icon-maskable-512.png   ikon maskable 512
apple-touch-icon.png    ikon iPhone
schema.sql              tabel + trigger persetujuan + RLS + bucket foto privat
migration-monitoring-folder-glue.sql  migrasi database lama ke versi ini
README.md               panduan ini
```
