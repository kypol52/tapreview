// TapReview — админ-панель.
// Вход — через Supabase Auth (email + пароль). Все данные — через наш API /api/admin/,
// который проверяет, что вошёл именно администратор.

const SESSION_KEY = "tapreview_admin_session";

const CATEGORY_LABELS = {
  restaurant: "Ресторан / кафе",
  beauty: "Салон красоты",
  shop: "Магазин",
  hotel: "Отель",
  auto: "Автосервис",
  other: "Другое"
};

const state = {
  config: null,
  session: null,
  businesses: [],
  summary: {}, // id бизнеса → { page_views, clicks } за 30 дней
  editing: null, // бизнес, который сейчас открыт в форме (null = новый)
  groups: [],
  groupsLoaded: false,
  editingGroup: null, // группа, открытая в форме группы (null = новая)
  groupItems: [], // id заведений в форме группы, по порядку
  cards: [],
  cardsLoaded: false,
  cardStats: {}, // id карты → { page_views, clicks } за 30 дней
  cardFilter: "all",
  cardKind: "card",
  billingFilter: "all", // фильтр списка бизнесов по подписке
  orders: [],
  orderFilter: "open",
  editingCard: null,
  pendingCardCode: null, // карта, которую нужно открыть после загрузки (?card=КОД)
  tg: null, // состояние Telegram-бота (загружается один раз)
  appConfig: null // имя бота и приложения Mini App — для ссылок персонала в Telegram
};

const $ = (id) => document.getElementById(id);

// ================= Запуск =================

document.addEventListener("DOMContentLoaded", init);

async function init() {
  bindEvents();

  try {
    const response = await fetch("/api/config");
    state.config = await response.json();
  } catch {
    showLogin("Не удалось связаться с сервером. Обновите страницу.");
    return;
  }

  state.session = loadSession();
  if (state.session) {
    showApp();
  } else {
    showLogin();
  }
}

function bindEvents() {
  $("login-form").addEventListener("submit", onLogin);
  $("logout-button").addEventListener("click", logout);
  $("new-button").addEventListener("click", () => openEditor(null));
  $("search").addEventListener("input", renderList);
  for (const chip of document.querySelectorAll("#businesses-section .chip")) {
    chip.addEventListener("click", () => {
      state.billingFilter = chip.dataset.billing;
      for (const other of document.querySelectorAll("#businesses-section .chip")) {
        other.classList.toggle("active", other === chip);
      }
      renderList();
    });
  }
  $("f-plus-month").addEventListener("click", () => extendPaidUntil(1));
  $("f-plus-year").addEventListener("click", () => extendPaidUntil(12));
  $("f-no-billing").addEventListener("click", () => {
    $("f-paid-until").value = "";
    showBillingStatus();
  });
  $("f-paid-until").addEventListener("input", showBillingStatus);
  $("f-bonus-mode").addEventListener("change", showBonusMode);
  $("f-wheel-rule-add").addEventListener("click", () => {
    const row = wheelRuleRow({});
    $("f-wheel-rules").append(row);
    fillWheelPrizes();
    row.querySelector(".wheel-rule-every").focus();
  });
  $("ref-copy").addEventListener("click", () => copyText($("ref-url").value));
  $("staff-create").addEventListener("click", onCreateStaffLink);
  $("team-add").addEventListener("click", onAddStaff);
  $("ai-test").addEventListener("click", onAiTest);
  $("f-prize-add").addEventListener("click", () => {
    if ($("f-prizes").children.length < 8) $("f-prizes").append(prizeRow({ label: "", weight: 10 }));
    updatePrizeShares();
  });
  $("f-xlink-add").addEventListener("click", () => {
    if ($("f-xlinks").children.length < XLINK_MAX) $("f-xlinks").append(xlinkRow());
    updateXlinkAdd();
    $("f-xlinks").lastElementChild.querySelector(".xlink-url").focus();
  });

  $("editor-form").addEventListener("submit", onSave);
  $("editor-close").addEventListener("click", closeEditor);
  $("cancel-button").addEventListener("click", closeEditor);
  $("delete-button").addEventListener("click", onDelete);
  $("link-copy").addEventListener("click", () => copyText($("link-url").value));
  $("qr-png").addEventListener("click", () => {
    if (state.editing) downloadQrPng(sourceUrl(state.editing, "qr"), `tapreview-qr-${state.editing.slug}`);
  });
  $("qr-svg").addEventListener("click", () => {
    if (state.editing) downloadQrSvg(sourceUrl(state.editing, "qr"), `tapreview-qr-${state.editing.slug}`);
  });
  for (const radio of document.querySelectorAll('input[name="f-theme"]')) radio.addEventListener("change", showDesign);
  $("d-bg-file").addEventListener("change", () => onDesignFile("bg"));
  $("d-logo-file").addEventListener("change", () => onDesignFile("logo"));
  $("d-bg-clear").addEventListener("click", () => { designState.bg = null; showDesignPreview(); });
  $("d-logo-clear").addEventListener("click", () => { designState.logo = null; showDesignPreview(); });
  $("d-dim").addEventListener("input", () => { $("d-dim-val").textContent = $("d-dim").value; });
  $("m-photo-file").addEventListener("change", onMomentPhoto);
  $("f-photo-file").addEventListener("change", onCatalogPhoto);
  $("f-coords").addEventListener("input", showCoordsStatus);
  $("f-coords-find").addEventListener("click", findCoordsInLinks);
  $("m-photo-clear").addEventListener("click", () => { momentState.photo = null; showMomentPhoto(); });
  $("f-color-on").addEventListener("change", () => {
    $("f-color").disabled = !$("f-color-on").checked;
  });
  $("sl-create").addEventListener("click", onCreateStatsLink);
  $("tg-setup").addEventListener("click", onTelegramSetup);
  $("tg-invite").addEventListener("click", onTelegramInvite);
  $("tg-link-copy").addEventListener("click", () => copyText($("tg-link").value));

  // Разделы
  $("tab-businesses").addEventListener("click", () => showTab("businesses"));
  $("tab-groups").addEventListener("click", () => showTab("groups"));

  // Группы
  $("g-new-button").addEventListener("click", () => openGroupEditor(null));
  $("group-form").addEventListener("submit", onSaveGroup);
  $("g-editor-close").addEventListener("click", closeGroupEditor);
  $("g-cancel-button").addEventListener("click", closeGroupEditor);
  $("g-delete-button").addEventListener("click", onDeleteGroup);
  $("g-add-button").addEventListener("click", addGroupItem);
  $("g-link-copy").addEventListener("click", () => copyText($("g-link-url").value));
  $("g-qr-png").addEventListener("click", () => {
    const g = state.editingGroup;
    if (g) downloadQrPng(groupSourceUrl(g, "qr"), `tapreview-qr-group-${g.slug}`);
  });
  $("g-qr-svg").addEventListener("click", () => {
    const g = state.editingGroup;
    if (g) downloadQrSvg(groupSourceUrl(g, "qr"), `tapreview-qr-group-${g.slug}`);
  });

  // Заявки
  $("tab-orders").addEventListener("click", () => showTab("orders"));
  $("o-refresh").addEventListener("click", loadOrders);
  $("tab-health").addEventListener("click", () => showTab("health"));
  $("tab-reviews").addEventListener("click", () => showTab("reviews"));
  $("tab-miniapp").addEventListener("click", () => showTab("miniapp"));
  $("h-refresh").addEventListener("click", loadHealth);
  $("o-tg-invite").addEventListener("click", onOrderTgInvite);
  for (const [value, label] of Object.entries(ORDER_STATUS_LABELS)) {
    const option = el("option", "", label);
    option.value = value;
    option.selected = value === "in_work";
    $("of-status").append(option);
  }
  $("o-add").addEventListener("click", () => {
    $("o-form").hidden = !$("o-form").hidden;
    if (!$("o-form").hidden) $("of-name").focus();
  });
  $("of-cancel").addEventListener("click", () => {
    $("o-form").reset();
    $("o-form").hidden = true;
  });
  $("o-form").addEventListener("submit", onOrderCreate);
  // Маска «+7 900 123-45-67» при наборе и вставке (8 900…, +7 900…, 900…)
  $("of-phone").addEventListener("input", () => {
    const input = $("of-phone");
    if (input.selectionStart !== input.value.length) return;
    let rest = input.value.replace(/\D/g, "").replace(/^7/, "");
    if (rest.length >= 11 && (rest[0] === "8" || rest[0] === "7")) rest = rest.slice(1);
    rest = rest.slice(0, 10);
    input.value =
      `+7 ${rest.slice(0, 3)}` +
      (rest.length > 3 ? ` ${rest.slice(3, 6)}` : "") +
      (rest.length > 6 ? `-${rest.slice(6, 8)}` : "") +
      (rest.length > 8 ? `-${rest.slice(8, 10)}` : "");
  });
  for (const chip of document.querySelectorAll("#orders-section .chip")) {
    chip.addEventListener("click", () => {
      state.orderFilter = chip.dataset.ostatus;
      for (const other of document.querySelectorAll("#orders-section .chip")) {
        other.classList.toggle("active", other === chip);
      }
      renderOrders();
    });
  }

  // Карты
  $("tab-cards").addEventListener("click", () => showTab("cards"));
  $("c-issue-button").addEventListener("click", openIssueDialog);
  $("issue-form").addEventListener("submit", onIssueCards);
  $("issue-close").addEventListener("click", () => $("issue-dialog").close());
  $("issue-cancel").addEventListener("click", () => $("issue-dialog").close());
  $("c-csv-button").addEventListener("click", downloadCardsCsv);
  $("c-search").addEventListener("input", renderCards);
  $("c-search").addEventListener("keydown", onCardSearchEnter);
  for (const chip of document.querySelectorAll("#cards-section [data-card-kind]")) {
    chip.addEventListener("click", () => setCardKind(chip.dataset.cardKind));
  }
  for (const chip of document.querySelectorAll("#cards-section [data-filter]")) {
    chip.addEventListener("click", () => {
      state.cardFilter = chip.dataset.filter;
      for (const other of document.querySelectorAll("#cards-section [data-filter]")) {
        other.classList.toggle("active", other === chip);
      }
      renderCards();
    });
  }
  $("card-form").addEventListener("submit", onSaveCard);
  $("c-editor-close").addEventListener("click", closeCardEditor);
  $("c-is-table").addEventListener("change", () => {
    $("c-table-number-field").hidden = !$("c-is-table").checked;
  });
  $("c-cancel-button").addEventListener("click", closeCardEditor);
  $("c-delete-button").addEventListener("click", onDeleteCard);
  $("c-link-copy").addEventListener("click", () => copyText($("c-link-url").value));
  $("c-qr-png").addEventListener("click", () => {
    const c = state.editingCard;
    if (c) downloadQrPng(cardUrl(c, "qr"), `tapreview-card-${formatCardCode(c.code)}`);
  });
  $("c-qr-svg").addEventListener("click", () => {
    const c = state.editingCard;
    if (c) downloadQrSvg(cardUrl(c, "qr"), `tapreview-card-${formatCardCode(c.code)}`);
  });
}

// ================= Вход и сессия =================

async function onLogin(event) {
  event.preventDefault();
  hideError("login-error");

  const button = $("login-button");
  button.disabled = true;
  button.textContent = "Входим…";

  try {
    const data = await authRequest("password", {
      email: $("login-email").value.trim(),
      password: $("login-password").value
    });
    saveSession(data);
    $("login-password").value = "";
    showApp();
  } catch (error) {
    showError("login-error", error.message);
  } finally {
    button.disabled = false;
    button.textContent = "Войти";
  }
}

async function authRequest(grantType, body) {
  // Свой сервер в России: вход через наш API (/api/login), сессия 30 дней, без Supabase
  if (state.config.authMode === "local") {
    if (grantType !== "password") throw new Error("Сессия истекла");
    const response = await fetch("/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Неверный email или пароль");
    return data;
  }

  const response = await fetch(
    `${state.config.supabaseUrl}/auth/v1/token?grant_type=${grantType}`,
    {
      method: "POST",
      headers: {
        apikey: state.config.publishableKey,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(body)
    }
  );

  if (response.status === 429) {
    throw new Error("Слишком много попыток. Подождите несколько минут.");
  }
  if (!response.ok) {
    throw new Error("Неверный email или пароль");
  }
  return response.json();
}

function saveSession(data) {
  state.session = {
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_at: data.expires_at,
    email: data.user ? data.user.email : ""
  };
  try {
    localStorage.setItem(SESSION_KEY, JSON.stringify(state.session));
  } catch {
    // без localStorage просто придётся входить заново после перезагрузки
  }
}

function loadSession() {
  try {
    const saved = JSON.parse(localStorage.getItem(SESSION_KEY));
    return saved && saved.refresh_token ? saved : null;
  } catch {
    return null;
  }
}

function clearSession() {
  state.session = null;
  try {
    localStorage.removeItem(SESSION_KEY);
  } catch {
    // ничего страшного
  }
}

async function refreshSession() {
  const data = await authRequest("refresh_token", {
    refresh_token: state.session.refresh_token
  });
  saveSession(data);
}

async function getAccessToken() {
  const now = Math.floor(Date.now() / 1000);
  if (!state.session.expires_at || state.session.expires_at - 60 < now) {
    await refreshSession();
  }
  return state.session.access_token;
}

async function logout() {
  const token = state.session && state.session.access_token;
  clearSession();
  showLogin();

  if (token && state.config && state.config.authMode !== "local") {
    // Сообщаем Supabase, что сессия закончена (если не получится — не страшно)
    fetch(`${state.config.supabaseUrl}/auth/v1/logout`, {
      method: "POST",
      headers: { apikey: state.config.publishableKey, Authorization: `Bearer ${token}` }
    }).catch(() => {});
  }
}

// ================= Запросы к нашему API =================

async function api(path, options = {}, retried = false) {
  let token;
  try {
    token = await getAccessToken();
  } catch {
    sessionExpired();
    throw new Error("Сессия истекла");
  }

  const response = await fetch(path, {
    method: options.method || "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json"
    },
    body: options.body ? JSON.stringify(options.body) : undefined
  });

  if (response.status === 401 && !retried) {
    try {
      await refreshSession();
      return api(path, options, true);
    } catch {
      sessionExpired();
      throw new Error("Сессия истекла");
    }
  }

  let data = null;
  try {
    data = await response.json();
  } catch {
    // пустой ответ
  }

  if (response.status === 401) {
    sessionExpired();
    throw new Error("Сессия истекла");
  }
  if (!response.ok) {
    throw new Error((data && data.error) || `Ошибка ${response.status}`);
  }
  return data;
}

function sessionExpired() {
  clearSession();
  showLogin("Сессия истекла, войдите заново.");
}

// ================= Экраны =================

function showLogin(message) {
  $("app-view").hidden = true;
  $("login-view").hidden = false;
  if ($("editor").open) $("editor").close();
  for (const id of ["group-editor", "card-editor", "issue-dialog"]) {
    if ($(id).open) $(id).close();
  }
  if (message) {
    showError("login-error", message);
  } else {
    hideError("login-error");
  }
  $("login-email").focus();
}

function showApp() {
  $("login-view").hidden = true;
  $("app-view").hidden = false;
  $("user-email").textContent = state.session.email || "";
  state.groupsLoaded = false;
  state.cardsLoaded = false;
  setCardKind("card");

  // Ссылка «Я владелец — активировать карту» со страницы карты: /admin/?card=КОД
  const cardParam = normalizeCardCode(new URLSearchParams(location.search).get("card"));
  if (cardParam) {
    state.pendingCardCode = cardParam;
    history.replaceState(null, "", location.pathname);
  }

  showTab(state.pendingCardCode ? "cards" : "businesses");
  loadBusinesses();
  // Счётчик новых заявок на вкладке; если API заявок ещё не обновлён — просто молчим
  api("/api/admin/orders")
    .then((rows) => {
      state.orders = rows;
      renderOrdersBadge();
    })
    .catch(() => {});
  // Красный счётчик на вкладке «Здоровье» — сколько заведений с проблемой
  api("/api/admin/health")
    .then((report) => renderHealth(report.businesses))
    .catch(() => {});
  // Счётчик «Отзывы»: на проверке + с жалобами (admin/reviews.js)
  if (typeof loadAppSummary === "function") loadAppSummary();
}

// ================= Заявки с сайта =================

// Воронка продаж: новая → связались → встреча → пилот → оплатил / отказ
const ORDER_STATUS_LABELS = {
  new: "Новая",
  in_work: "Связались",
  meeting: "Встреча",
  pilot: "Пилот",
  done: "Оплатил",
  rejected: "Отказ"
};
const ORDER_CLOSED = new Set(["done", "rejected"]);

// Сегодня по Москве — так же считает сервер, когда шлёт напоминания в 09:00
function todayMsk() {
  return new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function orderIsDue(order) {
  return !ORDER_CLOSED.has(order.status) && Boolean(order.next_at) && order.next_at <= todayMsk();
}

async function loadOrders() {
  $("o-loading").hidden = false;
  hideError("o-error");
  loadOrderRecipients();
  try {
    state.orders = await api("/api/admin/orders");
    renderOrders();
  } catch (error) {
    showError("o-error", error.message);
  } finally {
    $("o-loading").hidden = true;
  }
}

// На значке вкладки — новые заявки и задачи на сегодня
function renderOrdersBadge() {
  const count = state.orders.filter((o) => o.status === "new" || orderIsDue(o)).length;
  $("orders-badge").textContent = String(count);
  $("orders-badge").hidden = count === 0;
}

function renderOrders() {
  renderOrdersBadge();
  const filters = {
    all: () => true,
    open: (o) => !ORDER_CLOSED.has(o.status),
    today: orderIsDue
  };
  let items = state.orders.filter(filters[state.orderFilter] || filters.open);
  // «На сегодня» — сначала самые просроченные
  if (state.orderFilter === "today") items = [...items].sort((a, b) => a.next_at.localeCompare(b.next_at));

  const active = state.orders.filter(filters.open).length;
  const due = state.orders.filter(orderIsDue).length;
  $("o-count").textContent = state.orders.length
    ? `Всего: ${state.orders.length} · в работе: ${active} · на сегодня: ${due} · оплатили: ${state.orders.filter((o) => o.status === "done").length}`
    : "Заявки с сайта и контакты, добавленные вручную.";
  $("o-list").replaceChildren(...items.map(renderOrder));
  $("o-empty").hidden = items.length !== 0;
  $("o-empty").textContent = !state.orders.length
    ? "Заявок пока нет."
    : state.orderFilter === "today"
      ? "На сегодня задач нет."
      : "Нет заявок с таким статусом.";
}

function formatDay(iso) {
  return new Date(`${iso}T12:00:00`).toLocaleDateString("ru-RU", { day: "numeric", month: "short", weekday: "short" });
}

function renderOrder(order) {
  const card = el("article", `o-card o-${order.status}${orderIsDue(order) ? " o-due" : ""}`);
  const rub = (n) => `${Number(n).toLocaleString("ru-RU")} ₽`;

  const head = el("div", "o-head");
  const title = el("div", "o-title", `№${order.id} · ${order.business_name}${order.city ? `, ${order.city}` : ""}`);
  const date = el(
    "span",
    "o-date",
    `${order.source === "manual" ? "вручную" : "с сайта"} · ` +
      new Date(order.created_at).toLocaleString("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Moscow" }) + " МСК"
  );
  head.append(title, date);

  const contacts = el("div", "o-contacts");
  contacts.append(el("b", "", order.name));
  if (order.phone) {
    const a = el("a", "", order.phone);
    a.href = `tel:${order.phone}`;
    contacts.append(a);
  }
  if (order.telegram) {
    const a = el("a", "", `@${order.telegram}`);
    a.href = `https://t.me/${order.telegram}`;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    contacts.append(a);
  }

  const per = order.plan === "year" ? "в год" : "в месяц";
  const stand = order.product === "stand";
  const dueNow = order.price_pending ? "разовая стоимость по запросу" : `при заказе ${rub(order.total_now)}`;
  const sum = el(
    "div",
    "o-sum",
    `${stand ? "Платформ" : "Карт"}: ${order.cards} · заведений: ${order.venues} · тариф ${order.early ? "Early Partner" : ({ start: "Start", standard: "Plus", plus: "Pro" })[order.tariff] || "Plus"}` +
      `${(order.modules || []).length ? ` + ${order.modules.map((m) => (m === "ai" ? "AI" : "Сервис в зале")).join(", ")}` : ""}, ` +
      `оплата за ${order.plan === "year" ? "год" : "месяц"}${order.custom_design && !order.early ? " · + свой дизайн" : ""} · ` +
      `${dueNow}, дальше ${rub(order.total_next)} ${per}`
  );

  card.append(head, contacts, sum);
  if (order.comment) card.append(el("p", "o-comment", order.comment));
  if (!order.tg_delivered) card.append(el("div", "o-warn", "Не доставлена в Telegram — подключите уведомления выше"));

  // Следующий шаг и заметка
  const plan = el("div", "o-plan");
  if (order.next_step || order.next_at) {
    const late = orderIsDue(order) && order.next_at < todayMsk();
    plan.append(
      el(
        "div",
        `o-next${orderIsDue(order) ? " is-due" : ""}`,
        `${late ? "⚠ Просрочено" : "→"} ${order.next_at ? formatDay(order.next_at) : "без даты"}` +
          `${order.next_step ? ` — ${order.next_step}` : ""}`
      )
    );
  }
  if (order.note) plan.append(el("p", "o-note", order.note));
  const editBox = el("div", "o-edit");
  editBox.hidden = true;
  const stepInput = el("input");
  stepInput.type = "text";
  stepInput.maxLength = 200;
  stepInput.placeholder = "Следующий шаг: позвонить, привезти карту…";
  stepInput.value = order.next_step || "";
  const dateInput = el("input");
  dateInput.type = "date";
  dateInput.value = order.next_at || "";
  const noteInput = el("textarea");
  noteInput.rows = 3;
  noteInput.maxLength = 4000;
  noteInput.placeholder = "Заметка: о чём договорились, возражения, что важно владельцу";
  noteInput.value = order.note || "";
  const quick = el("div", "o-quick");
  for (const [label, days] of [["Сегодня", 0], ["Завтра", 1], ["Через 3 дня", 3], ["Через неделю", 7]]) {
    const button = el("button", "chip", label);
    button.type = "button";
    button.addEventListener("click", () => {
      const d = new Date(`${todayMsk()}T12:00:00Z`);
      d.setUTCDate(d.getUTCDate() + days);
      dateInput.value = d.toISOString().slice(0, 10);
    });
    quick.append(button);
  }
  const clearDate = el("button", "chip", "Без даты");
  clearDate.type = "button";
  clearDate.addEventListener("click", () => (dateInput.value = ""));
  quick.append(clearDate);
  const save = el("button", "btn btn-primary btn-small", "Сохранить");
  save.type = "button";
  save.addEventListener("click", () =>
    onOrderPatch(order, { next_step: stepInput.value, next_at: dateInput.value, note: noteInput.value }, save)
  );
  const editRow = el("div", "o-edit-row");
  editRow.append(stepInput, dateInput);
  editBox.append(editRow, quick, noteInput, save);
  plan.append(editBox);
  card.append(plan);

  const actions = el("div", "o-actions");
  const select = el("select", "o-status");
  for (const [value, label] of Object.entries(ORDER_STATUS_LABELS)) {
    const option = el("option", "", label);
    option.value = value;
    option.selected = order.status === value;
    select.append(option);
  }
  select.addEventListener("change", () => onOrderStatus(order, select));
  const edit = el("button", "btn btn-secondary btn-small", order.next_step || order.note ? "Шаг и заметка" : "+ Шаг и заметка");
  edit.type = "button";
  edit.addEventListener("click", () => {
    editBox.hidden = !editBox.hidden;
    if (!editBox.hidden) stepInput.focus();
  });
  const remove = el("button", "btn btn-danger btn-small", "Удалить");
  remove.type = "button";
  remove.addEventListener("click", () => onOrderDelete(order, remove));
  actions.append(select, edit, remove);
  card.append(actions);
  return card;
}

async function onOrderStatus(order, select) {
  hideError("o-error");
  select.disabled = true;
  try {
    const saved = await api(`/api/admin/orders/${order.id}`, { method: "PATCH", body: { status: select.value } });
    Object.assign(order, saved);
    renderOrders();
  } catch (error) {
    showError("o-error", error.message);
    select.value = order.status;
    select.disabled = false;
  }
}

async function onOrderPatch(order, body, button) {
  hideError("o-error");
  button.disabled = true;
  try {
    const saved = await api(`/api/admin/orders/${order.id}`, { method: "PATCH", body });
    Object.assign(order, saved);
    renderOrders();
  } catch (error) {
    showError("o-error", error.message);
    button.disabled = false;
  }
}

async function onOrderCreate(event) {
  event.preventDefault();
  hideError("of-error");
  const button = $("of-save");
  const venues = Number($("of-venues").value) || 1;
  button.disabled = true;
  try {
    const saved = await api("/api/admin/orders", {
      method: "POST",
      body: {
        name: $("of-name").value,
        business_name: $("of-business").value,
        phone: $("of-phone").value,
        telegram: $("of-telegram").value,
        city: $("of-city").value,
        status: $("of-status").value,
        venues,
        cards: Math.max(venues, Number($("of-cards").value) || 1),
        plan: $("of-plan").value,
        next_step: $("of-next-step").value,
        next_at: $("of-next-at").value,
        note: $("of-note").value
      }
    });
    state.orders.unshift(saved);
    $("o-form").reset();
    $("o-form").hidden = true;
    renderOrders();
  } catch (error) {
    showError("of-error", error.message);
  } finally {
    button.disabled = false;
  }
}

async function onOrderDelete(order, button) {
  if (!confirm(`Удалить заявку №${order.id}? Данные человека будут удалены без возможности восстановления.`)) return;
  hideError("o-error");
  button.disabled = true;
  try {
    await api(`/api/admin/orders/${order.id}`, { method: "DELETE" });
    state.orders = state.orders.filter((o) => o.id !== order.id);
    renderOrders();
  } catch (error) {
    showError("o-error", error.message);
    button.disabled = false;
  }
}

async function loadOrderRecipients() {
  hideError("o-tg-error");
  try {
    const rows = await api("/api/admin/order-recipients");
    $("o-tg-status").textContent = rows.length
      ? "Новые заявки приходят в эти чаты:"
      : "Telegram не подключён — заявки видны только здесь. Нажмите кнопку ниже, чтобы получать их в Telegram.";
    $("o-tg-list").replaceChildren(
      ...rows.map((row) => {
        const li = document.createElement("li");
        const off = el("button", "btn btn-ghost btn-small", "Отключить");
        off.type = "button";
        off.addEventListener("click", async () => {
          if (!confirm("Перестать присылать заявки в этот чат?")) return;
          off.disabled = true;
          try {
            await api(`/api/admin/order-recipients/${row.chat_id}`, { method: "DELETE" });
            loadOrderRecipients();
          } catch (error) {
            showError("o-tg-error", error.message);
            off.disabled = false;
          }
        });
        li.append(el("span", "tg-sub-name", row.chat_title || String(row.chat_id)), off);
        return li;
      })
    );
  } catch (error) {
    $("o-tg-status").textContent = "";
    showError("o-tg-error", error.message);
  }
}

async function onOrderTgInvite() {
  hideError("o-tg-error");
  $("o-tg-invite").disabled = true;
  try {
    const data = await api("/api/admin/order-recipients/invite", { method: "POST", body: {} });
    $("o-tg-link").value = data.link;
    $("o-tg-open").href = data.link;
    $("o-tg-link-box").hidden = false;
    $("o-tg-hint").hidden = false;
  } catch (error) {
    showError("o-tg-error", error.message);
  } finally {
    $("o-tg-invite").disabled = false;
  }
}

const TABS = ["businesses", "groups", "cards", "orders", "health", "reviews", "miniapp"];

function showTab(name) {
  for (const tab of TABS) {
    $(`${tab}-section`).hidden = tab !== name;
    $(`tab-${tab}`).classList.toggle("active", tab === name);
  }
  // Отзывы Mini App — в отдельном файле admin/reviews.js
  if (name === "reviews" && typeof loadAppReviews === "function") loadAppReviews();
  if (name === "miniapp" && typeof loadMiniApp === "function") loadMiniApp();
  if (name === "groups" && !state.groupsLoaded) loadGroups();
  if (name === "cards" && !state.cardsLoaded) loadCards();
  if (name === "orders") loadOrders();
  if (name === "health") loadHealth();
}

// ================= Здоровье: заведения и сервис =================

async function loadHealth() {
  $("h-loading").hidden = false;
  hideError("h-error");
  loadSystemHealth();
  try {
    const report = await api("/api/admin/health");
    renderHealth(report.businesses);
  } catch (error) {
    showError("h-error", `Не удалось загрузить: ${error.message}`);
  } finally {
    $("h-loading").hidden = true;
  }
}

// Сайт, база и резервная копия — тот же /health, который проверяет сторож (uptime.js)
async function loadSystemHealth() {
  const box = $("h-system");
  const pill = (level, text) => {
    const el = document.createElement("span");
    el.className = `h-pill h-${level}`;
    el.textContent = text;
    return el;
  };
  try {
    const res = await fetch("/health", { cache: "no-store" });
    const h = await res.json();
    const backup = h.backup_hours == null
      ? pill("warn", "Копия на Яндекс Диске: нет данных")
      : pill(h.backup_hours > 48 ? "bad" : "ok", `Копия на Яндекс Диске: ${h.backup_hours} ч назад`);
    box.replaceChildren(pill("ok", "Сайт работает"), pill(h.db === "ok" ? "ok" : "bad", h.db === "ok" ? "База в порядке" : "База не отвечает"), backup);
  } catch {
    box.replaceChildren(pill("bad", "Не удалось проверить сервер"));
  }
}

function renderHealth(list) {
  const counts = { bad: 0, warn: 0, ok: 0 };
  for (const b of list) counts[b.level]++;
  const badge = $("health-badge");
  badge.hidden = !counts.bad;
  badge.textContent = String(counts.bad);

  const summary = document.createElement("p");
  summary.className = "h-summary-line";
  summary.textContent = `Проблема: ${counts.bad} · Внимание: ${counts.warn} · В порядке: ${counts.ok}`;
  $("h-summary").replaceChildren(summary);

  const cards = list.map((b) => {
    const card = document.createElement("div");
    card.className = `h-card h-card-${b.level}`;
    const head = document.createElement("div");
    head.className = "h-head";
    const name = document.createElement("button");
    name.type = "button";
    name.className = "h-name";
    name.textContent = b.name;
    name.title = "Открыть настройки заведения";
    name.addEventListener("click", () => {
      const business = (state.businesses || []).find((x) => x.id === b.id);
      if (business) openEditor(business);
    });
    const nums = document.createElement("span");
    nums.className = "h-nums muted";
    nums.textContent = `Открытий ${b.views_7d} (${b.views_prev_7d}) · переходов ${b.clicks_7d}`;
    head.append(name, nums);
    card.append(head);
    if (b.issues.length) {
      const ul = document.createElement("ul");
      ul.className = "h-issues";
      for (const issue of b.issues) {
        const li = document.createElement("li");
        li.className = `h-issue h-${issue.level}`;
        li.textContent = issue.text;
        ul.append(li);
      }
      card.append(ul);
    } else {
      const ok = document.createElement("p");
      ok.className = "h-fine muted";
      ok.textContent = "Всё в порядке";
      card.append(ok);
    }
    return card;
  });
  $("h-list").replaceChildren(...cards);
  if (!list.length) $("h-list").textContent = "Нет активных заведений.";
}

// ================= Список бизнесов =================

async function loadBusinesses() {
  $("loading").hidden = false;
  hideError("list-error");

  try {
    const [businesses, summary] = await Promise.all([
      api("/api/admin/businesses"),
      // если статистика не загрузится, список всё равно покажем
      api("/api/admin/stats-summary?days=30").catch(() => ({ rows: [] }))
    ]);
    state.businesses = businesses;
    state.businessesLoaded = true;
    state.summary = {};
    for (const row of summary.rows) {
      state.summary[row.business_id] = row;
    }
    renderList();
    // Названия заведений в списках групп и карт берутся отсюда
    if (state.groupsLoaded) renderGroups();
    if (state.cardsLoaded) renderCards();
    openPendingCard();
  } catch (error) {
    if (!$("app-view").hidden) {
      showError("list-error", error.message);
    }
  } finally {
    $("loading").hidden = true;
  }
}

function renderList() {
  const query = $("search").value.trim().toLowerCase();
  const items = state.businesses.filter(
    (b) =>
      (!query ||
        b.name.toLowerCase().includes(query) ||
        b.slug.toLowerCase().includes(query)) &&
      (state.billingFilter === "all" ||
        (state.billingFilter === "catalog" ? b.catalog_visible : billingGroup(b) === state.billingFilter))
  );

  const total = state.businesses.length;
  const active = state.businesses.filter((b) => b.is_active).length;
  $("count").textContent = total ? `Всего: ${total}, активных: ${active}` : "";
  renderBillingSummary();

  const rows = $("rows");
  rows.replaceChildren(...items.map(renderRow));

  $("table").hidden = items.length === 0;
  $("empty").hidden = total !== 0;
}

function renderRow(business) {
  const tr = document.createElement("tr");

  // Название + адрес
  const nameCell = document.createElement("td");
  nameCell.append(el("div", "cell-name", business.name));
  if (business.address) {
    nameCell.append(el("div", "cell-sub", business.address));
  }

  // Категория
  const categoryCell = el("td", CATEGORY_LABELS[business.category] ? "cell-sub" : "cell-sub cell-empty", CATEGORY_LABELS[business.category] || "—");

  // Статус
  const statusCell = document.createElement("td");
  statusCell.append(
    business.is_active
      ? el("span", "badge badge-on", "Активен")
      : el("span", "badge badge-off", "Выключен")
  );
  const billing = billingInfo(business.paid_until);
  if (billing.state !== "none") {
    statusCell.append(el("div", `cell-billing ${billing.tone}`, billing.short));
  }
  statusCell.append(catalogControl(business));

  // Статистика за 30 дней
  const stats = state.summary[business.id];
  const statsCell = el(
    "td",
    stats ? "cell-stats" : "cell-stats cell-empty",
    stats ? statsText(stats) : "—"
  );

  // Ссылка
  const linkCell = document.createElement("td");
  const linkWrap = el("div", "slug-cell");
  const copyButton = el("button", "btn btn-secondary btn-small", "Копировать");
  copyButton.type = "button";
  copyButton.addEventListener("click", () => copyText(publicUrl(business)));
  linkWrap.append(el("span", "slug", `/b/${business.slug}`), copyButton);
  linkCell.append(linkWrap);

  // Действия
  const actionsCell = el("td", "cell-actions");
  const openLink = el("a", "btn btn-ghost btn-small", "Открыть ↗");
  openLink.href = publicUrl(business);
  openLink.target = "_blank";
  openLink.rel = "noopener";
  const editButton = el("button", "btn btn-secondary btn-small", "Изменить");
  editButton.type = "button";
  editButton.addEventListener("click", () => openEditor(business));
  actionsCell.append(openLink, editButton);

  tr.append(nameCell, categoryCell, statusCell, statsCell, linkCell, actionsCell);
  return tr;
}

// Каталог Mini App прямо в списке: метка, чего не хватает для хорошей страницы, кнопка включить/выключить
function catalogGaps(b) {
  const gaps = [];
  if (!b.category) gaps.push("категория");
  if (!b.city) gaps.push("город");
  if (!b.address) gaps.push("адрес");
  if (!b.description) gaps.push("описание");
  if (!(b.photos && b.photos.length)) gaps.push("фото");
  if (b.lat == null) gaps.push("координаты");
  return gaps;
}

function catalogControl(business) {
  const box = el("div", "cell-catalog");
  const gaps = catalogGaps(business);
  if (business.catalog_visible) {
    box.append(el("span", "badge badge-catalog", "В каталоге"));
    if (business.catalog_consent_at) {
      box.append(el("div", "cell-sub", `Владелец включил сам ${new Date(business.catalog_consent_at).toLocaleDateString("ru-RU")}`));
    }
    if (gaps.length) box.append(el("div", "cell-gaps", `Не хватает: ${gaps.join(", ")}`));
  } else if (business.is_active) {
    box.append(el("div", "cell-gaps cell-gaps-muted", gaps.length ? `Для каталога не хватает: ${gaps.join(", ")}` : "Готово к каталогу"));
  }
  const button = el("button", "btn btn-ghost btn-small", business.catalog_visible ? "Убрать из каталога" : "В каталог");
  button.type = "button";
  button.addEventListener("click", async () => {
    const on = !business.catalog_visible;
    if (on) {
      const ask = "Заведение согласилось, что в каталоге будут его рейтинг и публичные отзывы гостей?" +
        (gaps.length ? `\n\nСтраница будет неполной — не хватает: ${gaps.join(", ")}.` : "");
      if (!confirm(ask)) return;
    }
    button.disabled = true;
    try {
      const updated = await api(`/api/admin/businesses/${business.id}/catalog`, { method: "PATCH", body: { catalog_visible: on } });
      const i = state.businesses.findIndex((b) => b.id === business.id);
      if (i >= 0) state.businesses[i] = updated;
      renderList();
    } catch (error) {
      alert(error.message);
      button.disabled = false;
    }
  });
  box.append(button);
  return box;
}

// ================= Форма =================

function openEditor(business) {
  state.editing = business;
  hideError("editor-error");

  $("editor-title").textContent = business ? "Редактирование" : "Новый бизнес";
  $("delete-button").hidden = !business;

  $("f-name").value = business ? business.name : "";
  $("f-tagline").value = business ? business.tagline || "" : "";
  $("f-category").value = business ? business.category || "" : "";
  $("f-address").value = business ? business.address || "" : "";
  fillCatalog(business);
  $("f-google").value = business ? business.google_url || "" : "";
  $("f-yandex").value = business ? business.yandex_url || "" : "";
  $("f-twogis").value = business ? business.twogis_url || "" : "";
  $("f-logo").value = business ? business.logo_url || "" : "";
  $("f-discount-text").value = business ? business.discount_text || "" : "";
  const theme = (business && business.theme) || "classic";
  for (const radio of document.querySelectorAll('input[name="f-theme"]')) radio.checked = radio.value === theme;
  fillDesign(business);
  fillMoment(business);
  fillBonus(business);
  $("f-xlinks").replaceChildren(...((business && business.extra_links) || []).map(xlinkRow));
  updateXlinkAdd();
  $("f-wifi-name").value = business ? business.wifi_name || "" : "";
  $("f-wifi-password").value = business ? business.wifi_password || "" : "";
  $("f-rating-first").checked = business ? business.rating_first !== false : true;
  $("f-active").checked = business ? business.is_active : true;
  // Новое заведение: первый месяц бесплатно (оплачено до = сегодня + 1 месяц) и базовая цена 169 ₽ (до 10 карт)
  $("f-paid-until").value = business ? business.paid_until || "" : addMonths(mskToday(), 1);
  $("f-tariff").value = (business && business.tariff) || "standard";
  $("f-mod-service").checked = Boolean(business && Array.isArray(business.modules) && business.modules.includes("service"));
  $("f-mod-ai").checked = Boolean(business && Array.isArray(business.modules) && business.modules.includes("ai"));
  $("f-pay-on").checked = Boolean(business && business.pay_on);
  loadPayFee(business);
  loadAiStatus();
  loadMenuText(business);
  // Баллы лояльности (миграция 045)
  $("f-points-on").checked = Boolean(business && business.points_on);
  $("f-points-percent").value = business ? String(business.points_percent ?? 5) : "5";
  $("f-points-share").value = business ? String(business.points_max_share ?? 30) : "30";
  $("f-points-expire").value = business ? String(business.points_expire_days ?? 180) : "180";
  $("f-points-max").value = business ? String(business.points_max_check ?? 50000) : "50000";
  $("f-price").value = business && business.monthly_price != null ? String(business.monthly_price) : business ? "" : "990";
  $("f-billing-note").value = business ? business.billing_note || "" : "";
  fillReferredBy(business);
  loadReferrals(business);
  showBillingStatus();

  const hasColor = Boolean(business && business.brand_color);
  $("f-color-on").checked = hasColor;
  $("f-color").disabled = !hasColor;
  $("f-color").value = hasColor ? business.brand_color.toLowerCase() : "#2563eb";

  showLinkBox(business);
  loadStats(business);
  loadStatsLinks(business);
  loadTelegram(business);

  // У нового заведения ещё нет ссылок, QR и статистики
  document.querySelector('.ed-tab[data-panel="links"]').hidden = !business;
  if (!$("editor").open) {
    showEditorPanel("main");
    $("editor").showModal();
  }
  $("f-name").focus();
}

// Разделы формы заведения: прячем блоки других разделов, поля остаются в форме
function showEditorPanel(name) {
  for (const block of document.querySelectorAll("#editor-form > [data-panel]")) {
    block.classList.toggle("off-panel", block.dataset.panel !== name);
  }
  for (const tab of document.querySelectorAll(".ed-tab")) {
    const on = tab.dataset.panel === name;
    tab.classList.toggle("active", on);
    tab.setAttribute("aria-current", on ? "true" : "false");
    if (on) tab.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  $("editor").scrollTop = 0;
}

$("ed-tabs").addEventListener("click", (event) => {
  const tab = event.target.closest(".ed-tab");
  if (tab) showEditorPanel(tab.dataset.panel);
});
// Незаполненное обязательное поле в другом разделе — открываем этот раздел, чтобы браузер показал подсказку
$("editor-form").addEventListener("invalid", (event) => {
  const block = event.target.closest("#editor-form > [data-panel]");
  if (block && block.classList.contains("off-panel")) showEditorPanel(block.dataset.panel);
}, true);

function showLinkBox(business) {
  $("link-box").hidden = !business;
  if (!business) return;

  const url = publicUrl(business);
  $("link-url").value = sourceUrl(business, "nfc");
  $("link-open").href = url;
  $("temp-domain-warning").hidden = !isTemporaryDomain(url);
  $("qr-preview").src =
    `data:image/svg+xml;charset=utf-8,${encodeURIComponent(qrSvg(sourceUrl(business, "qr")))}`;
}

// ================= Статистика =================

async function loadStats(business) {
  $("stats-box").hidden = !business;
  if (!business) return;

  $("stats-loading").hidden = false;
  $("stats-content").hidden = true;
  hideError("stats-error");

  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "Europe/Moscow";
    const data = await api(
      `/api/admin/businesses/${business.id}/stats?days=30&tz=${encodeURIComponent(tz)}`
    );
    // Пока грузилось, могли открыть другой бизнес
    if (state.editing !== business) return;
    renderStats(data.rows);
  } catch (error) {
    if (state.editing === business) showError("stats-error", error.message);
  } finally {
    if (state.editing === business) $("stats-loading").hidden = true;
  }
}

function renderStats(rows) {
  const totals = { views: 0, nfc: 0, qr: 0, direct: 0, google: 0, yandex: 0, twogis: 0 };
  const byDay = {};

  for (const row of rows) {
    const count = Number(row.events);
    const day = (byDay[row.day] = byDay[row.day] || { views: 0, google: 0, yandex: 0, twogis: 0 });

    if (row.event_type === "page_view") {
      totals.views += count;
      totals[row.source] = (totals[row.source] || 0) + count;
      day.views += count;
    } else if (row.event_type === "click" && row.destination in totals) {
      totals[row.destination] += count;
      day[row.destination] += count;
    }
  }

  $("st-views").textContent = totals.views;
  $("st-sources").textContent = `NFC ${totals.nfc} · QR ${totals.qr} · прямые ${totals.direct}`;
  $("st-google").textContent = totals.google;
  $("st-yandex").textContent = totals.yandex;
  $("st-twogis").textContent = totals.twogis;

  const days = Object.keys(byDay).sort().reverse();
  $("stats-rows").replaceChildren(
    ...days.map((day) => {
      const d = byDay[day];
      const tr = document.createElement("tr");
      tr.append(
        el("td", "", formatDay(day)),
        el("td", "", String(d.views)),
        el("td", "", String(d.google)),
        el("td", "", String(d.yandex)),
        el("td", "", String(d.twogis))
      );
      return tr;
    })
  );
  $("stats-table").hidden = days.length === 0;
  $("stats-empty").hidden = days.length !== 0;
  $("stats-content").hidden = false;
}

function formatDay(isoDate) {
  const [year, month, day] = isoDate.split("-").map(Number);
  return new Date(year, month - 1, day).toLocaleDateString("ru-RU", {
    day: "numeric",
    month: "short",
    weekday: "short"
  });
}

// ================= Статистика владельцу по ссылке (/s/...) =================

async function loadStatsLinks(business) {
  $("sl-box").hidden = !business;
  if (!business) return;
  hideError("sl-error");
  $("sl-list").replaceChildren();
  try {
    const rows = await api(`/api/admin/businesses/${business.id}/stats-links`);
    if (state.editing === business) renderStatsLinks(business, rows);
  } catch (error) {
    if (state.editing === business) showError("sl-error", error.message);
  }
}

function renderStatsLinks(business, rows) {
  const shortDate = (iso) => new Date(iso).toLocaleDateString("ru-RU", { day: "numeric", month: "short" });
  $("sl-list").replaceChildren(
    ...rows.map((link) => {
      const li = document.createElement("li");

      const row = el("div", "link-row");
      const input = el("input");
      input.type = "text";
      input.readOnly = true;
      input.value = link.url;
      const copy = el("button", "btn btn-secondary", "Копировать");
      copy.type = "button";
      copy.addEventListener("click", () => copyText(link.url));
      const open = el("a", "btn btn-secondary", "Открыть");
      open.href = link.url;
      open.target = "_blank";
      open.rel = "noopener noreferrer";
      row.append(input, copy, open);

      const meta = el(
        "span",
        "sl-meta",
        `Создана ${shortDate(link.created_at)} · ` +
          (link.last_opened_at ? `последний раз открывали ${shortDate(link.last_opened_at)}` : "ещё не открывали")
      );
      const remove = el("button", "btn btn-danger btn-small", "Отключить");
      remove.type = "button";
      remove.addEventListener("click", () => onDeleteStatsLink(business, link, remove));

      // Вкладка «Настройки» на странице статистики: «Сейчас у нас», подарки, ссылки «Ещё у нас»
      const edit = el("label", "check sl-edit");
      const box = el("input");
      box.type = "checkbox";
      box.checked = Boolean(link.can_edit);
      box.addEventListener("change", async () => {
        hideError("sl-error");
        box.disabled = true;
        try {
          await api(`/api/admin/stats-links/${link.token}`, { method: "PATCH", body: { can_edit: box.checked } });
        } catch (error) {
          box.checked = !box.checked;
          showError("sl-error", error.message);
        } finally {
          box.disabled = false;
        }
      });
      edit.append(box, " Может менять настройки: «Сейчас у нас», подарки, ссылки «Ещё у нас»");

      li.append(row, edit, statsLinkCards(business, link), statsLinkVenues(business, link), meta, remove);
      return li;
    })
  );
}

// Карты, которые владелец видит по ссылке, и добавление карты по номеру с обратной стороны
function statsLinkCards(business, link) {
  const box = el("div", "sl-venues");
  const cards = link.cards || [];
  box.append(el("span", "sl-venues-title", cards.length ? `Карты в ссылке (${cards.length}):` : "Карт в ссылке пока нет."));

  const chips = el("div", "sl-chips");
  for (const card of cards) {
    const pretty = card.code.length === 6 ? `${card.code.slice(0, 3)}-${card.code.slice(3)}` : card.code;
    const text = pretty + (card.label ? ` · ${card.label}` : "") + (card.is_active ? "" : " (отключена)");
    chips.append(el("span", "sl-chip", text));
  }
  box.append(chips);

  const form = el("form", "sl-card-form");
  const input = el("input");
  input.type = "text";
  input.placeholder = "Номер карты, напр. W6A-P37";
  input.maxLength = 16;
  input.autocomplete = "off";
  const add = el("button", "btn btn-secondary btn-small", "Добавить карту");
  add.type = "submit";
  form.append(input, add);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!input.value.trim()) return;
    hideError("sl-error");
    add.disabled = true;
    try {
      await api(`/api/admin/stats-links/${link.token}`, { method: "PATCH", body: { add_card: input.value } });
      await loadStatsLinks(business);
    } catch (error) {
      showError("sl-error", error.message);
      add.disabled = false;
    }
  });
  box.append(form);
  return box;
}

// Какие заведения видит владелец по ссылке: можно добавить другие точки того же владельца
function statsLinkVenues(business, link) {
  const box = el("div", "sl-venues");
  const ids = link.business_ids;
  box.append(el("span", "sl-venues-title", ids.length > 1 ? `Заведения в ссылке (${ids.length}):` : "Заведения в ссылке:"));

  const chips = el("div", "sl-chips");
  for (const id of ids) {
    const found = businessById(id);
    const chip = el("span", "sl-chip", found ? found.name : `Удалённое заведение #${id}`);
    if (ids.length > 1) {
      const x = el("button", "sl-chip-x", "✕");
      x.type = "button";
      x.title = "Убрать из ссылки";
      x.addEventListener("click", () =>
        onChangeStatsLink(business, link, ids.filter((other) => other !== id), x)
      );
      chip.append(x);
    }
    chips.append(chip);
  }
  box.append(chips);

  const available = [...state.businesses]
    .filter((b) => !ids.includes(b.id))
    .sort((a, b) => a.name.localeCompare(b.name, "ru"));
  if (available.length) {
    const select = el("select", "sl-add");
    const first = el("option", "", "+ Добавить заведение…");
    first.value = "";
    select.append(first, ...available.map((b) => {
      const option = el("option", "", b.name + (b.address ? ` — ${b.address}` : ""));
      option.value = String(b.id);
      return option;
    }));
    select.addEventListener("change", () => {
      if (select.value) onChangeStatsLink(business, link, [...ids, Number(select.value)], select);
    });
    box.append(select);
  }
  return box;
}

async function onChangeStatsLink(business, link, ids, control) {
  hideError("sl-error");
  control.disabled = true;
  try {
    await api(`/api/admin/stats-links/${link.token}`, { method: "PATCH", body: { business_ids: ids } });
    await loadStatsLinks(business);
  } catch (error) {
    showError("sl-error", error.message);
    control.disabled = false;
  }
}

async function onCreateStatsLink() {
  const business = state.editing;
  if (!business) return;
  hideError("sl-error");
  $("sl-create").disabled = true;
  try {
    await api(`/api/admin/businesses/${business.id}/stats-links`, { method: "POST", body: {} });
    await loadStatsLinks(business);
  } catch (error) {
    showError("sl-error", error.message);
  } finally {
    $("sl-create").disabled = false;
  }
}

async function onDeleteStatsLink(business, link, button) {
  if (!confirm("Отключить эту ссылку? Владелец больше не сможет открыть по ней статистику.")) return;
  hideError("sl-error");
  button.disabled = true;
  try {
    await api(`/api/admin/stats-links/${link.token}`, { method: "DELETE" });
    await loadStatsLinks(business);
  } catch (error) {
    showError("sl-error", error.message);
    button.disabled = false;
  }
}

// ================= Telegram-бот для владельца =================

async function loadTelegram(business) {
  $("tg-box").hidden = !business;
  if (!business) return;

  hideError("tg-error");
  $("tg-setup").hidden = true;
  $("tg-area").hidden = true;
  $("tg-link-box").hidden = true;
  $("tg-status").textContent = "Загрузка…";

  try {
    if (!state.tg) state.tg = await api("/api/admin/telegram/status");
    if (state.editing !== business) return;
    renderTelegramStatus();
    if (state.tg.configured && state.tg.webhook_ok) await loadTelegramSubscribers(business);
  } catch (error) {
    if (state.editing !== business) return;
    $("tg-status").textContent = "";
    showError("tg-error", error.message);
  }
}

function renderTelegramStatus() {
  const s = state.tg;
  $("tg-setup").hidden = true;
  $("tg-area").hidden = true;

  if (!s.configured) {
    $("tg-status").textContent =
      "Бот ещё не подключён: добавьте TG_BOT_TOKEN и TG_WEBHOOK_SECRET в настройки сервера (/etc/tapreview.env), перезапустите сайт и обновите страницу.";
    return;
  }
  if (!s.webhook_ok) {
    $("tg-status").textContent = s.has_secret
      ? `Бот @${s.username} найден. Нажмите «Включить бота», чтобы он начал отвечать.`
      : `Бот @${s.username} найден, но нет секрета TG_WEBHOOK_SECRET — добавьте его в настройки сервера (/etc/tapreview.env).`;
    $("tg-setup").hidden = !s.has_secret;
    return;
  }
  $("tg-status").textContent =
    `Бот: @${s.username}` + (s.last_error ? ` · последняя ошибка Telegram: ${s.last_error}` : "");
  $("tg-area").hidden = false;
}

async function onTelegramSetup() {
  const business = state.editing;
  hideError("tg-error");
  $("tg-setup").disabled = true;
  try {
    state.tg = await api("/api/admin/telegram/setup", { method: "POST", body: {} });
    if (state.editing !== business) return;
    renderTelegramStatus();
    if (state.tg.webhook_ok) await loadTelegramSubscribers(business);
  } catch (error) {
    showError("tg-error", error.message);
  } finally {
    $("tg-setup").disabled = false;
  }
}

async function onTelegramInvite() {
  const business = state.editing;
  if (!business) return;
  hideError("tg-error");
  $("tg-invite").disabled = true;
  try {
    const data = await api(`/api/admin/businesses/${business.id}/telegram-invite`, { method: "POST", body: {} });
    if (state.editing !== business) return;
    $("tg-link").value = data.link;
    $("tg-qr").src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(qrSvg(data.link))}`;
    $("tg-link-box").hidden = false;
  } catch (error) {
    showError("tg-error", error.message);
  } finally {
    $("tg-invite").disabled = false;
  }
}

async function loadTelegramSubscribers(business) {
  const rows = await api(`/api/admin/businesses/${business.id}/telegram`);
  if (state.editing !== business) return;

  $("tg-subs").replaceChildren(
    ...rows.map((sub) => {
      const li = document.createElement("li");
      const since = new Date(sub.created_at).toLocaleDateString("ru-RU", { day: "numeric", month: "short" });
      const name = el(
        "span",
        "tg-sub-name",
        `${sub.chat_title || sub.chat_id} · с ${since}` + (sub.weekly_report ? "" : " · без отчёта по понедельникам")
      );
      const remove = el("button", "btn btn-danger btn-small", "Отключить");
      remove.type = "button";
      remove.addEventListener("click", () => onTelegramUnsubscribe(business, sub, remove));
      // Управление из бота (/manage): подарки вкл/выкл, «Сейчас у нас»
      const manage = el("label", "check tg-manage");
      const box = el("input");
      box.type = "checkbox";
      box.checked = Boolean(sub.can_manage);
      box.addEventListener("change", async () => {
        hideError("tg-error");
        box.disabled = true;
        try {
          await api(`/api/admin/telegram/subscribers/${sub.id}`, { method: "PATCH", body: { can_manage: box.checked } });
        } catch (error) {
          box.checked = !box.checked;
          showError("tg-error", error.message);
        } finally {
          box.disabled = false;
        }
      });
      // Группе управление не даём: команду там может отправить любой участник. Старую галочку можно только снять
      const group = Number(sub.chat_id) < 0;
      if (group && !box.checked) box.disabled = true;
      manage.append(box, group
        ? " Может управлять из бота — только для личного чата владельца, не для группы"
        : " Может управлять из бота (подарки, «Сейчас у нас»)");
      // «Сервис в зале» (миграция 042): сюда приходят вызовы гостей со столов
      const calls = el("label", "check tg-manage");
      const callsBox = el("input");
      callsBox.type = "checkbox";
      callsBox.checked = Boolean(sub.service_calls);
      callsBox.addEventListener("change", async () => {
        hideError("tg-error");
        callsBox.disabled = true;
        try {
          await api(`/api/admin/telegram/subscribers/${sub.id}`, { method: "PATCH", body: { service_calls: callsBox.checked } });
        } catch (error) {
          callsBox.checked = !callsBox.checked;
          showError("tg-error", error.message);
        } finally {
          callsBox.disabled = false;
        }
      });
      calls.append(callsBox, " Вызовы гостей со столов («Сервис в зале»)");
      li.append(name, manage, calls, remove);
      return li;
    })
  );
  $("tg-subs-empty").hidden = rows.length !== 0;
}

async function onTelegramUnsubscribe(business, sub, button) {
  if (!confirm(`Отключить «${sub.chat_title || sub.chat_id}»? Статистика перестанет приходить в этот чат.`)) return;
  hideError("tg-error");
  button.disabled = true;
  try {
    await api(`/api/admin/telegram/subscribers/${sub.id}`, { method: "DELETE" });
    await loadTelegramSubscribers(business);
  } catch (error) {
    showError("tg-error", error.message);
    button.disabled = false;
  }
}

function isTemporaryDomain(url) {
  const host = new URL(url).hostname;
  return host.endsWith(".workers.dev") || host.endsWith(".pages.dev") || host.endsWith(".github.io");
}

function closeEditor() {
  $("editor").close();
  state.editing = null;
}

function readForm() {
  return {
    name: $("f-name").value,
    tagline: $("f-tagline").value,
    category: $("f-category").value || null,
    address: $("f-address").value,
    google_url: $("f-google").value,
    yandex_url: $("f-yandex").value,
    twogis_url: $("f-twogis").value,
    logo_url: $("f-logo").value,
    discount_code: state.editing ? state.editing.discount_code || "" : "",
    discount_text: $("f-discount-text").value,
    bonus_mode: $("f-bonus-mode").value,
    bonus_prizes: readPrizes(),
    wheel_prize_rules: [...$("f-wheel-rules").children].map((row) => ({
      every: row.querySelector(".wheel-rule-every").value,
      label: row.querySelector(".wheel-rule-prize").value
    })),
    bonus_from_days: $("f-bonus-from").value,
    bonus_valid_days: $("f-bonus-valid").value,
    bonus_cooldown_days: $("f-bonus-cooldown").value,
    bonus_daily_limit: $("f-bonus-daily").value,
    stamps_goal: $("f-stamps-goal").value,
    stamps_prize: $("f-stamps-prize").value,
    vip_visits: $("f-vip-visits").value,
    vip_gift: $("f-vip-gift").value,
    friend_gift: $("f-friend-gift").value,
    friend_reward: $("f-friend-reward").value,
    sorry_gift: $("f-sorry-gift").value,
    bonus_conditions: $("f-bonus-conditions").value,
    brand_color: $("f-color-on").checked ? $("f-color").value : null,
    is_active: $("f-active").checked,
    paid_until: $("f-paid-until").value,
    monthly_price: $("f-price").value,
    billing_note: $("f-billing-note").value,
    referred_by: $("f-referred-by").value || null,
    theme: (document.querySelector('input[name="f-theme"]:checked') || {}).value || "classic",
    design: readDesign(),
    extra_links: readXlinks(),
    wifi_name: $("f-wifi-name").value,
    wifi_password: $("f-wifi-password").value,
    rating_first: $("f-rating-first").checked,
    tariff: $("f-tariff").value,
    modules: [...($("f-mod-service").checked ? ["service"] : []), ...($("f-mod-ai").checked ? ["ai"] : [])],
    pay_on: $("f-pay-on").checked,
    points_on: $("f-points-on").checked,
    points_percent: $("f-points-percent").value,
    points_max_share: $("f-points-share").value,
    points_expire_days: $("f-points-expire").value,
    points_max_check: $("f-points-max").value,
    moment: readMoment(),
    catalog_visible: $("f-catalog").checked,
    app_button: $("f-app-button").checked,
    city: $("f-city").value,
    description: $("f-description").value,
    photos: catalogPhotos.slice(),
    ...readCoords()
  };
}

// ---- Координаты: «56.84, 53.21» или ссылка Яндекс Карт (ll= / pt= — сначала долгота!) или 2ГИС (m= / /geo/ — тоже долгота первой)
function parseCoords(text) {
  let s = String(text || "").trim();
  if (!s) return null;
  try {
    s = decodeURIComponent(s);
  } catch {
    // оставляем как есть
  }
  const pair = (a, b) => [Number(a), Number(b)];
  let m = /[?&](?:ll|pt|whatshere\[point\])=(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/.exec(s);
  if (m) return check(...pair(m[2], m[1]));
  m = /[?&]m=(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/.exec(s) || /\/geo\/(?:\d+\/)?(-?\d+\.\d+),(-?\d+\.\d+)/.exec(s);
  if (m) return check(...pair(m[2], m[1]));
  m = /^(-?\d{1,2}(?:\.\d+)?)\s*[,;\s]\s*(-?\d{1,3}(?:\.\d+)?)$/.exec(s);
  if (m) return check(...pair(m[1], m[2]));
  return { error: "Не понял координаты. Вставьте «56.845264, 53.213727» или ссылку на точку." };

  function check(lat, lon) {
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return { error: "Координаты вне допустимых пределов" };
    return { lat: Math.round(lat * 1e6) / 1e6, lon: Math.round(lon * 1e6) / 1e6 };
  }
}

function readCoords() {
  const c = parseCoords($("f-coords").value);
  if (!c) return { lat: null, lon: null };
  if (c.error) throw new Error(`Координаты: ${c.error}`);
  return { lat: c.lat, lon: c.lon };
}

function showCoordsStatus() {
  const c = parseCoords($("f-coords").value);
  const link = $("f-coords-check");
  if (c && !c.error) {
    $("f-coords-status").textContent = `Широта ${c.lat}, долгота ${c.lon}.`;
    link.href = `https://yandex.ru/maps/?pt=${c.lon},${c.lat}&z=17&l=map`;
    link.hidden = false;
  } else {
    $("f-coords-status").textContent = c && c.error ? c.error : "В Яндекс Картах: нажмите на здание → «Поделиться» → скопируйте ссылку или координаты.";
    link.hidden = true;
  }
}

function findCoordsInLinks() {
  const urls = [$("f-yandex").value, $("f-twogis").value, $("f-google").value, ...readXlinks().map((l) => l.url)];
  for (const u of urls) {
    const c = parseCoords(u);
    if (c && !c.error) {
      $("f-coords").value = `${c.lat}, ${c.lon}`;
      showCoordsStatus();
      return;
    }
  }
  $("f-coords-status").textContent = "В ссылках заведения координат нет. Скопируйте их из Яндекс Карт («Поделиться»).";
}

// ================= Каталог Mini App: город, описание, фото (миграция 034) =================

let catalogPhotos = [];

function fillCatalog(business) {
  $("f-catalog").checked = Boolean(business && business.catalog_visible);
  $("f-app-button").checked = Boolean(business && business.app_button);
  $("f-city").value = business ? business.city || "" : "";
  $("f-description").value = business ? business.description || "" : "";
  catalogPhotos = business && Array.isArray(business.photos) ? business.photos.slice() : [];
  $("f-coords").value = business && business.lat != null ? `${business.lat}, ${business.lon}` : "";
  showCoordsStatus();
  $("f-photo-status").textContent = "";
  showCatalogPhotos();
}

function showCatalogPhotos() {
  const box = $("f-photos");
  box.replaceChildren(
    ...catalogPhotos.map((id, i) => {
      const b = el("button", "place-photo");
      b.type = "button";
      b.title = "Убрать фото";
      b.style.backgroundImage = `url(/m/${id})`;
      if (i === 0) b.append(el("span", "place-photo-cover", "обложка"));
      b.addEventListener("click", () => {
        catalogPhotos.splice(i, 1);
        showCatalogPhotos();
        $("f-photo-status").textContent = "Фото убрано. Нажмите «Сохранить».";
      });
      return b;
    })
  );
  $("f-photo-file").disabled = catalogPhotos.length >= 8;
}

async function onCatalogPhoto() {
  const input = $("f-photo-file");
  const file = input.files && input.files[0];
  input.value = "";
  if (!file || catalogPhotos.length >= 8) return;
  const status = $("f-photo-status");
  status.textContent = "Обрабатываю фото…";
  try {
    const data = await compressPhoto(file);
    status.textContent = "Загружаю…";
    const res = await api("/api/admin/media", { method: "POST", body: { kind: "place", data } });
    catalogPhotos.push(res.id);
    showCatalogPhotos();
    status.textContent = "Готово. Нажмите «Сохранить».";
  } catch (error) {
    status.textContent = `Не получилось: ${error.message}`;
  }
}

// ================= «Сейчас у нас»: новость, событие, акция (миграция 025) =================

const momentState = { photo: null };

function fillMoment(business) {
  const m = (business && business.moment) || {};
  $("m-title").value = m.title || "";
  $("m-text").value = m.text || "";
  $("m-url").value = m.url || "";
  $("m-button").value = m.button || "";
  $("m-from").value = m.from || "";
  $("m-to").value = m.to || "";
  momentState.photo = m.photo || null;
  $("m-status").textContent = "";
  showMomentPhoto();
}

function showMomentPhoto() {
  const box = $("m-photo-prev");
  box.style.backgroundImage = momentState.photo ? `url(/m/${momentState.photo})` : "";
  box.classList.toggle("has-img", Boolean(momentState.photo));
  $("m-photo-clear").hidden = !momentState.photo;
}

function readMoment() {
  return {
    title: $("m-title").value,
    text: $("m-text").value,
    photo: momentState.photo,
    url: $("m-url").value,
    button: $("m-button").value,
    from: $("m-from").value,
    to: $("m-to").value
  };
}

async function onMomentPhoto() {
  const input = $("m-photo-file");
  const file = input.files && input.files[0];
  input.value = "";
  if (!file) return;
  const status = $("m-status");
  status.textContent = "Обрабатываю фото…";
  try {
    const data = await compressPhoto(file);
    status.textContent = "Загружаю…";
    const res = await api("/api/admin/media", { method: "POST", body: { kind: "moment", data } });
    momentState.photo = res.id;
    showMomentPhoto();
    status.textContent = "Готово. Нажмите «Сохранить».";
  } catch (error) {
    status.textContent = `Не получилось: ${error.message}`;
  }
}

// ================= Свой дизайн: фон-фото и логотип (тема custom, миграция 022) =================

const designState = { bg: null, logo: null };

function fillDesign(business) {
  const d = (business && business.design) || {};
  designState.bg = d.bg || null;
  designState.logo = d.logo || null;
  $("d-dim").value = String(d.dim || 60);
  $("d-dim-val").textContent = $("d-dim").value;
  $("d-glow").checked = d.glow !== false;
  showDesignPreview();
  showDesign();
}

function showDesign() {
  const theme = (document.querySelector('input[name="f-theme"]:checked') || {}).value;
  $("f-design").hidden = theme !== "custom";
}

function showDesignPreview() {
  for (const kind of ["bg", "logo"]) {
    const box = $(`d-${kind}-prev`);
    const id = designState[kind];
    box.style.backgroundImage = id ? `url(/m/${id})` : "";
    box.classList.toggle("has-img", Boolean(id));
    $(`d-${kind}-clear`).hidden = !id;
  }
}

function readDesign() {
  return { bg: designState.bg, logo: designState.logo, dim: Number($("d-dim").value), glow: $("d-glow").checked };
}

async function onDesignFile(kind) {
  const input = $(`d-${kind}-file`);
  const file = input.files && input.files[0];
  input.value = "";
  if (!file) return;
  const status = $("d-status");
  status.textContent = "Обрабатываю картинку…";
  try {
    const data = kind === "bg" ? await compressPhoto(file) : await prepareLogo(file, $("d-logo-light").checked);
    status.textContent = "Загружаю…";
    const res = await api("/api/admin/media", { method: "POST", body: { kind, data } });
    designState[kind] = res.id;
    showDesignPreview();
    status.textContent = `Готово (${Math.round((data.length * 3) / 4 / 1024)} КБ). Нажмите «Сохранить».`;
  } catch (error) {
    status.textContent = `Не получилось: ${error.message}`;
  }
}

async function loadImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

// Фон: длинная сторона до 1280 px, JPEG; качество снижаем, пока не станет ≤ 300 КБ
async function compressPhoto(file) {
  const img = await loadImage(file);
  const k = Math.min(1, 1280 / Math.max(img.naturalWidth, img.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(img.naturalWidth * k);
  canvas.height = Math.round(img.naturalHeight * k);
  canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
  let data;
  for (const q of [0.82, 0.74, 0.66, 0.58, 0.5]) {
    data = canvas.toDataURL("image/jpeg", q);
    if (data.length * 0.75 <= 300 * 1024) break;
  }
  return data;
}

// Логотип: PNG до 900 px. light — тёмный логотип на светлом фоне превращаем в светлый на прозрачном
// (для тёмной страницы и неонового свечения). Пустые поля по краям обрезаем.
async function prepareLogo(file, light) {
  const img = await loadImage(file);
  const k = Math.min(1, 900 / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.round(img.naturalWidth * k);
  const h = Math.round(img.naturalHeight * k);
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(img, 0, 0, w, h);
  const pixels = ctx.getImageData(0, 0, w, h);
  const p = pixels.data;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let i = 0; i < p.length; i += 4) {
    if (light) {
      const lum = 0.299 * p[i] + 0.587 * p[i + 1] + 0.114 * p[i + 2];
      // белое → прозрачное, тёмное → тёплый белый; мягкий порог сохраняет сглаженные края
      const a = Math.max(0, Math.min(255, ((235 - lum) / 175) * 255));
      p[i + 3] = Math.round((a * p[i + 3]) / 255);
      p[i] = 255; p[i + 1] = 246; p[i + 2] = 234;
    }
    if (p[i + 3] > 16) {
      const x = (i / 4) % w, y = Math.floor(i / 4 / w);
      if (x < x0) x0 = x; if (x > x1) x1 = x;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
  }
  if (x1 < 0) throw new Error("на картинке не найден логотип");
  ctx.putImageData(pixels, 0, 0);
  const pad = 4;
  const cw = Math.min(w, x1 - x0 + 1 + pad * 2);
  const ch = Math.min(h, y1 - y0 + 1 + pad * 2);
  const out = document.createElement("canvas");
  out.width = cw;
  out.height = ch;
  out.getContext("2d").drawImage(canvas, Math.max(0, x0 - pad), Math.max(0, y0 - pad), cw, ch, 0, 0, cw, ch);
  return out.toDataURL("image/png");
}

// ================= Меню, каталог, услуги (кнопки «Ещё у нас» на странице отзывов) =================

const XLINK_TYPES = {
  menu: "Меню",
  catalog: "Каталог",
  services: "Услуги и цены",
  booking: "Онлайн-запись",
  delivery: "Доставка",
  site: "Наш сайт",
  tips: "Оставить чаевые",
  pay: "Оплатить счёт",
  custom: "Своя подпись…"
};
const XLINK_MAX = 6;

function xlinkRow(link = {}) {
  const row = el("div", "xlink-row");
  const type = el("select", "xlink-type");
  for (const [value, label] of Object.entries(XLINK_TYPES)) {
    const option = el("option", "", label);
    option.value = value;
    option.selected = (link.type || "menu") === value;
    type.append(option);
  }
  const label = el("input", "xlink-label");
  label.type = "text";
  label.maxLength = 30;
  label.value = link.label || "";
  const icons = state.config.extraLinkIcons || {};
  const picker = el("label", "xlink-icon-picker");
  const icon = el("select", "xlink-icon");
  icon.setAttribute("aria-label", "Значок кнопки");
  icon.add(new Option("Значок: ссылка", ""));
  for (const [key, preset] of Object.entries(icons)) {
    if (key !== "custom") icon.add(new Option(preset.label, key));
  }
  icon.value = Object.hasOwn(icons, link.icon) && link.icon !== "custom" ? link.icon : "";
  const svgNS = "http://www.w3.org/2000/svg";
  const preview = document.createElementNS(svgNS, "svg");
  preview.setAttribute("viewBox", "0 0 24 24");
  preview.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(svgNS, "path");
  preview.append(path);
  picker.append(preview, icon);
  const showIcon = () => path.setAttribute("d", (icons[icon.value] || icons.custom)?.path || "");
  icon.addEventListener("change", showIcon);
  showIcon();
  const url = el("input", "xlink-url");
  url.type = "url";
  url.placeholder = "https://…";
  url.value = link.url || "";
  // Подпись можно задать любой кнопке («Меню» → «Услуги», «Меню бар»); пусто — стандартное название типа
  const showLabel = () => {
    label.placeholder = type.value === "custom" ? "Подпись кнопки" : `Подпись: ${XLINK_TYPES[type.value]}`;
    picker.hidden = type.value !== "custom" || !icons.custom;
  };
  type.addEventListener("change", showLabel);
  showLabel();
  const remove = el("button", "sl-chip-x", "✕");
  remove.type = "button";
  remove.title = "Убрать ссылку";
  remove.addEventListener("click", () => {
    row.remove();
    updateXlinkAdd();
  });
  row.append(type, label, picker, url, remove);
  return row;
}

function updateXlinkAdd() {
  $("f-xlink-add").hidden = $("f-xlinks").children.length >= XLINK_MAX;
}

function readXlinks() {
  return [...$("f-xlinks").querySelectorAll(".xlink-row")]
    .map((row) => {
      const type = row.querySelector(".xlink-type").value;
      const link = { type, url: row.querySelector(".xlink-url").value.trim() };
      const label = row.querySelector(".xlink-label").value.trim();
      if (label || type === "custom") link.label = label;
      const icon = row.querySelector(".xlink-icon").value;
      if (type === "custom" && icon) link.icon = icon;
      return link;
    })
    .filter((link) => link.url || link.label);
}

// ================= Рекомендации: «месяц бесплатно обоим» =================

function fillReferredBy(business) {
  const select = $("f-referred-by");
  const options = [...state.businesses]
    .filter((b) => !business || b.id !== business.id)
    .sort((a, b) => a.name.localeCompare(b.name, "ru"))
    .map((b) => {
      const option = el("option", "", b.name + (b.address ? ` — ${b.address}` : ""));
      option.value = String(b.id);
      return option;
    });
  const none = el("option", "", "— никто —");
  none.value = "";
  select.replaceChildren(none, ...options);
  select.value = business && business.referred_by ? String(business.referred_by) : "";
}

async function loadReferrals(business) {
  $("ref-box").hidden = !business;
  if (!business) return;
  hideError("ref-error");
  $("ref-list").replaceChildren();
  $("ref-visits").textContent = "Загрузка…";
  try {
    const data = await api(`/api/admin/businesses/${business.id}/referrals`);
    if (state.editing !== business) return;
    $("ref-url").value = data.url;
    $("ref-visits").textContent =
      `За 30 дней переходов: со страницы отзывов — ${data.visits.card}, по ссылке владельца — ${data.visits.link}. ` +
      (data.invited.length ? `Привело заведений: ${data.invited.length}.` : "Пока никого не привело.");
    $("ref-list").replaceChildren(...data.invited.map((invited) => referralRow(business, invited)));
  } catch (error) {
    if (state.editing === business) {
      $("ref-visits").textContent = "";
      showError("ref-error", error.message);
    }
  }
}

function referralRow(business, invited) {
  const li = document.createElement("li");
  li.append(el("span", "tg-sub-name", invited.name));
  if (invited.ref_reward_at) {
    li.append(el("span", "sl-meta", `награда выдана ${new Date(invited.ref_reward_at).toLocaleDateString("ru-RU")}`));
  } else if (!invited.paid_until) {
    li.append(el("span", "sl-meta", "ещё не оплатило — награда после первой оплаты"));
  } else {
    const button = el("button", "btn btn-primary btn-small", "Выдать месяц обоим");
    button.type = "button";
    button.addEventListener("click", async () => {
      if (!confirm(`Продлить подписку на 1 месяц «${invited.name}» и «${business.name}»?`)) return;
      button.disabled = true;
      hideError("ref-error");
      try {
        await api(`/api/admin/businesses/${invited.id}/ref-reward`, { method: "POST", body: {} });
        await loadBusinesses(); // обновить «Оплачено до» в списке
        const fresh = businessById(business.id);
        if (fresh && state.editing && state.editing.id === business.id) {
          state.editing = fresh;
          $("f-paid-until").value = fresh.paid_until || "";
          showBillingStatus();
          loadReferrals(fresh);
        }
      } catch (error) {
        showError("ref-error", error.message);
        button.disabled = false;
      }
    });
    li.append(button);
  }
  return li;
}

// Сколько наград «месяц обоим» ждут выдачи (для сводки над списком)
function pendingRewards() {
  return state.businesses.filter((b) => b.referred_by && b.paid_until && !b.ref_reward_at).length;
}

// ================= Подарок для гостей =================

const DEFAULT_PRIZES = [
  { label: "Скидка 5%", weight: 50 },
  { label: "Скидка 10%", weight: 30 },
  { label: "Кофе в подарок", weight: 15 },
  { label: "Десерт в подарок", weight: 5 }
];

function fillBonus(business) {
  $("f-bonus-mode").value = business ? business.bonus_mode || "off" : "off";
  const prizes = business && Array.isArray(business.bonus_prizes) && business.bonus_prizes.length
    ? business.bonus_prizes
    : DEFAULT_PRIZES;
  $("f-prizes").replaceChildren(...prizes.map(prizeRow));
  const legacyRules = business?.wheel_prize_every
    ? [{ every: business.wheel_prize_every, label: business.wheel_prize_label }]
    : [];
  const rules = business?.wheel_prize_rules ?? legacyRules;
  $("f-wheel-rules").replaceChildren(...rules.map(wheelRuleRow));
  $("f-wheel-count").textContent = `Вращений с выдачей подарка: ${business?.wheel_spin_count ?? 0}`;
  $("f-bonus-from").value = business ? business.bonus_from_days ?? 1 : 1;
  $("f-bonus-valid").value = business ? business.bonus_valid_days ?? 14 : 14;
  $("f-bonus-cooldown").value = business ? business.bonus_cooldown_days ?? 30 : 30;
  $("f-bonus-daily").value = business ? business.bonus_daily_limit ?? 50 : 50;
  $("f-stamps-goal").value = business && business.stamps_goal ? String(business.stamps_goal) : "";
  $("f-stamps-prize").value = business ? business.stamps_prize || "" : "";
  $("f-vip-visits").value = business && business.vip_visits ? String(business.vip_visits) : "";
  $("f-vip-gift").value = business ? business.vip_gift || "" : "";
  $("f-friend-gift").value = business ? business.friend_gift || "" : "";
  $("f-friend-reward").value = business ? business.friend_reward || "" : "";
  $("f-sorry-gift").value = business ? business.sorry_gift || "" : "";
  $("f-bonus-conditions").value = business ? business.bonus_conditions || "" : "";
  $("f-bonus-stats").textContent = "";
  showBonusMode();
  updatePrizeShares();
  // Предпросмотр показывает сохранённое колесо этого заведения
  $("f-wheel-preview").hidden = !(business && business.slug && business.bonus_mode === "wheel");
  if (business && business.slug) $("f-wheel-preview").href = `/bonus?b=${encodeURIComponent(business.slug)}&s=qr&preview=1`;
  if (business && business.bonus_mode && business.bonus_mode !== "off") loadBonusStats(business);
  loadStaffLinks(business);
}

// ---------- Ссылки для персонала (/k/...) ----------

async function loadStaffLinks(business) {
  $("staff-box").hidden = !business;
  $("team-box").hidden = !business;
  if (!business) return;
  hideError("staff-error");
  hideError("team-error");
  $("staff-list").replaceChildren();
  $("team-list").replaceChildren();
  try {
    // Сотрудники и карты заведения нужны и для выбора «Чья ссылка»; имя бота приложения — для ссылки в Telegram
    const [rows, team, cards, appConfig] = await Promise.all([
      api(`/api/admin/businesses/${business.id}/staff-links`),
      api(`/api/admin/businesses/${business.id}/staff`),
      api("/api/admin/cards"),
      state.appConfig ? Promise.resolve(state.appConfig) : fetch("/api/app/config").then((r) => r.json()).catch(() => null)
    ]);
    state.appConfig = appConfig;
    if (state.editing !== business) return;
    state.team = team;
    renderTeam(business, team, cards.filter((c) => c.business_id === business.id && c.is_active && !c.is_table));
    renderStaffLinks(business, rows);
  } catch (error) {
    if (state.editing === business) showError("staff-error", error.message);
  }
}

// ---------- AI-разбор отзывов (ai.js, миграция 046): настроен ли ключ и расход за месяц ----------

async function loadAiStatus() {
  const box = $("ai-status");
  box.textContent = "";
  try {
    const s = await api("/api/admin/ai/status");
    box.textContent = s.configured
      ? `Ключ Yandex Cloud подключён. В этом месяце: ${s.requests} запросов, ${s.tokens.toLocaleString("ru-RU")} токенов ≈ ${s.rub.toFixed(2)} ₽ ` +
        `(лимит ${s.limit.toLocaleString("ru-RU")} токенов)${s.failed ? `, ошибок: ${s.failed}` : ""}.`
      : "Ключ Yandex Cloud на сервере не задан — галочку можно поставить, но разметка начнётся, когда ключ появится.";
  } catch (error) {
    box.textContent = error.message;
  }
}

// ---------- Меню (menu.js, миграция 047): списком текста, сохраняется кнопкой «Сохранить» заведения ----------

async function loadMenuText(business) {
  state.menuText = "";
  $("f-menu").value = "";
  $("f-menu-info").textContent = "";
  if (!business) return;
  try {
    const data = await api(`/api/admin/businesses/${business.id}/menu`);
    if (state.editing !== business) return;
    state.menuText = data.text;
    $("f-menu").value = data.text;
    $("f-menu-info").textContent = data.count
      ? `Позиций: ${data.count}${data.photos ? `, с фото: ${data.photos}` : ""}. Фото, описания и «в наличии» владелец меняет в «Настройках».`
      : "Меню пустое — кнопка «Меню» ведёт на внешнюю ссылку из «Меню, каталог, услуги», если она есть.";
  } catch (error) {
    $("f-menu-info").textContent = error.message;
  }
}

async function onAiTest() {
  const out = $("ai-test-result");
  $("ai-test").disabled = true;
  out.textContent = "Спрашиваем YandexGPT…";
  try {
    const r = await api("/api/admin/ai/test", { method: "POST", body: {} });
    out.textContent = r.ok ? `✓ Ключ работает. YandexGPT ответил: «${r.answer}»` : `✗ ${r.error}`;
    loadAiStatus();
  } catch (error) {
    out.textContent = `✗ ${error.message}`;
  } finally {
    $("ai-test").disabled = false;
  }
}

// ---------- Сотрудники (staff.js, миграция 043) ----------

function renderTeam(business, team, cards) {
  $("team-list").replaceChildren(
    ...team.map((s) => {
      const li = document.createElement("li");
      const row = el("div", "link-row");
      const name = el("input");
      name.type = "text";
      name.maxLength = 40;
      name.value = s.name;
      name.setAttribute("aria-label", "Имя");
      const tips = el("input");
      tips.type = "url";
      tips.value = s.tips_url || "";
      tips.placeholder = "Ссылка на чаевые";
      tips.setAttribute("aria-label", "Ссылка на чаевые");
      const card = el("select");
      card.setAttribute("aria-label", "Личная карта");
      const none = el("option", "", "— без личной карты —");
      none.value = "";
      const mine = (s.cards[0] || {}).id;
      card.append(
        none,
        ...cards
          .filter((c) => !c.staff_id || c.staff_id === s.id)
          .map((c) => {
            const o = el("option", "", formatCardCode(c.code) + (c.label ? ` · ${c.label}` : ""));
            o.value = String(c.id);
            return o;
          })
      );
      card.value = mine ? String(mine) : "";
      row.append(name, tips, card);

      const active = el("label", "check tg-manage");
      const box = el("input");
      box.type = "checkbox";
      box.checked = s.is_active;
      active.append(box, " Работает");
      // Сохраняется само при любом изменении — отдельную кнопку легко пропустить
      // и нажать «Сохранить» всего заведения (тогда выбор карты терялся)
      const status = el("span", "sl-meta", "");
      const save = async () => {
        hideError("team-error");
        status.textContent = "Сохраняем…";
        try {
          await api(`/api/admin/staff/${s.id}`, {
            method: "PATCH",
            body: { name: name.value, tips_url: tips.value, is_active: box.checked, card_id: card.value || null }
          });
          status.textContent = "✓ Сохранено";
          toast(`Сохранено: ${name.value}`);
          await loadStaffLinks(business);
        } catch (error) {
          status.textContent = "";
          showError("team-error", error.message);
        }
      };
      card.addEventListener("change", save);
      box.addEventListener("change", save);
      name.addEventListener("change", save);
      tips.addEventListener("change", save);
      li.append(row, active, status);
      return li;
    })
  );
}

async function onAddStaff() {
  const business = state.editing;
  if (!business) return;
  hideError("team-error");
  $("team-add").disabled = true;
  try {
    await api(`/api/admin/businesses/${business.id}/staff`, {
      method: "POST",
      body: { name: $("team-name").value, tips_url: $("team-tips").value }
    });
    $("team-name").value = "";
    $("team-tips").value = "";
    await loadStaffLinks(business);
  } catch (error) {
    showError("team-error", error.message);
  } finally {
    $("team-add").disabled = false;
  }
}

function renderStaffLinks(business, rows) {
  const shortDate = (iso) =>
    new Date(iso).toLocaleString("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Moscow" }) + " МСК";
  $("staff-list").replaceChildren(
    ...rows.map((link) => {
      const li = document.createElement("li");
      const row = el("div", "link-row");
      const input = el("input");
      input.type = "text";
      input.readOnly = true;
      input.value = link.url;
      const copy = el("button", "btn btn-secondary", "Копировать");
      copy.type = "button";
      copy.addEventListener("click", () => copyText(link.url));
      const open = el("a", "btn btn-secondary", "Открыть");
      open.href = link.url;
      open.target = "_blank";
      open.rel = "noopener noreferrer";
      row.append(input, copy, open);

      // «Сервис в зале»: та же ссылка + /calls — страница вызовов со звуком
      let callsRow = null;
      if (Array.isArray(business.modules) && business.modules.includes("service")) {
        const callsUrl = `${link.url.replace(/\/+$/, "")}/calls`;
        callsRow = el("div", "link-row");
        const callsInput = el("input");
        callsInput.type = "text";
        callsInput.readOnly = true;
        callsInput.value = callsUrl;
        const callsCopy = el("button", "btn btn-secondary", "Копировать");
        callsCopy.type = "button";
        callsCopy.addEventListener("click", () => copyText(callsUrl));
        const callsOpen = el("a", "btn btn-secondary", "Вызовы");
        callsOpen.href = callsUrl;
        callsOpen.target = "_blank";
        callsOpen.rel = "noopener noreferrer";
        callsRow.append(callsInput, callsCopy, callsOpen);
      }

      // Та же ссылка в Telegram-приложении (раздел «Работа»): отправьте её официанту, он нажмёт «Подключить»
      let tgRow = null;
      const app = state.appConfig;
      if (app && app.bot && app.app) {
        const tgUrl = `https://t.me/${app.bot}/${app.app}?startapp=k_${link.token}`;
        tgRow = el("div", "link-row");
        const tgInput = el("input");
        tgInput.type = "text";
        tgInput.readOnly = true;
        tgInput.value = tgUrl;
        const tgCopy = el("button", "btn btn-secondary", "Копировать");
        tgCopy.type = "button";
        tgCopy.addEventListener("click", () => copyText(tgUrl));
        const tgOpen = el("a", "btn btn-secondary", "Telegram");
        tgOpen.href = tgUrl;
        tgOpen.target = "_blank";
        tgOpen.rel = "noopener noreferrer";
        tgRow.append(tgInput, tgCopy, tgOpen);
      }

      const meta = el(
        "span",
        "sl-meta",
        `${link.label ? `${link.label} · ` : ""}создана ${shortDate(link.created_at)} · ` +
          (link.last_used_at ? `последнее погашение ${shortDate(link.last_used_at)}` : "ещё не гасили коды")
      );
      const remove = el("button", "btn btn-danger btn-small", "Отключить");
      remove.type = "button";
      remove.addEventListener("click", async () => {
        if (!confirm("Отключить эту ссылку? По ней больше нельзя будет гасить коды.")) return;
        remove.disabled = true;
        try {
          await api(`/api/admin/staff-links/${link.token}`, { method: "DELETE" });
          loadStaffLinks(business);
        } catch (error) {
          showError("staff-error", error.message);
          remove.disabled = false;
        }
      });
      // Чья ссылка: «Принял» на странице вызовов засчитывается этому сотруднику
      const owner = el("select");
      owner.setAttribute("aria-label", "Чья ссылка");
      const nobody = el("option", "", "Чья ссылка: не указано");
      nobody.value = "";
      owner.append(
        nobody,
        ...(state.team || [])
          .filter((s) => s.is_active || s.id === link.staff_id)
          .map((s) => {
            const o = el("option", "", `Чья ссылка: ${s.name}`);
            o.value = String(s.id);
            return o;
          })
      );
      owner.value = link.staff_id ? String(link.staff_id) : "";
      owner.addEventListener("change", async () => {
        hideError("staff-error");
        try {
          await api(`/api/admin/staff-links/${link.token}`, { method: "PATCH", body: { staff_id: owner.value || null } });
          toast("Сохранено");
        } catch (error) {
          showError("staff-error", error.message);
        }
      });
      li.append(row, ...(callsRow ? [callsRow] : []), ...(tgRow ? [tgRow] : []), ...((state.team || []).length ? [owner] : []), meta, remove);
      return li;
    })
  );
}

async function onCreateStaffLink() {
  const business = state.editing;
  if (!business) return;
  hideError("staff-error");
  $("staff-create").disabled = true;
  try {
    await api(`/api/admin/businesses/${business.id}/staff-links`, {
      method: "POST",
      body: { label: $("staff-label").value }
    });
    $("staff-label").value = "";
    await loadStaffLinks(business);
  } catch (error) {
    showError("staff-error", error.message);
  } finally {
    $("staff-create").disabled = false;
  }
}

function showBonusMode() {
  const mode = $("f-bonus-mode").value;
  $("f-bonus-settings").hidden = mode === "off";
  $("f-fixed-box").hidden = mode !== "fixed";
  $("f-wheel-box").hidden = mode !== "wheel";
  for (const input of $("f-wheel-rules").querySelectorAll(".wheel-rule-every")) {
    input.disabled = mode !== "wheel";
  }
}

function prizeRow(prize) {
  const row = el("div", "prize-row");
  const label = el("input");
  label.type = "text";
  label.maxLength = 30;
  label.placeholder = "Название приза";
  label.value = prize.label || "";
  label.className = "prize-label";
  label.addEventListener("input", fillWheelPrizes);
  const weight = el("input");
  weight.type = "number";
  weight.min = "0.1";
  weight.max = "1000";
  weight.step = "0.1";
  weight.inputMode = "decimal";
  weight.value = String(prize.weight || 10);
  weight.className = "prize-weight";
  weight.title = "Вес: чем больше, тем чаще выпадает";
  weight.addEventListener("input", updatePrizeShares);
  const share = el("span", "prize-share", "");
  // Включён / выключен: выключенный приз хранится, но на колесе его нет
  const onWrap = el("label", "prize-on");
  const on = el("input");
  on.type = "checkbox";
  on.className = "prize-active";
  on.checked = prize.active !== false;
  on.title = "Приз на колесе";
  on.addEventListener("change", updatePrizeShares);
  onWrap.append(on, el("span", "", "вкл"));
  const move = (dir) => {
    const sibling = dir < 0 ? row.previousElementSibling : row.nextElementSibling;
    if (!sibling) return;
    if (dir < 0) sibling.before(row);
    else sibling.after(row);
    updatePrizeShares();
  };
  const up = el("button", "sl-chip-x prize-move", "↑");
  up.type = "button";
  up.title = "Выше (раньше по часовой стрелке)";
  up.addEventListener("click", () => move(-1));
  const down = el("button", "sl-chip-x prize-move", "↓");
  down.type = "button";
  down.title = "Ниже";
  down.addEventListener("click", () => move(1));
  const remove = el("button", "sl-chip-x", "✕");
  remove.type = "button";
  remove.title = "Убрать приз";
  remove.addEventListener("click", () => {
    row.remove();
    updatePrizeShares();
  });
  const top = el("div", "prize-top");
  top.append(label, weight, share, onWrap, up, down, remove);

  // Ещё: значок, цвет сектора, описание, свои условия и срок
  const more = el("details", "prize-more");
  more.append(el("summary", "", "Значок, цвет, описание, условия"));
  const select = (cls, list, value) => {
    const s = el("select", cls);
    for (const [key, text] of Object.entries(list)) {
      const o = el("option", "", text);
      o.value = key;
      s.append(o);
    }
    s.value = list[value] ? value : "auto";
    return s;
  };
  const field = (title, input) => {
    const wrap = el("label", "prize-field");
    wrap.append(el("span", "", title), input);
    return wrap;
  };
  const text = (cls, max, value, placeholder) => {
    const i = el("input", cls);
    i.type = "text";
    i.maxLength = max;
    i.value = value || "";
    i.placeholder = placeholder;
    return i;
  };
  const days = el("input", "prize-days");
  days.type = "number";
  days.min = "1";
  days.max = "365";
  days.step = "1";
  days.placeholder = "как у всех";
  days.value = prize.valid_days ? String(prize.valid_days) : "";
  more.append(
    field("Значок", select("prize-icon", PRIZE_ICONS, prize.icon)),
    field("Цвет сектора", select("prize-tone", PRIZE_TONES, prize.tone)),
    field("Описание (в карточке подарка)", text("prize-desc", 80, prize.description, "Любой объём, на любом молоке")),
    field("Свои условия (пусто — общие)", text("prize-cond", 120, prize.conditions, "Только в будни до 12:00")),
    field("Свой срок действия, дней", days)
  );
  row.append(top, more);
  return row;
}

// Те же списки, что в src/bonus.js (WHEEL_ICONS / WHEEL_TONES) — сервер проверяет значения
const PRIZE_ICONS = { auto: "Авто — по названию", coffee: "Чашка", discount: "Скидка", drink: "Напиток", dessert: "Десерт", gift: "Подарок", chef: "От шефа", star: "Звезда" };
const PRIZE_TONES = { auto: "Авто — чередовать", navy: "Глубокий синий", midnight: "Тёмно-синий", cream: "Кремовый", gold: "Светлое золото" };
const PRIZES_MAX = 8;
const PRIZES_RECOMMENDED = 6;

function readPrizes() {
  if ($("f-bonus-mode").value !== "wheel") return [];
  return [...$("f-prizes").children]
    .map((row) => {
      const q = (s) => row.querySelector(s);
      const p = {
        label: q(".prize-label").value.trim(),
        weight: Number(q(".prize-weight").value),
        active: q(".prize-active").checked,
        icon: q(".prize-icon").value,
        tone: q(".prize-tone").value
      };
      const desc = q(".prize-desc").value.trim();
      const cond = q(".prize-cond").value.trim();
      const days = q(".prize-days").value.trim();
      if (desc) p.description = desc;
      if (cond) p.conditions = cond;
      if (days) p.valid_days = Number(days);
      return p;
    })
    .filter((p) => p.label);
}

// Рядом с весом показываем шанс в процентах (среди включённых) — так понятнее
const prizePercent = new Intl.NumberFormat("ru-RU", {
  style: "percent",
  minimumFractionDigits: 1,
  maximumFractionDigits: 1
});

function updatePrizeShares() {
  const rows = [...$("f-prizes").children];
  const isOn = (row) => row.querySelector(".prize-active").checked;
  const total = rows.reduce((sum, row) => sum + (isOn(row) ? Number(row.querySelector(".prize-weight").value) || 0 : 0), 0);
  for (const row of rows) {
    let display = "выкл";
    if (isOn(row)) {
      const share = total ? Number(row.querySelector(".prize-weight").value) / total : 0;
      display = total ? prizePercent.format(share) : "";
      if (share > 0 && share < 0.001) display = `<${prizePercent.format(0.001)}`;
    }
    row.querySelector(".prize-share").textContent = display;
    row.classList.toggle("is-off", !isOn(row));
  }
  $("f-prize-add").hidden = rows.length >= PRIZES_MAX;
  fillWheelPrizes();
  const active = rows.filter(isOn).length;
  const note = $("f-prizes-note");
  if (note) {
    note.textContent = active > PRIZES_RECOMMENDED
      ? `Включено ${active} призов — надписи на колесе мельче. Лучше всего читается до ${PRIZES_RECOMMENDED}.`
      : `Включено ${active} из ${rows.length}. Порядок в списке — порядок секторов по часовой стрелке.`;
  }
}

function wheelRuleRow(rule) {
  const row = $("f-wheel-rule-template").content.firstElementChild.cloneNode(true);
  row.querySelector(".wheel-rule-every").value = rule.every ?? "";
  const prize = row.querySelector(".wheel-rule-prize");
  prize.add(new Option(rule.label || "Выберите подарок", rule.label || ""));
  row.querySelector(".wheel-rule-remove").addEventListener("click", () => {
    row.remove();
    fillWheelPrizes();
    $("f-wheel-rule-add").focus();
  });
  return row;
}

function fillWheelPrizes() {
  const labels = [...$("f-prizes").children]
    .filter((row) => row.querySelector(".prize-active").checked)
    .map((row) => row.querySelector(".prize-label").value.trim())
    .filter(Boolean);
  const unique = labels.filter((label) => labels.indexOf(label) === labels.lastIndexOf(label));
  for (const select of $("f-wheel-rules").querySelectorAll(".wheel-rule-prize")) {
    const selected = select.value;
    select.replaceChildren(new Option("Выберите подарок", ""), ...unique.map((label) => new Option(label, label)));
    if (selected && !unique.includes(selected)) select.add(new Option(`${selected} (недоступен)`, selected));
    select.value = selected;
  }
  $("f-wheel-rule-add").disabled = $("f-wheel-rules").children.length >= 50;
}

async function loadBonusStats(business) {
  try {
    const s = await api(`/api/admin/businesses/${business.id}/bonus-stats`);
    if (state.editing !== business) return;
    $("f-wheel-count").textContent = `Вращений с выдачей подарка: ${s.wheel_spin_count}`;
    $("f-bonus-stats").textContent = `За 30 дней: выдано ${s.issued}, погашено ${s.redeemed}`;
    $("f-bonus-stats").className = "billing-status ok";
  } catch {
    // счётчики — не главное, форму не ломаем
  }
}

// Оплаты по QR (pay.js): сбор TapReview за прошлый месяц — к счёту заведению, за текущий — на сегодня
async function loadPayFee(business) {
  const box = $("f-pay-fee");
  box.hidden = true;
  if (!business || !business.pay_on) return;
  try {
    const f = await api(`/api/admin/businesses/${business.id}/pay-fee`);
    if (state.editing !== business) return;
    const rub = (k) => `${(k / 100).toLocaleString("ru-RU", { maximumFractionDigits: 2 })} ₽`;
    box.textContent = `Сбор за ${f.prev.name}: ${rub(f.prev.fee)} — выставить счёт · за ${f.cur.name} на сегодня: ${rub(f.cur.fee)}`;
    box.className = "billing-status ok";
    box.hidden = false;
  } catch {
    // счётчик — не главное, форму не ломаем
  }
}

// ================= Подписка =================
// Те же правила, что в src/billing.js: дни по Москве, 3 дня отсрочки, напоминание за 5 дней

const GRACE_DAYS = 3;
const REMIND_DAYS = 5;
const DAY_MS = 24 * 60 * 60 * 1000;

function mskToday() {
  return new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function dayNum(iso) {
  return Math.round(Date.parse(`${iso}T00:00:00Z`) / DAY_MS);
}

function isoFromDayNum(n) {
  return new Date(n * DAY_MS).toISOString().slice(0, 10);
}

function prettyDay(iso, withYear = false) {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString("ru-RU", {
    day: "numeric",
    month: "short",
    ...(withYear ? { year: "numeric" } : {}),
    timeZone: "UTC"
  });
}

// { state: none|ok|ending|grace|expired, tone, short, long }
function billingInfo(paidUntil) {
  if (!paidUntil) return { state: "none", tone: "", short: "", long: "Подписка не ведётся — всё работает всегда." };
  const left = dayNum(paidUntil) - dayNum(mskToday());
  const date = prettyDay(paidUntil, true);
  if (left >= REMIND_DAYS) {
    return { state: "ok", tone: "ok", short: `до ${prettyDay(paidUntil)}`, long: `Оплачено до ${date} (ещё ${left} дн.)` };
  }
  if (left >= 0) {
    const when = left === 0 ? "сегодня последний день" : `осталось ${left} дн.`;
    return { state: "ending", tone: "soon", short: `до ${prettyDay(paidUntil)} · ${when}`, long: `Оплачено до ${date} — ${when}. Владелец видит напоминание.` };
  }
  if (-left <= GRACE_DAYS) {
    const off = prettyDay(isoFromDayNum(dayNum(paidUntil) + GRACE_DAYS + 1));
    return { state: "grace", tone: "bad", short: `просрочено · отключится ${off}`, long: `Срок прошёл ${date}. Отсрочка: карта отключится ${off}.` };
  }
  return { state: "expired", tone: "bad", short: `отключено с ${prettyDay(isoFromDayNum(dayNum(paidUntil) + GRACE_DAYS + 1))}`, long: `Не оплачено с ${date}: карта ведёт сразу на площадку, статистика владельца на паузе.` };
}

// Группа для фильтра списка: soon (скоро продление или отсрочка), expired, none, ok
function billingGroup(business) {
  const s = billingInfo(business.paid_until).state;
  return s === "ending" || s === "grace" ? "soon" : s;
}

function renderBillingSummary() {
  const box = $("billing-summary");
  const tracked = state.businesses.filter((b) => b.paid_until);
  if (!tracked.length) {
    box.hidden = true;
    return;
  }
  let paying = 0;
  let income = 0;
  let soon = 0;
  let expired = 0;
  for (const b of tracked) {
    const s = billingInfo(b.paid_until).state;
    if (s === "expired") {
      expired++;
      continue;
    }
    paying++;
    income += b.monthly_price || 0;
    if (s === "ending" || s === "grace") soon++;
  }
  box.replaceChildren(
    "Платят: ", el("b", "", String(paying)),
    " · В месяц: ", el("b", "", `${income.toLocaleString("ru-RU")} ₽`),
    " · Скоро продление: ", el("b", soon ? "warn" : "", String(soon)),
    " · Отключены за неуплату: ", el("b", expired ? "bad" : "", String(expired))
  );
  const rewards = pendingRewards();
  if (rewards) box.append(" · Награды за рекомендации к выдаче: ", el("b", "warn", String(rewards)));
  box.hidden = false;
}

function showBillingStatus() {
  const info = billingInfo($("f-paid-until").value);
  const node = $("f-billing-status");
  node.textContent = info.long;
  node.className = `billing-status ${info.tone}`;
}

// +N месяцев: если подписка ещё идёт (или в отсрочке) — от конца срока, иначе — с сегодняшнего дня
function extendPaidUntil(months) {
  const current = $("f-paid-until").value;
  const today = mskToday();
  const fromEnd = current && dayNum(current) >= dayNum(today) - GRACE_DAYS;
  const base = fromEnd ? current : isoFromDayNum(dayNum(today) - 1);
  $("f-paid-until").value = addMonths(base, months);
  showBillingStatus();
}

function addMonths(iso, months) {
  const [y, m, d] = iso.split("-").map(Number);
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, lastDay));
  return target.toISOString().slice(0, 10);
}

async function onSave(event) {
  event.preventDefault();
  hideError("editor-error");

  const button = $("save-button");
  button.disabled = true;
  button.textContent = "Сохраняем…";

  try {
    const isNew = !state.editing;
    const saved = isNew
      ? await api("/api/admin/businesses", { method: "POST", body: readForm() })
      : await api(`/api/admin/businesses/${state.editing.id}`, {
          method: "PATCH",
          body: readForm()
        });

    // Меню (menu.js) сохраняется этой же кнопкой — если его меняли
    if ($("f-menu").value !== state.menuText) {
      await api(`/api/admin/businesses/${saved.id}/menu`, { method: "PUT", body: { text: $("f-menu").value } });
      state.menuText = $("f-menu").value;
    }

    upsertBusiness(saved);
    renderList();

    if (isNew) {
      // Оставляем окно открытым: сразу видна готовая ссылка для NFC и QR
      openEditor(saved);
      toast("Бизнес создан. Ссылка готова.");
    } else {
      closeEditor();
      toast("Сохранено");
    }
  } catch (error) {
    showError("editor-error", error.message);
  } finally {
    button.disabled = false;
    button.textContent = "Сохранить";
  }
}

async function onDelete() {
  const business = state.editing;
  if (!business) return;

  const ok = confirm(
    `Удалить «${business.name}» навсегда?\n\n` +
      "Страница перестанет открываться, статистика удалится.\n" +
      "Если нужно временно отключить — лучше снимите галочку «Активен»."
  );
  if (!ok) return;

  try {
    await api(`/api/admin/businesses/${business.id}`, { method: "DELETE" });
    state.businesses = state.businesses.filter((b) => b.id !== business.id);
    renderList();
    closeEditor();
    toast("Бизнес удалён");
  } catch (error) {
    showError("editor-error", error.message);
  }
}

function upsertBusiness(saved) {
  const index = state.businesses.findIndex((b) => b.id === saved.id);
  if (index === -1) {
    state.businesses.unshift(saved);
  } else {
    state.businesses[index] = saved;
  }
}

// ================= Группы заведений =================
// Группа = одна ссылка /g/... (QR / NFC), на странице — список заведений.
// Сами заведения — обычные бизнесы из первой вкладки, они не меняются.

async function loadGroups() {
  $("g-loading").hidden = false;
  hideError("g-list-error");

  try {
    state.groups = await api("/api/admin/groups");
    state.groupsLoaded = true;
    renderGroups();
  } catch (error) {
    if (!$("app-view").hidden) {
      showError("g-list-error", error.message);
    }
  } finally {
    $("g-loading").hidden = true;
  }
}

function businessById(id) {
  return state.businesses.find((b) => b.id === id);
}

function renderGroups() {
  $("g-rows").replaceChildren(...state.groups.map(renderGroupRow));
  $("g-table").hidden = state.groups.length === 0;
  $("g-empty").hidden = state.groups.length !== 0;
}

function renderGroupRow(group) {
  const tr = document.createElement("tr");

  const nameCell = document.createElement("td");
  nameCell.append(el("div", "cell-name", group.name));
  if (group.tagline) nameCell.append(el("div", "cell-sub", group.tagline));

  const names = (group.business_ids || [])
    .map(businessById)
    .filter(Boolean)
    .map((b) => b.name);
  const venuesCell = el("td", "cell-sub", names.length ? names.join(", ") : "—");

  const statusCell = document.createElement("td");
  statusCell.append(
    group.is_active
      ? el("span", "badge badge-on", "Активна")
      : el("span", "badge badge-off", "Выключена")
  );

  const linkCell = document.createElement("td");
  const linkWrap = el("div", "slug-cell");
  const copyButton = el("button", "btn btn-secondary btn-small", "Копировать");
  copyButton.type = "button";
  copyButton.addEventListener("click", () => copyText(groupUrl(group)));
  linkWrap.append(el("span", "slug", `/g/${group.slug}`), copyButton);
  linkCell.append(linkWrap);

  const actionsCell = el("td", "cell-actions");
  const openLink = el("a", "btn btn-ghost btn-small", "Открыть ↗");
  openLink.href = groupUrl(group);
  openLink.target = "_blank";
  openLink.rel = "noopener";
  const editButton = el("button", "btn btn-secondary btn-small", "Изменить");
  editButton.type = "button";
  editButton.addEventListener("click", () => openGroupEditor(group));
  actionsCell.append(openLink, editButton);

  tr.append(nameCell, venuesCell, statusCell, linkCell, actionsCell);
  return tr;
}

function openGroupEditor(group) {
  // Без списка бизнесов нельзя показать состав группы (и при сохранении он бы потерялся)
  if (!state.businesses.length && (!group || group.business_ids.length)) {
    toast("Список заведений ещё загружается — попробуйте через секунду");
    return;
  }
  state.editingGroup = group;
  hideError("g-editor-error");

  $("g-editor-title").textContent = group ? "Редактирование группы" : "Новая группа";
  $("g-delete-button").hidden = !group;

  $("g-name").value = group ? group.name : "";
  $("g-tagline").value = group ? group.tagline || "" : "";
  $("g-logo").value = group ? group.logo_url || "" : "";
  $("g-active").checked = group ? group.is_active : true;

  // Удалённые бизнесы из группы просто пропускаем
  state.groupItems = group ? (group.business_ids || []).filter((id) => businessById(id)) : [];
  renderGroupItems();

  $("g-link-box").hidden = !group;
  if (group) {
    $("g-link-url").value = groupSourceUrl(group, "nfc");
    $("g-link-open").href = groupUrl(group);
    $("g-qr-preview").src =
      `data:image/svg+xml;charset=utf-8,${encodeURIComponent(qrSvg(groupSourceUrl(group, "qr")))}`;
  }

  if (!$("group-editor").open) $("group-editor").showModal();
  $("g-name").focus();
}

function closeGroupEditor() {
  $("group-editor").close();
  state.editingGroup = null;
}

function renderGroupItems() {
  const items = state.groupItems.map((id, index) => {
    const business = businessById(id);
    const li = el("li", "group-item");

    const text = el("div", "group-item-text");
    text.append(el("div", "cell-name", business.name));
    if (!business.is_active) {
      text.append(el("div", "cell-sub", "Выключен — на странице группы не показывается"));
    }

    const buttons = el("div", "group-item-buttons");
    buttons.append(
      smallButton("↑", "Выше", index === 0, () => moveGroupItem(index, -1)),
      smallButton("↓", "Ниже", index === state.groupItems.length - 1, () => moveGroupItem(index, 1)),
      smallButton("✕", "Убрать из группы", false, () => {
        state.groupItems.splice(index, 1);
        renderGroupItems();
      })
    );

    li.append(text, buttons);
    return li;
  });
  $("g-items").replaceChildren(...items);
  $("g-items-empty").hidden = items.length !== 0;

  // В списке «Добавить» — только те, кого ещё нет в группе
  const select = $("g-add-select");
  const available = state.businesses
    .filter((b) => !state.groupItems.includes(b.id))
    .sort((a, b) => a.name.localeCompare(b.name, "ru"));
  const placeholder = el(
    "option",
    "",
    available.length ? "— выберите заведение —" : "Все заведения уже в группе"
  );
  placeholder.value = "";
  select.replaceChildren(
    placeholder,
    ...available.map((b) => {
      const option = el("option", "", b.is_active ? b.name : `${b.name} (выключен)`);
      option.value = String(b.id);
      return option;
    })
  );
  select.disabled = available.length === 0;
  $("g-add-button").disabled = available.length === 0;
}

function smallButton(label, title, disabled, onClick) {
  const button = el("button", "btn btn-ghost btn-small", label);
  button.type = "button";
  button.title = title;
  button.setAttribute("aria-label", title);
  button.disabled = disabled;
  button.addEventListener("click", onClick);
  return button;
}

function addGroupItem() {
  const id = Number($("g-add-select").value);
  if (!id) return;
  state.groupItems.push(id);
  renderGroupItems();
}

function moveGroupItem(index, step) {
  const items = state.groupItems;
  [items[index], items[index + step]] = [items[index + step], items[index]];
  renderGroupItems();
}

async function onSaveGroup(event) {
  event.preventDefault();
  hideError("g-editor-error");

  const button = $("g-save-button");
  button.disabled = true;
  button.textContent = "Сохраняем…";

  const body = {
    name: $("g-name").value,
    tagline: $("g-tagline").value,
    logo_url: $("g-logo").value,
    business_ids: state.groupItems,
    is_active: $("g-active").checked
  };

  try {
    const isNew = !state.editingGroup;
    const saved = isNew
      ? await api("/api/admin/groups", { method: "POST", body })
      : await api(`/api/admin/groups/${state.editingGroup.id}`, { method: "PATCH", body });

    const index = state.groups.findIndex((g) => g.id === saved.id);
    if (index === -1) state.groups.unshift(saved);
    else state.groups[index] = saved;
    renderGroups();

    if (isNew) {
      openGroupEditor(saved);
      toast("Группа создана. Ссылка готова.");
    } else {
      closeGroupEditor();
      toast("Сохранено");
    }
  } catch (error) {
    showError("g-editor-error", error.message);
  } finally {
    button.disabled = false;
    button.textContent = "Сохранить";
  }
}

async function onDeleteGroup() {
  const group = state.editingGroup;
  if (!group) return;

  const ok = confirm(
    `Удалить группу «${group.name}»?\n\n` +
      "Страница группы и её QR перестанут работать.\n" +
      "Сами заведения и их страницы останутся."
  );
  if (!ok) return;

  try {
    await api(`/api/admin/groups/${group.id}`, { method: "DELETE" });
    state.groups = state.groups.filter((g) => g.id !== group.id);
    renderGroups();
    closeGroupEditor();
    toast("Группа удалена");
  } catch (error) {
    showError("g-editor-error", error.message);
  }
}

// ================= Шаблонные карты =================
// У каждой напечатанной карты свой код и QR: /c/КОД. Карта привязывается к бизнесу
// здесь, и её можно в любой момент перепривязать — без перепечатки.

async function loadCards() {
  $("c-loading").hidden = false;
  hideError("c-list-error");

  try {
    const [cards, stats] = await Promise.all([
      api("/api/admin/cards"),
      api("/api/admin/card-stats?days=30").catch(() => ({ rows: [] }))
    ]);
    state.cards = cards;
    state.cardStats = {};
    for (const row of stats.rows) {
      state.cardStats[row.card_id] = row;
    }
    state.cardsLoaded = true;
    renderCards();
    openPendingCard();
  } catch (error) {
    if (!$("app-view").hidden) {
      showError("c-list-error", error.message);
    }
  } finally {
    $("c-loading").hidden = true;
  }
}

// Открыть карту из ссылки ?card=КОД — когда загружены и карты, и бизнесы
function openPendingCard() {
  const code = state.pendingCardCode;
  if (!code || !state.cardsLoaded || !state.businessesLoaded) return;
  state.pendingCardCode = null;

  const card = state.cards.find((c) => c.code === code);
  if (card) {
    setCardKind(card.kind === "platform" ? "platform" : "card");
    openCardEditor(card);
  } else {
    toast(`Карта ${formatCardCode(code)} не найдена`);
  }
}

function cardStatus(card) {
  if (!card.is_active) return "off";
  return card.business_id ? "assigned" : "free";
}

function setCardKind(kind) {
  state.cardKind = kind;
  state.cardFilter = "all";
  $("c-search").value = "";
  const platform = kind === "platform";
  $("c-title").textContent = platform ? "Платформы" : "Карты";
  $("c-search").placeholder = platform ? "Номер платформы или заведение" : "Номер карты или заведение";
  $("c-issue-button").textContent = platform ? "+ Выпустить платформы" : "+ Выпустить карты";
  for (const chip of document.querySelectorAll("#cards-section [data-card-kind]")) {
    const selected = chip.dataset.cardKind === kind;
    chip.classList.toggle("active", selected);
    chip.setAttribute("aria-pressed", String(selected));
  }
  for (const chip of document.querySelectorAll("#cards-section [data-filter]")) {
    chip.classList.toggle("active", chip.dataset.filter === "all");
  }
  if (state.cardsLoaded) renderCards();
}

function cardsForKind() {
  return state.cards.filter((card) => (card.kind || "card") === state.cardKind);
}

function filteredCards(cards = cardsForKind()) {
  const query = $("c-search").value.trim().toLowerCase();
  const codeQuery = normalizeCardCode(query, true);

  return cards.filter((card) => {
    if (state.cardFilter !== "all" && cardStatus(card) !== state.cardFilter) return false;
    if (!query) return true;
    const business = businessById(card.business_id);
    return (
      (codeQuery && card.code.includes(codeQuery)) ||
      (business && business.name.toLowerCase().includes(query)) ||
      (card.label && card.label.toLowerCase().includes(query))
    );
  });
}

function renderCards() {
  const platform = state.cardKind === "platform";
  const cards = cardsForKind();
  const items = filteredCards(cards);
  const total = cards.length;
  const free = cards.filter((c) => cardStatus(c) === "free").length;
  const assigned = cards.filter((c) => cardStatus(c) === "assigned").length;
  $("c-count").textContent = total
    ? `Всего: ${total} · привязано: ${assigned} · свободно: ${free}`
    : (platform ? "У каждой платформы свой номер и QR для привязки к заведению."
      : "Шаблонные карты с уникальным QR. Привяжите карту к заведению — и она заработает.");

  $("c-rows").replaceChildren(...items.map(renderCardRow));
  $("c-table").hidden = items.length === 0;
  $("c-empty").hidden = total !== 0;
  $("c-empty").textContent = platform
    ? "Пока нет платформ. Нажмите «+ Выпустить платформы»."
    : "Пока нет ни одной карты. Нажмите «+ Выпустить карты».";
  $("c-nothing").hidden = total === 0 || items.length !== 0;
}

function renderCardRow(card) {
  const tr = document.createElement("tr");
  tr.className = "clickable";
  tr.addEventListener("click", (event) => {
    if (!event.target.closest("button, a")) openCardEditor(card);
  });

  const codeCell = document.createElement("td");
  const codeBadge = el("span", "slug card-code", formatCardCode(card.code));
  if (card.kind === "platform") codeBadge.classList.add("platform-code");
  codeCell.append(codeBadge);

  const business = businessById(card.business_id);
  const businessCell = document.createElement("td");
  if (business) {
    businessCell.append(el("div", "cell-name", business.name));
    if (!business.is_active) businessCell.append(el("div", "cell-sub", "Заведение выключено"));
  } else {
    businessCell.append(el("span", "muted", "—"));
  }

  const table = card.table_number ? `Стол №${card.table_number}` : "стол";
  const place = [card.label, card.is_table ? table : null].filter(Boolean).join(" · ");
  const labelCell = el("td", "cell-sub", place || "—");

  const status = cardStatus(card);
  const statusCell = document.createElement("td");
  statusCell.append(
    status === "assigned"
      ? el("span", "badge badge-on", "Работает")
      : status === "free"
        ? el("span", "badge badge-free", "Свободна")
        : el("span", "badge badge-off", "Отключена")
  );

  const stats = state.cardStats[card.id];
  const statsCell = el(
    "td",
    stats ? "cell-stats" : "cell-stats cell-empty",
    stats ? statsText(stats) : "—"
  );

  const actionsCell = el("td", "cell-actions");
  const editButton = el(
    "button",
    status === "free" ? "btn btn-primary btn-small" : "btn btn-secondary btn-small",
    status === "free" ? "Привязать" : "Изменить"
  );
  editButton.type = "button";
  editButton.addEventListener("click", () => openCardEditor(card));
  actionsCell.append(editButton);

  tr.append(codeCell, businessCell, labelCell, statusCell, statsCell, actionsCell);
  return tr;
}

// Enter в поиске: если введён точный номер карты — сразу открываем её
function onCardSearchEnter(event) {
  if (event.key !== "Enter") return;
  event.preventDefault();
  const code = normalizeCardCode($("c-search").value);
  const card = code && cardsForKind().find((c) => c.code === code);
  if (card) {
    openCardEditor(card);
  } else if (filteredCards().length === 1) {
    openCardEditor(filteredCards()[0]);
  }
}

function openCardEditor(card) {
  state.editingCard = card;
  hideError("c-editor-error");

  const platform = card.kind === "platform";
  $("c-editor-title").textContent = `${platform ? "Платформа" : "Карта"} ${formatCardCode(card.code)}`;
  $("c-active-label").textContent = platform ? "Платформа работает" : "Карта работает (снимите, если карту потеряли или украли)";
  $("c-table-label").textContent = (platform ? "Платформа стоит на столе" : "Карта лежит на столе") +
    ". Гости могут позвать официанта, если подключён модуль «Сервис в зале».";
  $("c-link-url").value = cardUrl(card, "nfc");
  $("c-link-open").href = cardUrl(card);
  $("c-qr-preview").src =
    `data:image/svg+xml;charset=utf-8,${encodeURIComponent(qrSvg(cardUrl(card, "qr")))}`;

  // Список заведений: сначала «не привязана», затем все по алфавиту
  const select = $("c-business");
  const none = el("option", "", "— не привязана —");
  none.value = "";
  const options = [...state.businesses]
    .sort((a, b) => a.name.localeCompare(b.name, "ru"))
    .map((b) => {
      const option = el("option", "", b.is_active ? b.name : `${b.name} (выключен)`);
      option.value = String(b.id);
      return option;
    });
  select.replaceChildren(none, ...options);
  select.value = card.business_id ? String(card.business_id) : "";

  $("c-label").value = card.label || "";
  $("c-active").checked = card.is_active;
  $("c-is-table").checked = Boolean(card.is_table);
  $("c-table-number").value = card.table_number || "";
  $("c-table-number-field").hidden = !card.is_table;

  const stats = state.cardStats[card.id];
  const assigned = card.assigned_at
    ? `Привязана ${new Date(card.assigned_at).toLocaleDateString("ru-RU", { day: "numeric", month: "long" })}. `
    : "";
  $("c-stats").textContent =
    assigned +
    (stats
      ? `За 30 дней: ${stats.page_views} ${plural(stats.page_views, "открытие", "открытия", "открытий")}, ` +
        `${stats.clicks} ${plural(stats.clicks, "переход", "перехода", "переходов")} к отзывам.`
      : "За 30 дней переходов не было.");

  if (!$("card-editor").open) $("card-editor").showModal();
  select.focus();
}

function closeCardEditor() {
  $("card-editor").close();
  state.editingCard = null;
}

async function onSaveCard(event) {
  event.preventDefault();
  hideError("c-editor-error");
  const card = state.editingCard;
  if (!card) return;

  const button = $("c-save-button");
  button.disabled = true;
  button.textContent = "Сохраняем…";

  try {
    const saved = await api(`/api/admin/cards/${card.id}`, {
      method: "PATCH",
      body: {
        business_id: $("c-business").value || null,
        label: $("c-label").value,
        is_table: $("c-is-table").checked,
        table_number: $("c-table-number").value,
        is_active: $("c-active").checked
      }
    });

    const index = state.cards.findIndex((c) => c.id === saved.id);
    if (index !== -1) state.cards[index] = saved;
    renderCards();
    closeCardEditor();

    const business = businessById(saved.business_id);
    toast(
      business && saved.is_active
        ? `${saved.kind === "platform" ? "Платформа" : "Карта"} ${formatCardCode(saved.code)} → ${business.name}`
        : "Сохранено"
    );
  } catch (error) {
    showError("c-editor-error", error.message);
  } finally {
    button.disabled = false;
    button.textContent = "Сохранить";
  }
}

async function onDeleteCard() {
  const card = state.editingCard;
  if (!card) return;

  const platform = card.kind === "platform";
  const ok = confirm(
    `Удалить ${platform ? "платформу" : "карту"} ${formatCardCode(card.code)} навсегда?\n\n` +
      "Напечатанный QR перестанет работать. Для временного отключения снимите галочку статуса."
  );
  if (!ok) return;

  try {
    await api(`/api/admin/cards/${card.id}`, { method: "DELETE" });
    state.cards = state.cards.filter((c) => c.id !== card.id);
    renderCards();
    closeCardEditor();
    toast(platform ? "Платформа удалена" : "Карта удалена");
  } catch (error) {
    showError("c-editor-error", error.message);
  }
}

function openIssueDialog() {
  hideError("issue-error");
  const platform = state.cardKind === "platform";
  $("issue-title").textContent = platform ? "Выпустить платформы" : "Выпустить карты";
  $("issue-count-label").textContent = platform ? "Сколько платформ" : "Сколько карт";
  $("issue-count").value = platform ? "1" : "10";
  $("issue-hint").textContent = platform
    ? "Платформы получат номера серии PL. В CSV можно скачать номера и ссылки для QR и NFC."
    : "Будут созданы свободные карты с новыми номерами. Номера и ссылки для QR и NFC можно скачать в CSV.";
  $("issue-dialog").showModal();
  $("issue-count").select();
}

async function onIssueCards(event) {
  event.preventDefault();
  hideError("issue-error");

  const button = $("issue-save");
  const kind = state.cardKind;
  button.disabled = true;
  button.textContent = "Выпускаем…";

  try {
    const created = await api("/api/admin/cards", {
      method: "POST",
      body: { count: Number($("issue-count").value), kind }
    });
    state.cards.push(...created);
    renderCards();
    $("issue-dialog").close();
    toast(`Выпущено ${kind === "platform" ? "платформ" : "карт"}: ${created.length}`);
  } catch (error) {
    showError("issue-error", error.message);
  } finally {
    button.disabled = false;
    button.textContent = "Выпустить";
  }
}

// CSV для типографии (и для себя): номер, ссылка для QR, ссылка для NFC, привязка.
// Выгружаются карты, которые сейчас видны в списке (с учётом фильтра и поиска).
function downloadCardsCsv() {
  const cards = filteredCards();
  if (!cards.length) {
    toast("Список пуст");
    return;
  }

  const rows = [["Номер", "Ссылка для QR", "Ссылка для NFC", "Заведение", "Место", "Статус"]];
  for (const card of cards) {
    const business = businessById(card.business_id);
    const status = { assigned: "Работает", free: "Свободна", off: "Отключена" }[cardStatus(card)];
    rows.push([
      formatCardCode(card.code),
      cardUrl(card, "qr"),
      cardUrl(card, "nfc"),
      business ? business.name : "",
      card.label || "",
      status
    ]);
  }

  // Точка с запятой и BOM — чтобы Excel сразу открыл файл с русскими буквами по колонкам
  const csv = rows
    .map((row) => row.map((value) => `"${String(value).replace(/"/g, '""')}"`).join(";"))
    .join("\r\n");
  const blob = new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" });
  const format = state.cardKind === "platform" ? "platforms" : "cards";
  downloadBlob(blob, `tapreview-${format}-${new Date().toISOString().slice(0, 10)}.csv`);
}

// Код карты: латинские буквы и цифры, регистр и дефисы не важны (k7p-3qx = K7P3QX).
// partial = true — для поиска по части номера.
function normalizeCardCode(value, partial = false) {
  const code = String(value || "").replace(/[\s-]/g, "").toUpperCase();
  if (partial) return /^[A-Z0-9]{1,12}$/.test(code) ? code : null;
  return /^[A-Z0-9]{4,12}$/.test(code) ? code : null;
}

// K7P3QX → K7P-3QX (так номер напечатан на карте)
function formatCardCode(code) {
  if (code.length === 8 && code.startsWith("PL")) return `PL-${code.slice(2, 5)}-${code.slice(5)}`;
  return code.length === 6 ? `${code.slice(0, 3)}-${code.slice(3)}` : code;
}

function cardUrl(card, source) {
  const base = (state.config && state.config.publicBaseUrl) || window.location.origin;
  const url = `${base.replace(/\/+$/, "")}/c/${card.code}`;
  return source ? `${url}?s=${source}` : url;
}

// ================= QR-коды =================
// Библиотека qrcode-generator (MIT) только рассчитывает узор,
// а картинки PNG и SVG рисуем сами — так их качество под нашим контролем.

const QR_QUIET_ZONE = 4; // белая рамка по стандарту QR — 4 модуля
const QR_PNG_SIZE = 2048; // пикселей: хватает для печати любого размера карты

function qrMatrix(text) {
  // "M" — средняя коррекция ошибок (~15%): надёжно считывается даже с потёртой карты
  const qr = qrcode(0, "M");
  qr.addData(text, "Byte");
  qr.make();

  const count = qr.getModuleCount();
  const rows = [];
  for (let r = 0; r < count; r++) {
    const row = [];
    for (let c = 0; c < count; c++) {
      row.push(qr.isDark(r, c));
    }
    rows.push(row);
  }
  return rows;
}

function qrSvg(text) {
  const matrix = qrMatrix(text);
  const size = matrix.length + QR_QUIET_ZONE * 2;

  let path = "";
  matrix.forEach((row, r) => {
    row.forEach((dark, c) => {
      if (dark) path += `M${c + QR_QUIET_ZONE},${r + QR_QUIET_ZONE}h1v1h-1z`;
    });
  });

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" ` +
    `width="${size * 10}" height="${size * 10}" shape-rendering="crispEdges">` +
    `<rect width="${size}" height="${size}" fill="#ffffff"/>` +
    `<path d="${path}" fill="#000000"/>` +
    `</svg>`
  );
}

function qrPngBlob(text) {
  const matrix = qrMatrix(text);
  const modules = matrix.length + QR_QUIET_ZONE * 2;
  const scale = Math.floor(QR_PNG_SIZE / modules);
  const size = modules * scale;

  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = "#000000";
  matrix.forEach((row, r) => {
    row.forEach((dark, c) => {
      if (dark) {
        ctx.fillRect((c + QR_QUIET_ZONE) * scale, (r + QR_QUIET_ZONE) * scale, scale, scale);
      }
    });
  });

  return new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
}

async function downloadQrPng(url, baseName) {
  const blob = await qrPngBlob(url);
  downloadBlob(blob, `${baseName}.png`);
}

function downloadQrSvg(url, baseName) {
  const blob = new Blob([qrSvg(url)], { type: "image/svg+xml" });
  downloadBlob(blob, `${baseName}.svg`);
}

function downloadBlob(blob, fileName) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = fileName;
  overlayHost().append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

// ================= Мелочи =================

function publicUrl(business) {
  const base = (state.config && state.config.publicBaseUrl) || window.location.origin;
  return `${base.replace(/\/+$/, "")}/b/${business.slug}`;
}

// Та же страница, но с пометкой источника для статистики: ?s=nfc или ?s=qr
function sourceUrl(business, source) {
  return `${publicUrl(business)}?s=${source}`;
}

function groupUrl(group) {
  const base = (state.config && state.config.publicBaseUrl) || window.location.origin;
  return `${base.replace(/\/+$/, "")}/g/${group.slug}`;
}

function groupSourceUrl(group, source) {
  return `${groupUrl(group)}?s=${source}`;
}

// Пока открыто окно формы, остальная страница «заморожена»,
// поэтому временные элементы добавляем внутрь окна
function overlayHost() {
  if ($("editor").open) return $("editor");
  for (const id of ["group-editor", "card-editor", "issue-dialog"]) {
    if ($(id).open) return $(id);
  }
  return document.body;
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // запасной способ для старых браузеров
    const input = document.createElement("textarea");
    input.value = text;
    overlayHost().append(input);
    input.select();
    document.execCommand("copy");
    input.remove();
  }
  toast("Ссылка скопирована");
}

let toastTimer;
function toast(message) {
  const box = $("toast");
  overlayHost().append(box);
  box.textContent = message;
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    box.hidden = true;
  }, 2200);
}

function statsText(stats) {
  return `${stats.page_views} откр. · ${stats.clicks} ${plural(stats.clicks, "клик", "клика", "кликов")}`;
}

function plural(n, one, few, many) {
  const n10 = n % 10;
  const n100 = n % 100;
  if (n10 === 1 && n100 !== 11) return one;
  if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return few;
  return many;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function showError(id, message) {
  $(id).textContent = message;
  $(id).hidden = false;
}

function hideError(id) {
  $(id).hidden = true;
}
