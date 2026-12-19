"use strict";
/* District Wear — painel externo (Supabase Auth + Postgres + Storage) */

const $ = (id) => document.getElementById(id);
const TABLES = ["products", "customers", "sales", "expenses", "cash_movements", "orders"];
const PAYMENT_LABELS = { especie: "Espécie", pix: "Pix", credito: "Crédito", fiado: "Fiado" };
const ORDER_STATUS_LABELS = { pendente: "Pendente", entregue: "Entregue", cancelada: "Cancelada" };
const BACKUP_BUCKET = "backups";
const BACKUP_MAX_COPIES = 50;
const BACKUP_DEBOUNCE_MS = 10000;
const BACKUP_DAILY_MS = 24 * 60 * 60 * 1000;
const BACKUP_REASON_LABELS = {
  alteracao: "após alteração", diario: "diário", manual: "manual",
  "antes-de-restaurar": "antes de restaurar", restauracao: "após restauração", importacao: "após importação",
};

const state = {
  supabase: null,
  user: null,
  products: [], customers: [], sales: [], expenses: [], cash_movements: [], orders: [],
  busy: new Set(),
  photo: { blob: null, previewUrl: null, existingUrl: null, existingPath: null, removed: false },
  backup: { timer: null, running: false, pendingReason: null, suppress: false,
    copies: [], lastAt: null, status: "Backup automático ativo.", error: "" },
};

/* ---------- utilidades ---------- */
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => (
  { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmtBRL = (cents) => (Number(cents || 0) / 100).toLocaleString("pt-BR",
  { style: "currency", currency: "BRL" });
const todayLocal = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const dateKeyOf = (iso) => {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).slice(0, 10);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const monthKeyOf = (iso) => dateKeyOf(iso).slice(0, 7);
const fmtDate = (iso) => {
  if (!iso) return "—";
  const key = String(iso).length <= 10 ? String(iso) : dateKeyOf(iso);
  const [y, m, d] = key.split("-");
  return d ? `${d}/${m}/${y}` : "—";
};
const fmtDateTime = (iso) => {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? fmtDate(iso)
    : d.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
};
const normalize = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

let toastTimer = null;
function toast(msg, isError = false) {
  const el = $("toast");
  el.textContent = msg;
  el.className = "toast" + (isError ? " error" : "");
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, isError ? 6000 : 3800);
}
function setLoading(on) { $("loading").hidden = !on; }
function showFormError(id, msg) {
  const el = $(id);
  el.textContent = msg || "";
  el.hidden = !msg;
}

/* Erros do Supabase/rede traduzidos para pt-BR */
function friendlyError(err) {
  const raw = String((err && (err.message || err.error_description)) || err || "");
  const low = raw.toLowerCase();
  if (low.includes("invalid login credentials")) return "E-mail ou senha incorretos. Confira e tente de novo.";
  if (low.includes("email not confirmed")) return "Este e-mail ainda não foi confirmado no Supabase. Confirme o usuário e tente de novo.";
  if (low.includes("failed to fetch") || low.includes("network")) return "Sem conexão com o servidor. Verifique sua internet e tente novamente.";
  if (low.includes("row-level security") || low.includes("permission denied") || low.includes("not authorized"))
    return "Sem permissão para esta ação. Confira se você entrou com um usuário autorizado da loja.";
  if (low.includes("foreign key")) return "Este registro está ligado a outro (ex.: peça com vendas) e não pode ser apagado assim.";
  if (low.includes("duplicate key") || low.includes("already exists")) return "Já existe um registro com esses dados.";
  if (low.includes("bucket not found")) return raw.toLowerCase().includes("backup")
    ? "O bucket privado de backups ainda não foi criado no Supabase Storage (rode a parte nova do schema.sql)."
    : "O bucket de fotos “product-photos” não foi encontrado no Supabase Storage.";
  if (low.includes("jwt") || low.includes("session")) return "Sua sessão expirou. Saia e entre novamente.";
  return raw ? `Algo deu errado: ${raw}` : "Algo deu errado. Tente novamente.";
}

/* Trava contra toque duplo / envio repetido */
async function withBusy(key, btn, fn) {
  if (state.busy.has(key)) return;
  state.busy.add(key);
  const original = btn ? btn.textContent : null;
  if (btn) { btn.disabled = true; btn.textContent = "Aguarde…"; }
  try { return await fn(); }
  finally {
    state.busy.delete(key);
    if (btn) { btn.disabled = false; if (original !== null) btn.textContent = original; }
  }
}

/* ---------- máscara de moeda (R$) ---------- */
function setMoney(input, cents) {
  const value = Math.max(0, Math.round(Number(cents) || 0));
  input.dataset.cents = String(value);
  input.value = value ? fmtBRL(value) : "";
}
function getMoney(input) {
  if (input.dataset.cents !== undefined && input.value) return Number(input.dataset.cents) || 0;
  return parseMoneyText(input.value);
}
function parseMoneyText(text) {
  const clean = String(text || "").replace(/[R$\s]/g, "");
  if (!clean) return 0;
  if (clean.includes(",")) {
    const n = Number(clean.replace(/\./g, "").replace(",", "."));
    return Number.isFinite(n) ? Math.round(n * 100) : 0;
  }
  const n = Number(clean);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}
function attachMoneyMasks(root = document) {
  root.querySelectorAll("[data-money]").forEach((input) => {
    if (input.dataset.maskReady) return;
    input.dataset.maskReady = "1";
    input.addEventListener("input", () => {
      const digits = input.value.replace(/\D/g, "").slice(0, 12);
      const cents = digits ? Number(digits) : 0;
      input.dataset.cents = String(cents);
      input.value = digits ? fmtBRL(cents) : "";
      input.dispatchEvent(new Event("moneychange", { bubbles: true }));
    });
    input.addEventListener("blur", () => {
      const cents = getMoney(input);
      input.dataset.cents = String(cents);
      input.value = cents ? fmtBRL(cents) : "";
    });
  });
}

/* ---------- configuração / autenticação ---------- */
function configOk() {
  const cfg = window.DISTRICT_WEAR_CONFIG || {};
  return typeof cfg.SUPABASE_URL === "string" && cfg.SUPABASE_URL.startsWith("https://")
    && !cfg.SUPABASE_URL.includes("COLE_AQUI")
    && typeof cfg.SUPABASE_ANON_KEY === "string" && cfg.SUPABASE_ANON_KEY.length > 20
    && !cfg.SUPABASE_ANON_KEY.includes("COLE_AQUI");
}

async function init() {
  attachMoneyMasks();
  buildChips();
  bindEvents();
  if (!configOk()) {
    $("login-screen").hidden = false;
    $("config-warning").hidden = false;
    $("login-btn").disabled = true;
    return;
  }
  if (!window.supabase || !window.supabase.createClient) {
    $("login-screen").hidden = false;
    showFormError("login-error", "Não foi possível carregar a biblioteca do Supabase. Verifique sua internet e recarregue.");
    return;
  }
  const cfg = window.DISTRICT_WEAR_CONFIG;
  state.supabase = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  });
  state.supabase.auth.onAuthStateChange((_event, session) => {
    const user = session ? session.user : null;
    if (user && (!state.user || state.user.id !== user.id)) {
      state.user = user;
      enterApp();
    } else if (!user && state.user) {
      state.user = null;
      showLogin();
    }
  });
  const { data } = await state.supabase.auth.getSession();
  if (data && data.session) {
    if (!state.user) { // onAuthStateChange pode já ter entrado
      state.user = data.session.user;
      enterApp();
    }
  } else if (!state.user) {
    showLogin();
  }
}

function showLogin() {
  $("app").hidden = true;
  $("login-screen").hidden = false;
  setLoading(false);
}

async function enterApp() {
  $("login-screen").hidden = true;
  $("app").hidden = false;
  $("user-email").textContent = state.user ? state.user.email : "";
  await loadData(true);
  initAutoBackup(); // não bloqueia o uso da loja
}

async function handleLogin(ev) {
  ev.preventDefault();
  showFormError("login-error", "");
  const email = $("login-email").value.trim();
  const password = $("login-password").value;
  if (!email || !password) {
    showFormError("login-error", "Preencha e-mail e senha para entrar.");
    return;
  }
  await withBusy("login", $("login-btn"), async () => {
    const { data, error } = await state.supabase.auth.signInWithPassword({ email, password });
    if (error) { showFormError("login-error", friendlyError(error)); return; }
    state.user = data.user;
    $("login-password").value = "";
    await enterApp();
  });
}

async function handleLogout() {
  if (!confirm("Sair do painel neste aparelho?")) return;
  clearTimeout(state.backup.timer);
  state.backup.timer = null;
  state.backup.pendingReason = null;
  await state.supabase.auth.signOut();
  state.user = null;
  TABLES.forEach((t) => { state[t] = []; });
  showLogin();
  toast("Você saiu. Até logo!");
}

/* ---------- dados ---------- */
async function loadData(showSpinner = false) {
  if (!state.supabase || !state.user) return;
  if (showSpinner) setLoading(true);
  try {
    const queries = {
      products: state.supabase.from("products").select("*").order("name", { ascending: true }),
      customers: state.supabase.from("customers").select("*").order("name", { ascending: true }),
      sales: state.supabase.from("sales").select("*").order("sold_at", { ascending: false }),
      expenses: state.supabase.from("expenses").select("*").order("created_at", { ascending: false }),
      cash_movements: state.supabase.from("cash_movements").select("*").order("created_at", { ascending: false }),
      orders: state.supabase.from("orders").select("*").order("created_at", { ascending: false }),
    };
    const results = await Promise.all(TABLES.map((t) => queries[t]));
    const failed = [];
    results.forEach((res, i) => {
      if (res.error) failed.push(TABLES[i]);
      else state[TABLES[i]] = res.data || [];
    });
    if (failed.length) {
      toast(`Não consegui carregar: ${failed.join(", ")}. ${friendlyError(results[TABLES.indexOf(failed[0])].error)}`, true);
    }
    renderAll();
  } catch (err) {
    toast(friendlyError(err), true);
  } finally {
    setLoading(false);
  }
}

async function dbInsert(table, payload) {
  const { data, error } = await state.supabase.from(table).insert(payload).select().single();
  if (error) throw error;
  scheduleAutoBackup("alteracao");
  return data;
}
async function dbUpdate(table, id, payload) {
  const body = table === "products" ? { ...payload, updated_at: new Date().toISOString() } : payload;
  const { data, error } = await state.supabase.from(table).update(body).eq("id", id).select().single();
  if (error) throw error;
  scheduleAutoBackup("alteracao");
  return data;
}
async function dbDelete(table, id) {
  const { error } = await state.supabase.from(table).delete().eq("id", id);
  if (error) throw error;
  scheduleAutoBackup("alteracao");
}

const productById = (id) => state.products.find((p) => p.id === id);
const customerById = (id) => state.customers.find((c) => c.id === id);
const productLabel = (p) => [p.name, p.size, p.color].filter(Boolean).join(" · ");
const emptyState = (icon, text) => `<div class="empty"><span class="big">${icon}</span>${esc(text)}</div>`;

/* ---------- navegação / render geral ---------- */
function showView(name) {
  document.querySelectorAll(".view").forEach((v) => { v.hidden = v.id !== `view-${name}`; });
  document.querySelectorAll(".bottom-nav button").forEach((b) =>
    b.classList.toggle("active", b.dataset.view === name));
  window.scrollTo({ top: 0 });
  if (name === "backup") refreshBackupCopies();
}
function renderAll() {
  renderDashboard();
  renderStock();
  renderCatalog();
  renderSalesHistory();
  renderSaleFormOptions();
  updateSaleSummary();
  renderCash();
  renderCustomers();
  renderFiados();
  renderOrders();
}

/* ---------- dashboard ---------- */
function salesInMonth(monthKey) {
  return state.sales.filter((s) => monthKeyOf(s.sold_at || s.created_at) === monthKey);
}
function renderDashboard() {
  const today = todayLocal();
  const month = today.slice(0, 7);
  const monthPaid = salesInMonth(month).filter((s) => s.paid);
  const monthRevenue = monthPaid.reduce((a, s) => a + (s.total_cents || 0), 0);
  const monthCost = monthPaid.reduce((a, s) => a + (s.cost_cents || 0), 0);
  const monthExpenses = state.expenses
    .filter((e) => e.paid && monthKeyOf(e.paid_at || e.created_at) === month)
    .reduce((a, e) => a + (e.amount_cents || 0), 0);
  const profit = monthRevenue - monthCost - monthExpenses;
  const todaySales = state.sales.filter((s) => dateKeyOf(s.sold_at || s.created_at) === today);
  const todayTotal = todaySales.reduce((a, s) => a + (s.total_cents || 0), 0);
  const fiado = state.sales.filter((s) => !s.paid);
  const fiadoTotal = fiado.reduce((a, s) => a + (s.total_cents || 0), 0);
  const unpaidExpenses = state.expenses.filter((e) => !e.paid);
  const toPay = unpaidExpenses.reduce((a, e) => a + (e.amount_cents || 0), 0);
  const stockUnits = state.products.reduce((a, p) => a + (p.stock || 0), 0);

  $("dash-cards").innerHTML = `
    <div class="card highlight"><div class="label">Lucro do mês</div>
      <div class="value ${profit < 0 ? "negative" : "positive"}">${fmtBRL(profit)}</div>
      <div class="sub">Vendas pagas ${fmtBRL(monthRevenue)} − custo ${fmtBRL(monthCost)} − despesas pagas ${fmtBRL(monthExpenses)}</div></div>
    <div class="card"><div class="label">Vendas de hoje</div>
      <div class="value">${fmtBRL(todayTotal)}</div>
      <div class="sub">${todaySales.length} venda(s) hoje</div></div>
    <div class="card"><div class="label">Fiado a receber</div>
      <div class="value">${fmtBRL(fiadoTotal)}</div>
      <div class="sub">${fiado.length} venda(s) em aberto</div></div>
    <div class="card"><div class="label">Contas a pagar</div>
      <div class="value">${fmtBRL(toPay)}</div>
      <div class="sub">${unpaidExpenses.length} conta(s) em aberto</div></div>
    <div class="card"><div class="label">Peças em estoque</div>
      <div class="value">${stockUnits}</div>
      <div class="sub">${state.products.length} modelo(s) cadastrado(s)</div></div>`;

  // Gráfico: últimos 14 dias (barras em divs, sem biblioteca)
  const days = [];
  for (let i = 13; i >= 0; i--) {
    const d = new Date(); d.setDate(d.getDate() - i);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const total = state.sales
      .filter((s) => dateKeyOf(s.sold_at || s.created_at) === key)
      .reduce((a, s) => a + (s.total_cents || 0), 0);
    days.push({ key, day: String(d.getDate()).padStart(2, "0"), total });
  }
  const max = Math.max(...days.map((d) => d.total), 1);
  $("dash-chart").innerHTML = days.map((d) => `
    <div class="chart-col" title="${fmtDate(d.key)}: ${fmtBRL(d.total)}">
      ${d.total ? `<span class="chart-value">${Math.round(d.total / 100)}</span>` : ""}
      <div class="chart-bar ${d.total ? "" : "zero"}" style="height:${Math.max(3, Math.round((d.total / max) * 104))}px"></div>
      <span class="chart-day">${d.day}</span>
    </div>`).join("");

  const low = state.products.filter((p) => (p.stock || 0) <= (p.min_stock ?? 0));
  $("dash-low-stock").innerHTML = low.length
    ? `<div class="list">${low.map((p) => `
        <div class="item">${thumbHtml(p)}
          <div class="item-main"><strong>${esc(productLabel(p))}</strong>
          <span class="muted small">${esc(p.category || "Sem categoria")}</span></div>
          <span class="badge ${(p.stock || 0) === 0 ? "badge-danger" : "badge-warn"}">${p.stock || 0} un.</span>
        </div>`).join("")}</div>`
    : emptyState("✅", "Nenhuma peça em estoque baixo. Tudo certo por aqui!");

  $("dash-recent-sales").innerHTML = state.sales.length
    ? `<div class="list">${state.sales.slice(0, 5).map(saleItemHtml).join("")}</div>`
    : emptyState("🛒", "Nenhuma venda ainda. Registre a primeira na aba Vender.");
}

function thumbHtml(p) {
  return p.image_url
    ? `<img class="thumb" src="${esc(p.image_url)}" alt="Foto de ${esc(p.name)}" loading="lazy">`
    : `<div class="thumb thumb-placeholder" aria-hidden="true">👕</div>`;
}
function saleItemHtml(s) {
  const p = productById(s.product_id);
  const name = p ? productLabel(p) : "Peça removida";
  return `<div class="item">
    <div class="item-main">
      <strong>${esc(name)} <span class="muted">× ${s.qty || 1}</span></strong>
      <span class="muted small">${fmtDateTime(s.sold_at || s.created_at)} · ${esc(s.customer_name || "Cliente avulso")} ·
      ${esc(PAYMENT_LABELS[s.payment_method] || s.payment_method || "")}${s.payment_method === "credito" && s.installments ? ` em ${s.installments}x` : ""}
      ${s.paid ? "" : ' · <span class="badge badge-warn">fiado em aberto</span>'}</span>
    </div>
    <strong>${fmtBRL(s.total_cents)}</strong>
  </div>`;
}

/* ---------- estoque ---------- */
function renderStock() {
  const q = normalize($("stock-search").value);
  const list = state.products.filter((p) =>
    !q || normalize(`${p.name} ${p.category || ""} ${p.color || ""} ${p.size || ""}`).includes(q));
  const units = state.products.reduce((a, p) => a + (p.stock || 0), 0);
  const costValue = state.products.reduce((a, p) => a + (p.cost_cents || 0) * (p.stock || 0), 0);
  const saleValue = state.products.reduce((a, p) => a + (p.price_cents || 0) * (p.stock || 0), 0);
  $("stock-summary").textContent = state.products.length
    ? `${units} peça(s) em estoque · custo parado ${fmtBRL(costValue)} · potencial de venda ${fmtBRL(saleValue)}`
    : "";
  $("stock-list").innerHTML = list.length ? list.map((p) => {
    const margin = (p.price_cents || 0) - (p.cost_cents || 0);
    const low = (p.stock || 0) <= (p.min_stock ?? 0);
    return `<div class="item">${thumbHtml(p)}
      <div class="item-main">
        <strong>${esc(productLabel(p))}</strong>
        <span class="muted small">${esc(p.category || "Sem categoria")} · custo ${fmtBRL(p.cost_cents)} ·
        venda <strong>${fmtBRL(p.price_cents)}</strong> · lucro/peça
        <span class="${margin < 0 ? "negative" : "positive"}">${fmtBRL(margin)}</span></span><br>
        <span class="badge ${low ? ((p.stock || 0) === 0 ? "badge-danger" : "badge-warn") : ""}">
          Estoque: ${p.stock || 0}${low ? " (baixo!)" : ""}</span>
        <span class="muted small"> mínimo ${p.min_stock ?? 0}</span>
      </div>
      <div class="item-actions">
        <button class="btn btn-sm btn-primary" type="button" data-action="sell-product" data-id="${p.id}" ${(p.stock || 0) <= 0 ? "disabled" : ""}>Vender</button>
        <button class="btn btn-sm" type="button" data-action="edit-product" data-id="${p.id}">Editar</button>
        <button class="btn btn-sm btn-danger" type="button" data-action="delete-product" data-id="${p.id}">Excluir</button>
      </div>
    </div>`;
  }).join("")
    : emptyState("👕", q ? "Nenhuma peça encontrada para essa busca." : "Nenhuma peça cadastrada ainda. Toque em “+ Nova peça” para começar.");
}

/* ---------- catálogo + histórico ---------- */
function soldQtyByProduct() {
  const map = {};
  state.sales.forEach((s) => { map[s.product_id] = (map[s.product_id] || 0) + (s.qty || 0); });
  return map;
}
function renderCatalog() {
  const select = $("catalog-category");
  const current = select.value;
  const categories = [...new Set(state.products.map((p) => (p.category || "").trim()).filter(Boolean))].sort();
  select.innerHTML = `<option value="">Todas as categorias</option>` +
    categories.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join("");
  select.value = categories.includes(current) ? current : "";

  const q = normalize($("catalog-search").value);
  const onlyAvailable = $("catalog-only-available").checked;
  const sold = soldQtyByProduct();
  const list = state.products.filter((p) =>
    (!select.value || (p.category || "") === select.value)
    && (!onlyAvailable || (p.stock || 0) > 0)
    && (!q || normalize(`${p.name} ${p.category || ""} ${p.color || ""} ${p.size || ""}`).includes(q)));

  $("catalog-grid").innerHTML = list.length ? list.map((p) => `
    <article class="catalog-card">
      ${p.image_url ? `<img src="${esc(p.image_url)}" alt="Foto de ${esc(p.name)}" loading="lazy">`
        : `<div class="thumb-placeholder" aria-hidden="true">👕</div>`}
      <div class="catalog-body">
        <strong>${esc(productLabel(p))}</strong>
        <span class="muted small">${esc(p.category || "Sem categoria")}</span>
        <span class="catalog-price">${fmtBRL(p.price_cents)}</span>
        <span class="small">${(p.stock || 0) > 0
          ? `<span class="badge">${p.stock} em estoque</span>`
          : `<span class="badge badge-danger">esgotado</span>`}
          <span class="muted">· ${sold[p.id] || 0} vendida(s)</span></span>
        <button class="btn btn-primary btn-sm" type="button" data-action="sell-product" data-id="${p.id}"
          ${(p.stock || 0) <= 0 ? "disabled" : ""}>Vender esta peça</button>
      </div>
    </article>`).join("")
    : emptyState("🖼", state.products.length
      ? "Nenhuma peça com esses filtros. Ajuste a busca ou a categoria."
      : "O catálogo está vazio. Cadastre peças na aba Estoque.");
}

function renderSalesHistory() {
  $("sales-history").innerHTML = state.sales.length ? state.sales.map((s) => {
    const p = productById(s.product_id);
    return `<div class="item">
      <div class="item-main">
        <strong>${esc(p ? productLabel(p) : "Peça removida")} <span class="muted">× ${s.qty || 1}</span></strong>
        <span class="muted small">${fmtDateTime(s.sold_at || s.created_at)} · ${esc(s.customer_name || "Cliente avulso")} ·
        ${esc(PAYMENT_LABELS[s.payment_method] || s.payment_method || "")}${s.payment_method === "credito" && s.installments ? ` ${s.installments}x` : ""}
        ${s.discount_cents ? ` · desconto ${fmtBRL(s.discount_cents)}` : ""}
        ${s.paid ? ' · <span class="badge">pago</span>' : ' · <span class="badge badge-warn">fiado em aberto</span>'}</span>
      </div>
      <div class="item-actions">
        <strong>${fmtBRL(s.total_cents)}</strong>
        ${s.paid ? "" : `<button class="btn btn-sm btn-primary" type="button" data-action="pay-sale" data-id="${s.id}">Marcar pago</button>`}
        <button class="btn btn-sm btn-danger" type="button" data-action="cancel-sale" data-id="${s.id}">Cancelar venda</button>
      </div>
    </div>`;
  }).join("")
    : emptyState("🧾", "Nenhuma venda registrada ainda.");
}

async function copyCatalogText() {
  const available = state.products.filter((p) => (p.stock || 0) > 0);
  if (!available.length) { toast("Não há peças disponíveis para copiar.", true); return; }
  const lines = ["👕 *District Wear* — peças disponíveis", ""];
  available.forEach((p) => {
    lines.push(`• ${productLabel(p)}${p.category ? ` (${p.category})` : ""} — ${fmtBRL(p.price_cents)} · ${p.stock} un.`);
  });
  lines.push("", "Chama no direct/WhatsApp para garantir a sua! 🔥");
  const text = lines.join("\n");
  try {
    await navigator.clipboard.writeText(text);
    toast("Catálogo copiado! É só colar no Instagram ou WhatsApp.");
  } catch (_) {
    const ta = document.createElement("textarea");
    ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
    document.body.appendChild(ta); ta.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch (_) { ok = false; }
    ta.remove();
    toast(ok ? "Catálogo copiado! É só colar onde quiser."
      : "Não consegui copiar automaticamente neste aparelho.", !ok);
  }
}

/* ---------- chips ---------- */
function chipGroup(elId, values, inputId) {
  const el = $(elId);
  el.innerHTML = values.map((v) => `<button type="button" class="chip" data-value="${esc(v)}">${esc(v)}</button>`).join("");
  el.querySelectorAll(".chip").forEach((chip) => chip.addEventListener("click", () => {
    $(inputId).value = chip.dataset.value;
    syncChips(elId, inputId);
  }));
}
function syncChips(elId, inputId) {
  const value = $(inputId).value.trim();
  $(elId).querySelectorAll(".chip").forEach((c) =>
    c.classList.toggle("selected", c.dataset.value === value));
}
function buildChips() {
  chipGroup("size-chips", ["PP", "P", "M", "G", "GG", "XG", "Único"], "product-size");
  chipGroup("color-chips", ["Preto", "Branco", "Cinza", "Azul", "Vermelho", "Verde", "Bege", "Marrom", "Rosa", "Amarelo"], "product-color");
  chipGroup("category-chips", ["Camisa 30.1", "Camisetas", "Calças", "Bermudas", "Moletons", "Vestidos", "Conjuntos", "Bonés", "Acessórios"], "product-category");
  chipGroup("expense-category-chips", ["Fornecedor", "Frete", "Aluguel", "Marketing", "Embalagem", "Taxas", "Outros"], "expense-category");
  [["product-size", "size-chips"], ["product-color", "color-chips"], ["product-category", "category-chips"]]
    .forEach(([inputId, chipsId]) => $(inputId).addEventListener("input", () => syncChips(chipsId, inputId)));
}

/* ---------- foto da peça (iOS-friendly) ---------- */
function setPhotoStatus(msg) { $("product-photo-status").textContent = msg || ""; }
function showPhotoPreview(url) {
  const img = $("product-photo-preview");
  if (url) { img.src = url; img.hidden = false; $("product-photo-empty").hidden = true; }
  else { img.removeAttribute("src"); img.hidden = true; $("product-photo-empty").hidden = false; }
  $("btn-remove-photo").hidden = !url;
}
/* FileReader.readAsDataURL primeiro (confiável no iOS), depois compressão em canvas. */
function processImageBlob(blob) {
  return new Promise((resolve, reject) => {
    if (!blob || (blob.type && !blob.type.startsWith("image/"))) {
      reject(new Error("Esse arquivo não é uma imagem. Escolha uma foto JPG, PNG ou similar."));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Não consegui ler essa imagem. Tente outra foto."));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("Não consegui abrir essa imagem neste aparelho. Tente uma foto JPG ou PNG (print da tela também funciona)."));
      img.onload = () => {
        const maxSide = 1400;
        const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
        canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
        canvas.toBlob((out) => {
          if (!out) { reject(new Error("Não consegui preparar a foto. Tente outra imagem.")); return; }
          resolve({ blob: out, previewUrl: canvas.toDataURL("image/jpeg", 0.85) });
        }, "image/jpeg", 0.85);
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(blob);
  });
}
async function acceptPhotoBlob(blob, originLabel) {
  setPhotoStatus("Preparando a foto…");
  try {
    const { blob: compressed, previewUrl } = await processImageBlob(blob);
    state.photo.blob = compressed;
    state.photo.previewUrl = previewUrl;
    state.photo.removed = false;
    showPhotoPreview(previewUrl);
    setPhotoStatus(`Foto pronta (${originLabel}). Ela é enviada ao salvar a peça.`);
  } catch (err) {
    setPhotoStatus("");
    toast(friendlyError(err), true);
  }
}
async function photoFromUrl() {
  const url = $("product-photo-url").value.trim();
  if (!url) { toast("Cole o link da imagem primeiro.", true); return; }
  await withBusy("photo-url", $("btn-photo-from-url"), async () => {
    setPhotoStatus("Baixando a imagem do link…");
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`O link respondeu com erro ${res.status}. Confira o endereço da imagem.`);
      await acceptPhotoBlob(await res.blob(), "link");
    } catch (err) {
      setPhotoStatus("");
      const msg = err instanceof TypeError
        ? "Esse site não permite baixar a imagem direto daqui (bloqueio CORS). Salve a foto no aparelho e use a Galeria, ou cole a imagem aqui."
        : friendlyError(err);
      toast(msg, true);
    }
  });
}
async function pastePhotoFromClipboard() {
  if (!navigator.clipboard || !navigator.clipboard.read) {
    toast("Este aparelho não libera o botão de colar. Copie a imagem e cole aqui na janela (pressionar e segurar → Colar), ou use a Galeria.", true);
    return;
  }
  try {
    const items = await navigator.clipboard.read();
    for (const item of items) {
      const type = item.types.find((t) => t.startsWith("image/"));
      if (type) { await acceptPhotoBlob(await item.getType(type), "colada"); return; }
    }
    toast("Não há imagem copiada. Copie uma foto e tente de novo.", true);
  } catch (_) {
    toast("Não consegui acessar a área de transferência. Tente colar direto aqui na janela ou use a Galeria.", true);
  }
}
async function uploadPhoto(blob) {
  const path = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}.jpg`;
  const { error } = await state.supabase.storage.from("product-photos")
    .upload(path, blob, { contentType: "image/jpeg", upsert: false });
  if (error) throw error;
  const { data } = state.supabase.storage.from("product-photos").getPublicUrl(path);
  return { path, url: data.publicUrl };
}
async function deletePhotoFromStorage(path) {
  if (!path) return;
  const { error } = await state.supabase.storage.from("product-photos").remove([path]);
  if (error) toast("A peça foi salva, mas não consegui apagar a foto antiga do armazenamento.", true);
}

/* ---------- formulário de peça ---------- */
function openModal(id) { $(id).hidden = false; }
function closeModal(id) { $(id).hidden = true; }

function updateProductMargin() {
  const cost = getMoney($("product-cost"));
  const price = getMoney($("product-price"));
  const margin = price - cost;
  const pct = price > 0 ? Math.round((margin / price) * 100) : 0;
  $("product-margin").innerHTML = (cost || price)
    ? `Lucro por peça: <strong class="${margin < 0 ? "negative" : "positive"}">${fmtBRL(margin)}</strong> <span class="muted">(margem de ${pct}% sobre o preço)</span>`
    : "Lucro por peça: <strong>—</strong>";
  $("product-price-warn").hidden = !(price > 0 && cost > 0 && price < cost);
}

function openProductForm(product = null) {
  showFormError("product-error", "");
  setPhotoStatus("");
  $("product-form").reset();
  $("product-id").value = product ? product.id : "";
  $("product-modal-title").textContent = product ? "Editar peça" : "Nova peça";
  $("product-name").value = product ? product.name || "" : "";
  $("product-category").value = product ? product.category || "" : "";
  $("product-size").value = product ? product.size || "" : "";
  $("product-color").value = product ? product.color || "" : "";
  setMoney($("product-cost"), product ? product.cost_cents : 0);
  setMoney($("product-price"), product ? product.price_cents : 0);
  $("product-stock").value = product ? (product.stock ?? 0) : 1;
  $("product-min-stock").value = product ? (product.min_stock ?? 2) : 2;
  $("product-photo-url").value = "";
  $("product-photo-gallery").value = "";
  $("product-photo-camera").value = "";
  state.photo = {
    blob: null, previewUrl: null, removed: false,
    existingUrl: product ? product.image_url || null : null,
    existingPath: product ? product.image_path || null : null,
  };
  showPhotoPreview(state.photo.existingUrl);
  syncChips("size-chips", "product-size");
  syncChips("color-chips", "product-color");
  syncChips("category-chips", "product-category");
  updateProductMargin();
  openModal("product-modal");
}

async function handleProductSubmit(ev) {
  ev.preventDefault();
  showFormError("product-error", "");
  const id = $("product-id").value;
  const name = $("product-name").value.trim();
  const cost = getMoney($("product-cost"));
  const price = getMoney($("product-price"));
  const stock = Number($("product-stock").value);
  const minStock = Number($("product-min-stock").value || 0);
  // Validação em pt-BR sem perder o que já foi digitado
  if (!name) return showFormError("product-error", "Dê um nome para a peça.");
  if (cost <= 0) return showFormError("product-error", "Informe o custo da peça (maior que zero).");
  if (price <= 0) return showFormError("product-error", "Informe o preço de venda (maior que zero).");
  if (!Number.isInteger(stock) || stock < 0) return showFormError("product-error", "O estoque precisa ser um número inteiro, zero ou mais.");
  if (!Number.isInteger(minStock) || minStock < 0) return showFormError("product-error", "O estoque mínimo precisa ser um número inteiro, zero ou mais.");

  await withBusy("product-save", $("product-submit"), async () => {
    let uploaded = null;
    try {
      let imageUrl = state.photo.existingUrl;
      let imagePath = state.photo.existingPath;
      if (state.photo.blob) {
        setPhotoStatus("Enviando a foto…");
        uploaded = await uploadPhoto(state.photo.blob);
        imageUrl = uploaded.url;
        imagePath = uploaded.path;
      } else if (state.photo.removed) {
        imageUrl = null;
        imagePath = null;
      }
      const payload = {
        name,
        category: $("product-category").value.trim() || null,
        size: $("product-size").value.trim() || null,
        color: $("product-color").value.trim() || null,
        cost_cents: cost,
        price_cents: price,
        stock,
        min_stock: minStock,
        image_url: imageUrl,
        image_path: imagePath,
      };
      if (id) await dbUpdate("products", id, payload);
      else await dbInsert("products", payload);
      // Só apaga a foto antiga depois de salvar com sucesso
      if (state.photo.existingPath && state.photo.existingPath !== imagePath) {
        await deletePhotoFromStorage(state.photo.existingPath);
      }
      closeModal("product-modal");
      toast(id ? "Peça atualizada!" : "Peça cadastrada!");
      await loadData();
    } catch (err) {
      if (uploaded) await deletePhotoFromStorage(uploaded.path); // desfaz upload órfão
      showFormError("product-error", friendlyError(err));
    } finally {
      setPhotoStatus("");
    }
  });
}

async function deleteProduct(id) {
  const p = productById(id);
  if (!p) return;
  if (!confirm(`Excluir “${productLabel(p)}” do estoque? Se ela já tiver vendas, o histórico fica sem a peça.`)) return;
  try {
    await dbDelete("products", id);
    if (p.image_path) await deletePhotoFromStorage(p.image_path);
    toast("Peça excluída.");
    await loadData();
  } catch (err) { toast(friendlyError(err), true); }
}

/* ---------- venda ---------- */
function renderSaleFormOptions() {
  const productSelect = $("sale-product");
  const currentProduct = productSelect.value;
  const available = state.products.filter((p) => (p.stock || 0) > 0);
  productSelect.innerHTML = available.length
    ? `<option value="">— escolha a peça —</option>` + available.map((p) =>
      `<option value="${p.id}">${esc(productLabel(p))} · ${fmtBRL(p.price_cents)} · ${p.stock} un.</option>`).join("")
    : `<option value="">Nenhuma peça com estoque</option>`;
  if (available.some((p) => p.id === currentProduct)) productSelect.value = currentProduct;

  const customerSelect = $("sale-customer");
  const currentCustomer = customerSelect.value;
  customerSelect.innerHTML = `<option value="">— nenhum —</option>` + state.customers.map((c) =>
    `<option value="${c.id}">${esc(c.name)}</option>`).join("");
  if (state.customers.some((c) => c.id === currentCustomer)) customerSelect.value = currentCustomer;
}

function calcSale() {
  const product = productById($("sale-product").value);
  const qty = Math.max(0, Math.floor(Number($("sale-qty").value) || 0));
  const unitPrice = getMoney($("sale-unit-price"));
  const subtotal = qty * unitPrice;
  const mode = $("sale-discount-mode").value;
  const discountRaw = $("sale-discount").value.trim();
  let discount = 0;
  if (discountRaw) {
    if (mode === "percent") {
      const pct = Number(discountRaw.replace(",", "."));
      discount = Number.isFinite(pct) ? Math.round(subtotal * Math.min(Math.max(pct, 0), 100) / 100) : 0;
    } else {
      discount = parseMoneyText(discountRaw);
    }
  }
  discount = Math.min(Math.max(discount, 0), subtotal);
  const total = subtotal - discount;
  const payment = $("sale-payment").value;
  const received = getMoney($("sale-received"));
  const change = payment === "especie" ? received - total : 0;
  const installments = payment === "credito" ? Number($("sale-installments").value) || 1 : 1;
  return { product, qty, unitPrice, subtotal, discount, total, payment, received, change, installments };
}

function updateSaleSummary() {
  const c = calcSale();
  $("sale-cash-fields").hidden = c.payment !== "especie";
  $("sale-credit-fields").hidden = c.payment !== "credito";
  $("sale-fiado-note").hidden = c.payment !== "fiado";
  if (c.payment === "especie") {
    $("sale-change").textContent = c.change >= 0 ? fmtBRL(c.change) : `faltam ${fmtBRL(-c.change)}`;
    $("sale-change-box").style.borderColor = c.change < 0 && c.received > 0 ? "var(--danger)" : "";
  }
  if (c.payment === "credito") {
    $("sale-installment-value").textContent = fmtBRL(Math.round(c.total / (c.installments || 1)));
  }
  $("sale-summary").innerHTML = c.product
    ? `<div class="kv"><span>${esc(productLabel(c.product))} × ${c.qty}</span><strong>${fmtBRL(c.subtotal)}</strong></div>
       ${c.discount ? `<div class="kv"><span>Desconto</span><strong>− ${fmtBRL(c.discount)}</strong></div>` : ""}
       <div class="kv"><span>Total (${esc(PAYMENT_LABELS[c.payment])}${c.payment === "credito" && c.installments ? ` ${c.installments}x de ${fmtBRL(Math.round(c.total / c.installments))}` : ""})</span>
       <strong class="positive">${fmtBRL(c.total)}</strong></div>
       <div class="kv"><span class="muted">Estoque após a venda</span><span>${(c.product.stock || 0) - c.qty} un.</span></div>`
    : `<span class="muted">Escolha uma peça para ver o resumo da venda.</span>`;
}

function startSaleForProduct(id) {
  showView("vender");
  renderSaleFormOptions();
  $("sale-product").value = id;
  const p = productById(id);
  if (p) setMoney($("sale-unit-price"), p.price_cents);
  $("sale-qty").value = 1;
  showFormError("sale-error", "");
  updateSaleSummary();
}

async function handleSaleSubmit(ev) {
  ev.preventDefault();
  showFormError("sale-error", "");
  const c = calcSale();
  const customerId = $("sale-customer").value || null;
  const freeName = $("sale-customer-name").value.trim();
  const customerName = customerId
    ? (customerById(customerId) || {}).name || freeName
    : freeName;

  if (!c.product) return showFormError("sale-error", "Escolha a peça que foi vendida.");
  if (c.qty < 1) return showFormError("sale-error", "A quantidade precisa ser pelo menos 1.");
  if (c.qty > (c.product.stock || 0))
    return showFormError("sale-error", `Estoque insuficiente: só há ${c.product.stock || 0} unidade(s) dessa peça.`);
  if (c.unitPrice <= 0) return showFormError("sale-error", "Informe o preço unitário da venda.");
  if (c.total < 0) return showFormError("sale-error", "O desconto não pode ser maior que o total.");
  if (c.payment === "fiado" && !customerName)
    return showFormError("sale-error", "Venda fiado exige um cliente: escolha um cadastrado ou preencha o nome.");
  if (c.payment === "especie" && c.received < c.total)
    return showFormError("sale-error", `Valor recebido menor que o total: faltam ${fmtBRL(c.total - c.received)}. Confira o dinheiro ou ajuste o pagamento.`);

  await withBusy("sale-save", $("sale-submit"), async () => {
    let sale = null;
    try {
      // Confere o estoque atual no banco (o outro usuário pode ter vendido)
      const { data: fresh, error: freshErr } = await state.supabase
        .from("products").select("stock,cost_cents").eq("id", c.product.id).single();
      if (freshErr) throw freshErr;
      if (c.qty > (fresh.stock || 0)) {
        showFormError("sale-error", `Estoque insuficiente agora: restam ${fresh.stock || 0} unidade(s). Atualize e tente de novo.`);
        await loadData();
        return;
      }
      sale = await dbInsert("sales", {
        product_id: c.product.id,
        customer_id: customerId,
        customer_name: customerName || "Cliente avulso",
        qty: c.qty,
        unit_price_cents: c.unitPrice,
        discount_cents: c.discount,
        total_cents: c.total,
        cost_cents: (fresh.cost_cents || 0) * c.qty,
        payment_method: c.payment,
        received_cents: c.payment === "especie" ? c.received : null,
        change_cents: c.payment === "especie" ? c.change : null,
        installments: c.installments,
        paid: c.payment !== "fiado",
        sold_at: new Date().toISOString(),
      });
      await dbUpdate("products", c.product.id, { stock: (fresh.stock || 0) - c.qty });
      const trocoMsg = c.payment === "especie" ? ` Troco: ${fmtBRL(c.change)}.` : "";
      const fiadoMsg = c.payment === "fiado" ? ` Ficou no fiado de ${customerName}.` : "";
      toast(`Venda registrada: ${fmtBRL(c.total)} (${PAYMENT_LABELS[c.payment]}).${trocoMsg}${fiadoMsg}`);
      // Limpa só os campos da venda concluída
      $("sale-qty").value = 1;
      $("sale-discount").value = "";
      setMoney($("sale-received"), 0);
      $("sale-customer-name").value = "";
      $("sale-customer").value = "";
      await loadData();
    } catch (err) {
      if (sale) { // venda entrou mas a baixa falhou: desfaz para não bagunçar o estoque
        try { await dbDelete("sales", sale.id); } catch (_) { /* mantém erro original */ }
      }
      showFormError("sale-error", friendlyError(err));
    }
  });
}

async function cancelSale(id) {
  const s = state.sales.find((x) => x.id === id);
  if (!s) return;
  const p = productById(s.product_id);
  if (!confirm(`Cancelar esta venda de ${fmtBRL(s.total_cents)}? ${p ? `As ${s.qty} unidade(s) voltam para o estoque.` : ""}`)) return;
  try {
    if (p) await dbUpdate("products", p.id, { stock: (p.stock || 0) + (s.qty || 0) });
    try {
      await dbDelete("sales", id);
    } catch (err) {
      if (p) await dbUpdate("products", p.id, { stock: p.stock || 0 }); // desfaz a devolução
      throw err;
    }
    toast("Venda cancelada e estoque devolvido.");
    await loadData();
  } catch (err) { toast(friendlyError(err), true); }
}

async function markSalePaid(id) {
  try {
    await dbUpdate("sales", id, { paid: true });
    toast("Fiado marcado como pago. 💚");
    await loadData();
  } catch (err) { toast(friendlyError(err), true); }
}

/* ---------- caixa ---------- */
function renderCash() {
  const paidSales = state.sales.filter((s) => s.paid).reduce((a, s) => a + (s.total_cents || 0), 0);
  const entradas = state.cash_movements.filter((m) => m.kind === "entrada").reduce((a, m) => a + (m.amount_cents || 0), 0);
  const saidas = state.cash_movements.filter((m) => m.kind === "saida").reduce((a, m) => a + (m.amount_cents || 0), 0);
  const paidExpenses = state.expenses.filter((e) => e.paid).reduce((a, e) => a + (e.amount_cents || 0), 0);
  const balance = paidSales + entradas - paidExpenses - saidas;
  const month = todayLocal().slice(0, 7);
  const monthPaid = salesInMonth(month).filter((s) => s.paid);
  const monthReceived = monthPaid.reduce((a, s) => a + (s.total_cents || 0), 0);
  const monthExpenses = state.expenses
    .filter((e) => e.paid && monthKeyOf(e.paid_at || e.created_at) === month)
    .reduce((a, e) => a + (e.amount_cents || 0), 0);
  const toPay = state.expenses.filter((e) => !e.paid).reduce((a, e) => a + (e.amount_cents || 0), 0);
  const fiado = state.sales.filter((s) => !s.paid).reduce((a, s) => a + (s.total_cents || 0), 0);

  $("cash-cards").innerHTML = `
    <div class="card highlight"><div class="label">Saldo do caixa</div>
      <div class="value ${balance < 0 ? "negative" : "positive"}">${fmtBRL(balance)}</div>
      <div class="sub">Vendas pagas + entradas − despesas pagas − saídas</div></div>
    <div class="card"><div class="label">Recebido no mês</div><div class="value">${fmtBRL(monthReceived)}</div>
      <div class="sub">${monthPaid.length} venda(s) paga(s)</div></div>
    <div class="card"><div class="label">Despesas pagas no mês</div><div class="value">${fmtBRL(monthExpenses)}</div></div>
    <div class="card"><div class="label">Contas a pagar</div><div class="value">${fmtBRL(toPay)}</div></div>
    <div class="card"><div class="label">Fiado a receber</div><div class="value">${fmtBRL(fiado)}</div></div>`;

  const byMethod = { especie: 0, pix: 0, credito: 0 };
  monthPaid.forEach((s) => { if (s.payment_method in byMethod) byMethod[s.payment_method] += s.total_cents || 0; });
  $("cash-by-method").innerHTML =
    Object.entries(byMethod).map(([method, total]) =>
      `<div class="kv"><span>${PAYMENT_LABELS[method]}</span><strong>${fmtBRL(total)}</strong></div>`).join("") +
    `<div class="kv"><span>Fiado em aberto (ainda não recebido)</span><strong>${fmtBRL(fiado)}</strong></div>`;

  const today = todayLocal();
  $("expense-list").innerHTML = state.expenses.length ? state.expenses.map((e) => {
    const overdue = !e.paid && e.due_date && e.due_date < today;
    return `<div class="item">
      <div class="item-main">
        <strong>${esc(e.description)}</strong>
        <span class="muted small">${esc(e.category || "Sem categoria")}${e.supplier ? ` · ${esc(e.supplier)}` : ""}
        ${e.due_date ? ` · vence ${fmtDate(e.due_date)}` : ""}
        ${e.paid ? ` · <span class="badge">paga${e.paid_at ? ` em ${fmtDate(e.paid_at)}` : ""}</span>`
          : overdue ? ' · <span class="badge badge-danger">vencida</span>' : ' · <span class="badge badge-warn">a pagar</span>'}</span>
      </div>
      <div class="item-actions">
        <strong>${fmtBRL(e.amount_cents)}</strong>
        <button class="btn btn-sm ${e.paid ? "" : "btn-primary"}" type="button" data-action="toggle-expense-paid" data-id="${e.id}">
          ${e.paid ? "Desfazer baixa" : "Pagar / dar baixa"}</button>
        <button class="btn btn-sm" type="button" data-action="edit-expense" data-id="${e.id}">Editar</button>
        <button class="btn btn-sm btn-danger" type="button" data-action="delete-expense" data-id="${e.id}">Excluir</button>
      </div>
    </div>`;
  }).join("")
    : emptyState("🧾", "Nenhuma despesa ou conta cadastrada.");

  $("movement-list").innerHTML = state.cash_movements.length ? state.cash_movements.map((m) => `
    <div class="item">
      <div class="item-main">
        <strong>${esc(m.description)}</strong>
        <span class="muted small">${fmtDateTime(m.created_at)} ·
        <span class="badge ${m.kind === "entrada" ? "" : "badge-danger"}">${m.kind === "entrada" ? "entrada" : "saída"}</span></span>
      </div>
      <div class="item-actions">
        <strong class="${m.kind === "entrada" ? "positive" : "negative"}">${m.kind === "entrada" ? "+" : "−"} ${fmtBRL(m.amount_cents)}</strong>
        <button class="btn btn-sm" type="button" data-action="edit-movement" data-id="${m.id}">Editar</button>
        <button class="btn btn-sm btn-danger" type="button" data-action="delete-movement" data-id="${m.id}">Excluir</button>
      </div>
    </div>`).join("")
    : emptyState("💸", "Nenhuma entrada ou saída avulsa ainda.");
}

function openExpenseForm(expense = null) {
  showFormError("expense-error", "");
  $("expense-form").reset();
  $("expense-id").value = expense ? expense.id : "";
  $("expense-modal-title").textContent = expense ? "Editar despesa" : "Nova despesa";
  $("expense-description").value = expense ? expense.description || "" : "";
  $("expense-category").value = expense ? expense.category || "" : "";
  $("expense-supplier").value = expense ? expense.supplier || "" : "";
  setMoney($("expense-amount"), expense ? expense.amount_cents : 0);
  $("expense-due").value = expense ? expense.due_date || "" : "";
  $("expense-paid").checked = expense ? !!expense.paid : false;
  $("expense-paid-at").value = expense ? expense.paid_at || "" : todayLocal();
  $("expense-paid-at-wrap").hidden = !$("expense-paid").checked;
  syncChips("expense-category-chips", "expense-category");
  openModal("expense-modal");
}
async function handleExpenseSubmit(ev) {
  ev.preventDefault();
  showFormError("expense-error", "");
  const description = $("expense-description").value.trim();
  const amount = getMoney($("expense-amount"));
  if (!description) return showFormError("expense-error", "Descreva a despesa (ex.: fornecedor, frete).");
  if (amount <= 0) return showFormError("expense-error", "Informe o valor da despesa (maior que zero).");
  const paid = $("expense-paid").checked;
  const payload = {
    description,
    category: $("expense-category").value.trim() || null,
    supplier: $("expense-supplier").value.trim() || null,
    amount_cents: amount,
    due_date: $("expense-due").value || null,
    paid,
    paid_at: paid ? ($("expense-paid-at").value || todayLocal()) : null,
  };
  await withBusy("expense-save", $("expense-submit"), async () => {
    try {
      const id = $("expense-id").value;
      if (id) await dbUpdate("expenses", id, payload);
      else await dbInsert("expenses", payload);
      closeModal("expense-modal");
      toast("Despesa salva!");
      await loadData();
    } catch (err) { showFormError("expense-error", friendlyError(err)); }
  });
}
async function toggleExpensePaid(id) {
  const e = state.expenses.find((x) => x.id === id);
  if (!e) return;
  try {
    await dbUpdate("expenses", id, e.paid
      ? { paid: false, paid_at: null }
      : { paid: true, paid_at: todayLocal() });
    toast(e.paid ? "Baixa desfeita: conta voltou para “a pagar”." : "Conta marcada como paga. ✅");
    await loadData();
  } catch (err) { toast(friendlyError(err), true); }
}

function openMovementForm(movement = null) {
  showFormError("movement-error", "");
  $("movement-form").reset();
  $("movement-id").value = movement ? movement.id : "";
  $("movement-modal-title").textContent = movement ? "Editar lançamento" : "Novo lançamento";
  $("movement-kind").value = movement ? movement.kind : "entrada";
  $("movement-description").value = movement ? movement.description || "" : "";
  setMoney($("movement-amount"), movement ? movement.amount_cents : 0);
  openModal("movement-modal");
}
async function handleMovementSubmit(ev) {
  ev.preventDefault();
  showFormError("movement-error", "");
  const description = $("movement-description").value.trim();
  const amount = getMoney($("movement-amount"));
  if (!description) return showFormError("movement-error", "Descreva o lançamento.");
  if (amount <= 0) return showFormError("movement-error", "Informe o valor (maior que zero).");
  const payload = { kind: $("movement-kind").value, description, amount_cents: amount };
  await withBusy("movement-save", $("movement-submit"), async () => {
    try {
      const id = $("movement-id").value;
      if (id) await dbUpdate("cash_movements", id, payload);
      else await dbInsert("cash_movements", payload);
      closeModal("movement-modal");
      toast("Lançamento salvo!");
      await loadData();
    } catch (err) { showFormError("movement-error", friendlyError(err)); }
  });
}

/* ---------- clientes, fiados e encomendas ---------- */
function renderCustomers() {
  const q = normalize($("customer-search").value);
  const list = state.customers.filter((c) =>
    !q || normalize(`${c.name} ${c.contact || ""}`).includes(q));
  $("customer-list").innerHTML = list.length ? list.map((c) => {
    const debt = state.sales
      .filter((s) => !s.paid && (s.customer_id === c.id || (!s.customer_id && normalize(s.customer_name) === normalize(c.name))))
      .reduce((a, s) => a + (s.total_cents || 0), 0);
    return `<div class="item">
      <div class="item-main">
        <strong>${esc(c.name)}</strong>
        <span class="muted small">${esc(c.contact || "Sem contato")}${c.notes ? ` · ${esc(c.notes)}` : ""}</span><br>
        ${debt ? `<span class="badge badge-warn">deve ${fmtBRL(debt)} no fiado</span>` : `<span class="badge badge-muted">sem fiado em aberto</span>`}
      </div>
      <div class="item-actions">
        <button class="btn btn-sm" type="button" data-action="edit-customer" data-id="${c.id}">Editar</button>
        <button class="btn btn-sm btn-danger" type="button" data-action="delete-customer" data-id="${c.id}">Excluir</button>
      </div>
    </div>`;
  }).join("")
    : emptyState("👥", q ? "Nenhum cliente encontrado para essa busca." : "Nenhum cliente cadastrado ainda.");
}

function renderFiados() {
  const fiados = state.sales.filter((s) => !s.paid);
  $("fiado-list").innerHTML = fiados.length ? fiados.map((s) => {
    const p = productById(s.product_id);
    return `<div class="item">
      <div class="item-main">
        <strong>${esc(s.customer_name || "Cliente")}</strong>
        <span class="muted small">${esc(p ? productLabel(p) : "Peça removida")} × ${s.qty || 1} · desde ${fmtDate(s.sold_at || s.created_at)}</span>
      </div>
      <div class="item-actions">
        <strong>${fmtBRL(s.total_cents)}</strong>
        <button class="btn btn-sm btn-primary" type="button" data-action="pay-sale" data-id="${s.id}">Pagou</button>
      </div>
    </div>`;
  }).join("")
    : emptyState("💚", "Nenhum fiado em aberto. Todo mundo em dia!");
}

function renderOrders() {
  const today = todayLocal();
  $("order-list").innerHTML = state.orders.length ? state.orders.map((o) => {
    const remaining = Math.max(0, (o.total_cents || 0) - (o.deposit_cents || 0));
    const overdue = o.status === "pendente" && o.due_date && o.due_date < today;
    const badgeClass = o.status === "entregue" ? "" : o.status === "cancelada" ? "badge-muted" : overdue ? "badge-danger" : "badge-warn";
    return `<div class="item">
      <div class="item-main">
        <strong>${esc(o.customer_name)} — ${esc(o.description)}</strong>
        <span class="muted small">Total ${fmtBRL(o.total_cents)} · sinal ${fmtBRL(o.deposit_cents)} ·
        falta <strong>${fmtBRL(remaining)}</strong>${o.due_date ? ` · prazo ${fmtDate(o.due_date)}` : ""}</span><br>
        <span class="badge ${badgeClass}">${ORDER_STATUS_LABELS[o.status] || o.status}${overdue ? " · atrasada" : ""}</span>
      </div>
      <div class="item-actions">
        ${o.status === "pendente" ? `<button class="btn btn-sm btn-primary" type="button" data-action="deliver-order" data-id="${o.id}">Entregue</button>` : ""}
        <button class="btn btn-sm" type="button" data-action="edit-order" data-id="${o.id}">Editar</button>
        <button class="btn btn-sm btn-danger" type="button" data-action="delete-order" data-id="${o.id}">Excluir</button>
      </div>
    </div>`;
  }).join("")
    : emptyState("📦", "Nenhuma encomenda registrada.");
}

function openCustomerForm(customer = null) {
  showFormError("customer-error", "");
  $("customer-form").reset();
  $("customer-id").value = customer ? customer.id : "";
  $("customer-modal-title").textContent = customer ? "Editar cliente" : "Novo cliente";
  $("customer-name").value = customer ? customer.name || "" : "";
  $("customer-contact").value = customer ? customer.contact || "" : "";
  $("customer-notes").value = customer ? customer.notes || "" : "";
  openModal("customer-modal");
}
async function handleCustomerSubmit(ev) {
  ev.preventDefault();
  showFormError("customer-error", "");
  const name = $("customer-name").value.trim();
  if (!name) return showFormError("customer-error", "Informe o nome do cliente.");
  const payload = {
    name,
    contact: $("customer-contact").value.trim() || null,
    notes: $("customer-notes").value.trim() || null,
  };
  await withBusy("customer-save", $("customer-submit"), async () => {
    try {
      const id = $("customer-id").value;
      if (id) await dbUpdate("customers", id, payload);
      else await dbInsert("customers", payload);
      closeModal("customer-modal");
      toast("Cliente salvo!");
      await loadData();
    } catch (err) { showFormError("customer-error", friendlyError(err)); }
  });
}

function updateOrderRemaining() {
  const total = getMoney($("order-total"));
  const deposit = getMoney($("order-deposit"));
  $("order-remaining").innerHTML = total
    ? `Falta receber: <strong class="${deposit > total ? "negative" : "positive"}">${fmtBRL(Math.max(0, total - deposit))}</strong>${deposit > total ? ' <span class="muted">(sinal maior que o total!)</span>' : ""}`
    : "Falta receber: <strong>—</strong>";
}
function openOrderForm(order = null) {
  showFormError("order-error", "");
  $("order-form").reset();
  $("order-id").value = order ? order.id : "";
  $("order-modal-title").textContent = order ? "Editar encomenda" : "Nova encomenda";
  $("order-customer").value = order ? order.customer_name || "" : "";
  $("order-description").value = order ? order.description || "" : "";
  setMoney($("order-total"), order ? order.total_cents : 0);
  setMoney($("order-deposit"), order ? order.deposit_cents : 0);
  $("order-due").value = order ? order.due_date || "" : "";
  $("order-status").value = order ? order.status : "pendente";
  updateOrderRemaining();
  openModal("order-modal");
}
async function handleOrderSubmit(ev) {
  ev.preventDefault();
  showFormError("order-error", "");
  const customer = $("order-customer").value.trim();
  const description = $("order-description").value.trim();
  const total = getMoney($("order-total"));
  const deposit = getMoney($("order-deposit"));
  if (!customer) return showFormError("order-error", "Informe o nome do cliente da encomenda.");
  if (!description) return showFormError("order-error", "Descreva o que foi encomendado.");
  if (total <= 0) return showFormError("order-error", "Informe o valor total da encomenda.");
  if (deposit > total) return showFormError("order-error", "O sinal não pode ser maior que o valor total.");
  const payload = {
    customer_name: customer, description,
    total_cents: total, deposit_cents: deposit,
    due_date: $("order-due").value || null,
    status: $("order-status").value,
  };
  await withBusy("order-save", $("order-submit"), async () => {
    try {
      const id = $("order-id").value;
      if (id) await dbUpdate("orders", id, payload);
      else await dbInsert("orders", payload);
      closeModal("order-modal");
      toast("Encomenda salva!");
      await loadData();
    } catch (err) { showFormError("order-error", friendlyError(err)); }
  });
}

async function deleteRecord(table, id, label) {
  if (!confirm(`Excluir ${label}? Essa ação não pode ser desfeita.`)) return;
  try {
    await dbDelete(table, id);
    toast("Registro excluído.");
    await loadData();
  } catch (err) { toast(friendlyError(err), true); }
}

/* ---------- backup automático (bucket privado "backups") ---------- */
function backupFileName(reason, date = new Date()) {
  const stamp = date.toISOString().replace(/[:.]/g, "-");
  return `backup-${stamp}-${reason}.json`;
}
function backupDateOf(file) {
  if (file && file.created_at) return new Date(file.created_at);
  const m = String((file && file.name) || "").match(/^backup-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z/);
  return m ? new Date(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`) : null;
}
function backupReasonOf(name) {
  const m = String(name || "").match(/-(alteracao|diario|manual|antes-de-restaurar|restauracao|importacao)\.json$/);
  return m ? BACKUP_REASON_LABELS[m[1]] : "automático";
}
function fmtBytes(bytes) {
  const n = Number(bytes) || 0;
  if (!n) return "";
  return n < 1024 ? `${n} B` : n < 1024 * 1024
    ? `${(n / 1024).toFixed(1).replace(".", ",")} KB`
    : `${(n / (1024 * 1024)).toFixed(1).replace(".", ",")} MB`;
}
function setBackupStatus(status, error = "") {
  state.backup.status = status;
  state.backup.error = error;
  renderBackupPanel();
}
function renderBackupPanel() {
  const statusEl = $("backup-auto-status");
  if (!statusEl) return;
  const b = state.backup;
  statusEl.textContent = b.error ? `${b.status} ${b.error}` : b.status;
  $("backup-last").textContent = b.lastAt
    ? `Última cópia: ${fmtDateTime(b.lastAt.toISOString())} · ${b.copies.length} cópia(s) guardada(s), máximo ${BACKUP_MAX_COPIES}.`
    : "Nenhuma cópia automática ainda.";
  const list = $("backup-copies");
  list.innerHTML = b.copies.length ? b.copies.map((f) => {
    const d = backupDateOf(f);
    const size = f.metadata && f.metadata.size;
    return `<div class="item">
      <div class="item-main">
        <strong>${d ? fmtDateTime(d.toISOString()) : esc(f.name)}</strong>
        <span class="muted small">Backup ${esc(backupReasonOf(f.name))}${size ? ` · ${fmtBytes(size)}` : ""}</span>
      </div>
      <div class="item-actions">
        <button class="btn btn-sm" type="button" data-action="backup-download" data-id="${esc(f.name)}">Baixar</button>
        <button class="btn btn-sm btn-primary" type="button" data-action="backup-restore" data-id="${esc(f.name)}">Restaurar</button>
      </div>
    </div>`;
  }).join("")
    : emptyState("⛨", "Nenhuma cópia automática ainda. Ela aparece aqui após a primeira alteração ou pelo botão acima.");
}
async function listBackupCopies() {
  const { data, error } = await state.supabase.storage.from(BACKUP_BUCKET)
    .list("", { limit: 100, sortBy: { column: "created_at", order: "desc" } });
  if (error) throw error;
  const copies = (data || []).filter((f) => f.name && f.name.endsWith(".json"));
  copies.sort((a, b2) => (backupDateOf(b2) || 0) - (backupDateOf(a) || 0));
  state.backup.copies = copies;
  state.backup.lastAt = copies.length ? backupDateOf(copies[0]) : null;
  return copies;
}
async function refreshBackupCopies() {
  if (!state.supabase || !state.user) return;
  try {
    await listBackupCopies();
    if (!state.backup.running && !state.backup.timer) {
      setBackupStatus("Backup automático ativo.");
    } else renderBackupPanel();
  } catch (err) {
    setBackupStatus("Backup automático ativo, mas não consegui listar as cópias.",
      `(${friendlyError(err)})`);
  }
}
async function fetchAllTables() {
  const results = await Promise.all(TABLES.map((t) => state.supabase.from(t).select("*")));
  const tables = {};
  results.forEach((res, i) => {
    if (res.error) throw res.error;
    tables[TABLES[i]] = res.data || [];
  });
  return tables;
}
async function createBackupSnapshot(reason) {
  const tables = await fetchAllTables();
  const now = new Date();
  const snapshot = {
    app: "district-wear", version: 2, exported_at: now.toISOString(), reason,
    counts: Object.fromEntries(TABLES.map((t) => [t, tables[t].length])),
    tables,
  };
  const name = backupFileName(reason, now);
  const blob = new Blob([JSON.stringify(snapshot)], { type: "application/json" });
  const { error } = await state.supabase.storage.from(BACKUP_BUCKET)
    .upload(name, blob, { contentType: "application/json", upsert: false });
  if (error) throw error;
  // Poda: mantém só as últimas 50 cópias.
  const copies = await listBackupCopies();
  if (copies.length > BACKUP_MAX_COPIES) {
    const old = copies.slice(BACKUP_MAX_COPIES).map((f) => f.name);
    const { error: removeError } = await state.supabase.storage.from(BACKUP_BUCKET).remove(old);
    if (removeError) console.warn("Backup: não consegui apagar cópias antigas.", removeError);
    else await listBackupCopies();
  }
  return name;
}
async function runAutoBackup(reason) {
  if (!state.supabase || !state.user) return false;
  if (state.backup.running) { state.backup.pendingReason = reason; return false; }
  state.backup.running = true;
  setBackupStatus("Backup automático ativo. Fazendo cópia de segurança…");
  try {
    await createBackupSnapshot(reason);
    setBackupStatus("Backup automático ativo. Cópia de segurança feita.");
    return true;
  } catch (err) {
    console.warn("Backup automático falhou (a loja continua funcionando).", err);
    setBackupStatus("Backup automático ativo, mas a última cópia falhou.",
      `(${friendlyError(err)})`);
    return false;
  } finally {
    state.backup.running = false;
    if (state.backup.pendingReason) {
      const next = state.backup.pendingReason;
      state.backup.pendingReason = null;
      scheduleAutoBackup(next);
    }
  }
}
function scheduleAutoBackup(reason = "alteracao") {
  if (!state.supabase || !state.user || state.backup.suppress) return;
  clearTimeout(state.backup.timer);
  setBackupStatus("Backup automático ativo. Alterações recentes serão copiadas em instantes…");
  state.backup.timer = setTimeout(() => {
    state.backup.timer = null;
    runAutoBackup(reason);
  }, BACKUP_DEBOUNCE_MS);
}
async function initAutoBackup() {
  try {
    const copies = await listBackupCopies();
    renderBackupPanel();
    const last = copies.length ? backupDateOf(copies[0]) : null;
    if (!last || (Date.now() - last.getTime()) > BACKUP_DAILY_MS) {
      runAutoBackup("diario");
    } else {
      setBackupStatus("Backup automático ativo.");
    }
  } catch (err) {
    console.warn("Backup automático: não consegui verificar as cópias ao abrir.", err);
    setBackupStatus("Backup automático ativo, mas não consegui verificar as cópias.",
      `(${friendlyError(err)})`);
  }
}
async function downloadBackupCopy(name) {
  try {
    const { data, error } = await state.supabase.storage.from(BACKUP_BUCKET).download(name);
    if (error) throw error;
    const url = URL.createObjectURL(data);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    toast("Cópia de backup baixada!");
  } catch (err) { toast(friendlyError(err), true); }
}
async function restoreBackupCopy(name) {
  if (!confirm("Restaurar esta cópia?\n\nTodos os dados atuais da loja serão substituídos pelos dados da cópia. Antes, faço um backup do estado atual, para dar para voltar atrás.")) return;
  setLoading(true);
  try {
    const { data, error } = await state.supabase.storage.from(BACKUP_BUCKET).download(name);
    if (error) throw error;
    const parsed = JSON.parse(await data.text());
    const tables = parsed && parsed.tables ? parsed.tables : null;
    if (!tables || typeof tables !== "object") throw new Error("Essa cópia não tem o formato esperado de backup.");
    clearTimeout(state.backup.timer);
    state.backup.timer = null;
    const saved = await runAutoBackup("antes-de-restaurar");
    if (!saved) throw new Error("Não consegui guardar o estado atual antes de restaurar, então parei por segurança.");
    state.backup.suppress = true;
    try {
      // Apaga na ordem segura para as chaves estrangeiras (vendas primeiro).
      for (const table of ["sales", "orders", "expenses", "cash_movements", "products", "customers"]) {
        const { error: delError } = await state.supabase.from(table).delete().not("id", "is", null);
        if (delError) throw delError;
      }
      for (const table of TABLES) {
        const rows = (Array.isArray(tables[table]) ? tables[table] : [])
          .filter((r) => r && typeof r === "object" && r.id);
        for (let i = 0; i < rows.length; i += 200) {
          const { error: insError } = await state.supabase.from(table).insert(rows.slice(i, i + 200));
          if (insError) throw insError;
        }
      }
    } finally {
      state.backup.suppress = false;
    }
    await loadData();
    await refreshBackupCopies();
    scheduleAutoBackup("restauracao");
    toast("Backup restaurado! A loja voltou para o estado da cópia.");
  } catch (err) {
    toast(friendlyError(err), true);
    await loadData();
  } finally {
    setLoading(false);
  }
}

/* ---------- backup manual (exportar / importar) ---------- */
async function exportBackup() {
  await withBusy("export", $("btn-export"), async () => {
    await loadData(); // garante dados fresquinhos
    const backup = {
      app: "district-wear",
      version: 1,
      exported_at: new Date().toISOString(),
      tables: Object.fromEntries(TABLES.map((t) => [t, state[t]])),
    };
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `district-wear-backup-${todayLocal()}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    toast("Backup baixado! Guarde o arquivo em local seguro.");
  });
}

async function importBackup(file) {
  const status = $("import-status");
  let parsed;
  try {
    parsed = JSON.parse(await file.text());
  } catch (_) {
    status.textContent = "";
    toast("Esse arquivo não é um JSON válido de backup.", true);
    return;
  }
  const tables = parsed && parsed.tables ? parsed.tables : parsed;
  if (!tables || typeof tables !== "object") {
    toast("Não reconheci o formato desse backup.", true);
    return;
  }
  const counts = TABLES.map((t) => `${t}: ${Array.isArray(tables[t]) ? tables[t].length : 0}`).join(" · ");
  const total = TABLES.reduce((a, t) => a + (Array.isArray(tables[t]) ? tables[t].length : 0), 0);
  if (!total) { toast("O backup não tem nenhum registro para importar.", true); return; }
  if (!confirm(`Importar ${total} registro(s)?\n${counts}\n\nRegistros com o mesmo ID serão atualizados; os demais serão adicionados. Nada será apagado.`)) {
    status.textContent = "Importação cancelada.";
    return;
  }
  setLoading(true);
  const report = [];
  try {
    for (const table of TABLES) { // ordem respeita as chaves estrangeiras
      const rows = Array.isArray(tables[table]) ? tables[table] : [];
      if (!rows.length) continue;
      const clean = rows
        .filter((r) => r && typeof r === "object")
        .map((r) => ({ ...r, id: r.id || (crypto.randomUUID ? crypto.randomUUID() : undefined) }));
      let done = 0;
      for (let i = 0; i < clean.length; i += 200) {
        const chunk = clean.slice(i, i + 200);
        const { error } = await state.supabase.from(table).upsert(chunk, { onConflict: "id" });
        if (error) throw new Error(`${table}: ${friendlyError(error)}`);
        done += chunk.length;
      }
      report.push(`${table} (${done})`);
    }
    status.textContent = `Importação concluída: ${report.join(", ")}.`;
    toast("Backup importado com sucesso!");
    await loadData();
    scheduleAutoBackup("importacao");
  } catch (err) {
    status.textContent = report.length
      ? `Importação parcial (${report.join(", ")}). Parou em: ${friendlyError(err)}`
      : "";
    toast(friendlyError(err), true);
    await loadData();
  } finally {
    setLoading(false);
  }
}

/* ---------- eventos ---------- */
function bindEvents() {
  $("login-form").addEventListener("submit", handleLogin);
  $("btn-logout").addEventListener("click", handleLogout);
  $("btn-refresh").addEventListener("click", async () => {
    await loadData(true);
    toast("Dados atualizados.");
  });
  document.querySelectorAll(".bottom-nav button").forEach((b) =>
    b.addEventListener("click", () => showView(b.dataset.view)));

  // modais: fechar pelo botão, pelo fundo ou com Esc
  document.querySelectorAll("[data-close]").forEach((b) =>
    b.addEventListener("click", () => closeModal(b.dataset.close)));
  document.querySelectorAll(".modal-backdrop").forEach((backdrop) =>
    backdrop.addEventListener("click", (ev) => { if (ev.target === backdrop) backdrop.hidden = true; }));
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") document.querySelectorAll(".modal-backdrop").forEach((m) => { m.hidden = true; });
  });

  // estoque / peça
  $("btn-new-product").addEventListener("click", () => openProductForm());
  $("stock-search").addEventListener("input", renderStock);
  $("product-form").addEventListener("submit", handleProductSubmit);
  $("product-cost").addEventListener("moneychange", updateProductMargin);
  $("product-price").addEventListener("moneychange", updateProductMargin);
  $("product-photo-gallery").addEventListener("change", (ev) => {
    if (ev.target.files && ev.target.files[0]) acceptPhotoBlob(ev.target.files[0], "galeria");
  });
  $("product-photo-camera").addEventListener("change", (ev) => {
    if (ev.target.files && ev.target.files[0]) acceptPhotoBlob(ev.target.files[0], "câmera");
  });
  $("btn-paste-photo").addEventListener("click", pastePhotoFromClipboard);
  $("btn-photo-from-url").addEventListener("click", photoFromUrl);
  $("btn-remove-photo").addEventListener("click", () => {
    state.photo.blob = null;
    state.photo.previewUrl = null;
    state.photo.removed = true;
    showPhotoPreview(null);
    setPhotoStatus("Foto removida. Ela sai do armazenamento ao salvar a peça.");
  });
  document.addEventListener("paste", (ev) => {
    if ($("product-modal").hidden) return;
    const items = ev.clipboardData ? [...ev.clipboardData.items] : [];
    const imageItem = items.find((i) => i.type.startsWith("image/"));
    if (imageItem) {
      ev.preventDefault();
      acceptPhotoBlob(imageItem.getAsFile(), "colada");
    }
  });

  // catálogo
  $("catalog-search").addEventListener("input", renderCatalog);
  $("catalog-category").addEventListener("change", renderCatalog);
  $("catalog-only-available").addEventListener("change", renderCatalog);
  $("btn-copy-catalog").addEventListener("click", copyCatalogText);

  // venda
  $("sale-form").addEventListener("submit", handleSaleSubmit);
  $("sale-product").addEventListener("change", () => {
    const p = productById($("sale-product").value);
    if (p) setMoney($("sale-unit-price"), p.price_cents);
    updateSaleSummary();
  });
  ["sale-qty", "sale-discount", "sale-discount-mode", "sale-payment", "sale-installments"]
    .forEach((id) => $(id).addEventListener("input", updateSaleSummary));
  ["sale-unit-price", "sale-received"]
    .forEach((id) => $(id).addEventListener("moneychange", updateSaleSummary));

  // caixa
  $("btn-new-expense").addEventListener("click", () => openExpenseForm());
  $("expense-form").addEventListener("submit", handleExpenseSubmit);
  $("expense-paid").addEventListener("change", (ev) => {
    $("expense-paid-at-wrap").hidden = !ev.target.checked;
    if (ev.target.checked && !$("expense-paid-at").value) $("expense-paid-at").value = todayLocal();
  });
  $("btn-new-movement").addEventListener("click", () => openMovementForm());
  $("movement-form").addEventListener("submit", handleMovementSubmit);

  // clientes / encomendas
  $("btn-new-customer").addEventListener("click", () => openCustomerForm());
  $("customer-search").addEventListener("input", renderCustomers);
  $("customer-form").addEventListener("submit", handleCustomerSubmit);
  $("btn-new-order").addEventListener("click", () => openOrderForm());
  $("order-form").addEventListener("submit", handleOrderSubmit);
  $("order-total").addEventListener("moneychange", updateOrderRemaining);
  $("order-deposit").addEventListener("moneychange", updateOrderRemaining);

  // backup
  $("btn-backup-now").addEventListener("click", async () => {
    clearTimeout(state.backup.timer);
    state.backup.timer = null;
    const ok = await runAutoBackup("manual");
    toast(ok ? "Backup feito agora!" : "Não consegui fazer o backup agora. Veja o aviso na aba Backup.", !ok);
  });
  $("btn-export").addEventListener("click", exportBackup);
  $("import-file").addEventListener("change", async (ev) => {
    const file = ev.target.files && ev.target.files[0];
    ev.target.value = "";
    if (file) await importBackup(file);
  });

  // ações das listas (delegação)
  document.addEventListener("click", async (ev) => {
    const btn = ev.target.closest("[data-action]");
    if (!btn || btn.disabled) return;
    const { action, id } = btn.dataset;
    if (action === "sell-product") startSaleForProduct(id);
    else if (action === "edit-product") openProductForm(productById(id));
    else if (action === "delete-product") deleteProduct(id);
    else if (action === "pay-sale") markSalePaid(id);
    else if (action === "cancel-sale") cancelSale(id);
    else if (action === "edit-expense") openExpenseForm(state.expenses.find((e) => e.id === id));
    else if (action === "delete-expense") deleteRecord("expenses", id, "esta despesa");
    else if (action === "toggle-expense-paid") toggleExpensePaid(id);
    else if (action === "edit-movement") openMovementForm(state.cash_movements.find((m) => m.id === id));
    else if (action === "delete-movement") deleteRecord("cash_movements", id, "este lançamento");
    else if (action === "edit-customer") openCustomerForm(customerById(id));
    else if (action === "delete-customer") deleteRecord("customers", id, "este cliente");
    else if (action === "edit-order") openOrderForm(state.orders.find((o) => o.id === id));
    else if (action === "delete-order") deleteRecord("orders", id, "esta encomenda");
    else if (action === "backup-download") downloadBackupCopy(id);
    else if (action === "backup-restore") restoreBackupCopy(id);
    else if (action === "deliver-order") {
      try {
        await dbUpdate("orders", id, { status: "entregue" });
        toast("Encomenda marcada como entregue. 📦");
        await loadData();
      } catch (err) { toast(friendlyError(err), true); }
    }
  });
}

document.addEventListener("DOMContentLoaded", init);
