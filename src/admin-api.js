// API админ-панели.
//   GET    /api/config                   — публичные настройки для страницы входа
//   GET    /api/admin/businesses         — список бизнесов
//   POST   /api/admin/businesses         — создать бизнес (slug генерируется здесь)
//   PATCH  /api/admin/businesses/:id     — изменить бизнес
//   DELETE /api/admin/businesses/:id     — удалить бизнес
//   PATCH  /api/admin/businesses/:id/catalog — быстро включить/выключить каталог Mini App { catalog_visible, app_button }
//   GET    /api/admin/businesses/:id/stats?days=30&tz=Europe/Moscow — статистика по дням
//   GET    /api/admin/stats-summary?days=30 — итоги по всем бизнесам (для списка)
//   GET    /api/admin/health             — «Здоровье»: что не так с каждым активным заведением (миграция 026)
//   POST   /api/admin/media          — загрузить картинку «Своего дизайна» { kind: bg|logo, data: dataURL } → { id }
//   GET    /api/admin/groups             — список групп (один QR → несколько заведений)
//   POST   /api/admin/groups             — создать группу
//   PATCH  /api/admin/groups/:id         — изменить группу
//   DELETE /api/admin/groups/:id         — удалить группу (сами заведения остаются)
//   GET    /api/admin/cards              — список шаблонных карт
//   POST   /api/admin/cards              — выпустить партию карт { count }
//   PATCH  /api/admin/cards/:id          — привязать / перепривязать / отключить карту
//   DELETE /api/admin/cards/:id          — удалить карту
//   GET    /api/admin/card-stats?days=30 — открытия и клики по каждой карте
//   GET    /api/admin/telegram/status    — настроен ли Telegram-бот
//   POST   /api/admin/telegram/setup     — включить бота (адрес для сообщений и список команд)
//   POST   /api/admin/businesses/:id/telegram-invite — одноразовая ссылка для владельца
//   GET    /api/admin/businesses/:id/telegram        — чаты, подключённые к бизнесу
//   DELETE /api/admin/telegram/subscribers/:id       — отключить чат
//   PATCH  /api/admin/telegram/subscribers/:id       — { can_manage }: управление заведением из бота
//   GET    /api/admin/businesses/:id/referrals       — ссылка-приглашение, переходы за 30 дней, кого привело
//   POST   /api/admin/businesses/:id/ref-reward      — «месяц бесплатно обоим» за приглашённое заведение :id
//   GET    /api/admin/businesses/:id/staff-links     — ссылки для персонала (/k/...): только касса подарков
//   POST   /api/admin/businesses/:id/staff-links     — создать { label }
//   DELETE /api/admin/staff-links/:token             — отключить
//   GET    /api/admin/businesses/:id/bonus-stats     — подарки за 30 дней: выдано / погашено
//   GET    /api/admin/businesses/:id/pay-fee         — сервисный сбор оплат по QR: прошлый и текущий месяц (pay.js)
//   GET    /api/admin/orders                         — заявки с сайта (/order/)
//   POST   /api/admin/orders                         — добавить контакт вручную
//   PATCH  /api/admin/orders/:id                     — воронка { status, next_step, next_at, note }
//   DELETE /api/admin/orders/:id                     — удалить заявку (и персональные данные в ней)
//   GET    /api/admin/order-recipients               — чаты, куда приходят заявки
//   POST   /api/admin/order-recipients/invite        — ссылка «получать заявки в Telegram»
//   DELETE /api/admin/order-recipients/:chat_id      — перестать присылать заявки в чат
//   GET    /api/admin/businesses/:id/stats-links     — ссылки на страницу статистики (/s/...)
//   POST   /api/admin/businesses/:id/stats-links     — создать ссылку
//   PATCH  /api/admin/stats-links/:token             — какие заведения показывает ссылка { business_ids }
//   DELETE /api/admin/stats-links/:token             — отключить ссылку
//   /api/admin/app/...                               — Mini App: модерация отзывов, жалобы, блокировки (app-api.js)
//
// Каждый запрос к /api/admin/ проверяет токен входа Supabase и email из ADMIN_EMAILS.
// С базой работаем секретным ключом SUPABASE_SECRET_KEY — он есть только на сервере.

import { db } from "./supabase.js";
import { tg, BOT_COMMANDS } from "./telegram.js";
import { deleteRuOrder, orderForAdmin, validate as validateOrder, OrderError } from "./orders.js";
import { bonusCounts, WHEEL_MAX, WHEEL_ICONS, WHEEL_TONES } from "./bonus.js";
import { refUrl, refStats } from "./referral.js";
import { localAuthEnabled, verifyToken, verifyApiKey, handleLogin } from "./admin-auth.js";
import { saveMedia, MEDIA_ID_RE } from "./media.js";
import { billingState, formatDay } from "./billing.js";
import { TARIFF_KEYS, MODULE_KEYS } from "./tariffs.js";
import { handleAppAdmin } from "./app-api.js";
import { listStaff, createStaff, updateStaff, setStaffCard, StaffError } from "./staff.js";
import { feeMonths } from "./pay.js";

import { cleanPoints, PointsError } from "./points.js";
import { cleanWifi, WifiError } from "./wifi.js";
import { aiConfigured, monthUsage, aiPing } from "./ai.js";
import { loadMenu, saveMenuText, menuToText, MenuError } from "./menu.js";
import { EXTRA_LINKS } from "./extra-links.js";

// Баллы: ошибка проверки — понятный ответ 400
function pointsFields(input) {
  try {
    return cleanPoints(input);
  } catch (error) {
    if (error instanceof PointsError) throw new HttpError(400, error.message);
    throw error;
  }
}

// Ошибки проверки сотрудников (StaffError) — понятный ответ 400
async function staffCall(fn) {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof StaffError) throw new HttpError(400, error.message);
    throw error;
  }
}

const CATEGORIES = ["restaurant", "beauty", "barber", "shop", "hotel", "auto", "other"];
const MAX_PLACE_PHOTOS = 8;

const ADMIN_COLUMNS =
  "id,slug,name,tagline,category,address,logo_url,brand_color," +
  "google_url,yandex_url,twogis_url,discount_code,discount_text,is_active," +
  "paid_until,monthly_price,billing_note," +
  "bonus_mode,bonus_prizes,bonus_from_days,bonus_valid_days,bonus_cooldown_days,bonus_conditions,bonus_daily_limit," +
  "wheel_spin_count,wheel_prize_every,wheel_prize_label,wheel_prize_rules," +
  "stamps_goal,stamps_prize,friend_gift,friend_reward,vip_visits,vip_gift,sorry_gift," +
  "referred_by,ref_reward_at,theme,design,extra_links,rating_first,moment,tariff,modules,pay_on,wifi_name,wifi_password," +
  "points_on,points_percent,points_max_share,points_expire_days,points_max_check," +
  "catalog_visible,catalog_since,catalog_consent_at,description,city,photos,app_button,lat,lon," +
  "created_at,updated_at";

const EXTRA_LINK_MAX = 6;

const GROUP_COLUMNS = "id,slug,name,tagline,logo_url,business_ids,is_active,created_at,updated_at";
const MAX_GROUP_SIZE = 50;

const CARD_COLUMNS = "id,code,business_id,label,is_table,table_number,staff_id,is_active,assigned_at,created_at";
// Код карты печатается на карте — только заглавные буквы и цифры без похожих (0/O, 1/I/L)
const CARD_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const CARD_CODE_LENGTH = 6;
const PLATFORM_PREFIX = "PL";
const MAX_CARDS_PER_BATCH = 200;

// Без похожих символов (0/O, 1/l/I), чтобы ссылку можно было продиктовать
const SLUG_ALPHABET = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const SLUG_LENGTH = 8;

const MAX_BODY_SIZE = 20000;
const MAX_MEDIA_BODY = 1000000; // картинка «Своего дизайна» в base64

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export async function handleApi(request, env, url) {
  let isAdmin = false;

  try {
    const path = url.pathname;
    const method = request.method;

    if (path === "/api/config" && method === "GET") {
      return json({
        authMode: localAuthEnabled(env) ? "local" : "supabase",
        supabaseUrl: env.SUPABASE_URL,
        publishableKey: env.SUPABASE_PUBLISHABLE_KEY,
        publicBaseUrl: env.PUBLIC_BASE_URL || url.origin,
        extraLinkIcons: EXTRA_LINKS
      });
    }

    if (path === "/api/login") {
      return await handleLogin(request, env);
    }

    if (path.startsWith("/api/admin/")) {
      await requireAdmin(request, env);
      isAdmin = true;

      // Mini App: модерация отзывов, жалобы, блокировки (app-api.js)
      const appResponse = await handleAppAdmin(request, env, path, method, url);
      if (appResponse) return appResponse;

      if (path === "/api/admin/businesses") {
        if (method === "GET") return await listBusinesses(env);
        if (method === "POST") return await createBusiness(request, env);
      }

      const idMatch = path.match(/^\/api\/admin\/businesses\/(\d{1,18})$/);
      if (idMatch) {
        if (method === "PATCH") return await updateBusiness(request, env, idMatch[1]);
        if (method === "DELETE") return await deleteBusiness(env, idMatch[1]);
      }

      // Каталог Mini App из списка заведений, без открытия карточки: { catalog_visible?, app_button? }
      const catalogMatch = path.match(/^\/api\/admin\/businesses\/(\d{1,18})\/catalog$/);
      if (catalogMatch && method === "PATCH") {
        const input = await readJson(request);
        const body = {};
        if (typeof input.catalog_visible === "boolean") body.catalog_visible = input.catalog_visible;
        if (typeof input.app_button === "boolean") body.app_button = input.app_button;
        if (!Object.keys(body).length) throw new HttpError(400, "Нечего менять");
        const rows = await db(env, `businesses?id=eq.${catalogMatch[1]}&select=${ADMIN_COLUMNS}`, {
          method: "PATCH",
          body,
          prefer: "return=representation"
        });
        if (!rows.length) throw new HttpError(404, "Бизнес не найден");
        return json(rows[0]);
      }

      const statsMatch = path.match(/^\/api\/admin\/businesses\/(\d{1,18})\/stats$/);
      if (statsMatch && method === "GET") {
        return await businessStats(env, statsMatch[1], url);
      }

      if (path === "/api/admin/media" && method === "POST") {
        const input = await readJson(request, MAX_MEDIA_BODY);
        try {
          return json({ id: await saveMedia(env, input.kind, input.data) }, 201);
        } catch (error) {
          if (error.code) throw error;
          throw new HttpError(400, error.message);
        }
      }

      if (path === "/api/admin/stats-summary" && method === "GET") {
        return await statsSummary(env, url);
      }

      if (path === "/api/admin/health" && method === "GET") {
        return json(await healthReport(env));
      }

      if (path === "/api/admin/groups") {
        if (method === "GET") return await listGroups(env);
        if (method === "POST") return await createGroup(request, env);
      }

      const groupMatch = path.match(/^\/api\/admin\/groups\/(\d{1,18})$/);
      if (groupMatch) {
        if (method === "PATCH") return await updateGroup(request, env, groupMatch[1]);
        if (method === "DELETE") return await deleteGroup(env, groupMatch[1]);
      }

      if (path === "/api/admin/cards") {
        if (method === "GET") return await listCards(env);
        if (method === "POST") return await issueCards(request, env);
      }

      const cardMatch = path.match(/^\/api\/admin\/cards\/(\d{1,18})$/);
      if (cardMatch) {
        if (method === "PATCH") return await updateCard(request, env, cardMatch[1]);
        if (method === "DELETE") return await deleteCard(env, cardMatch[1]);
      }

      if (path === "/api/admin/card-stats" && method === "GET") {
        return await cardStats(env, url);
      }

      if (path === "/api/admin/telegram/status" && method === "GET") {
        return json(await telegramStatus(env));
      }
      if (path === "/api/admin/telegram/setup" && method === "POST") {
        return await telegramSetup(env);
      }

      const tgInviteMatch = path.match(/^\/api\/admin\/businesses\/(\d{1,18})\/telegram-invite$/);
      if (tgInviteMatch && method === "POST") {
        return await createTelegramInvite(env, tgInviteMatch[1]);
      }

      const tgListMatch = path.match(/^\/api\/admin\/businesses\/(\d{1,18})\/telegram$/);
      if (tgListMatch && method === "GET") {
        return await listTelegramSubscribers(env, tgListMatch[1]);
      }

      const tgSubMatch = path.match(/^\/api\/admin\/telegram\/subscribers\/(\d{1,18})$/);
      if (tgSubMatch && method === "DELETE") {
        return await deleteTelegramSubscriber(env, tgSubMatch[1]);
      }
      if (tgSubMatch && method === "PATCH") {
        return await updateTelegramSubscriber(request, env, tgSubMatch[1]);
      }

      const refMatch = path.match(/^\/api\/admin\/businesses\/(\d{1,18})\/referrals$/);
      if (refMatch && method === "GET") {
        const rows = await db(env, `businesses?id=eq.${refMatch[1]}&select=slug`);
        if (!rows.length) throw new HttpError(404, "Бизнес не найден");
        return json({ url: refUrl(env, rows[0].slug), ...(await refStats(env, Number(refMatch[1]))) });
      }
      const rewardMatch = path.match(/^\/api\/admin\/businesses\/(\d{1,18})\/ref-reward$/);
      if (rewardMatch && method === "POST") {
        return await giveRefReward(env, Number(rewardMatch[1]));
      }

      const staffLinksMatch = path.match(/^\/api\/admin\/businesses\/(\d{1,18})\/staff-links$/);
      if (staffLinksMatch) {
        if (method === "GET") return await listStaffLinks(env, staffLinksMatch[1]);
        if (method === "POST") return await createStaffLink(request, env, staffLinksMatch[1]);
      }
      // Меню (menu.js): GET — текстом, PUT { text } — сохранить
      const menuMatch = path.match(/^\/api\/admin\/businesses\/(\d{1,18})\/menu$/);
      if (menuMatch) {
        const businessId = Number(menuMatch[1]);
        if (method === "GET") {
          const items = await loadMenu(env, businessId);
          return json({ text: menuToText(items), count: items.length, photos: items.filter((it) => it.photo).length });
        }
        if (method === "PUT") {
          const input = await readJson(request, 60000);
          try {
            return json(await saveMenuText(env, businessId, String(input.text || "")));
          } catch (error) {
            if (error instanceof MenuError) throw new HttpError(400, error.message);
            throw error;
          }
        }
      }

      // AI-разбор отзывов (ai.js): подключён ли ключ и расход за месяц
      if (path === "/api/admin/ai/status" && method === "GET") {
        const configured = aiConfigured(env);
        const usage = configured ? await monthUsage(env) : { tokens: 0, rub: 0, requests: 0, failed: 0, limit: Number(env.AI_MONTHLY_TOKENS) || 3000000 };
        return json({ configured, ...usage });
      }
      if (path === "/api/admin/ai/test" && method === "POST") {
        return json(await aiPing(env));
      }

      // Сотрудники (staff.js, миграция 043): список, добавить, изменить (имя, чаевые, работает, личная карта)
      const staffListMatch = path.match(/^\/api\/admin\/businesses\/(\d{1,18})\/staff$/);
      if (staffListMatch) {
        const businessId = Number(staffListMatch[1]);
        if (method === "GET") return json(await listStaff(env, businessId));
        if (method === "POST") {
          const input = await readJson(request);
          const saved = await staffCall(() => createStaff(env, businessId, input));
          await staffCall(() => setStaffCard(env, businessId, saved.id, Number(input.card_id) || null));
          return json(saved, 201);
        }
      }
      const staffOneMatch = path.match(/^\/api\/admin\/staff\/(\d{1,18})$/);
      if (staffOneMatch && method === "PATCH") {
        const input = await readJson(request);
        const saved = await staffCall(() => updateStaff(env, staffOneMatch[1], input));
        if ("card_id" in input) {
          await staffCall(() => setStaffCard(env, saved.business_id, saved.id, saved.is_active ? Number(input.card_id) || null : null));
        }
        return json(saved);
      }
      const staffLinkMatch = path.match(/^\/api\/admin\/staff-links\/([A-Za-z0-9]{24})$/);
      // Чья ссылка персонала: { staff_id } — сотрудник того же заведения или null
      if (staffLinkMatch && method === "PATCH") {
        const input = await readJson(request);
        const links = await db(env, `staff_links?token=eq.${staffLinkMatch[1]}&select=business_id`);
        if (!links.length) throw new HttpError(404, "Ссылка не найдена");
        let staffId = null;
        if (input.staff_id !== null && input.staff_id !== undefined && input.staff_id !== "") {
          staffId = Number(input.staff_id);
          const found = Number.isSafeInteger(staffId)
            ? await db(env, `staff?id=eq.${staffId}&business_id=eq.${links[0].business_id}&select=id`)
            : [];
          if (!found.length) throw new HttpError(400, "Сотрудник не найден в этом заведении");
        }
        const rows = await db(env, `staff_links?token=eq.${staffLinkMatch[1]}&select=token,staff_id`, {
          method: "PATCH",
          body: { staff_id: staffId },
          prefer: "return=representation"
        });
        return json(rows[0]);
      }
      if (staffLinkMatch && method === "DELETE") {
        const rows = await db(env, `staff_links?token=eq.${staffLinkMatch[1]}&select=token`, {
          method: "DELETE",
          prefer: "return=representation"
        });
        if (!rows.length) throw new HttpError(404, "Ссылка не найдена");
        return json({ deleted: true });
      }

      const payFeeMatch = path.match(/^\/api\/admin\/businesses\/(\d{1,18})\/pay-fee$/);
      if (payFeeMatch && method === "GET") {
        return json(await feeMonths(env, [Number(payFeeMatch[1])]));
      }
      const bonusStatsMatch = path.match(/^\/api\/admin\/businesses\/(\d{1,18})\/bonus-stats$/);
      if (bonusStatsMatch && method === "GET") {
        const id = bonusStatsMatch[1];
        const [stats, rows] = await Promise.all([
          bonusCounts(env, [id], 30),
          db(env, `businesses?id=eq.${id}&select=wheel_spin_count&limit=1`)
        ]);
        if (!rows.length) throw new HttpError(404, "Бизнес не найден");
        return json({ ...stats, wheel_spin_count: rows[0].wheel_spin_count });
      }

      if (path === "/api/admin/orders" && method === "GET") {
        return await listOrders(env);
      }
      if (path === "/api/admin/orders" && method === "POST") {
        return await createOrder(request, env);
      }
      const orderMatch = path.match(/^\/api\/admin\/orders\/(\d{1,18})$/);
      if (orderMatch) {
        if (method === "PATCH") return await updateOrder(request, env, orderMatch[1]);
        if (method === "DELETE") return await deleteOrder(env, orderMatch[1]);
      }
      if (path === "/api/admin/order-recipients" && method === "GET") {
        return json(await db(env, "order_recipients?select=chat_id,chat_title,created_at&order=created_at.asc"));
      }
      if (path === "/api/admin/order-recipients/invite" && method === "POST") {
        return await createOrderInvite(env);
      }
      const recipientMatch = path.match(/^\/api\/admin\/order-recipients\/(-?\d{1,18})$/);
      if (recipientMatch && method === "DELETE") {
        return await deleteOrderRecipient(env, recipientMatch[1]);
      }

      const statsLinksMatch = path.match(/^\/api\/admin\/businesses\/(\d{1,18})\/stats-links$/);
      if (statsLinksMatch) {
        if (method === "GET") return await listStatsLinks(env, statsLinksMatch[1]);
        if (method === "POST") return await createStatsLink(env, statsLinksMatch[1]);
      }

      const statsLinkMatch = path.match(/^\/api\/admin\/stats-links\/([A-Za-z0-9]{24})$/);
      if (statsLinkMatch) {
        if (method === "PATCH") return await updateStatsLink(request, env, statsLinkMatch[1]);
        if (method === "DELETE") return await deleteStatsLink(env, statsLinkMatch[1]);
      }
    }

    return json({ error: "Не найдено" }, 404);
  } catch (error) {
    if (error instanceof HttpError) {
      return json({ error: error.message }, error.status);
    }
    // Cloudflare сохраняет в логе только строки, поэтому пишем текст ошибки явно
    console.error(`API error: ${error.message}\n${error.stack}`);

    // Подробности видит только вошедший администратор, посторонним — общий текст
    const message = isAdmin
      ? `Ошибка сервера: ${error.message}`
      : "Ошибка сервера. Подробности — в журнале сервера.";
    return json({ error: message }, 500);
  }
}

// ---------- Проверка администратора ----------

async function requireAdmin(request, env) {
  const header = request.headers.get("Authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token) {
    throw new HttpError(401, "Нужно войти");
  }

  // Ключ Claude: всё, кроме удаления
  if (token.startsWith("tra_")) {
    if (!(await verifyApiKey(env, token))) throw new HttpError(401, "Неверный ключ");
    if (request.method === "DELETE") throw new HttpError(403, "Ключом нельзя удалять — удалите в админ-панели");
    console.log(`Admin API key: ${request.method} ${new URL(request.url).pathname}`);
    return { email: "claude@api" };
  }

  // Свой сервер: проверяем свой токен (src/admin-auth.js)
  if (localAuthEnabled(env)) {
    const email = await verifyToken(env, token);
    if (!email) throw new HttpError(401, "Сессия истекла, войдите заново");
    return { email };
  }

  // Supabase сам проверяет подпись и срок действия токена
  const response = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, {
    headers: {
      apikey: env.SUPABASE_PUBLISHABLE_KEY,
      Authorization: `Bearer ${token}`
    }
  });
  if (!response.ok) {
    throw new HttpError(401, "Сессия истекла, войдите заново");
  }

  const user = await response.json();
  const email = String(user.email || "").toLowerCase();
  if (!adminEmails(env).includes(email)) {
    throw new HttpError(403, "У этого аккаунта нет доступа к админ-панели");
  }
  return user;
}

function adminEmails(env) {
  return String(env.ADMIN_EMAILS || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

// ---------- Операции с бизнесами ----------

async function listBusinesses(env) {
  const rows = await db(
    env,
    `businesses?select=${ADMIN_COLUMNS}&order=created_at.desc&limit=1000`
  );
  return json(rows);
}

async function createBusiness(request, env) {
  const data = validateBusiness(await readJson(request));

  // Если случайный slug уже занят (почти невероятно) — пробуем другой
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const rows = await db(env, `businesses?select=${ADMIN_COLUMNS}`, {
        method: "POST",
        body: { ...data, slug: generateSlug() },
        prefer: "return=representation"
      });
      return json(rows[0], 201);
    } catch (error) {
      if (error.code === "23505" && /slug/.test(error.message)) continue;
      throw error;
    }
  }
  throw new Error("Не удалось подобрать свободный slug за 5 попыток");
}

async function updateBusiness(request, env, id) {
  const data = validateBusiness(await readJson(request));
  if (data.referred_by === Number(id)) throw new HttpError(400, "Заведение не может пригласить само себя");
  const rows = await db(env, `businesses?id=eq.${id}&select=${ADMIN_COLUMNS}`, {
    method: "PATCH",
    body: data,
    prefer: "return=representation"
  });
  if (!rows.length) {
    throw new HttpError(404, "Бизнес не найден");
  }
  return json(rows[0]);
}

async function deleteBusiness(env, id) {
  const rows = await db(env, `businesses?id=eq.${id}&select=id`, {
    method: "DELETE",
    prefer: "return=representation"
  });
  if (!rows.length) {
    throw new HttpError(404, "Бизнес не найден");
  }
  return json({ deleted: true });
}

// ---------- Группы заведений (один QR → список заведений) ----------

async function listGroups(env) {
  const rows = await db(
    env,
    `business_groups?select=${GROUP_COLUMNS}&order=created_at.desc&limit=1000`
  );
  return json(rows);
}

async function createGroup(request, env) {
  const data = await validateGroup(await readJson(request), env);

  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const rows = await db(env, `business_groups?select=${GROUP_COLUMNS}`, {
        method: "POST",
        body: { ...data, slug: generateSlug() },
        prefer: "return=representation"
      });
      return json(rows[0], 201);
    } catch (error) {
      if (error.code === "23505" && /slug/.test(error.message)) continue;
      throw error;
    }
  }
  throw new Error("Не удалось подобрать свободный slug за 5 попыток");
}

async function updateGroup(request, env, id) {
  const data = await validateGroup(await readJson(request), env);
  const rows = await db(env, `business_groups?id=eq.${id}&select=${GROUP_COLUMNS}`, {
    method: "PATCH",
    body: data,
    prefer: "return=representation"
  });
  if (!rows.length) {
    throw new HttpError(404, "Группа не найдена");
  }
  return json(rows[0]);
}

async function deleteGroup(env, id) {
  const rows = await db(env, `business_groups?id=eq.${id}&select=id`, {
    method: "DELETE",
    prefer: "return=representation"
  });
  if (!rows.length) {
    throw new HttpError(404, "Группа не найдена");
  }
  return json({ deleted: true });
}

async function validateGroup(input, env) {
  const name = cleanText(input.name, 200, "Название");
  if (!name) {
    throw new HttpError(400, "Укажите название");
  }

  const rawIds = Array.isArray(input.business_ids) ? input.business_ids : [];
  const ids = [...new Set(rawIds.map(Number))];
  if (ids.some((id) => !Number.isSafeInteger(id) || id <= 0)) {
    throw new HttpError(400, "Неверный список заведений");
  }
  if (ids.length > MAX_GROUP_SIZE) {
    throw new HttpError(400, `В группе может быть не больше ${MAX_GROUP_SIZE} заведений`);
  }
  if (ids.length) {
    const found = await db(env, `businesses?id=in.(${ids.join(",")})&select=id`);
    if (found.length !== ids.length) {
      throw new HttpError(400, "Некоторые заведения не найдены — обновите страницу");
    }
  }

  return {
    name,
    tagline: cleanText(input.tagline, 80, "Подпись") || null,
    logo_url: cleanUrl(input.logo_url, "логотипа"),
    business_ids: ids,
    is_active: input.is_active !== false
  };
}

// ---------- Шаблонные карты (у каждой свой код и QR: /c/КОД) ----------

async function listCards(env) {
  const rows = await db(
    env,
    `cards?select=${CARD_COLUMNS}&order=created_at.asc,id.asc&limit=5000`
  );
  return json(rows.map(withCardKind));
}

function withCardKind(card) {
  const isPlatform = card.code.length === PLATFORM_PREFIX.length + CARD_CODE_LENGTH && card.code.startsWith(PLATFORM_PREFIX);
  return isPlatform ? { ...card, kind: "platform" } : card;
}

// Выпуск партии: создаём N новых свободных карт со случайными кодами
async function issueCards(request, env) {
  const input = await readJson(request);
  const kind = input.kind ?? "card";
  if (kind !== "card" && kind !== "platform") throw new HttpError(400, "Неизвестный формат");
  const count = Number(input.count);
  if (!Number.isInteger(count) || count < 1 || count > MAX_CARDS_PER_BATCH) {
    throw new HttpError(400, `Количество карт: от 1 до ${MAX_CARDS_PER_BATCH}`);
  }

  const prefix = kind === "platform" ? PLATFORM_PREFIX : "";

  // Повтор с уже существующим кодом почти невероятен; если случится — пробуем ещё раз
  for (let attempt = 0; attempt < 5; attempt++) {
    const codes = new Set();
    while (codes.size < count) codes.add(prefix + generateCardCode());
    try {
      const rows = await db(env, `cards?select=${CARD_COLUMNS}`, {
        method: "POST",
        body: [...codes].map((code) => ({ code })),
        prefer: "return=representation"
      });
      return json(rows.map(withCardKind), 201);
    } catch (error) {
      if (error.code === "23505") {
        continue;
      }
      throw error;
    }
  }
  throw new Error("Не удалось подобрать свободные коды за 5 попыток");
}

async function updateCard(request, env, id) {
  const input = await readJson(request);

  let businessId = null;
  if (input.business_id !== null && input.business_id !== undefined && input.business_id !== "") {
    businessId = Number(input.business_id);
    if (!Number.isSafeInteger(businessId) || businessId <= 0) {
      throw new HttpError(400, "Неверное заведение");
    }
    const found = await db(env, `businesses?id=eq.${businessId}&select=id`);
    if (!found.length) {
      throw new HttpError(400, "Заведение не найдено — обновите страницу");
    }
  }

  const current = await db(env, `cards?id=eq.${id}&select=business_id`);
  if (!current.length) {
    throw new HttpError(404, "Карта не найдена");
  }

  const data = {
    business_id: businessId,
    label: cleanText(input.label, 60, "Место") || null,
    // Карта на столе: кнопки вызова сотрудника («Сервис в зале», миграция 042)
    is_table: input.is_table === true,
    is_active: input.is_active !== false
  };
  if ("table_number" in input) {
    const number = cleanText(input.table_number, 24, "Номер стола");
    if (number && !/^[\p{L}\p{N}][\p{L}\p{N} ./-]*$/u.test(number)) {
      throw new HttpError(400, "Номер стола может содержать буквы, цифры, пробел, точку, дефис и косую черту");
    }
    data.table_number = number || null;
  }
  // Карта стола не бывает личной картой сотрудника; карту отвязали от заведения — и от сотрудника тоже
  if (data.is_table || current[0].business_id !== businessId) data.staff_id = null;
  // Время привязки меняем, только когда карту привязали к другому заведению
  if (current[0].business_id !== businessId) {
    data.assigned_at = businessId ? new Date().toISOString() : null;
  }

  const rows = await db(env, `cards?id=eq.${id}&select=${CARD_COLUMNS}`, {
    method: "PATCH",
    body: data,
    prefer: "return=representation"
  });
  if (!rows.length) throw new HttpError(404, "Карта не найдена");
  return json(withCardKind(rows[0]));
}

async function deleteCard(env, id) {
  const rows = await db(env, `cards?id=eq.${id}&select=id`, {
    method: "DELETE",
    prefer: "return=representation"
  });
  if (!rows.length) {
    throw new HttpError(404, "Карта не найдена");
  }
  return json({ deleted: true });
}

async function cardStats(env, url) {
  const { days } = statsParams(url);
  const rows = await db(env, "rpc/card_stats_summary", {
    method: "POST",
    body: { p_days: days }
  });
  return json({ days, rows });
}

function generateCardCode() {
  const limit = Math.floor(256 / CARD_ALPHABET.length) * CARD_ALPHABET.length;
  let code = "";
  while (code.length < CARD_CODE_LENGTH) {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    for (const byte of bytes) {
      if (byte < limit && code.length < CARD_CODE_LENGTH) {
        code += CARD_ALPHABET[byte % CARD_ALPHABET.length];
      }
    }
  }
  return code;
}

// ---------- Проверка данных формы ----------

function validateBusiness(input) {
  const name = cleanText(input.name, 200, "Название");
  if (!name) {
    throw new HttpError(400, "Укажите название");
  }

  const category = input.category ? String(input.category) : null;
  if (category && !CATEGORIES.includes(category)) {
    throw new HttpError(400, "Неизвестная категория");
  }

  const brandColor = input.brand_color ? String(input.brand_color).trim() : null;
  if (brandColor && !/^#[0-9A-Fa-f]{6}$/.test(brandColor)) {
    throw new HttpError(400, "Цвет должен быть в формате #RRGGBB");
  }

  return {
    name,
    tagline: cleanText(input.tagline, 80, "Подпись") || null,
    category,
    address: cleanText(input.address, 300, "Адрес") || null,
    logo_url: cleanUrl(input.logo_url, "логотипа"),
    brand_color: brandColor,
    google_url: cleanUrl(input.google_url, "Google"),
    yandex_url: cleanUrl(input.yandex_url, "Яндекс"),
    twogis_url: cleanUrl(input.twogis_url, "2ГИС"),
    discount_code: cleanText(input.discount_code, 40, "Кодовое слово") || null,
    discount_text: cleanText(input.discount_text, 120, "Описание скидки") || null,
    is_active: input.is_active !== false,
    paid_until: cleanDate(input.paid_until),
    monthly_price: cleanPrice(input.monthly_price),
    billing_note: cleanText(input.billing_note, 200, "Заметка об оплате") || null,
    referred_by: cleanRefId(input.referred_by),
    theme: ["classic", "dark", "coffee", "fresh", "rose", "custom"].includes(input.theme) ? input.theme : "classic",
    design: cleanDesign(input.design),
    extra_links: cleanExtraLinks(input.extra_links),
    // Wi-Fi на странице карты (wifi.js, миграция 052)
    ...wifiFields(input),
    rating_first: input.rating_first !== false,
    tariff: TARIFF_KEYS.includes(input.tariff) ? input.tariff : "standard",
    // Баллы лояльности (points.js, миграция 045)
    ...pointsFields(input),
    // Модули сверх тарифа (миграция 042): только известные ключи, без повторов
    modules: [...new Set((Array.isArray(input.modules) ? input.modules : []).filter((m) => MODULE_KEYS.includes(m)))],
    // Оплата счёта со стола по СБП (pay.js, миграция 051)
    pay_on: input.pay_on === true,
    moment: cleanMoment(input.moment),
    // Каталог Mini App (миграция 034): показывать только с согласия заведения
    catalog_visible: input.catalog_visible === true,
    app_button: input.app_button === true,
    description: cleanText(input.description, 1000, "Описание для каталога") || null,
    city: cleanText(input.city, 60, "Город") || null,
    photos: cleanPhotos(input.photos),
    ...cleanCoords(input.lat, input.lon),
    ...cleanBonus(input)
  };
}

// Координаты для «Рядом со мной» (миграция 039): обе пустые или обе числа в допустимых пределах
function cleanCoords(lat, lon) {
  const empty = (v) => v === undefined || v === null || v === "";
  if (empty(lat) && empty(lon)) return { lat: null, lon: null };
  // Number(null) = 0 — без этой проверки «только широта» сохранилась бы с долготой 0
  if (empty(lat) || empty(lon)) throw new HttpError(400, "Координаты: нужны и широта, и долгота");
  const a = Number(lat);
  const b = Number(lon);
  if (!Number.isFinite(a) || !Number.isFinite(b) || Math.abs(a) > 90 || Math.abs(b) > 180) {
    throw new HttpError(400, "Координаты: широта от −90 до 90 и долгота от −180 до 180");
  }
  return { lat: Math.round(a * 1e6) / 1e6, lon: Math.round(b * 1e6) / 1e6 };
}

function cleanPhotos(value) {
  const list = Array.isArray(value) ? value.map(String) : [];
  if (list.length > MAX_PLACE_PHOTOS) throw new HttpError(400, `Фото для каталога: не больше ${MAX_PLACE_PHOTOS}`);
  if (list.some((id) => !MEDIA_ID_RE.test(id))) throw new HttpError(400, "Фото для каталога: неверная картинка");
  return [...new Set(list)];
}

// Кнопки «Меню», «Каталог», «Услуги и цены»… на странице отзывов (миграция 020)
function cleanExtraLinks(value) {
  const links = Array.isArray(value) ? value : [];
  if (links.length > EXTRA_LINK_MAX) throw new HttpError(400, `Ссылки заведения: не больше ${EXTRA_LINK_MAX}`);
  return links.map((link, i) => {
    const type = typeof link?.type === "string" && Object.hasOwn(EXTRA_LINKS, link.type) ? link.type : "custom";
    const url = cleanUrl(link && link.url, `«${i + 1}» (меню, каталог…)`);
    if (!url) throw new HttpError(400, `Ссылка заведения ${i + 1}: вставьте адрес или удалите строку`);
    const label = cleanText(link && link.label, 30, `Подпись ссылки ${i + 1}`);
    if (type === "custom" && !label) throw new HttpError(400, `Ссылка заведения ${i + 1}: напишите подпись кнопки`);
    const icon = link?.icon;
    return {
      type, url,
      ...(label ? { label } : {}),
      ...(type === "custom" && typeof icon === "string" && icon !== "custom" && Object.hasOwn(EXTRA_LINKS, icon) ? { icon } : {})
    };
  });
}

// «Свой дизайн» (миграция 022): фон-фото, логотип-картинка, затемнение фона, неоновое свечение
function cleanDesign(value) {
  const d = value && typeof value === "object" ? value : {};
  const id = (v) => (MEDIA_ID_RE.test(String(v || "")) ? String(v) : null);
  const dim = Math.round(Number(d.dim));
  return {
    bg: id(d.bg),
    logo: id(d.logo),
    dim: Number.isFinite(dim) ? Math.min(85, Math.max(30, dim)) : 60,
    glow: d.glow !== false
  };
}

// Проверки, которые использует и вкладка «Настройки» владельца (owner-settings.js)
export { cleanMoment, cleanBonus, cleanExtraLinks, HttpError, EXTRA_LINK_MAX };

// «Сейчас у нас» (миграция 025): новость / событие / акция. Пустой заголовок и текст — блок выключен
function cleanMoment(value) {
  const m = value && typeof value === "object" ? value : {};
  const title = cleanText(m.title, 60, "«Сейчас у нас»: заголовок");
  const text = cleanText(m.text, 300, "«Сейчас у нас»: текст");
  if (!title && !text) return {};
  const day = (v, label) => {
    const s = String(v || "");
    if (!s) return null;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s))) throw new HttpError(400, `«Сейчас у нас»: ${label} — неверная дата`);
    return s;
  };
  const from = day(m.from, "показывать с");
  const to = day(m.to, "показывать по");
  if (from && to && from > to) throw new HttpError(400, "«Сейчас у нас»: дата окончания раньше даты начала");
  const url = cleanUrl(m.url, "«Сейчас у нас»");
  return {
    title: title || null,
    text: text || null,
    photo: MEDIA_ID_RE.test(String(m.photo || "")) ? String(m.photo) : null,
    url,
    button: url ? cleanText(m.button, 30, "«Сейчас у нас»: текст кнопки") || null : null,
    from,
    to
  };
}

function wifiFields(input) {
  try {
    return cleanWifi(input);
  } catch (error) {
    if (error instanceof WifiError) throw new HttpError(400, error.message);
    throw error;
  }
}

function cleanRefId(value) {
  if (value === undefined || value === null || value === "") return null;
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw new HttpError(400, "«Кто привёл»: неверное заведение");
  return id;
}

// Подарок для гостей (bonus.js): режим, призы колеса, сроки, условия
function cleanBonus(input) {
  const mode = ["off", "fixed", "wheel"].includes(input.bonus_mode) ? input.bonus_mode : "off";
  const prizes = Array.isArray(input.bonus_prizes) ? input.bonus_prizes : [];
  if (prizes.length > WHEEL_MAX) throw new HttpError(400, `Колесо: не больше ${WHEEL_MAX} призов (включая выключенные)`);
  // Сектор колеса (bonus.js normalizePrize): название и шанс — обязательно; значок, цвет, описание,
  // свои условия и срок — по желанию. Выключенный приз хранится, но на колесе его нет.
  const cleanPrizes = prizes.map((p, i) => {
    const label = cleanText(p && p.label, 30, `Приз ${i + 1}`);
    const weight = Number(p && p.weight);
    if (!label) throw new HttpError(400, `Приз ${i + 1}: укажите название`);
    if (!(weight >= 0.1 && weight <= 1000) || Math.round(weight * 10) / 10 !== weight) {
      throw new HttpError(400, `Приз «${label}» — укажите вес от 0,1 до 1000 с шагом 0,1`);
    }
    const icon = p.icon === undefined || p.icon === null || p.icon === "" ? "auto" : String(p.icon);
    if (!WHEEL_ICONS[icon]) throw new HttpError(400, `Приз «${label}»: неизвестный значок`);
    const tone = p.tone === undefined || p.tone === null || p.tone === "" ? "auto" : String(p.tone);
    if (!WHEEL_TONES[tone]) throw new HttpError(400, `Приз «${label}»: неизвестный цвет сектора`);
    let validDays = null;
    if (p.valid_days !== undefined && p.valid_days !== null && p.valid_days !== "") {
      validDays = Number(p.valid_days);
      if (!Number.isInteger(validDays) || validDays < 1 || validDays > 365) {
        throw new HttpError(400, `Приз «${label}»: срок действия — целое число дней от 1 до 365 (или пусто — как у всех)`);
      }
    }
    const out = { label, weight, active: p.active !== false && p.active !== "0" && p.active !== "false", icon, tone };
    const description = cleanText(p.description, 80, `Описание приза «${label}»`);
    const conditions = cleanText(p.conditions, 120, `Условия приза «${label}»`);
    if (description) out.description = description;
    if (conditions) out.conditions = conditions;
    if (validDays) out.valid_days = validDays;
    return out;
  });
  const activePrizes = cleanPrizes.filter((p) => p.active);
  activePrizes.all = cleanPrizes;
  if (mode === "wheel" && activePrizes.length < 2) throw new HttpError(400, "Для колеса нужно хотя бы 2 включённых приза");
  if (mode === "fixed" && !cleanText(input.discount_text, 120, "Подарок")) {
    throw new HttpError(400, "Напишите, какой подарок получает гость");
  }
  const int = (value, min, max, label, fallback) => {
    if (value === undefined || value === null || value === "") return fallback;
    const n = Number(value);
    if (!Number.isInteger(n) || n < min || n > max) throw new HttpError(400, `${label}: целое число от ${min} до ${max}`);
    return n;
  };
  let wheelRule = {};
  if (mode !== "wheel") {
    wheelRule = { wheel_prize_rules: [], wheel_prize_every: null, wheel_prize_label: null };
  } else if (input.wheel_prize_rules != null) {
    if (!Array.isArray(input.wheel_prize_rules) || input.wheel_prize_rules.length > 50) {
      throw new HttpError(400, "Колесо: укажите не больше 50 правил выдачи");
    }
    const rules = input.wheel_prize_rules.map((rule, i) =>
      cleanWheelRule(rule?.every, rule?.label, activePrizes, int, `Правило ${i + 1}`));
    if (new Set(rules.map((rule) => rule.every)).size !== rules.length) {
      throw new HttpError(400, "Укажите разные интервалы для гарантированных подарков");
    }
    wheelRule = { wheel_prize_rules: rules, wheel_prize_every: null, wheel_prize_label: null };
  } else if ("wheel_prize_every" in input || "wheel_prize_label" in input) {
    // Старые клиенты отправляют только одно правило. Сохранённый список имеет приоритет.
    const rule = input.wheel_prize_every == null || input.wheel_prize_every === ""
      ? null
      : cleanWheelRule(input.wheel_prize_every, input.wheel_prize_label, activePrizes, int, "Правило");
    wheelRule = { wheel_prize_every: rule?.every ?? null, wheel_prize_label: rule?.label ?? null };
  }
  // Штампы (миграция 028): пусто — выключены
  const stampsGoal = int(input.stamps_goal, 2, 10, "Штампов до особого приза", null);
  const stampsPrize = cleanText(input.stamps_prize, 60, "Особый приз за штампы") || null;
  if (stampsGoal && !stampsPrize) throw new HttpError(400, "Штампы: напишите особый приз (например, «Пицца в подарок»)");
  if (stampsPrize && !stampsGoal) throw new HttpError(400, "Штампы: укажите, сколько штампов нужно собрать (от 2 до 10)");
  // «Подарите другу» (миграция 030): оба поля или ни одного
  const friendGift = cleanText(input.friend_gift, 60, "Подарок другу") || null;
  const friendReward = cleanText(input.friend_reward, 60, "Подарок пригласившему") || null;
  if (Boolean(friendGift) !== Boolean(friendReward)) {
    throw new HttpError(400, "«Подарите другу»: заполните оба подарка — для друга и для пригласившего (или оставьте оба пустыми)");
  }
  // VIP-уровень (миграция 032): оба поля или ни одного
  const vipVisits = int(input.vip_visits, 4, 100, "VIP с какого визита", null);
  const vipGift = cleanText(input.vip_gift, 60, "VIP-подарок") || null;
  if (Boolean(vipVisits) !== Boolean(vipGift)) {
    throw new HttpError(400, "VIP-гости: укажите и с какого визита (от 4), и VIP-подарок — или оставьте оба пустыми");
  }
  return {
    // Подарок-извинение при оценке 1–3 (миграция 050): пусто — выключен
    sorry_gift: cleanText(input.sorry_gift, 60, "Подарок-извинение") || null,
    vip_visits: vipVisits,
    vip_gift: vipGift,
    friend_gift: friendGift,
    friend_reward: friendReward,
    stamps_goal: stampsGoal,
    stamps_prize: stampsGoal ? stampsPrize : null,
    bonus_mode: mode,
    bonus_prizes: cleanPrizes,
    ...wheelRule,
    bonus_from_days: int(input.bonus_from_days, 0, 30, "Через сколько дней начинает действовать", 1),
    bonus_valid_days: int(input.bonus_valid_days, 1, 365, "Сколько дней действует", 14),
    bonus_cooldown_days: int(input.bonus_cooldown_days, 1, 365, "Как часто можно получать", 30),
    bonus_daily_limit: int(input.bonus_daily_limit, 1, 10000, "Не больше подарков в день", 50),
    bonus_conditions: cleanText(input.bonus_conditions, 200, "Условия подарка") || null
  };
}

// Есть ли приз с таким названием среди всех (включая выключенные) — для понятной ошибки в правиле
function prizeLabels(activePrizes, label) {
  return (activePrizes.all || []).some((item) => item.label === label);
}

function cleanWheelRule(value, prize, activePrizes, int, name) {
  const every = typeof value === "number" || typeof value === "string"
    ? int(value, 1, 1000000, `${name} — интервал подарка`, null)
    : null;
  if (!every) throw new HttpError(400, `${name} — укажите интервал подарка`);
  const label = typeof prize === "string" ? cleanText(prize, 30, `${name} — гарантированный подарок`) : "";
  const same = activePrizes.filter((item) => item.label === label).length;
  if (same !== 1) {
    // Понятная причина: приз выключен, переименован (в правиле старое название) или два приза с одним названием
    const why = !label ? "выберите подарок"
      : same > 1 ? `на колесе несколько включённых призов «${label}» — переименуйте один из них`
      : prizeLabels(activePrizes, label, true) ? `приз «${label}» выключен — включите его или удалите правило`
      : `приза «${label}» нет на колесе (переименован?) — выберите подарок в правиле заново`;
    throw new HttpError(400, `${name} — ${why}`);
  }
  return { every, label };
}

function cleanDate(value) {
  const text = String(value ?? "").trim();
  if (!text) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(Date.parse(`${text}T00:00:00Z`))) {
    throw new HttpError(400, "«Оплачено до»: неверная дата");
  }
  return text;
}

function cleanPrice(value) {
  const text = String(value ?? "").trim();
  if (!text) return null;
  const price = Number(text);
  if (!Number.isInteger(price) || price < 0 || price > 1000000) {
    throw new HttpError(400, "Цена в месяц: целое число рублей от 0 до 1 000 000");
  }
  return price;
}

function cleanText(value, maxLength, label) {
  const text = String(value ?? "").trim();
  if (text.length > maxLength) {
    throw new HttpError(400, `${label}: не больше ${maxLength} символов`);
  }
  return text;
}

function cleanUrl(value, label) {
  const text = String(value ?? "").trim();
  if (!text) return null;
  if (text.length > 2000) {
    throw new HttpError(400, `Ссылка ${label} слишком длинная`);
  }

  let url;
  try {
    url = new URL(text);
  } catch {
    throw new HttpError(400, `Ссылка ${label}: неверный адрес`);
  }
  if (url.protocol !== "https:") {
    throw new HttpError(400, `Ссылка ${label} должна начинаться с https://`);
  }
  return url.href;
}

function generateSlug() {
  // Отбрасываем байты >= 224, чтобы все символы выпадали с одинаковой вероятностью
  const limit = Math.floor(256 / SLUG_ALPHABET.length) * SLUG_ALPHABET.length;
  let slug = "";
  while (slug.length < SLUG_LENGTH) {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    for (const byte of bytes) {
      if (byte < limit && slug.length < SLUG_LENGTH) {
        slug += SLUG_ALPHABET[byte % SLUG_ALPHABET.length];
      }
    }
  }
  return slug;
}

// ---------- Статистика ----------

function statsParams(url) {
  const days = Math.min(Math.max(parseInt(url.searchParams.get("days"), 10) || 30, 1), 365);
  const tzParam = url.searchParams.get("tz") || "";
  const tz = /^[A-Za-z_]+(\/[A-Za-z0-9_+-]+){0,2}$/.test(tzParam) ? tzParam : "Europe/Moscow";
  return { days, tz };
}

async function businessStats(env, id, url) {
  const { days, tz } = statsParams(url);
  const rows = await db(env, "rpc/business_stats", {
    method: "POST",
    body: { p_business_id: Number(id), p_days: days, p_tz: tz }
  });
  return json({ days, tz, rows });
}

// ---------- «Здоровье» заведений ----------
// bad — гости или деньги теряются прямо сейчас; warn — стоит написать владельцу. Самые проблемные — сверху.
async function healthReport(env, now = Date.now()) {
  const [rows, businesses] = await Promise.all([
    db(env, "rpc/admin_health", { method: "POST", body: {} }),
    db(env, "businesses?is_active=eq.true&select=id,name,slug,paid_until,yandex_url,twogis_url,google_url,bonus_mode,created_at&order=name.asc")
  ]);
  const byId = new Map(rows.map((r) => [r.business_id, r]));
  const DAY = 86400000;
  const daysSince = (iso) => (iso ? Math.floor((now - Date.parse(iso)) / DAY) : null);
  const list = businesses.map((b) => {
    const h = byId.get(b.id) || {};
    const n = (v) => Number(v) || 0;
    const issues = [];
    const add = (level, text) => issues.push({ level, text });

    const bill = billingState(b.paid_until, now);
    if (bill.state === "expired") add("bad", "Подписка закончилась — карты ведут сразу на Яндекс, статистика на паузе");
    else if (bill.state === "grace") add("bad", `Подписка закончилась, отсрочка до ${formatDay(bill.lastDay)}`);
    else if (bill.state === "ending") add("warn", `Подписка до ${formatDay(bill.paidUntil)}`);

    if (!b.yandex_url && !b.twogis_url && !b.google_url) add("bad", "Нет ни одной ссылки на отзывы");

    const age = daysSince(b.created_at);
    const quiet = daysSince(h.last_view_at);
    if (quiet === null) {
      if (age !== null && age >= 3) add("warn", "Карту ещё ни разу не открывали");
    } else if (quiet >= 7) {
      add("bad", `Нет открытий ${quiet} ${plural(quiet, "день", "дня", "дней")}`);
    } else if (n(h.views_prev_7d) >= 10 && n(h.views_7d) <= n(h.views_prev_7d) / 2) {
      add("warn", `Открытий меньше на ${Math.round((1 - n(h.views_7d) / n(h.views_prev_7d)) * 100)}% к прошлой неделе`);
    }

    if (n(h.open_feedback)) {
      const k = n(h.open_feedback);
      add(k >= 3 ? "bad" : "warn", `${k} ${plural(k, "неразобранное сообщение", "неразобранных сообщения", "неразобранных сообщений")} от недовольных гостей`);
    }
    if (!n(h.tg_chats)) add("warn", "Владелец не подключил Telegram-бота — не узнает о жалобах сразу");
    const seen = daysSince(h.stats_opened_at);
    if (seen === null) add("warn", "Владелец ни разу не открывал статистику");
    else if (seen >= 14) add("warn", `Владелец не смотрел статистику ${seen} ${plural(seen, "день", "дня", "дней")}`);
    if (b.bonus_mode && b.bonus_mode !== "off" && n(h.bonus_issued_30d) >= 5 && !n(h.bonus_redeemed_30d)) {
      add("warn", `Подарков выдано ${n(h.bonus_issued_30d)}, погашено 0 — касса не проверяет коды?`);
    }

    const level = issues.some((i) => i.level === "bad") ? "bad" : issues.length ? "warn" : "ok";
    return {
      id: b.id,
      name: b.name,
      slug: b.slug,
      level,
      issues,
      views_7d: n(h.views_7d),
      views_prev_7d: n(h.views_prev_7d),
      clicks_7d: n(h.clicks_7d),
      last_view_at: h.last_view_at || null
    };
  });
  const rank = { bad: 0, warn: 1, ok: 2 };
  list.sort((a, b) => rank[a.level] - rank[b.level] || b.issues.length - a.issues.length);
  return { generated_at: new Date(now).toISOString(), businesses: list };
}

function plural(n, one, few, many) {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

async function statsSummary(env, url) {
  const { days } = statsParams(url);
  const rows = await db(env, "rpc/stats_summary", {
    method: "POST",
    body: { p_days: days }
  });
  return json({ days, rows });
}

// ---------- Telegram-бот для владельцев ----------

const TG_INVITE_LENGTH = 20;

// TG_WEBHOOK_URL — если Telegram не может достучаться до сервера напрямую (сервер в РФ),
// вебхук указывает на посредника: https://<worker>.workers.dev/tg-hook
function webhookUrl(env) {
  if (env.TG_WEBHOOK_URL) return env.TG_WEBHOOK_URL;
  return `${String(env.PUBLIC_BASE_URL || "").replace(/\/+$/, "")}/tg/webhook`;
}

async function telegramStatus(env) {
  if (!env.TG_BOT_TOKEN) {
    return { configured: false, has_secret: Boolean(env.TG_WEBHOOK_SECRET) };
  }
  const [me, hook] = await Promise.all([tg(env, "getMe"), tg(env, "getWebhookInfo")]);
  return {
    configured: true,
    has_secret: Boolean(env.TG_WEBHOOK_SECRET),
    username: me.username,
    webhook_ok: hook.url === webhookUrl(env),
    last_error: hook.last_error_message || null
  };
}

async function telegramSetup(env) {
  if (!env.TG_BOT_TOKEN || !env.TG_WEBHOOK_SECRET) {
    throw new HttpError(400, "Сначала добавьте TG_BOT_TOKEN и TG_WEBHOOK_SECRET в настройки сервера (/etc/tapreview.env)");
  }
  if (!/^[A-Za-z0-9_-]{16,256}$/.test(env.TG_WEBHOOK_SECRET)) {
    throw new HttpError(400, "TG_WEBHOOK_SECRET: от 16 символов, только латинские буквы, цифры, _ и -");
  }
  await tg(env, "setWebhook", {
    url: webhookUrl(env),
    secret_token: env.TG_WEBHOOK_SECRET,
    allowed_updates: ["message"],
    drop_pending_updates: true
  });
  await tg(env, "setMyCommands", { commands: BOT_COMMANDS });
  await tg(env, "setMyDescription", {
    description:
      "Статистика TapReview для владельцев заведений: сколько раз открыли страницу отзывов " +
      "и сколько человек перешли оставить отзыв. Подключение — по ссылке от TapReview."
  });
  return json(await telegramStatus(env));
}

async function createTelegramInvite(env, businessId) {
  const found = await db(env, `businesses?id=eq.${businessId}&select=id`);
  if (!found.length) {
    throw new HttpError(404, "Бизнес не найден");
  }
  const me = await tg(env, "getMe");
  const code = randomString(SLUG_ALPHABET, TG_INVITE_LENGTH);
  const rows = await db(env, "tg_invites?select=code,expires_at", {
    method: "POST",
    body: { code, business_id: Number(businessId) },
    prefer: "return=representation"
  });
  return json({ link: `https://t.me/${me.username}?start=${code}`, expires_at: rows[0].expires_at }, 201);
}

async function listTelegramSubscribers(env, businessId) {
  const rows = await db(
    env,
    `tg_subscribers?business_id=eq.${businessId}&select=id,chat_id,chat_title,weekly_report,can_manage,service_calls,created_at&order=created_at.asc`
  );
  return json(rows);
}

// { can_manage } — может ли чат управлять заведением из бота (миграция 031)
// { service_calls } — получает ли чат вызовы гостей «Сервис в зале» (миграция 042)
async function updateTelegramSubscriber(request, env, id) {
  const data = await readJson(request);
  const body = {};
  if (typeof data.can_manage === "boolean") body.can_manage = data.can_manage;
  if (typeof data.service_calls === "boolean") body.service_calls = data.service_calls;
  if (!Object.keys(body).length) throw new HttpError(400, "Нужно can_manage или service_calls: true или false");
  // Управление — только личному чату: в группе команды может отправить любой участник (id групп в Telegram < 0)
  if (body.can_manage) {
    const chat = await db(env, `tg_subscribers?id=eq.${id}&select=chat_id`);
    if (!chat.length) throw new HttpError(404, "Чат не найден");
    if (Number(chat[0].chat_id) < 0) throw new HttpError(400, "Управлять можно только из личного чата владельца, не из группы");
  }
  const rows = await db(env, `tg_subscribers?id=eq.${id}&select=id,can_manage,service_calls`, {
    method: "PATCH",
    body,
    prefer: "return=representation"
  });
  if (!rows.length) throw new HttpError(404, "Чат не найден");
  return json(rows[0]);
}

async function deleteTelegramSubscriber(env, id) {
  const rows = await db(env, `tg_subscribers?id=eq.${id}&select=id`, {
    method: "DELETE",
    prefer: "return=representation"
  });
  if (!rows.length) {
    throw new HttpError(404, "Чат не найден");
  }
  return json({ deleted: true });
}

// ---------- Рекомендации: «месяц бесплатно обоим» ----------
// id — приглашённое заведение. Условие: у него указан «кто привёл» и есть оплаченная подписка.
// Обоим продлеваем «Оплачено до» на 1 месяц (от конца срока или от сегодня, если срок прошёл).

async function giveRefReward(env, id) {
  const rows = await db(env, `businesses?id=eq.${id}&select=id,name,referred_by,paid_until,ref_reward_at`);
  const invited = rows[0];
  if (!invited) throw new HttpError(404, "Бизнес не найден");
  if (!invited.referred_by) throw new HttpError(400, "У заведения не указано, кто его привёл");
  if (invited.ref_reward_at) throw new HttpError(400, "Награда за это заведение уже выдана");
  if (!invited.paid_until) throw new HttpError(400, "Заведение ещё не оплатило подписку — награда выдаётся после первой оплаты");

  const refRows = await db(env, `businesses?id=eq.${invited.referred_by}&select=id,name,paid_until`);
  const referrer = refRows[0];

  const extended = {};
  extended.invited = plusMonth(invited.paid_until);
  await db(env, `businesses?id=eq.${invited.id}`, {
    method: "PATCH",
    body: { paid_until: extended.invited, ref_reward_at: new Date().toISOString() },
    prefer: "return=minimal"
  });
  if (referrer && referrer.paid_until) {
    extended.referrer = plusMonth(referrer.paid_until);
    await db(env, `businesses?id=eq.${referrer.id}`, {
      method: "PATCH",
      body: { paid_until: extended.referrer },
      prefer: "return=minimal"
    });
  }
  return json({ ok: true, invited: extended.invited, referrer: extended.referrer || null, referrerName: referrer ? referrer.name : null });
}

// «2026-11-14» → «2026-12-14»; если срок уже прошёл — месяц от сегодняшнего дня (по Москве)
function plusMonth(isoDate) {
  const today = new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const base = isoDate && isoDate >= today ? isoDate : today;
  const [y, m, d] = base.split("-").map(Number);
  const target = new Date(Date.UTC(y, m, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, lastDay));
  return target.toISOString().slice(0, 10);
}

// ---------- Ссылки для персонала (/k/...): только проверка и погашение кодов подарков ----------

const MAX_STAFF_LINKS = 20;

function staffLinkUrl(env, token) {
  return `${String(env.PUBLIC_BASE_URL || "").replace(/\/+$/, "")}/k/${token}`;
}

async function listStaffLinks(env, businessId) {
  const rows = await db(
    env,
    `staff_links?business_id=eq.${businessId}&select=token,label,staff_id,created_at,last_used_at&order=created_at.asc`
  );
  return json(rows.map((row) => ({ ...row, url: staffLinkUrl(env, row.token) })));
}

async function createStaffLink(request, env, businessId) {
  const data = await readJson(request);
  const found = await db(env, `businesses?id=eq.${businessId}&select=id`);
  if (!found.length) throw new HttpError(404, "Бизнес не найден");
  const existing = await db(env, `staff_links?business_id=eq.${businessId}&select=token`);
  if (existing.length >= MAX_STAFF_LINKS) {
    throw new HttpError(400, `У заведения уже ${MAX_STAFF_LINKS} ссылок для персонала — отключите ненужные`);
  }
  const rows = await db(env, "staff_links?select=token,label,created_at,last_used_at", {
    method: "POST",
    body: {
      token: randomString(STATS_TOKEN_ALPHABET, STATS_TOKEN_LENGTH),
      business_id: Number(businessId),
      label: cleanText(data.label, 60, "Подпись") || null
    },
    prefer: "return=representation"
  });
  return json({ ...rows[0], url: staffLinkUrl(env, rows[0].token) }, 201);
}

// ---------- Заявки с сайта (/order/) ----------

// Воронка: новая → связались → встреча → пилот → оплатил / отказ
const ORDER_STATUSES = ["new", "in_work", "meeting", "pilot", "done", "rejected"];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

async function listOrders(env) {
  const rows = await db(env, "orders?select=*&order=created_at.desc&limit=300");
  return json(rows.map(orderForAdmin));
}

// Следующий шаг, дата и заметка — общие для правки и ручного добавления
function pipelineFields(data) {
  const body = {};
  if ("status" in data) {
    if (!ORDER_STATUSES.includes(data.status)) throw new HttpError(400, "Неизвестный статус");
    body.status = data.status;
  }
  if ("next_step" in data) body.next_step = cleanText(data.next_step, 200, "Следующий шаг") || null;
  if ("note" in data) body.note = cleanText(data.note, 4000, "Заметка") || null;
  if ("next_at" in data) {
    const date = String(data.next_at ?? "").trim();
    if (date && (!DATE_RE.test(date) || Number.isNaN(Date.parse(date)))) throw new HttpError(400, "Неверная дата");
    body.next_at = date || null;
    body.reminded_on = null; // новая дата — новое напоминание
  }
  return body;
}

async function updateOrder(request, env, id) {
  const body = pipelineFields(await readJson(request));
  if (!Object.keys(body).length) throw new HttpError(400, "Нечего сохранять");
  const rows = await db(env, `orders?id=eq.${id}&select=*`, {
    method: "PATCH",
    body,
    prefer: "return=representation"
  });
  if (!rows.length) throw new HttpError(404, "Заявка не найдена");
  return json(orderForAdmin(rows[0]));
}

// Контакт, добавленный вручную (познакомились лично, написали в Telegram и т. п.)
async function createOrder(request, env) {
  const data = await readJson(request);
  let order;
  try {
    order = validateOrder(data, { manual: true });
  } catch (error) {
    if (error instanceof OrderError) throw new HttpError(error.status, error.message);
    throw error;
  }
  const rows = await db(env, "orders?select=*", {
    method: "POST",
    body: { ...order, ...pipelineFields({ status: data.status || "in_work", next_step: data.next_step, note: data.note, next_at: data.next_at }), tg_delivered: true },
    prefer: "return=representation"
  });
  return json(orderForAdmin(rows[0]), 201);
}

// Удаление — по просьбе человека или когда данные больше не нужны (см. политику /privacy/)
async function deleteOrder(env, id) {
  // Сначала — из российской базы (первичная запись), потом копию здесь
  const found = await db(env, `orders?id=eq.${id}&select=ru_id`);
  if (!found.length) throw new HttpError(404, "Заявка не найдена");
  await deleteRuOrder(env, found[0].ru_id);
  const rows = await db(env, `orders?id=eq.${id}&select=id`, { method: "DELETE", prefer: "return=representation" });
  if (!rows.length) throw new HttpError(404, "Заявка не найдена");
  return json({ deleted: true });
}

async function createOrderInvite(env) {
  const me = await tg(env, "getMe");
  const code = randomString(SLUG_ALPHABET, TG_INVITE_LENGTH);
  const rows = await db(env, "order_invites?select=code,expires_at", {
    method: "POST",
    body: { code },
    prefer: "return=representation"
  });
  return json({ link: `https://t.me/${me.username}?start=${code}`, expires_at: rows[0].expires_at }, 201);
}

async function deleteOrderRecipient(env, chatId) {
  const rows = await db(env, `order_recipients?chat_id=eq.${chatId}&select=chat_id`, {
    method: "DELETE",
    prefer: "return=representation"
  });
  if (!rows.length) throw new HttpError(404, "Чат не найден");
  return json({ deleted: true });
}

// ---------- Страница статистики по ссылке (/s/...) ----------

const STATS_TOKEN_ALPHABET = "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const STATS_TOKEN_LENGTH = 24;
const MAX_STATS_LINKS = 20;

function statsLinkUrl(env, token) {
  return `${String(env.PUBLIC_BASE_URL || "").replace(/\/+$/, "")}/s/${token}`;
}

const STATS_LINK_COLUMNS = "token,business_id,business_ids,can_edit,created_at,last_opened_at";
const MAX_STATS_LINK_BUSINESSES = 50;

// Ссылки, в которых есть это заведение (одна ссылка может показывать несколько заведений)
async function listStatsLinks(env, businessId) {
  const rows = await db(
    env,
    `stats_links?or=(business_id.eq.${businessId},business_ids.cs.{${businessId}})` +
      `&select=${STATS_LINK_COLUMNS}&order=created_at.asc`
  );
  return json(await withLinkCards(env, rows.map((row) => statsLinkOut(env, row))));
}

function statsLinkOut(env, row) {
  const ids = row.business_ids && row.business_ids.length ? row.business_ids : [row.business_id];
  return { ...row, business_ids: ids, url: statsLinkUrl(env, row.token) };
}

// Карты, которые видны по ссылке (все карты её заведений): link.cards = [{ code, label, business_id, is_active }]
async function withLinkCards(env, links) {
  const ids = [...new Set(links.flatMap((l) => l.business_ids))];
  const cards = ids.length
    ? await db(env, `cards?business_id=in.(${ids.join(",")})&select=code,label,business_id,is_active&order=code.asc`)
    : [];
  return links.map((l) => ({ ...l, cards: cards.filter((c) => l.business_ids.includes(c.business_id)) }));
}

async function createStatsLink(env, businessId) {
  const found = await db(env, `businesses?id=eq.${businessId}&select=id`);
  if (!found.length) {
    throw new HttpError(404, "Бизнес не найден");
  }
  const existing = await db(env, `stats_links?business_id=eq.${businessId}&select=token`);
  if (existing.length >= MAX_STATS_LINKS) {
    throw new HttpError(400, `У заведения уже ${MAX_STATS_LINKS} ссылок — отключите ненужные`);
  }
  const id = Number(businessId);
  const rows = await db(env, `stats_links?select=${STATS_LINK_COLUMNS}`, {
    method: "POST",
    body: { token: randomString(STATS_TOKEN_ALPHABET, STATS_TOKEN_LENGTH), business_id: id, business_ids: [id] },
    prefer: "return=representation"
  });
  return json(statsLinkOut(env, rows[0]), 201);
}

// Что показывает ссылка:
//   { business_ids: [id, ...] } — список заведений по порядку, первое — главное
//   { add_card: "W6A-P37" }     — добавить карту по номеру (добавляется заведение, к которому она привязана)
//   { can_edit: true|false }    — можно ли по ссылке менять настройки (вкладка «Настройки», миграция 027)
async function updateStatsLink(request, env, token) {
  const data = await readJson(request);
  if (typeof data.can_edit === "boolean") {
    const rows = await db(env, `stats_links?token=eq.${token}&select=${STATS_LINK_COLUMNS}`, {
      method: "PATCH",
      body: { can_edit: data.can_edit },
      prefer: "return=representation"
    });
    if (!rows.length) throw new HttpError(404, "Ссылка не найдена");
    return json(statsLinkOut(env, rows[0]));
  }
  if (data.add_card !== undefined) {
    data.business_ids = await idsWithCard(env, token, data.add_card);
  }
  if (!Array.isArray(data.business_ids)) {
    throw new HttpError(400, "Нужен список заведений");
  }
  const ids = [...new Set(data.business_ids.map(Number))];
  if (!ids.length) {
    throw new HttpError(400, "В ссылке должно остаться хотя бы одно заведение");
  }
  if (ids.length > MAX_STATS_LINK_BUSINESSES) {
    throw new HttpError(400, `В одной ссылке — не больше ${MAX_STATS_LINK_BUSINESSES} заведений`);
  }
  if (!ids.every((id) => Number.isSafeInteger(id) && id > 0)) {
    throw new HttpError(400, "Неверный список заведений");
  }
  const found = await db(env, `businesses?id=in.(${ids.join(",")})&select=id`);
  if (found.length !== ids.length) {
    throw new HttpError(400, "Некоторые заведения не найдены — обновите страницу");
  }
  const rows = await db(env, `stats_links?token=eq.${token}&select=${STATS_LINK_COLUMNS}`, {
    method: "PATCH",
    body: { business_id: ids[0], business_ids: ids },
    prefer: "return=representation"
  });
  if (!rows.length) {
    throw new HttpError(404, "Ссылка не найдена");
  }
  return json(statsLinkOut(env, rows[0]));
}

async function idsWithCard(env, token, rawCode) {
  const code = String(rawCode || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!/^[A-Z0-9]{4,12}$/.test(code)) {
    throw new HttpError(400, "Введите номер карты — он напечатан на обратной стороне, например W6A-P37");
  }
  const pretty = code.length === 6 ? `${code.slice(0, 3)}-${code.slice(3)}` : code; // как на карте
  const [cards, links] = await Promise.all([
    db(env, `cards?code=eq.${code}&select=business_id`),
    db(env, `stats_links?token=eq.${token}&select=business_id,business_ids`)
  ]);
  if (!links.length) {
    throw new HttpError(404, "Ссылка не найдена");
  }
  if (!cards.length) {
    throw new HttpError(404, `Карта ${pretty} не найдена`);
  }
  if (!cards[0].business_id) {
    throw new HttpError(400, `Карта ${pretty} ещё не привязана к заведению — сначала привяжите её во вкладке «Карты»`);
  }
  const link = statsLinkOut(env, links[0]);
  if (link.business_ids.includes(cards[0].business_id)) {
    throw new HttpError(400, `Карта ${pretty} уже есть в этой ссылке`);
  }
  return [...link.business_ids, cards[0].business_id];
}

async function deleteStatsLink(env, token) {
  const rows = await db(env, `stats_links?token=eq.${token}&select=token`, {
    method: "DELETE",
    prefer: "return=representation"
  });
  if (!rows.length) {
    throw new HttpError(404, "Ссылка не найдена");
  }
  return json({ deleted: true });
}

function randomString(alphabet, length) {
  const limit = Math.floor(256 / alphabet.length) * alphabet.length;
  let out = "";
  while (out.length < length) {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    for (const byte of bytes) {
      if (byte < limit && out.length < length) out += alphabet[byte % alphabet.length];
    }
  }
  return out;
}

// ---------- Вспомогательные функции ----------

async function readJson(request, maxSize = MAX_BODY_SIZE) {
  const text = await request.text();
  if (text.length > maxSize) {
    throw new HttpError(413, "Слишком большой запрос");
  }
  try {
    const data = JSON.parse(text);
    if (data && typeof data === "object" && !Array.isArray(data)) {
      return data;
    }
  } catch {
    // ниже вернём понятную ошибку
  }
  throw new HttpError(400, "Неверный формат данных");
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });
}
