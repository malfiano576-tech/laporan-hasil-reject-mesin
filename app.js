"use strict";

const $ = (id) => document.getElementById(id);
const PRESET_CAUSES = [
  "Lem tidak menempel",
  "Lipatan miring",
  "Sobek / rusak",
  "Kotor",
  "Ukuran tidak sesuai",
  "Cetak / warna tidak sesuai",
  "Lainnya",
];
const MAX_PHOTOS = 10;

let supabaseClient = null;
let currentUser = null;
let profile = null;
let reports = [];
let causes = [];
let photos = []; // metadata + signedUrl
let selectedShift = "pagi";
let period = "today";
let draftPhotos = []; // {blob, url}
let modalPhotos = [];
let modalIndex = 0;
let allProfiles = [];
let recoveryMode = false;
let hasNextAdditional = false;
let rejectDetails = [{ name: "", qty: 0 }];
let saving = false;
let clientRequestId = newClientRequestId();
let savedLock = false; // anti-spam: tombol simpan dikunci setelah tersimpan
let loadInFlight = null;
let sessionHandling = null;
const DEFAULT_MACHINE = "Rolam 1100 LC-S";
const INITIAL_GOODS = ["woke"];

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
function fmtNum(n) {
  return Number(n || 0).toLocaleString("id-ID");
}
function parseNum(value) {
  return Number(String(value ?? "").replace(/\D/g, "")) || 0;
}
function formatNumberInput(el) {
  const caret = el.selectionStart == null ? el.value.length : el.selectionStart;
  const digitsBefore = el.value.slice(0, caret).replace(/\D/g, "").length;
  const digits = el.value.replace(/\D/g, "").replace(/^0+(?=\d)/, "");
  el.value = digits ? digits.replace(/\B(?=(\d{3})+(?!\d))/g, ".") : "0";
  let pos = 0, seen = 0;
  while (pos < el.value.length && seen < digitsBefore) {
    if (/\d/.test(el.value[pos])) seen++;
    pos++;
  }
  try { el.setSelectionRange(pos, pos); } catch (_) {}
}
function newClientRequestId() {
  return crypto.randomUUID ? crypto.randomUUID() :
    "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
      const r = Math.random() * 16 | 0;
      return (c === "x" ? r : (r & 0x3 | 0x8)).toString(16);
    });
}
function calcSisa(incoming, additional, good, reject) {
  return Number(incoming || 0) + Number(additional || 0) - Number(good || 0) - Number(reject || 0);
}
function reportStatus(sisa, nextAdditional) {
  return sisa === 0 && !nextAdditional ? "selesai" : "berjalan";
}
function fmtPct(good, reject) {
  const total = Number(good || 0) + Number(reject || 0);
  if (!total) return "0,00%";
  return ((Number(reject || 0) / total) * 100).toLocaleString("id-ID", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }) + "%";
}
function jakartaToday() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}
function addDays(dateStr, days) {
  const d = new Date(dateStr + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
function fmtDate(dateStr) {
  if (!dateStr) return "-";
  return new Intl.DateTimeFormat("id-ID", {
    timeZone: "Asia/Jakarta",
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(new Date(dateStr + "T12:00:00+07:00"));
}

// ---------- Jam WIB berjalan ----------
function tickClock() {
  const now = new Date();
  const tanggal = new Intl.DateTimeFormat("id-ID", {
    timeZone: "Asia/Jakarta",
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(now);
  const jam = new Intl.DateTimeFormat("id-ID", {
    timeZone: "Asia/Jakarta",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(now).replaceAll(":", ".");
  $("clock").textContent = `${tanggal} — ${jam} WIB`;
}
setInterval(tickClock, 1000);
tickClock();

// PWA tetap bisa diinstal lewat menu browser (Chrome/Safari);
// manifest + service worker di bawah yang mengurusnya.
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("service-worker.js").catch(() => {});
  });
}

// ---------- Email (operator daftar sendiri) ----------
// Operator mendaftar memakai email dan kata sandinya sendiri. Akun baru
// berstatus pending dan tidak bisa mengakses data apa pun sampai admin
// menyetujuinya di panel admin.
function normalizeEmail(value) {
  return String(value || "").trim().toLowerCase();
}
function emailError(email) {
  if (!email) return "Isi email dulu.";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return "Alamat email belum benar. Contoh: nama@email.com";
  }
  return "";
}
function appRedirectUrl() {
  return window.location.origin + window.location.pathname;
}
function authErrorText(error, fallback) {
  const message = String(error?.message || "").toLowerCase();
  if (message.includes("invalid login credentials")) {
    return "Email atau kata sandi salah. Periksa lagi, atau gunakan Lupa kata sandi.";
  }
  if (message.includes("email not confirmed")) {
    return "Email belum dikonfirmasi. Periksa kotak masuk emailmu, klik tautan konfirmasi, lalu masuk lagi.";
  }
  if (message.includes("already registered") || message.includes("already been registered")) {
    return "Email ini sudah terdaftar. Silakan masuk, atau gunakan Lupa kata sandi.";
  }
  if (message.includes("password")) {
    return "Kata sandi belum memenuhi syarat. Gunakan minimal 8 karakter.";
  }
  if (message.includes("rate limit") || message.includes("too many")) {
    return "Terlalu banyak percobaan. Tunggu sebentar, lalu coba lagi.";
  }
  return fallback;
}

// ---------- Konfigurasi ----------
function configReady() {
  const c = window.APP_CONFIG || {};
  return (
    typeof c.SUPABASE_URL === "string" &&
    c.SUPABASE_URL.startsWith("https://") &&
    !c.SUPABASE_URL.includes("ISI_") &&
    typeof c.SUPABASE_ANON_KEY === "string" &&
    c.SUPABASE_ANON_KEY.length > 20 &&
    !c.SUPABASE_ANON_KEY.includes("ISI_")
  );
}

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("timeout")), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
function showLoginWithError(message) {
  // Form Masuk/Daftar sudah tampil dari HTML; kegagalan init/session
  // tidak boleh membuat halaman kosong.
  showOnly("loginBox");
  if (message) $("loginError").textContent = message;
}

async function init() {
  renderRejectRows();
  renderRememberedGoods();
  setShift("pagi");
  setNextAdditional(false);
  $("fDate").value = jakartaToday();
  updateFormCalc();
  showOnly("loginBox");

  if (!configReady() || !window.supabase) {
    $("setupBox").classList.remove("hidden");
    showLoginWithError(
      "Aplikasi belum tersambung ke database. Periksa koneksi internet, lalu muat ulang halaman ini."
    );
    return;
  }
  try {
    supabaseClient = window.supabase.createClient(
      window.APP_CONFIG.SUPABASE_URL,
      window.APP_CONFIG.SUPABASE_ANON_KEY
    );
  } catch (_) {
    showLoginWithError(
      "Gagal menyambungkan aplikasi ke database. Periksa koneksi internet, lalu muat ulang halaman ini."
    );
    return;
  }

  if (window.location.hash.includes("type=recovery")) recoveryMode = true;
  supabaseClient.auth.onAuthStateChange(async (event, session) => {
    if (event === "PASSWORD_RECOVERY") recoveryMode = true;
    try {
      await withTimeout(handleSession(session), 10000);
    } catch (_) {
      if ($("appBox").classList.contains("hidden") &&
          $("pendingBox").classList.contains("hidden") &&
          $("recoveryBox").classList.contains("hidden")) {
        showLoginWithError(
          "Memeriksa sesi masuk terlalu lama. Periksa koneksi internet, lalu coba masuk lagi."
        );
      }
    }
  });
  try {
    const { data, error } = await withTimeout(
      supabaseClient.auth.getSession(),
      8000
    );
    if (error) throw error;
    await withTimeout(handleSession(data.session), 10000);
  } catch (_) {
    if ($("appBox").classList.contains("hidden") &&
        $("pendingBox").classList.contains("hidden") &&
        $("recoveryBox").classList.contains("hidden")) {
      showLoginWithError(
        "Memeriksa sesi masuk gagal atau terlalu lama. Periksa koneksi internet, lalu coba masuk lagi."
      );
    }
  }
}

function showOnly(boxId) {
  for (const id of ["loginBox", "pendingBox", "recoveryBox", "appBox"]) {
    $(id).classList.toggle("hidden", id !== boxId);
  }
}
function clearReportData() {
  reports = [];
  causes = [];
  photos = [];
  allProfiles = [];
}

// Cache lokal per pengguna agar menu + riwayat langsung tampil saat
// aplikasi dibuka, lalu data terbaru dimuat di belakang. Cache hanya
// dibuat setelah akun terbukti approved, dikunci per user id, dan
// dibersihkan saat logout / akun tidak approved.
function cacheKey(userId) { return `monitoring-folder-glue-v1:${userId}`; }
function readCache(userId) {
  try {
    const raw = localStorage.getItem(cacheKey(userId));
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (!data || data.profile?.id !== userId || data.profile?.status !== "approved") return null;
    return data;
  } catch (_) { return null; }
}
function writeCache() {
  if (!currentUser || profile?.status !== "approved") return;
  try {
    localStorage.setItem(cacheKey(currentUser.id), JSON.stringify({
      profile,
      reports,
      causes,
      photos: photos.map(({ signedUrl, ...rest }) => rest),
      savedAt: Date.now(),
    }));
  } catch (_) {}
}
function clearCache(userId) {
  try {
    if (userId) localStorage.removeItem(cacheKey(userId));
    else Object.keys(localStorage)
      .filter((k) => k.startsWith("monitoring-folder-glue-v1:"))
      .forEach((k) => localStorage.removeItem(k));
  } catch (_) {}
}
function lockOperatorName() {
  const el = $("fOperator");
  if (!el || !profile) return;
  const admin = profile.role === "admin";
  el.readOnly = !admin;
  if (!$("editingId")?.value) el.value = profile.nama || "";
  const hint = $("operatorNameHint");
  if (hint) {
    hint.textContent = admin
      ? "Admin boleh mengganti nama operator di laporan ini. Operator biasa terkunci nama panggilannya sendiri."
      : "Nama panggilan terkunci sesuai akunmu, tidak bisa diganti nama orang lain.";
  }
}
function applyProfileUi() {
  showOnly("appBox");
  const admin = profile.role === "admin";
  $("userName").textContent = admin ? "Admin" : profile.nama;
  $("userRole").textContent = admin ? "" : "Operator";
  $("userRole").classList.toggle("hidden", admin);
  $("userEmail").textContent = "";
  $("userEmail").classList.add("hidden");
  $("adminPanel").classList.toggle("hidden", profile.role !== "admin");
  lockOperatorName();
  if (profile.role === "admin") refreshPushButton();
}
function showPending(title, text, userLine) {
  clearReportData();
  $("pendingTitle").textContent = title;
  $("pendingText").textContent = text;
  $("pendingUser").textContent = userLine || "";
  showOnly("pendingBox");
}

async function handleSession(session) {
  const userId = session?.user?.id || null;
  if (sessionHandling && sessionHandling.userId === userId) return sessionHandling.promise;
  const promise = handleSessionInner(session);
  sessionHandling = { userId, promise };
  try { await promise; } finally {
    if (sessionHandling?.promise === promise) sessionHandling = null;
  }
}

async function handleSessionInner(session) {
  const previousUserId = currentUser?.id || null;
  currentUser = session?.user || null;
  if (!currentUser) {
    if (previousUserId) clearCache(previousUserId);
    profile = null;
    recoveryMode = false;
    clearReportData();
    showOnly("loginBox");
    return;
  }
  if (recoveryMode) {
    showOnly("recoveryBox");
    return;
  }
  // Tampilkan dulu dari cache pengguna ini (bila pernah approved),
  // verifikasi profil + data terbaru berjalan di belakang.
  const cached = readCache(currentUser.id);
  if (cached) {
    profile = cached.profile;
    reports = cached.reports || [];
    causes = cached.causes || [];
    photos = cached.photos || [];
    applyProfileUi();
    renderRememberedGoods();
    renderAll();
  }
  const { data, error } = await supabaseClient
    .from("profiles")
    .select("id,email,nama,role,status,shift_default,created_at")
    .eq("id", currentUser.id)
    .single();
  if (error || !data) {
    profile = null;
    clearCache(currentUser.id);
    showPending(
      "Menunggu persetujuan admin",
      "Akunmu sudah terdaftar, tetapi profilnya belum siap/disujui admin. Kamu belum bisa melihat data laporan atau foto. Hubungi admin, lalu ketuk Periksa lagi.",
      currentUser.email || ""
    );
    return;
  }
  profile = data;
  if (profile.status !== "approved") {
    clearCache(currentUser.id);
    showPending(
      profile.status === "rejected" ? "Akun belum disetujui admin" : "Menunggu persetujuan admin",
      profile.status === "rejected"
        ? "Akunmu belum diaktifkan admin, jadi kamu belum bisa melihat data laporan atau foto. Hubungi admin bila ini keliru."
        : "Akunmu sudah terdaftar, tetapi belum disetujui admin. Kamu belum bisa melihat data laporan atau foto. Hubungi admin untuk meminta persetujuan, lalu ketuk Periksa lagi.",
      profile.nama +
        (profile.shift_default ? ` • Shift ${profile.shift_default}` : "")
    );
    return;
  }
  const firstShow = $("appBox").classList.contains("hidden");
  applyProfileUi();
  if (firstShow && profile.shift_default && !$("editingId").value) {
    setShift(profile.shift_default);
  }
  // Muat data di belakang; form yang sedang diisi tidak disentuh.
  loadData();
  if (profile.role === "admin") loadProfiles();
}

function showAuthPane(register) {
  $("loginPane").classList.toggle("hidden", register);
  $("registerPane").classList.toggle("hidden", !register);
  $("tabLogin").classList.toggle("active", !register);
  $("tabRegister").classList.toggle("active", register);
}
$("tabLogin").addEventListener("click", () => showAuthPane(false));
$("tabRegister").addEventListener("click", () => showAuthPane(true));

$("loginForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("loginError").textContent = "";
  $("loginOk").textContent = "";
  const email = normalizeEmail($("loginEmail").value);
  $("loginEmail").value = email;
  const invalid = emailError(email);
  if (invalid) {
    $("loginError").textContent = invalid;
    $("loginEmail").focus();
    return;
  }
  const { error } = await supabaseClient.auth.signInWithPassword({
    email,
    password: $("loginPassword").value,
  });
  if (error) {
    $("loginError").textContent = authErrorText(
      error,
      "Gagal masuk. Periksa koneksi internet, lalu coba lagi."
    );
  }
});

$("registerForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("registerError").textContent = "";
  $("registerOk").textContent = "";
  const nama = $("registerName").value.trim();
  const email = normalizeEmail($("registerEmail").value);
  $("registerEmail").value = email;
  const shift = $("registerShift").value;
  const password = $("registerPassword").value;
  if (!nama) {
    $("registerError").textContent = "Isi nama panggilan dulu.";
    $("registerName").focus();
    return;
  }
  const invalid = emailError(email);
  if (invalid) {
    $("registerError").textContent = invalid;
    $("registerEmail").focus();
    return;
  }
  if (password.length < 8) {
    $("registerError").textContent = "Kata sandi minimal 8 karakter.";
    return;
  }
  if (password !== $("registerPasswordConfirm").value) {
    $("registerError").textContent = "Kata sandi dan ulangannya tidak sama.";
    return;
  }
  const { data, error } = await supabaseClient.auth.signUp({
    email,
    password,
    options: {
      data: { nama, shift_default: shift },
      emailRedirectTo: appRedirectUrl(),
    },
  });
  if (error) {
    $("registerError").textContent = authErrorText(
      error,
      "Gagal mendaftar. Periksa koneksi internet, lalu coba lagi."
    );
    return;
  }
  $("registerForm").reset();
  if (data.session) {
    // Konfirmasi email mati di Supabase: sesi langsung aktif, tetapi akun
    // tetap pending sampai admin menyetujui (layar menunggu akan tampil).
    return;
  }
  showAuthPane(false);
  $("loginEmail").value = email;
  $("loginOk").textContent =
    "Pendaftaran diterima. Periksa emailmu dan klik tautan konfirmasi, lalu masuk di sini. Setelah itu akunmu menunggu persetujuan admin sebelum bisa mengakses data.";
});

$("forgotForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const msg = $("forgotMsg");
  const email = normalizeEmail($("forgotEmail").value);
  $("forgotEmail").value = email;
  const invalid = emailError(email);
  msg.className = "error";
  if (invalid) {
    msg.textContent = invalid;
    return;
  }
  const { error } = await supabaseClient.auth.resetPasswordForEmail(email, {
    redirectTo: appRedirectUrl(),
  });
  if (error) {
    msg.textContent = authErrorText(
      error,
      "Gagal mengirim tautan. Periksa koneksi internet, lalu coba lagi."
    );
    return;
  }
  msg.className = "ok";
  msg.textContent =
    "Bila email itu terdaftar, tautan atur ulang kata sandi sudah dikirim. Periksa kotak masuk emailmu.";
});

$("pendingRecheckBtn").addEventListener("click", async () => {
  const { data } = await supabaseClient.auth.getSession();
  await handleSession(data.session);
});
$("pendingLogoutBtn").addEventListener("click", async () => {
  clearCache(currentUser?.id);
  await supabaseClient.auth.signOut();
});

$("recoveryForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const msg = $("recoveryMsg");
  const next = $("recoveryPassword").value;
  msg.className = "error";
  if (next.length < 8) {
    msg.textContent = "Kata sandi baru minimal 8 karakter.";
    return;
  }
  if (next !== $("recoveryPasswordConfirm").value) {
    msg.textContent = "Kata sandi baru dan ulangannya tidak sama.";
    return;
  }
  const { error } = await supabaseClient.auth.updateUser({ password: next });
  if (error) {
    msg.textContent = "Gagal menyimpan kata sandi baru. Minta tautan baru lewat Lupa kata sandi.";
    return;
  }
  recoveryMode = false;
  $("recoveryForm").reset();
  await supabaseClient.auth.signOut();
  showAuthPane(false);
  $("loginOk").textContent = "Kata sandi berhasil diganti. Silakan masuk dengan kata sandi baru.";
});

$("logoutBtn").addEventListener("click", async () => {
  clearCache(currentUser?.id);
  await supabaseClient.auth.signOut();
});
$("changePasswordForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const msg = $("changePasswordMsg");
  const next = $("newPassword").value;
  const confirm = $("confirmPassword").value;
  msg.className = "error";
  if (next.length < 8) {
    msg.textContent = "Kata sandi baru minimal 8 karakter.";
    return;
  }
  if (next !== confirm) {
    msg.textContent = "Kata sandi baru dan ulangannya tidak sama.";
    return;
  }
  const { error } = await supabaseClient.auth.updateUser({ password: next });
  if (error) {
    msg.textContent =
      "Gagal mengganti kata sandi. Coba lagi, atau gunakan Lupa kata sandi di layar Masuk.";
    return;
  }
  $("changePasswordForm").reset();
  msg.className = "ok";
  msg.textContent = "Kata sandi berhasil diganti. Gunakan kata sandi baru saat masuk berikutnya.";
});

// ---------- Muat data (di belakang, form tidak disentuh) ----------
function normalizeReport(r) {
  const incoming = Number(r.incoming_qty ?? (Number(r.good_qty || 0) + Number(r.reject_qty || 0) + Number(r.remaining_qty || 0)));
  const additional = Number(r.additional_qty || 0);
  const sisa = r.remaining_qty == null
    ? calcSisa(incoming, additional, r.good_qty, r.reject_qty)
    : Number(r.remaining_qty || 0);
  const nextAdditional = Boolean(r.has_next_additional);
  return {
    ...r,
    material_type: r.material_type || "",
    glue_type: r.glue_type || "",
    glue_temperature: Number(r.glue_temperature || 0),
    speed_smooth: Number(r.speed_smooth || 0),
    work_start: r.work_start || "",
    work_end: r.work_end || "",
    hasil_per_jam: Number(r.hasil_per_jam || 0),
    incoming_qty: incoming,
    additional_qty: additional,
    remaining_qty: sisa,
    has_next_additional: nextAdditional,
    status: r.status || reportStatus(sisa, nextAdditional),
    machine: r.machine || DEFAULT_MACHINE,
    notes: r.notes || "",
  };
}

async function loadData() {
  if (!supabaseClient || profile?.status !== "approved") return;
  if (loadInFlight) return loadInFlight;
  loadInFlight = (async () => {
    const [r, c, p] = await Promise.all([
      supabaseClient.from("reports").select("*").order("report_date", { ascending: false }).order("created_at", { ascending: false }).limit(2000),
      supabaseClient.from("reject_causes").select("*").limit(10000),
      supabaseClient.from("report_photos").select("*").order("created_at").limit(5000),
    ]);
    if (r.error || c.error || p.error) {
      // Data cache yang sudah tampil tidak dikosongkan.
      $("listInfo").textContent = "Gagal memuat data terbaru: " + (r.error || c.error || p.error).message;
      return;
    }
    reports = (r.data || []).map(normalizeReport);
    causes = c.data || [];
    photos = p.data || [];
    if (photos.length) {
      const { data: signed } = await supabaseClient.storage
        .from("report-photos")
        .createSignedUrls(photos.map((x) => x.storage_path), 3600);
      const byPath = new Map((signed || []).map((x) => [x.path, x.signedUrl]));
      photos = photos.map((x) => ({ ...x, signedUrl: byPath.get(x.storage_path) || "" }));
    }
    writeCache();
    renderRememberedGoods();
    renderAll();
  })();
  try { await loadInFlight; } finally { loadInFlight = null; }
}

// Refresh latar berkala + saat aplikasi kembali terlihat / online.
// Hanya riwayat/ringkasan yang diperbarui; isian form tetap utuh.
setInterval(() => {
  if (profile?.status === "approved" && document.visibilityState === "visible" && !saving) loadData();
}, 60000);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && profile?.status === "approved" && !saving) loadData();
});
window.addEventListener("online", () => {
  if (profile?.status === "approved" && !saving) loadData();
});

function rememberedGoods() {
  const seen = new Map();
  for (const name of INITIAL_GOODS) seen.set(name.toLowerCase(), name);
  const fromReports = [...new Set(reports.map((r) => String(r.product || "").trim()).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, "id"));
  for (const name of fromReports) {
    if (!seen.has(name.toLowerCase())) seen.set(name.toLowerCase(), name);
  }
  return [...seen.values()];
}
function renderRememberedGoods() {
  const box = $("rememberedGoods");
  if (!box) return;
  const current = $("fProduct").value.trim().toLowerCase();
  box.innerHTML = rememberedGoods().map((name) =>
    `<button type="button" class="goodsChip ${name.toLowerCase() === current ? "on" : ""}" data-good="${escapeHtml(name)}">${escapeHtml(name)}</button>`
  ).join("");
  box.querySelectorAll("[data-good]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const name = btn.dataset.good;
      $("fProduct").value = name;
      $("fProduct").classList.remove("missing");
      const last = reports.find((r) => r.product.trim().toLowerCase() === name.toLowerCase());
      if (last && !$("editingId").value) {
        if (!$("fMaterial").value.trim()) $("fMaterial").value = last.material_type || "";
        if (!$("fGlue").value.trim()) $("fGlue").value = last.glue_type || "";
        if (!Number($("fGlueTemp").value)) $("fGlueTemp").value = last.glue_temperature || 0;
        if (!Number($("fSpeedSmooth").value)) $("fSpeedSmooth").value = last.speed_smooth || "";
      }
      renderRememberedGoods();
      updateFormCalc();
    })
  );
  const suggestions = [...new Set([...PRESET_CAUSES, ...causes.map((c) => c.cause)])].sort();
  const sug = (values) => [...new Set(values.map((v) => String(v || "").trim()).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, "id"))
    .map((v) => `<option value="${escapeHtml(v)}">`).join("");
  $("sugProduct").innerHTML = sug(reports.map((r) => r.product));
  $("sugMaterial").innerHTML = sug(reports.map((r) => r.material_type));
  $("sugGlue").innerHTML = sug(reports.map((r) => r.glue_type));
  $("causeSuggestions").innerHTML = suggestions
    .map((c) => `<option value="${escapeHtml(c)}">`).join("");
}

function causesFor(reportId) {
  return causes.filter((c) => c.report_id === reportId);
}
function photosFor(reportId) {
  return photos.filter((p) => p.report_id === reportId);
}
function canEdit(report) {
  return profile && (profile.role === "admin" || report.operator_id === currentUser.id);
}
function isAdmin() {
  return profile?.role === "admin" && profile?.status === "approved";
}

// ---------- Notifikasi push langsung ke HP admin ----------
// Tambahan khusus admin: tombolnya hanya ada di Panel admin. Operator
// tidak melihatnya. Setelah laporan tersimpan, aplikasi meminta server
// mengirim notifikasi ke HP admin; kegagalan notifikasi tidak pernah
// menggagalkan penyimpanan laporan.
const PUSH_APP_SOURCE = "folder_glue";
function pushSupported() {
  return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}
function urlBase64ToUint8Array(base64String) {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}
async function refreshPushButton() {
  const btn = $("enablePushBtn");
  const msg = $("pushMsg");
  if (!btn || !isAdmin()) return;
  if (!pushSupported()) {
    btn.disabled = true;
    btn.textContent = "Notifikasi tidak didukung di browser ini";
    if (msg) msg.textContent = "Buka aplikasi dari Chrome Android, atau instal dulu ke layar utama lalu buka dari ikon aplikasi.";
    return;
  }
  btn.disabled = false;
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub && Notification.permission === "granted") {
      btn.textContent = "Notifikasi aktif di HP ini — kirim tes lagi";
      if (msg && !msg.textContent) msg.textContent = "HP ini sudah terdaftar menerima notifikasi update laporan.";
    } else if (Notification.permission === "denied") {
      btn.textContent = "Notifikasi diblokir browser";
      if (msg) msg.textContent = "Izinkan notifikasi untuk aplikasi ini di pengaturan browser/HP, lalu ketuk tombol ini lagi.";
    } else {
      btn.textContent = "Aktifkan notifikasi di HP ini";
    }
  } catch (_) {}
}
async function invokePushFunction(body) {
  const { data, error } = await supabaseClient.functions.invoke("notify-admin-update", { body });
  if (error) {
    let detail = "";
    try { detail = (await error.context?.clone?.().json())?.error || ""; } catch (_) {}
    throw new Error(detail || error.message || "Server notifikasi menolak permintaan.");
  }
  return data;
}
async function enablePushNotifications() {
  const btn = $("enablePushBtn");
  const msg = $("pushMsg");
  if (!isAdmin() || !pushSupported()) return;
  btn.disabled = true;
  const oldLabel = btn.textContent;
  btn.textContent = "Mengaktifkan…";
  try {
    const permission = await Notification.requestPermission();
    if (permission !== "granted") {
      throw new Error("Izin notifikasi belum diberikan. Izinkan notifikasi untuk aplikasi ini, lalu coba lagi.");
    }
    const data = await invokePushFunction({ action: "public_key" });
    if (!data?.publicKey) throw new Error("Kunci notifikasi belum siap di server.");
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(data.publicKey),
      });
    }
    const json = sub.toJSON();
    const { error: saveError } = await supabaseClient
      .from("admin_push_subscriptions")
      .upsert({
        user_id: currentUser.id,
        endpoint: json.endpoint,
        p256dh: json.keys.p256dh,
        auth: json.keys.auth,
        app_source: PUSH_APP_SOURCE,
        user_agent: navigator.userAgent || "",
        updated_at: new Date().toISOString(),
      }, { onConflict: "endpoint" });
    if (saveError) throw saveError;
    const test = await invokePushFunction({ action: "test" });
    if (msg) msg.textContent = test?.sent
      ? "Notifikasi aktif. Tes notifikasi sudah dikirim ke HP ini."
      : "Langganan tersimpan, tetapi tes notifikasi belum terkirim. Coba ketuk tombol ini sekali lagi.";
  } catch (err) {
    if (msg) msg.textContent = "Gagal mengaktifkan notifikasi: " + err.message;
    btn.textContent = oldLabel;
  } finally {
    btn.disabled = false;
    refreshPushButton();
  }
}
async function notifyAdminUpdate(source, recordId, event) {
  if (!recordId || !supabaseClient) return;
  try {
    await Promise.race([
      supabaseClient.functions.invoke("notify-admin-update", {
        body: { action: "notify", source, record_id: recordId, event },
      }),
      new Promise((resolve) => setTimeout(resolve, 5000)),
    ]);
  } catch (_) {
    // Laporan sudah tersimpan; notifikasi gagal tidak mengubah apa pun.
  }
}
$("enablePushBtn")?.addEventListener("click", enablePushNotifications);


// ---------- Panel admin: persetujuan operator ----------
function fmtDateTime(iso) {
  if (!iso) return "-";
  return new Intl.DateTimeFormat("id-ID", {
    timeZone: "Asia/Jakarta",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(iso)).replaceAll(":", ".") + " WIB";
}
function statusBadge(status) {
  if (status === "approved") return '<span class="badge approved">Disetujui</span>';
  if (status === "rejected") return '<span class="badge rejected">Belum aktif</span>';
  return '<span class="badge pending">Menunggu</span>';
}
async function loadProfiles() {
  if (!isAdmin()) return;
  const { data, error } = await supabaseClient
    .from("profiles")
    .select("id,email,nama,role,status,shift_default,created_at")
    .order("created_at", { ascending: true });
  if (error) {
    $("adminMsg").className = "error";
    $("adminMsg").textContent = "Gagal memuat daftar pengguna: " + error.message;
    return;
  }
  allProfiles = data || [];
  renderAdminPanel();
}
function adminUserHtml(p) {
  const isSelf = p.id === currentUser.id;
  const shiftOptions = ["pagi", "malam"]
    .map((sh) => `<option value="${sh}" ${p.shift_default === sh ? "selected" : ""}>Shift ${sh}</option>`)
    .join("");
  const roleOptions = ["operator", "admin"]
    .map((r) => `<option value="${r}" ${p.role === r ? "selected" : ""}>${r === "admin" ? "Admin" : "Operator"}</option>`)
    .join("");
  let buttons = "";
  if (!isSelf && p.status === "pending") {
    buttons = `
      <button type="button" class="btn btn-primary" data-approve="${p.id}">✓ Setujui</button>
      <button type="button" class="btn btn-danger" data-reject="${p.id}">Tolak</button>`;
  } else if (!isSelf && p.status === "approved") {
    buttons = `<button type="button" class="btn btn-danger" data-reject="${p.id}">Nonaktifkan</button>`;
  } else if (!isSelf && p.status === "rejected") {
    buttons = `<button type="button" class="btn btn-primary" data-approve="${p.id}">Aktifkan kembali</button>`;
  }
  return `
  <div class="adminUser">
    <div><strong>${escapeHtml(p.nama)}</strong> ${statusBadge(p.status)}
      <span class="badge">${p.role === "admin" ? "Admin" : "Operator"}</span>
      ${isSelf ? '<span class="badge">Anda</span>' : ""}</div>
    <div class="muted small">${escapeHtml(p.email || "-")} • Shift ${escapeHtml(p.shift_default || "-")} • Daftar ${fmtDateTime(p.created_at)}</div>
    ${isSelf ? '<p class="muted small">Akun admin Anda sendiri tidak bisa diubah dari panel ini.</p>' : `
    <div class="actions">
      <select data-profile-shift="${p.id}" aria-label="Shift ${escapeHtml(p.nama)}">${shiftOptions}</select>
      <select data-profile-role="${p.id}" aria-label="Peran ${escapeHtml(p.nama)}">${roleOptions}</select>
    </div>
    <div class="actions">${buttons}</div>`}
  </div>`;
}
function renderAdminPanel() {
  const pending = allProfiles.filter((p) => p.status === "pending");
  const others = allProfiles.filter((p) => p.status !== "pending");
  $("pendingList").innerHTML = pending.length
    ? pending.map(adminUserHtml).join("")
    : '<p class="muted">Tidak ada operator yang menunggu persetujuan.</p>';
  $("approvedList").innerHTML = others.length
    ? others.map(adminUserHtml).join("")
    : '<p class="muted">Belum ada pengguna lain.</p>';
  document.querySelectorAll("[data-approve]").forEach((btn) =>
    btn.addEventListener("click", () => approveProfileAccount(btn.dataset.approve))
  );
  document.querySelectorAll("[data-reject]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const p = allProfiles.find((x) => x.id === btn.dataset.reject);
      const label = p?.status === "pending" ? "Menolak" : "Menonaktifkan";
      if (!confirm(`${label} akun ${p?.nama || ""} (${p?.email || ""})? Akun itu tidak akan bisa mengakses data.`)) return;
      updateProfile(btn.dataset.reject, { status: "rejected" });
    })
  );
  document.querySelectorAll("[data-profile-shift]").forEach((select) =>
    select.addEventListener("change", () =>
      updateProfile(select.dataset.profileShift, { shift_default: select.value }))
  );
  document.querySelectorAll("[data-profile-role]").forEach((select) =>
    select.addEventListener("change", () => {
      const p = allProfiles.find((x) => x.id === select.dataset.profileRole);
      const label = select.value === "admin"
        ? `Menjadikan ${p?.nama || ""} sebagai ADMIN? Admin bisa menghapus laporan dan foto.`
        : `Mengubah ${p?.nama || ""} menjadi operator biasa?`;
      if (!confirm(label)) {
        renderAdminPanel();
        return;
      }
      updateProfile(select.dataset.profileRole, { role: select.value });
    })
  );
}
function approveProfileAccount(id) {
  const p = allProfiles.find((x) => x.id === id);
  const nama = String(p?.nama || "").trim();
  const duplicate = allProfiles.some((x) =>
    x.id !== id && x.status === "approved" &&
    String(x.nama || "").trim().toLowerCase() === nama.toLowerCase());
  if (duplicate) {
    const msg = $("adminMsg");
    msg.className = "error";
    msg.textContent = `Nama panggilan "${nama}" sudah dipakai akun lain yang disetujui, jadi akun ini tidak bisa disetujui dengan nama panggilan yang sama.`;
    return;
  }
  updateProfile(id, { status: "approved" });
}
async function updateProfile(id, patch) {
  if (!isAdmin() || id === currentUser.id) return;
  const { error } = await supabaseClient.from("profiles").update(patch).eq("id", id);
  const msg = $("adminMsg");
  if (error) {
    msg.className = "error";
    msg.textContent = "Gagal mengubah pengguna: " + error.message;
    await loadProfiles();
    return;
  }
  msg.className = "ok";
  msg.textContent = "✓ Pengguna berhasil diperbarui.";
  await loadProfiles();
}

// ---------- Ringkasan ----------
function summarize(subset) {
  const ids = new Set(subset.map((r) => r.id));
  const good = subset.reduce((s, r) => s + r.good_qty, 0);
  const reject = subset.reduce((s, r) => s + r.reject_qty, 0);
  const byShift = {};
  for (const shift of ["pagi", "malam"]) {
    const rows = subset.filter((r) => r.shift === shift);
    byShift[shift] = {
      good: rows.reduce((s, r) => s + r.good_qty, 0),
      reject: rows.reduce((s, r) => s + r.reject_qty, 0),
      count: rows.length,
    };
  }
  const causeMap = new Map();
  for (const c of causes) {
    if (!ids.has(c.report_id)) continue;
    causeMap.set(c.cause, (causeMap.get(c.cause) || 0) + c.qty);
  }
  const detailed = [...causeMap.values()].reduce((s, n) => s + n, 0);
  const machineMap = new Map();
  const productMap = new Map();
  for (const r of subset) {
    const m = machineMap.get(r.machine) || { good: 0, reject: 0 };
    m.good += r.good_qty; m.reject += r.reject_qty;
    machineMap.set(r.machine, m);
    const pr = productMap.get(r.product) || { good: 0, reject: 0, count: 0 };
    pr.good += r.good_qty; pr.reject += r.reject_qty; pr.count += 1;
    productMap.set(r.product, pr);
  }
  return { good, reject, byShift, causeMap, detailed, machineMap, productMap, count: subset.length };
}

function summaryHtml(subset, emptyText) {
  if (!subset.length) return `<p class="muted">${escapeHtml(emptyText)}</p>`;
  const s = summarize(subset);
  const causeRows = [...s.causeMap.entries()].sort((a, b) => b[1] - a[1])
    .map(([cause, qty]) => `<tr><td>${escapeHtml(cause)}</td><td class="num numReject">${fmtNum(qty)}</td></tr>`).join("");
  const machineRows = [...s.machineMap.entries()].sort((a, b) => b[1].reject - a[1].reject)
    .map(([machine, v]) => `<tr><td>${escapeHtml(machine)}</td><td class="num numGood">${fmtNum(v.good)}</td><td class="num numReject">${fmtNum(v.reject)}</td><td class="num numReject">${fmtPct(v.good, v.reject)}</td></tr>`).join("");
  const productRows = [...s.productMap.entries()].sort((a, b) => b[1].good + b[1].reject - (a[1].good + a[1].reject))
    .map(([product, v]) => `<button type="button" class="btn productBtn" data-product="${escapeHtml(product)}">📦 ${escapeHtml(product)} — hasil ${fmtNum(v.good)}, reject ${fmtNum(v.reject)} (${fmtPct(v.good, v.reject)}), ${v.count} laporan</button>`).join("");
  return `
    <div class="statGrid">
      <div class="stat statGood"><div class="cap">Hasil produksi</div><div class="num">${fmtNum(s.good)}</div></div>
      <div class="stat statReject"><div class="cap">Reject</div><div class="num">${fmtNum(s.reject)}</div></div>
      <div class="stat statReject"><div class="cap">Persen reject</div><div class="num">${fmtPct(s.good, s.reject)}</div></div>
      <div class="stat"><div class="cap">Jumlah laporan</div><div class="num">${fmtNum(s.count)}</div></div>
    </div>
    <table>
      <tr><th>Shift</th><th class="num">Hasil</th><th class="num">Reject</th><th class="num">% Reject</th></tr>
      <tr><td>🌅 Pagi</td><td class="num numGood">${fmtNum(s.byShift.pagi.good)}</td><td class="num numReject">${fmtNum(s.byShift.pagi.reject)}</td><td class="num numReject">${fmtPct(s.byShift.pagi.good, s.byShift.pagi.reject)}</td></tr>
      <tr><td>🌙 Malam</td><td class="num numGood">${fmtNum(s.byShift.malam.good)}</td><td class="num numReject">${fmtNum(s.byShift.malam.reject)}</td><td class="num numReject">${fmtPct(s.byShift.malam.good, s.byShift.malam.reject)}</td></tr>
    </table>
    <h3>Rincian penyebab reject</h3>
    <p class="muted">Sudah dirinci ${fmtNum(s.detailed)} dari ${fmtNum(s.reject)} reject${s.reject > s.detailed ? ` — belum dirinci ${fmtNum(s.reject - s.detailed)}` : ""}.</p>
    ${causeRows ? `<table><tr><th>Penyebab</th><th class="num">Jumlah</th></tr>${causeRows}</table>` : `<p class="muted">Belum ada rincian penyebab.</p>`}
    <h3>Reject per mesin</h3>
    <table><tr><th>Mesin</th><th class="num">Hasil</th><th class="num">Reject</th><th class="num">% Reject</th></tr>${machineRows}</table>
    <h3>Ringkasan per produk (ketuk untuk mencari)</h3>
    ${productRows}`;
}

function periodReports() {
  const today = jakartaToday();
  if (period === "today") return reports.filter((r) => r.report_date === today);
  const days = period === "7" ? 7 : 30;
  const from = addDays(today, -(days - 1));
  return reports.filter((r) => r.report_date >= from && r.report_date <= today);
}

document.querySelectorAll(".periodBtn").forEach((btn) => {
  btn.addEventListener("click", () => {
    period = btn.dataset.period;
    renderAll();
  });
});

// ---------- Cari data lama ----------
function searchActive() {
  return Boolean($("searchProduct").value.trim() || $("searchFrom").value || $("searchTo").value);
}
function searchReports() {
  const q = $("searchProduct").value.trim().toLowerCase();
  const from = $("searchFrom").value;
  const to = $("searchTo").value;
  return reports.filter((r) =>
    (!q || r.product.toLowerCase().includes(q)) &&
    (!from || r.report_date >= from) &&
    (!to || r.report_date <= to)
  );
}
["searchProduct", "searchFrom", "searchTo"].forEach((id) => {
  $(id).addEventListener("input", renderAll);
});
$("search2Months").addEventListener("click", () => {
  const today = jakartaToday();
  $("searchFrom").value = addDays(today, -61);
  $("searchTo").value = today;
  renderAll();
});
$("searchAll").addEventListener("click", () => {
  $("searchFrom").value = "";
  $("searchTo").value = "";
  renderAll();
});
$("searchClear").addEventListener("click", () => {
  $("searchProduct").value = "";
  $("searchFrom").value = "";
  $("searchTo").value = "";
  renderAll();
});
document.addEventListener("click", (event) => {
  const btn = event.target.closest("[data-product]");
  if (!btn) return;
  $("searchProduct").value = btn.dataset.product;
  $("searchFrom").value = "";
  $("searchTo").value = "";
  renderAll();
  $("searchProduct").scrollIntoView({ behavior: "smooth", block: "center" });
});

// ---------- Daftar laporan ----------
function renderAll() {
  document.querySelectorAll(".periodBtn").forEach((btn) =>
    btn.classList.toggle("active", btn.dataset.period === period)
  );
  $("summaryBox").innerHTML = summaryHtml(periodReports(), "Belum ada laporan pada periode ini.");

  const active = searchActive();
  const subset = active ? searchReports() : reports;
  $("searchSummary").innerHTML = active
    ? summaryHtml(subset, "Tidak ada data yang cocok dengan pencarian.")
    : `<p class="muted">Ketik nama produk atau pilih tanggal. Contoh: ketik “hungry”, lalu ketuk 2 bulan atau Semua waktu.</p>`;
  $("listTitle").textContent = active ? "Hasil pencarian" : "Daftar laporan";
  $("listInfo").textContent = subset.length
    ? `${subset.length} laporan ditampilkan.`
    : "Belum ada laporan. Data mulai kosong, silakan isi laporan pertama di atas.";
  $("reportList").innerHTML = subset.map(reportCardHtml).join("");
  bindReportCards();
}

function reportCardHtml(r) {
  const rc = causesFor(r.id);
  const detailed = rc.reduce((sum, c) => sum + c.qty, 0);
  const rp = photosFor(r.id);
  const done = r.status === "selesai";
  const causeTags = rc.length
    ? rc.map((c) => `<span>${escapeHtml(c.cause)}: ${fmtNum(c.qty)}</span>`).join("")
    : `<span>Keterangan reject belum dirinci</span>`;
  const photoHtml = rp.map((photo, i) => `
    <div class="photoThumb">
      <img src="${escapeHtml(photo.signedUrl || "")}" alt="Foto reject ${escapeHtml(r.product)}" data-photo-report="${r.id}" data-photo-index="${i}" loading="lazy">
      <span class="tag">✓ Tersimpan</span>
    </div>`).join("");
  return `
  <article class="reportCard" data-report-card="${r.id}">
    <div class="reportHead">
      <strong>📦 ${escapeHtml(r.product)}</strong>
      <span class="headBadges">
        <span class="orderBadge ${done ? "selesai" : ""}">${done ? "✓ SELESAI" : "● BERJALAN"}</span>
        <span class="shiftBadge ${r.shift === "malam" ? "malam" : ""}">${r.shift === "pagi" ? "🌅 SHIFT PAGI" : "🌙 SHIFT MALAM"}</span>
      </span>
    </div>
    <div class="muted">${fmtDate(r.report_date)} • Operator: ${escapeHtml(r.operator_name)}</div>
    <div class="kv">
      <div>Jenis bahan<b>${escapeHtml(r.material_type || "-")}</b></div>
      <div>Jenis lem<b>${escapeHtml(r.glue_type || "-")}</b></div>
      <div>Suhu lem<b>${fmtNum(r.glue_temperature)} °C</b></div>
      ${r.speed_smooth ? `<div>SPD lancar<b>${fmtNum(r.speed_smooth)}</b></div>` : ""}
      ${r.hasil_per_jam ? `<div>Hasil per jam<b>${fmtNum(r.hasil_per_jam)} / jam</b></div>` : ""}
      <div class="kvCat kvIncoming">Barang datang<b>${fmtNum(r.incoming_qty)}</b></div>
      <div class="kvCat kvAdditional">Tambahan bahan datang<b>${fmtNum(r.additional_qty)}</b></div>
      <div class="kvCat kvGood">Hasil produksi<b>${fmtNum(r.good_qty)}</b></div>
      <div class="kvCat kvReject">Reject produksi<b>${fmtNum(r.reject_qty)}</b></div>
      <div class="kvCat kvReject">% Reject<b>${fmtPct(r.good_qty, r.reject_qty)}</b></div>
      <div class="kvCat kvRemaining">Barang sisa<b>${fmtNum(r.remaining_qty)}</b></div>
      <div>Tambahan berikutnya<b>${r.has_next_additional ? "Ada" : "Tidak ada"}</b></div>
      <div>Status<b>${done ? "Selesai" : "Berjalan"}</b></div>
    </div>
    <div class="rejectCaption"><strong>Keterangan reject</strong> <span class="muted">(dirinci ${fmtNum(detailed)} dari ${fmtNum(r.reject_qty)}${r.reject_qty > detailed ? `, belum dirinci ${fmtNum(r.reject_qty - detailed)}` : ""})</span></div>
    <div class="causeTags">${causeTags}</div>
    ${r.notes ? `<p>📝 ${escapeHtml(r.notes)}</p>` : ""}
    ${photoHtml ? `<div class="photoGrid">${photoHtml}</div>` : ""}
    <div class="actions">
      ${canEdit(r) ? `<button type="button" class="btn" data-edit="${r.id}">✏️ Edit</button>` : ""}
      ${canEdit(r) && rp.length < MAX_PHOTOS ? `<label class="btn photoLabel">＋ Tambah foto<input type="file" accept="image/*" multiple hidden data-add-photo="${r.id}"></label>` : ""}
      ${isAdmin() ? `<button type="button" class="btn btn-danger" data-delete="${r.id}">🗑️ Hapus</button>` : ""}
    </div>
  </article>`;
}

function bindReportCards() {
  document.querySelectorAll("[data-edit]").forEach((btn) =>
    btn.addEventListener("click", () => startEdit(btn.dataset.edit))
  );
  document.querySelectorAll("[data-delete]").forEach((btn) =>
    btn.addEventListener("click", () => deleteReport(btn.dataset.delete))
  );
  document.querySelectorAll("[data-add-photo]").forEach((input) =>
    input.addEventListener("change", async () => {
      const report = reports.find((r) => r.id === input.dataset.addPhoto);
      if (report) await addPhotosToExistingReport(report, [...input.files]);
      input.value = "";
    })
  );
  document.querySelectorAll("[data-photo-report]").forEach((img) =>
    img.addEventListener("click", () => {
      openPhotoModal(photosFor(img.dataset.photoReport), Number(img.dataset.photoIndex));
    })
  );
}

async function deleteReport(id) {
  const report = reports.find((r) => r.id === id);
  if (!report || !isAdmin()) return;
  if (!confirm(`Hapus laporan produk "${report.product}" tanggal ${fmtDate(report.report_date)}? Foto di laporan ini juga ikut terhapus.`)) return;
  const paths = photosFor(id).map((p) => p.storage_path);
  if (paths.length) {
    const { error } = await supabaseClient.storage.from("report-photos").remove(paths);
    if (error) { alert("Gagal menghapus foto: " + error.message); return; }
  }
  const { error } = await supabaseClient.from("reports").delete().eq("id", id);
  if (error) { alert("Gagal menghapus laporan: " + error.message); return; }
  if ($("editingId").value === id) resetForm();
  await loadData();
}

// ---------- Formulir operator ----------
function setShift(shift) {
  selectedShift = shift;
  $("shiftPagi").classList.toggle("active", shift === "pagi");
  $("shiftMalam").classList.toggle("active", shift === "malam");
  updateFormCalc();
}
$("shiftPagi").addEventListener("click", () => setShift("pagi"));
$("shiftMalam").addEventListener("click", () => setShift("malam"));

function setNextAdditional(value) {
  hasNextAdditional = Boolean(value);
  $("nextAddNo").classList.toggle("active", !hasNextAdditional);
  $("nextAddYes").classList.toggle("active", hasNextAdditional);
  updateFormCalc();
}
$("nextAddNo").addEventListener("click", () => setNextAdditional(false));
$("nextAddYes").addEventListener("click", () => setNextAdditional(true));

function formNumbers() {
  return {
    incoming: parseNum($("fIncoming").value),
    additional: parseNum($("fAdditional").value),
    good: parseNum($("fGood").value),
    reject: parseNum($("fReject").value),
  };
}
function cleanRejectDetails() {
  return rejectDetails
    .map((d) => ({ name: String(d.name || "").trim(), qty: Number(d.qty) || 0 }))
    .filter((d) => d.name || d.qty > 0);
}
function rejectDetailTotal() {
  return cleanRejectDetails().reduce((sum, d) => sum + d.qty, 0);
}
function hasilPerJamCalc(good) {
  const a = $("fWorkStart")?.value, b = $("fWorkEnd")?.value;
  if (!a || !b || !good) return 0;
  const [ah, am] = a.split(":").map(Number), [bh, bm] = b.split(":").map(Number);
  let mins = (bh * 60 + bm) - (ah * 60 + am);
  if (mins <= 0) mins += 24 * 60;
  return Math.round((good / (mins / 60)) * 100) / 100;
}
function updateFormCalc() {
  const n = formNumbers();
  const sisa = calcSisa(n.incoming, n.additional, n.good, n.reject);
  const detail = rejectDetailTotal();
  const belum = n.reject - detail;
  $("fRemaining").textContent = fmtNum(sisa);
  $("sisaFormula").textContent =
    `Otomatis terisi: ${fmtNum(n.incoming)} + ${fmtNum(n.additional)} − ${fmtNum(n.good)} − ${fmtNum(n.reject)} = ${fmtNum(sisa)}`;
  $("sisaBox").classList.toggle("negative", sisa < 0);
  const hpj = hasilPerJamCalc(n.good);
  if ($("fHasilPerJam")) $("fHasilPerJam").value = hpj ? fmtNum(hpj) + " / jam" : "";
  const totalBox = $("rejectTotal");
  totalBox.classList.toggle("bad", belum < 0);
  totalBox.innerHTML =
    `Reject produksi: <b>${fmtNum(n.reject)}</b><br>` +
    `Jumlah keterangan reject: <b>${fmtNum(detail)}</b><br>` +
    (belum > 0
      ? `Belum dirinci: <b>${fmtNum(belum)}</b>`
      : belum === 0
        ? "Keterangan reject sudah pas."
        : `Keterangan reject kelebihan <b>${fmtNum(Math.abs(belum))}</b>. Periksa lagi.`);
  const menuNol = n.incoming === 0 && n.additional === 0 && n.good === 0 && n.reject === 0;
  const statusBox = $("statusBox");
  if (menuNol && !$("editingId").value) {
    statusBox.className = "statusBox zero";
    statusBox.innerHTML = "○ MENU 0<small>Menu 0, tetapi barang tercatat dan riwayat tetap ada.</small>";
    if (!saving) $("saveBtn").textContent = "Simpan laporan";
  } else if (reportStatus(sisa, hasNextAdditional) === "selesai") {
    statusBox.className = "statusBox done";
    statusBox.innerHTML = "✓ BARANG HABIS — SELESAI<small>Tekan Simpan satu kali. Setelah laporan tersimpan, menu langsung mulai dari 0.</small>";
    if (!saving && !$("editingId").value) $("saveBtn").textContent = "Simpan sekali & menu mulai 0";
  } else {
    statusBox.className = "statusBox run";
    statusBox.innerHTML = "● BERJALAN<small>" +
      (sisa > 0
        ? `Barang masih sisa ${fmtNum(sisa)}, lanjut shift berikutnya.`
        : sisa === 0
          ? "Barang habis, tetapi masih ada tambahan barang datang berikutnya."
          : "Barang sisa tidak boleh minus. Periksa angkanya.") +
      "</small>";
    if (!saving && !$("editingId").value) $("saveBtn").textContent = "Simpan laporan";
  }
  return { ...n, sisa, detail };
}

document.querySelectorAll(".angka").forEach((el) =>
  el.addEventListener("input", () => { formatNumberInput(el); updateFormCalc(); })
);
$("fProduct").addEventListener("input", () => {
  $("fProduct").classList.remove("missing");
  renderRememberedGoods();
});
$("fOperator").addEventListener("input", () => $("fOperator").classList.remove("missing"));

function renderRejectRows() {
  $("rejectRows").innerHTML = rejectDetails.map((d, i) => `
    <div class="rejectRow">
      <input data-reject-name="${i}" list="causeSuggestions" placeholder="Keterangan reject" value="${escapeHtml(d.name)}" autocomplete="off">
      <input data-reject-qty="${i}" class="angkaReject" type="text" inputmode="numeric" pattern="[0-9.]*" autocomplete="off" placeholder="Jumlah" value="${fmtNum(d.qty)}" aria-label="Jumlah keterangan reject">
      <button type="button" data-remove-reject="${i}" title="Hapus baris ini">×</button>
    </div>`).join("");
  document.querySelectorAll("[data-reject-name]").forEach((input) =>
    input.addEventListener("input", () => {
      rejectDetails[Number(input.dataset.rejectName)].name = input.value;
      updateFormCalc();
    })
  );
  document.querySelectorAll("[data-reject-qty]").forEach((input) =>
    input.addEventListener("input", () => {
      formatNumberInput(input);
      rejectDetails[Number(input.dataset.rejectQty)].qty = parseNum(input.value);
      updateFormCalc();
    })
  );
  document.querySelectorAll("[data-remove-reject]").forEach((btn) =>
    btn.addEventListener("click", () => {
      rejectDetails.splice(Number(btn.dataset.removeReject), 1);
      if (!rejectDetails.length) rejectDetails = [{ name: "", qty: 0 }];
      renderRejectRows();
      updateFormCalc();
    })
  );
}
$("addRejectBtn").addEventListener("click", () => {
  rejectDetails.push({ name: "", qty: 0 });
  renderRejectRows();
  updateFormCalc();
  document.querySelector(`[data-reject-name="${rejectDetails.length - 1}"]`)?.focus();
});

// ---------- Foto ----------
async function compressImage(file) {
  const bitmap = await createImageBitmap(file).catch(() => null);
  let width, height, source;
  if (bitmap) {
    width = bitmap.width; height = bitmap.height; source = bitmap;
  } else {
    const url = URL.createObjectURL(file);
    const img = new Image();
    await new Promise((resolve, reject) => {
      img.onload = resolve; img.onerror = reject; img.src = url;
    });
    width = img.naturalWidth; height = img.naturalHeight; source = img;
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const maxSide = 1600;
  const scale = Math.min(1, maxSide / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  canvas.getContext("2d").drawImage(source, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("Foto gagal diproses"))), "image/jpeg", 0.82)
  );
}

function existingFormPhotos() {
  const id = $("editingId").value;
  return id ? photosFor(id) : [];
}
function renderPhotoPreview() {
  const existing = existingFormPhotos();
  const existingHtml = existing.map((p, i) => `
    <div class="photoThumb">
      <img src="${escapeHtml(p.signedUrl)}" alt="Foto tersimpan" data-form-photo="${i}">
      <span class="tag">✓ Tersimpan</span>
    </div>`).join("");
  const draftHtml = draftPhotos.map((p, i) => `
    <div class="photoThumb">
      <img src="${p.url}" alt="Foto baru">
      <span class="tag draft">Menempel saat disimpan</span>
      <button type="button" class="removeDraft" data-remove-draft="${i}" aria-label="Batalkan foto">✕</button>
    </div>`).join("");
  $("photoPreview").innerHTML = existingHtml + draftHtml;
  document.querySelectorAll("[data-remove-draft]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const [removed] = draftPhotos.splice(Number(btn.dataset.removeDraft), 1);
      if (removed) URL.revokeObjectURL(removed.url);
      renderPhotoPreview();
    })
  );
  document.querySelectorAll("[data-form-photo]").forEach((img) =>
    img.addEventListener("click", () =>
      openPhotoModal(existingFormPhotos(), Number(img.dataset.formPhoto)))
  );
}

async function uploadPhoto(reportId, blob) {
  const path = `${reportId}/${currentUser.id}/${crypto.randomUUID()}.jpg`;
  const { error: upError } = await supabaseClient.storage
    .from("report-photos")
    .upload(path, blob, { contentType: "image/jpeg", upsert: false });
  if (upError) throw upError;
  const { error: metaError } = await supabaseClient.from("report_photos").insert({
    report_id: reportId,
    storage_path: path,
    uploaded_by: currentUser.id,
  });
  if (metaError) throw metaError;
}

async function addPhotosToExistingReport(report, files) {
  if (!files.length) return;
  const current = photosFor(report.id).length;
  if (current + files.length > MAX_PHOTOS) {
    alert(`Maksimal ${MAX_PHOTOS} foto per laporan. Laporan ini sudah punya ${current} foto.`);
    return;
  }
  try {
    for (const file of files) {
      const blob = await compressImage(file);
      await uploadPhoto(report.id, blob);
    }
    await loadData();
    if ($("editingId").value === report.id) renderPhotoPreview();
    $("formOk").textContent = "✓ Foto tersimpan otomatis.";
  } catch (err) {
    alert("Gagal menyimpan foto: " + err.message);
  }
}

async function handleFormPhotoFiles(files) {
  if (!files.length) return;
  const editingId = $("editingId").value;
  if (editingId) {
    const report = reports.find((r) => r.id === editingId);
    if (report) await addPhotosToExistingReport(report, files);
    return;
  }
  if (draftPhotos.length + files.length > MAX_PHOTOS) {
    alert(`Maksimal ${MAX_PHOTOS} foto per laporan.`);
    return;
  }
  try {
    for (const file of files) {
      const blob = await compressImage(file);
      draftPhotos.push({ blob, url: URL.createObjectURL(blob) });
    }
    renderPhotoPreview();
  } catch (err) {
    alert("Foto gagal diproses: " + err.message);
  }
}
$("photoCamera").addEventListener("change", async (e) => {
  await handleFormPhotoFiles([...e.target.files]);
  e.target.value = "";
});
$("photoGallery").addEventListener("change", async (e) => {
  await handleFormPhotoFiles([...e.target.files]);
  e.target.value = "";
});

// ---------- Simpan / edit ----------
function clearDraftPhotos() {
  draftPhotos.forEach((photo) => URL.revokeObjectURL(photo.url));
  draftPhotos = [];
}
function setNumberField(id, value) { $(id).value = fmtNum(value); }


function setSavedLock(lock) {
  savedLock = lock;
  const btn = $("saveBtn");
  if (!btn) return;
  btn.disabled = lock;
  btn.textContent = lock ? "Sudah tersimpan" : "Simpan laporan";
}
$("reportForm").addEventListener("input", () => {
  if (savedLock) setSavedLock(false);
});
$("reportForm").addEventListener("change", () => {
  if (savedLock) setSavedLock(false);
});

function resetForm() {
  savedLock = false;
  $("reportForm").reset();
  $("editingId").value = "";
  $("formTitle").textContent = "Isi laporan";
  $("saveBtn").textContent = "Simpan laporan";
  $("cancelEditBtn").classList.add("hidden");
  $("fDate").value = jakartaToday();
  $("fOperator").value = profile?.nama || "";
  $("fProduct").value = "";
  $("fMaterial").value = "";
  $("fGlue").value = "";
  $("fGlueTemp").value = "0";
  $("fSpeedSmooth").value = "";
  $("fWorkStart").value = "";
  $("fWorkEnd").value = "";
  setNumberField("fIncoming", 0);
  setNumberField("fAdditional", 0);
  setNumberField("fGood", 0);
  setNumberField("fReject", 0);
  $("fNotes").value = "";
  rejectDetails = [{ name: "", qty: 0 }];
  clearDraftPhotos();
  clientRequestId = newClientRequestId();
  setShift(profile?.shift_default || "pagi");
  setNextAdditional(false);
  renderRejectRows();
  renderPhotoPreview();
  renderRememberedGoods();
  $("formError").textContent = "";
  $("causeError").textContent = "";
  updateFormCalc();
}
$("cancelEditBtn").addEventListener("click", () => {
  resetForm();
  $("formOk").textContent = "Edit dibatalkan. Riwayat tidak berubah dan menu kembali 0.";
});

// Setelah simpan berhasil: atur menu untuk shift berikutnya sesuai
// sisa/status, tanpa menyentuh riwayat dan pilihan barang tercatat.
function resetAfterSave(saved) {
  const nextShift = saved.shift === "pagi" ? "malam" : "pagi";
  $("editingId").value = "";
  $("formTitle").textContent = "Isi laporan";
  $("cancelEditBtn").classList.add("hidden");
  $("fDate").value = jakartaToday();
  $("fOperator").value = profile?.nama || ""; // nama terkunci sesuai akun
  $("fNotes").value = "";
  rejectDetails = [{ name: "", qty: 0 }];
  clearDraftPhotos();
  clientRequestId = newClientRequestId();
  setNextAdditional(false);
  // Setelah simpan semua angka kembali 0, kecuali barang sisa yang
  // menjadi barang datang berikutnya; riwayat tetap menyimpan angka asli.
  $("fProduct").value = saved.status === "selesai" ? "" : saved.product;
  $("fMaterial").value = saved.status === "selesai" ? "" : (saved.material_type || "");
  $("fGlue").value = saved.status === "selesai" ? "" : (saved.glue_type || "");
  $("fGlueTemp").value = "0";
  $("fSpeedSmooth").value = "";
  $("fWorkStart").value = "";
  $("fWorkEnd").value = "";
  setNumberField("fIncoming", saved.status === "selesai" ? 0 : (saved.remaining_qty || 0));
  setNumberField("fAdditional", 0);
  setNumberField("fGood", 0);
  setNumberField("fReject", 0);
  setShift(nextShift);
  renderRejectRows();
  renderPhotoPreview();
  renderRememberedGoods();
  $("formError").textContent = "";
  $("causeError").textContent = "";
  updateFormCalc();
  setSavedLock(true);
}

function startEdit(id) {
  savedLock = false;
  const r = reports.find((x) => x.id === id);
  if (!r || !canEdit(r)) return;
  $("editingId").value = r.id;
  $("formTitle").textContent = "Edit laporan";
  $("saveBtn").textContent = "Simpan perubahan";
  $("cancelEditBtn").classList.remove("hidden");
  $("fDate").value = r.report_date;
  setShift(r.shift);
  $("fOperator").value = r.operator_name || "";
  $("fProduct").value = r.product || "";
  $("fMaterial").value = r.material_type || "";
  $("fGlue").value = r.glue_type || "";
  $("fGlueTemp").value = r.glue_temperature || 0;
  $("fSpeedSmooth").value = r.speed_smooth || "";
  $("fWorkStart").value = (r.work_start || "").slice(0,5);
  $("fWorkEnd").value = (r.work_end || "").slice(0,5);
  setNumberField("fIncoming", r.incoming_qty);
  setNumberField("fAdditional", r.additional_qty);
  setNumberField("fGood", r.good_qty);
  setNumberField("fReject", r.reject_qty);
  $("fNotes").value = r.notes || "";
  rejectDetails = causesFor(r.id).length
    ? causesFor(r.id).map((c) => ({ name: c.cause, qty: c.qty }))
    : [{ name: "", qty: 0 }];
  clearDraftPhotos();
  clientRequestId = r.client_request_id || newClientRequestId();
  setNextAdditional(Boolean(r.has_next_additional));
  renderRejectRows();
  renderPhotoPreview();
  renderRememberedGoods();
  $("formError").textContent = "";
  $("causeError").textContent = "";
  $("formOk").textContent = "";
  updateFormCalc();
  $("reportForm").scrollIntoView({ behavior: "smooth", block: "start" });
}

$("reportForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (saving || savedLock) return; // simpan cukup sekali, anti-spam
  $("formError").textContent = "";
  $("causeError").textContent = "";
  $("formOk").textContent = "";

  const operatorName = $("fOperator").value.trim();
  const productValue = $("fProduct").value.trim();
  const missing = [];
  if (!operatorName) missing.push($("fOperator"));
  if (!productValue) missing.push($("fProduct"));
  if (missing.length) {
    missing.forEach((el) => el.classList.add("missing"));
    $("formError").textContent =
      "Isi dulu yang merah: " +
      (missing.length === 2 ? "nama operator dan nama barang" :
        missing[0].id === "fOperator" ? "nama operator" : "nama barang") + ".";
    missing[0].scrollIntoView({ behavior: "smooth", block: "center" });
    missing[0].focus();
    return;
  }

  const n = updateFormCalc();
  if (n.sisa < 0) {
    $("formError").textContent =
      "Barang sisa tidak boleh minus. Periksa barang datang, tambahan bahan datang, hasil produksi, dan reject produksi.";
    return;
  }
  const details = cleanRejectDetails();
  const incomplete = details.find((d) => (d.name && d.qty <= 0) || (!d.name && d.qty > 0));
  if (incomplete) {
    $("causeError").textContent = "Keterangan reject harus lengkap: tulis keterangannya dan isi jumlahnya.";
    return;
  }
  const seenCauses = new Set();
  for (const d of details) {
    const key = d.name.toLowerCase();
    if (seenCauses.has(key)) {
      $("causeError").textContent = `Keterangan reject "${d.name}" dobel. Gabungkan jumlahnya dalam satu baris.`;
      return;
    }
    seenCauses.add(key);
  }
  if (n.detail > n.reject) {
    $("causeError").textContent =
      `Jumlah keterangan reject (${fmtNum(n.detail)}) tidak boleh lebih besar dari Reject produksi (${fmtNum(n.reject)}).`;
    return;
  }
  const glueTemp = Number($("fGlueTemp").value || 0);
  if (!Number.isFinite(glueTemp) || glueTemp < 0) {
    $("formError").textContent = "Suhu lem harus angka 0 atau lebih.";
    return;
  }

  const editingId = $("editingId").value;
  const existing = editingId ? reports.find((r) => r.id === editingId) : null;
  const status = reportStatus(n.sisa, hasNextAdditional);
  const payload = {
    report_date: $("fDate").value || jakartaToday(),
    shift: selectedShift,
    operator_id: existing ? existing.operator_id : currentUser.id,
    operator_name: operatorName,
    machine: existing?.machine || DEFAULT_MACHINE,
    product: productValue,
    material_type: $("fMaterial").value.trim(),
    glue_type: $("fGlue").value.trim(),
    glue_temperature: glueTemp,
    speed_smooth: Number($("fSpeedSmooth").value || 0),
    incoming_qty: n.incoming,
    additional_qty: n.additional,
    good_qty: n.good,
    work_start: $("fWorkStart").value || null,
    work_end: $("fWorkEnd").value || null,
    hasil_per_jam: hasilPerJamCalc(n.good),
    reject_qty: n.reject,
    remaining_qty: n.sisa,
    has_next_additional: hasNextAdditional,
    status,
    client_request_id: clientRequestId,
    notes: $("fNotes").value.trim(),
  };

  saving = true;
  $("saveBtn").disabled = true;
  const saveLabel = $("saveBtn").textContent;
  $("saveBtn").textContent = "Menyimpan…";
  try {
    let reportId = editingId;
    if (editingId) {
      const oldCauses = causesFor(editingId).map((c) => ({
        report_id: editingId, cause: c.cause, qty: c.qty,
      }));
      const { error: delError } = await supabaseClient
        .from("reject_causes").delete().eq("report_id", editingId);
      if (delError) throw delError;
      const { error } = await supabaseClient.from("reports").update(payload).eq("id", editingId);
      if (error) {
        if (oldCauses.length) await supabaseClient.from("reject_causes").insert(oldCauses);
        throw error;
      }
    } else {
      const { data, error } = await supabaseClient
        .from("reports").insert(payload).select("id").single();
      if (error) {
        // Anti-dobel: client_request_id yang sama sudah tersimpan
        // (mis. jaringan putus setelah server menyimpan). Ambil laporan
        // yang sudah ada, jangan buat laporan kedua pagi/malam.
        const duplicate = error.code === "23505" || /duplicate|unique/i.test(error.message || "");
        if (!duplicate) throw error;
        const { data: found, error: findError } = await supabaseClient
          .from("reports").select("id")
          .eq("client_request_id", clientRequestId).single();
        if (findError || !found) throw error;
        reportId = found.id;
      } else {
        reportId = data.id;
      }
      // Percobaan ulang setelah kegagalan berikutnya memperbaiki
      // laporan yang sama, bukan membuat dobel.
      $("editingId").value = reportId;
      // Sinkronkan keterangan reject untuk laporan baru/konflik.
      const { error: delError } = await supabaseClient
        .from("reject_causes").delete().eq("report_id", reportId);
      if (delError) throw delError;
    }

    if (details.length) {
      const { error } = await supabaseClient.from("reject_causes").insert(
        details.map((d) => ({ report_id: reportId, cause: d.name, qty: d.qty }))
      );
      if (error) throw error;
    }

    for (const draft of draftPhotos) {
      if (draft.uploaded) continue;
      await uploadPhoto(reportId, draft.blob);
      draft.uploaded = true;
    }

    const saved = normalizeReport({ ...payload, id: reportId });
    await notifyAdminUpdate("folder_glue_report", reportId, editingId ? "update" : "insert");
    await loadData();
    resetAfterSave(saved);
    $("formOk").textContent = editingId
      ? `✓ Perubahan laporan ${saved.product} shift ${saved.shift} tersimpan satu kali, tidak dobel. Riwayat tetap ada.`
      : saved.status === "selesai"
        ? `✓ Laporan ${saved.product} shift ${saved.shift} tersimpan satu kali. Menu sekarang 0 semua, riwayat dan barang tercatat tetap ada.`
        : saved.remaining_qty > 0
          ? `✓ Laporan ${saved.product} shift ${saved.shift} tersimpan satu kali. Barang sisa ${fmtNum(saved.remaining_qty)} menjadi Barang datang shift berikutnya.`
          : `✓ Laporan ${saved.product} shift ${saved.shift} tersimpan satu kali. Menu angka 0 untuk tambahan berikutnya.`;
    $("reportForm").scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (err) {
    const migrationHint = /column|schema cache|client_request_id|material_type|glue_|incoming_qty|additional_qty|has_next_additional/i.test(err.message || "")
      ? " Database mungkin belum menjalankan migration-monitoring-folder-glue.sql."
      : "";
    $("formError").textContent = "Gagal menyimpan: " + err.message + migrationHint;
    $("saveBtn").textContent = saveLabel;
  } finally {
    saving = false;
    $("saveBtn").disabled = false;
    updateFormCalc();
  }
});

// ---------- Modal foto ----------
function openPhotoModal(list, index) {
  if (!list.length) return;
  modalPhotos = list;
  modalIndex = Math.min(Math.max(index, 0), list.length - 1);
  showModalPhoto();
  $("photoModal").classList.remove("hidden");
}
function showModalPhoto() {
  const photo = modalPhotos[modalIndex];
  $("modalImg").src = photo?.signedUrl || "";
  $("modalDelete").classList.toggle("hidden", !isAdmin());
}
$("modalClose").addEventListener("click", () => $("photoModal").classList.add("hidden"));
$("modalPrev").addEventListener("click", () => {
  modalIndex = (modalIndex - 1 + modalPhotos.length) % modalPhotos.length;
  showModalPhoto();
});
$("modalNext").addEventListener("click", () => {
  modalIndex = (modalIndex + 1) % modalPhotos.length;
  showModalPhoto();
});
$("modalDelete").addEventListener("click", async () => {
  const photo = modalPhotos[modalIndex];
  if (!photo || !isAdmin()) return;
  if (!confirm("Hapus foto ini?")) return;
  const { error: storageError } = await supabaseClient.storage
    .from("report-photos").remove([photo.storage_path]);
  if (storageError) { alert("Gagal menghapus foto: " + storageError.message); return; }
  const { error } = await supabaseClient.from("report_photos").delete().eq("id", photo.id);
  if (error) { alert("Gagal menghapus data foto: " + error.message); return; }
  $("photoModal").classList.add("hidden");
  await loadData();
  renderPhotoPreview();
});

init().catch(() => {
  showLoginWithError(
    "Aplikasi gagal dimuat. Periksa koneksi internet, lalu muat ulang halaman ini."
  );
});
