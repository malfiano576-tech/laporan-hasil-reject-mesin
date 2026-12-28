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
let deferredInstallPrompt = null;
let draftPhotos = []; // {blob, url}
let modalPhotos = [];
let modalIndex = 0;
let allProfiles = [];
let recoveryMode = false;
const causeState = new Map(); // cause -> {selected, qty}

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

// ---------- Instal PWA ----------
window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  deferredInstallPrompt = event;
  $("installBtn").classList.remove("hidden");
});
$("installBtn").addEventListener("click", async () => {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice;
  deferredInstallPrompt = null;
  $("installBtn").classList.add("hidden");
});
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

async function init() {
  resetCauseState();
  renderCauses();
  setShift("pagi");
  $("fDate").value = jakartaToday();

  if (!configReady() || !window.supabase) {
    $("setupBox").classList.remove("hidden");
    return;
  }
  supabaseClient = window.supabase.createClient(
    window.APP_CONFIG.SUPABASE_URL,
    window.APP_CONFIG.SUPABASE_ANON_KEY
  );

  if (window.location.hash.includes("type=recovery")) recoveryMode = true;
  const { data } = await supabaseClient.auth.getSession();
  await handleSession(data.session);
  supabaseClient.auth.onAuthStateChange(async (event, session) => {
    if (event === "PASSWORD_RECOVERY") recoveryMode = true;
    await handleSession(session);
  });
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

async function handleSession(session) {
  currentUser = session?.user || null;
  if (!currentUser) {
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
  const { data, error } = await supabaseClient
    .from("profiles")
    .select("id,email,nama,role,status,shift_default,created_at")
    .eq("id", currentUser.id)
    .single();
  if (error || !data) {
    // Profil dibuat otomatis oleh trigger database saat mendaftar. Bila
    // belum ada, jangan tampilkan data apa pun.
    profile = null;
    clearReportData();
    $("pendingTitle").textContent = "Menunggu persetujuan admin";
    $("pendingText").textContent =
      "Akunmu sudah terdaftar, tetapi profilnya belum siap/disujui admin. Kamu belum bisa melihat data laporan atau foto. Hubungi admin, lalu ketuk Periksa lagi.";
    $("pendingUser").textContent = currentUser.email || "";
    showOnly("pendingBox");
    return;
  }
  profile = data;
  if (profile.status !== "approved") {
    clearReportData();
    $("pendingTitle").textContent =
      profile.status === "rejected"
        ? "Akun belum disetujui admin"
        : "Menunggu persetujuan admin";
    $("pendingText").textContent =
      profile.status === "rejected"
        ? "Akunmu belum diaktifkan admin, jadi kamu belum bisa melihat data laporan atau foto. Hubungi admin bila ini keliru."
        : "Akunmu sudah terdaftar, tetapi belum disetujui admin. Kamu belum bisa melihat data laporan atau foto. Hubungi admin untuk meminta persetujuan, lalu ketuk Periksa lagi.";
    $("pendingUser").textContent =
      `${profile.nama} • ${profile.email || currentUser.email || ""}` +
      (profile.shift_default ? ` • Shift ${profile.shift_default}` : "");
    showOnly("pendingBox");
    return;
  }
  showOnly("appBox");
  $("userName").textContent = profile.nama;
  $("userRole").textContent = profile.role === "admin" ? "Admin" : "Operator";
  $("userEmail").textContent = profile.email || currentUser.email || "";
  $("fOperator").value = profile.nama;
  if (profile.shift_default) setShift(profile.shift_default);
  $("adminPanel").classList.toggle("hidden", profile.role !== "admin");
  await loadData();
  if (profile.role === "admin") await loadProfiles();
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
    $("registerError").textContent = "Isi nama lengkap dulu.";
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

// ---------- Muat data ----------
async function loadData() {
  const [r, c, p] = await Promise.all([
    supabaseClient.from("reports").select("*").order("report_date", { ascending: false }).order("created_at", { ascending: false }).limit(2000),
    supabaseClient.from("reject_causes").select("*").limit(10000),
    supabaseClient.from("report_photos").select("*").order("created_at").limit(5000),
  ]);
  if (r.error || c.error || p.error) {
    $("listInfo").textContent = "Gagal memuat data: " + (r.error || c.error || p.error).message;
    return;
  }
  reports = r.data || [];
  causes = c.data || [];
  photos = p.data || [];
  if (photos.length) {
    const { data: signed } = await supabaseClient.storage
      .from("report-photos")
      .createSignedUrls(photos.map((x) => x.storage_path), 3600);
    const byPath = new Map((signed || []).map((s) => [s.path, s.signedUrl]));
    photos = photos.map((x) => ({ ...x, signedUrl: byPath.get(x.storage_path) || "" }));
  }
  fillDatalists();
  renderAll();
}

function fillDatalists() {
  const machines = [...new Set(reports.map((r) => r.machine))].sort();
  const products = [...new Set(reports.map((r) => r.product))].sort();
  $("machineList").innerHTML = machines.map((m) => `<option value="${escapeHtml(m)}">`).join("");
  $("productList").innerHTML = products.map((m) => `<option value="${escapeHtml(m)}">`).join("");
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
    btn.addEventListener("click", () => updateProfile(btn.dataset.approve, { status: "approved" }))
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
    .map(([cause, qty]) => `<tr><td>${escapeHtml(cause)}</td><td class="num">${fmtNum(qty)}</td></tr>`).join("");
  const machineRows = [...s.machineMap.entries()].sort((a, b) => b[1].reject - a[1].reject)
    .map(([machine, v]) => `<tr><td>${escapeHtml(machine)}</td><td class="num">${fmtNum(v.good)}</td><td class="num">${fmtNum(v.reject)}</td><td class="num">${fmtPct(v.good, v.reject)}</td></tr>`).join("");
  const productRows = [...s.productMap.entries()].sort((a, b) => b[1].good + b[1].reject - (a[1].good + a[1].reject))
    .map(([product, v]) => `<button type="button" class="btn productBtn" data-product="${escapeHtml(product)}">📦 ${escapeHtml(product)} — bagus ${fmtNum(v.good)}, reject ${fmtNum(v.reject)} (${fmtPct(v.good, v.reject)}), ${v.count} laporan</button>`).join("");
  return `
    <div class="statGrid">
      <div class="stat"><div class="cap">Hasil bagus</div><div class="num">${fmtNum(s.good)}</div></div>
      <div class="stat"><div class="cap">Reject</div><div class="num">${fmtNum(s.reject)}</div></div>
      <div class="stat"><div class="cap">Persen reject</div><div class="num">${fmtPct(s.good, s.reject)}</div></div>
      <div class="stat"><div class="cap">Jumlah laporan</div><div class="num">${fmtNum(s.count)}</div></div>
    </div>
    <table>
      <tr><th>Shift</th><th class="num">Bagus</th><th class="num">Reject</th><th class="num">% Reject</th></tr>
      <tr><td>🌅 Pagi</td><td class="num">${fmtNum(s.byShift.pagi.good)}</td><td class="num">${fmtNum(s.byShift.pagi.reject)}</td><td class="num">${fmtPct(s.byShift.pagi.good, s.byShift.pagi.reject)}</td></tr>
      <tr><td>🌙 Malam</td><td class="num">${fmtNum(s.byShift.malam.good)}</td><td class="num">${fmtNum(s.byShift.malam.reject)}</td><td class="num">${fmtPct(s.byShift.malam.good, s.byShift.malam.reject)}</td></tr>
    </table>
    <h3>Rincian penyebab reject</h3>
    <p class="muted">Sudah dirinci ${fmtNum(s.detailed)} dari ${fmtNum(s.reject)} reject${s.reject > s.detailed ? ` — belum dirinci ${fmtNum(s.reject - s.detailed)}` : ""}.</p>
    ${causeRows ? `<table><tr><th>Penyebab</th><th class="num">Jumlah</th></tr>${causeRows}</table>` : `<p class="muted">Belum ada rincian penyebab.</p>`}
    <h3>Reject per mesin</h3>
    <table><tr><th>Mesin</th><th class="num">Bagus</th><th class="num">Reject</th><th class="num">% Reject</th></tr>${machineRows}</table>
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
  const detailed = rc.reduce((s, c) => s + c.qty, 0);
  const rp = photosFor(r.id);
  const causeTags = rc.length
    ? rc.map((c) => `<span>${escapeHtml(c.cause)}: ${fmtNum(c.qty)}</span>`).join("")
    : `<span>Penyebab reject belum dirinci</span>`;
  const photoHtml = rp.map((p, i) => `
    <div class="photoThumb">
      <img src="${escapeHtml(p.signedUrl)}" alt="Foto laporan ${escapeHtml(r.product)}" data-photo-report="${r.id}" data-photo-index="${i}" loading="lazy">
      <span class="tag">✓ Tersimpan</span>
    </div>`).join("");
  return `
  <article class="reportCard" data-report-card="${r.id}">
    <div class="reportHead">
      <strong>📦 ${escapeHtml(r.product)}</strong>
      <span class="shiftBadge ${r.shift === "malam" ? "malam" : ""}">${r.shift === "pagi" ? "🌅 PAGI" : "🌙 MALAM"}</span>
    </div>
    <div class="muted">${fmtDate(r.report_date)} • ${escapeHtml(r.machine)} • Operator: ${escapeHtml(r.operator_name)}</div>
    <div class="kv">
      <div>Hasil bagus<b>${fmtNum(r.good_qty)}</b></div>
      <div>Reject<b>${fmtNum(r.reject_qty)}</b></div>
      <div>% Reject<b>${fmtPct(r.good_qty, r.reject_qty)}</b></div>
      <div>Sisa belum selesai<b>${fmtNum(r.remaining_qty)}</b></div>
    </div>
    <div><strong>Penyebab reject</strong> <span class="muted">(dirinci ${fmtNum(detailed)} dari ${fmtNum(r.reject_qty)}${r.reject_qty > detailed ? `, belum dirinci ${fmtNum(r.reject_qty - detailed)}` : ""})</span></div>
    <div class="causeTags">${causeTags}</div>
    ${r.notes ? `<p>📝 ${escapeHtml(r.notes)}</p>` : ""}
    ${photoHtml ? `<div class="photoGrid">${photoHtml}</div>` : ""}
    <div class="actions">
      ${canEdit(r) ? `<button type="button" class="btn" data-edit="${r.id}">✏️ Perbaiki</button>` : ""}
      ${canEdit(r) && rp.length < MAX_PHOTOS ? `<label class="btn photoLabel">＋ Tambah foto<input type="file" accept="image/*" multiple hidden data-add-photo="${r.id}"></label>` : ""}
      ${isAdmin() ? `<button type="button" class="btn btn-danger" data-delete="${r.id}">Hapus</button>` : ""}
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

// ---------- Formulir: shift & penyebab ----------
function setShift(shift) {
  selectedShift = shift;
  $("shiftPagi").classList.toggle("active", shift === "pagi");
  $("shiftMalam").classList.toggle("active", shift === "malam");
}
$("shiftPagi").addEventListener("click", () => setShift("pagi"));
$("shiftMalam").addEventListener("click", () => setShift("malam"));

function resetCauseState(existing = []) {
  causeState.clear();
  for (const cause of PRESET_CAUSES) causeState.set(cause, { selected: false, qty: "" });
  for (const c of existing) causeState.set(c.cause, { selected: true, qty: String(c.qty) });
}
function renderCauses() {
  $("causeList").innerHTML = [...causeState.entries()].map(([cause, state]) => `
    <div class="causeItem">
      <button type="button" class="btn causeBtn ${state.selected ? "active" : ""}" data-cause="${escapeHtml(cause)}">${state.selected ? "✓ " : ""}${escapeHtml(cause)}</button>
      <input class="causeQty ${state.selected && !(Number(state.qty) > 0) ? "need" : ""}" type="number" min="1" step="1" inputmode="numeric"
        placeholder="Jumlah" value="${escapeHtml(state.qty)}" data-cause-qty="${escapeHtml(cause)}" ${state.selected ? "" : "disabled"} aria-label="Jumlah ${escapeHtml(cause)}">
    </div>`).join("");
  document.querySelectorAll("[data-cause]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const state = causeState.get(btn.dataset.cause);
      state.selected = !state.selected;
      if (!state.selected) state.qty = "";
      renderCauses();
      if (state.selected) {
        document.querySelector(`[data-cause-qty="${CSS.escape(btn.dataset.cause)}"]`)?.focus();
      }
    })
  );
  document.querySelectorAll("[data-cause-qty]").forEach((input) =>
    input.addEventListener("input", () => {
      causeState.get(input.dataset.causeQty).qty = input.value;
      updateCauseInfo();
      input.classList.toggle("need", !(Number(input.value) > 0));
    })
  );
  updateCauseInfo();
}
function selectedCauses() {
  return [...causeState.entries()]
    .filter(([, s]) => s.selected)
    .map(([cause, s]) => ({ cause, qty: Number(s.qty) }));
}
function updateCauseInfo() {
  const reject = Number($("fReject").value || 0);
  const detailed = selectedCauses().reduce((s, c) => s + (Number.isFinite(c.qty) ? c.qty : 0), 0);
  $("causeInfo").textContent =
    `Sudah dirinci ${fmtNum(detailed)} dari ${fmtNum(reject)} reject` +
    (reject > detailed ? ` — sisa belum dirinci ${fmtNum(reject - detailed)}.` : ".");
}
$("fReject").addEventListener("input", updateCauseInfo);
$("addCauseBtn").addEventListener("click", () => {
  const cause = $("customCause").value.trim();
  if (!cause) return;
  if (!causeState.has(cause)) causeState.set(cause, { selected: true, qty: "" });
  else causeState.get(cause).selected = true;
  $("customCause").value = "";
  renderCauses();
  document.querySelector(`[data-cause-qty="${CSS.escape(cause)}"]`)?.focus();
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

// ---------- Simpan / perbaiki ----------
function resetForm() {
  $("reportForm").reset();
  $("editingId").value = "";
  $("formTitle").textContent = "Isi laporan shift";
  $("saveBtn").textContent = "Simpan laporan";
  $("cancelEditBtn").classList.add("hidden");
  $("fDate").value = jakartaToday();
  $("fGood").value = "0";
  $("fReject").value = "0";
  $("fRemaining").value = "0";
  if (profile) {
    $("fOperator").value = profile.nama;
    setShift(profile.shift_default || "pagi");
  }
  draftPhotos.forEach((p) => URL.revokeObjectURL(p.url));
  draftPhotos = [];
  resetCauseState();
  renderCauses();
  renderPhotoPreview();
  $("formError").textContent = "";
}
$("cancelEditBtn").addEventListener("click", resetForm);

function startEdit(id) {
  const r = reports.find((x) => x.id === id);
  if (!r || !canEdit(r)) return;
  $("editingId").value = r.id;
  $("formTitle").textContent = "Perbaiki laporan";
  $("saveBtn").textContent = "Simpan perbaikan";
  $("cancelEditBtn").classList.remove("hidden");
  $("fDate").value = r.report_date;
  setShift(r.shift);
  $("fOperator").value = r.operator_name;
  $("fMachine").value = r.machine;
  $("fProduct").value = r.product;
  $("fGood").value = r.good_qty;
  $("fReject").value = r.reject_qty;
  $("fRemaining").value = r.remaining_qty;
  $("fNotes").value = r.notes || "";
  draftPhotos.forEach((p) => URL.revokeObjectURL(p.url));
  draftPhotos = [];
  resetCauseState(causesFor(r.id));
  renderCauses();
  renderPhotoPreview();
  $("formError").textContent = "";
  $("formOk").textContent = "";
  $("reportForm").scrollIntoView({ behavior: "smooth", block: "start" });
}

$("reportForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("formError").textContent = "";
  $("causeError").textContent = "";
  $("formOk").textContent = "";

  const reject = Number($("fReject").value || 0);
  const chosen = selectedCauses();
  const missingQty = chosen.filter((c) => !(c.qty > 0));
  if (missingQty.length) {
    $("causeError").textContent =
      "Isi jumlah untuk penyebab: " + missingQty.map((c) => c.cause).join(", ") + ".";
    document.querySelector(`[data-cause-qty="${CSS.escape(missingQty[0].cause)}"]`)?.focus();
    return;
  }
  const detailed = chosen.reduce((s, c) => s + c.qty, 0);
  if (detailed > reject) {
    $("causeError").textContent =
      `Total rincian penyebab (${fmtNum(detailed)}) melebihi jumlah reject (${fmtNum(reject)}). Perbaiki jumlahnya.`;
    return;
  }

  const editingId = $("editingId").value;
  const existing = editingId ? reports.find((r) => r.id === editingId) : null;
  const payload = {
    report_date: $("fDate").value,
    shift: selectedShift,
    operator_id: existing ? existing.operator_id : currentUser.id,
    operator_name: existing ? existing.operator_name : profile.nama,
    machine: $("fMachine").value.trim(),
    product: $("fProduct").value.trim(),
    good_qty: Number($("fGood").value || 0),
    reject_qty: reject,
    remaining_qty: Number($("fRemaining").value || 0),
    notes: $("fNotes").value.trim(),
  };

  $("saveBtn").disabled = true;
  try {
    let reportId = editingId;
    if (editingId) {
      // Hapus rincian lama dulu supaya jumlah reject boleh diturunkan,
      // lalu rincian baru dimasukkan di bawah. Bila update gagal,
      // rincian lama dikembalikan.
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
      if (error) throw error;
      reportId = data.id;
      // Bila langkah berikutnya gagal, percobaan simpan ulang memperbaiki
      // laporan yang sama, bukan membuat laporan dobel.
      $("editingId").value = reportId;
    }

    if (chosen.length) {
      const { error } = await supabaseClient.from("reject_causes").insert(
        chosen.map((c) => ({ report_id: reportId, cause: c.cause, qty: c.qty }))
      );
      if (error) throw error;
    }

    // Foto draft laporan baru menempel sekarang.
    for (const draft of draftPhotos) {
      if (draft.uploaded) continue;
      await uploadPhoto(reportId, draft.blob);
      draft.uploaded = true;
    }

    await loadData();
    resetForm();
    $("formOk").textContent = "✓ Laporan tersimpan.";
  } catch (err) {
    $("formError").textContent = "Gagal menyimpan: " + err.message;
  } finally {
    $("saveBtn").disabled = false;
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

init();
