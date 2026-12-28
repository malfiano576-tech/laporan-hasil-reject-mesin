// Isi dua nilai Supabase ini dari Supabase Dashboard > Project Settings > API.
// SUPABASE_ANON_KEY adalah kunci "anon public". Kunci ini aman ditaruh di
// aplikasi web HANYA karena database dilindungi Row Level Security (RLS):
// operator mendaftar sendiri memakai emailnya, tetapi akun yang belum
// disetujui admin tidak bisa membaca data laporan/foto apa pun.
// JANGAN PERNAH mengisi service_role key di file ini.
window.APP_CONFIG = {
  SUPABASE_URL: "https://hmpoahsqbrdnkcjpaijn.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_GiQWhHjjUkAG5Po_2Q3UQQ_Kzwozvlv"
};
