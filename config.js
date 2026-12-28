// Isi dua nilai Supabase ini dari Supabase Dashboard > Project Settings > API.
// SUPABASE_ANON_KEY adalah kunci "anon public". Kunci ini aman ditaruh di
// aplikasi web HANYA karena database dilindungi Row Level Security (RLS):
// operator mendaftar sendiri memakai emailnya, tetapi akun yang belum
// disetujui admin tidak bisa membaca data laporan/foto apa pun.
// JANGAN PERNAH mengisi service_role key di file ini.
window.APP_CONFIG = {
  SUPABASE_URL: "https://hmpoahsqbrdnkcjpaijn.supabase.co",
  SUPABASE_ANON_KEY: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImhtcG9haHNxYnJkbmtjanBhaWpuIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NjkwNDIyMzYsImV4cCI6MjA4NDYxODIzNn0.6B9uIF0zK4fE2mJjV6k5z0h8G7eY2o1kWJcM9s6jvUo",
};
