// Страница статистики для владельца по личной ссылке: /s/:token?p=today|week|month
// Работает в любом браузере, без Telegram и без входа. Ссылку создают и отключают в админ-панели.
// Страница собирается целиком на сервере, скриптов в браузере нет.

import { db } from "./supabase.js";
import { PERIODS, PLATFORMS, loadReports, loadDaily, sumTotals, formatDateRange, formatCardCode } from "./report.js";
import { configuredVenueButtons, ICONS } from "./public-page.js";
import { loadButtonStats } from "./button-stats.js";
import { formatDay } from "./billing.js";
import { normalizeCode, findCode, redeemCode, bonusCounts, bonusFunnel, validityText, bonusHistory, bonusDateTime, bonusCardLocations, GUEST_REDEEMED_BY } from "./bonus.js";
import { ratingStats, setFeedbackResolved, LIKES, PHONE_KEEP_DAYS, reasonLabels } from "./rating.js";
import { refUrl, refStats } from "./referral.js";
import { recentScore, scoreHtml, SCORE_CSS } from "./score.js";
import { rewardInviter } from "./friends.js";
import { has, hasModule } from "./tariffs.js";
import { serviceStats, serviceSection, staffAppButton } from "./service.js";
import { staffStats, staffSection } from "./staff.js";
import { pointsOn, pointsStats, pointsSection } from "./points.js";
import { aiStats, aiConfigured } from "./ai.js";
import { orderStats, orderSection } from "./menu.js";
import { payStats, feeMonths, paySection } from "./pay.js";

const TOKEN_RE = /^[A-Za-z0-9]{24}$/;
// Куда владелец пишет, чтобы продлить подписку (личный Telegram TapReview)
const SUPPORT_HANDLE = "@tapreview_ru";
const SUPPORT_URL = "https://t.me/tapreview_ru";
const TABS = [
  { key: "today", label: "Сегодня" },
  { key: "week", label: "7 дней" },
  { key: "month", label: "30 дней" }
];
const SOURCES = [
  { key: "nfc", label: "Приложили телефон к карте" },
  { key: "qr", label: "Отсканировали QR-код на карте" },
  { key: "direct", label: "По ссылке, не с карты" }
];

export async function handleStatsPage(request, env, ctx, token) {
  try {
    return await statsPage(request, env, ctx, token);
  } catch (error) {
    console.error(`Stats page error: ${error.message}\n${error.stack}`);
    return html(
      500,
      "Статистика временно недоступна",
      `<main class="wrap wrap-center"><section class="panel">
        <h1 class="lost">Не удалось загрузить статистику</h1>
        <p>Попробуйте обновить страницу через минуту.</p>
      </section></main>`
    );
  }
}

// Одна ссылка может показывать несколько заведений. Внутри три вида страницы:
//   без параметров — сводка по всем заведениям ссылки (если заведение одно — сразу оно)
//   ?b=ID          — одно заведение
//   ?c=КОД         — одна карта (только карта, привязанная к заведению этой ссылки)
async function statsPage(request, env, ctx, token) {
  if (!TOKEN_RE.test(token)) return notFound();

  const links = await db(env, `stats_links?token=eq.${token}&select=business_id,business_ids,can_edit`);
  if (!links.length) return notFound();
  const link = links[0];
  const linkIds = [...new Set(link.business_ids && link.business_ids.length ? link.business_ids : [link.business_id])];

  const url = new URL(request.url);
  const period = PERIODS[url.searchParams.get("p")] ? url.searchParams.get("p") : "week";
  const now = Date.now();

  const [reports, extraRows] = await Promise.all([
    loadReports(env, linkIds, period, now),
    // slug — для ссылки-приглашения; bonus_mode — показывать ли кнопку кассы подарков
    db(env, `businesses?id=in.(${linkIds.join(",")})&select=id,slug,category,bonus_mode,vip_visits,vip_gift,tariff,modules,points_on,pay_on,extra_links,moment`).catch(() => [])
  ]);
  const bonusRows = extraRows.filter((b) => b.bonus_mode && b.bonus_mode !== "off" && has(b, "gifts"));
  // Тарифы (tariffs.js): что показывать владельцу — по заведению на экране (сводка — если есть хоть у одного)
  const rowOf = (id) => extraRows.find((b) => b.id === id) || {};
  const anyHas = (feature) => extraRows.length === 0 || extraRows.some((b) => has(b, feature));
  const slugs = new Map(extraRows.map((b) => [b.id, b.slug]));
  // Удалённые заведения просто пропускаем, порядок — как в ссылке
  const allVenues = linkIds.map((id) => reports.get(id)).filter(Boolean);
  if (!allVenues.length) return notFound();

  // Заведения с закончившейся подпиской: статистика на паузе, показываем только напоминание
  const venues = allVenues.filter((v) => v.billing.state !== "expired");
  const paused = allVenues.filter((v) => v.billing.state === "expired");
  const notices = billingNotices(allVenues);
  const multi = venues.length > 1;

  // Запоминаем, когда владелец смотрел статистику (видно в админ-панели)
  ctx.waitUntil(
    db(env, `stats_links?token=eq.${token}`, {
      method: "PATCH",
      body: { last_opened_at: new Date(now).toISOString() },
      prefer: "return=minimal"
    }).catch((error) => console.error(`stats_links last_opened_at: ${error.message}`))
  );

  if (!venues.length || refersTo(url, paused)) {
    return html(200, "Статистика на паузе", pausedBody(token, venues.length ? null : allVenues, notices));
  }
  const view = pickView(url, venues, multi);
  if (!view) return notFound();

  const cardId = view.card?.id ?? null;
  const configuredButtons = cardId ? [] : extraRows
    .filter((b) => view.dailyIds.includes(b.id))
    .flatMap((b) => configuredVenueButtons(b, now));
  const [daily, buttonClicks] = await Promise.all([
    period === "today" ? null : loadDaily(env, view.dailyIds, period, now, cardId),
    loadButtonStats(env, view.dailyIds, venues[0].range, cardId, configuredButtons).catch((error) => {
      console.error(`venue_button_stats: ${error.message}`);
      return null;
    })
  ]);

  // Приглашение знакомых — на странице одного заведения
  let invite = "";
  if (view.kind === "venue" && slugs.get(view.dailyIds[0])) {
    const id = view.dailyIds[0];
    const stats = await refStats(env, id).catch(() => null);
    invite = inviteSection(refUrl(env, slugs.get(id)), stats);
  }

  // Оценки гостей и сообщения владельцу (шаг «Сначала оценка», rating.js)
  const ratings = await ratingStats(env, view.dailyIds, {
    from: venues[0].range.from,
    to: venues[0].range.to,
    cardId: view.card ? view.card.id : null
  }).catch((error) => {
    console.error(`ratingStats: ${error.message}`);
    return null;
  });
  const names = new Map(allVenues.map((v) => [v.id, v.name]));

  // Подарки за тот же период — для воронки «Путь гостя»
  const bonusOn = bonusRows.length > 0;
  const bonus = bonusOn
    ? await bonusFunnel(env, view.dailyIds, {
        from: venues[0].range.from,
        to: venues[0].range.to,
        cardId: view.card ? view.card.id : null
      }).catch((error) => {
        console.error(`bonusFunnel: ${error.message}`);
        return null;
      })
    : null;

  // Гости по уровням за 90 дней (миграция 032) — на странице одного заведения
  let levels = null;
  if (view.kind === "venue" && has(rowOf(view.dailyIds[0]), "guests")) {
    const row = extraRows.find((b) => b.id === view.dailyIds[0]) || {};
    const vip = row.vip_visits && row.vip_gift && row.bonus_mode !== "off" ? row.vip_visits : null;
    const since = new Date(now + 3 * 3600 * 1000 - 90 * 86400000).toISOString().slice(0, 10);
    levels = await db(env, "rpc/guest_levels", { method: "POST", body: { p_ids: view.dailyIds, p_vip: vip, p_since: since } })
      .then((r) => (r ? { ...r, vipFrom: vip } : null))
      .catch((error) => {
        console.error(`guest_levels: ${error.message}`);
        return null;
      });
  }

  // TapReview Score за последние 30 дней (score.js) — на странице одного заведения
  const score = view.kind === "venue" && has(rowOf(view.dailyIds[0]), "score")
    ? await recentScore(env, view.dailyIds[0], now).catch((error) => {
        console.error(`Score: ${error.message}`);
        return null;
      })
    : null;

  // Вызовы персонала («Сервис в зале», service.js) — если модуль есть хоть у одного заведения на экране
  const service = view.kind !== "card" && view.dailyIds.some((id) => hasModule(rowOf(id), "service"))
    ? await serviceStats(env, view.dailyIds, venues[0].range).catch((error) => {
        console.error(`serviceStats: ${error.message}`);
        return null;
      })
    : null;

  // Сотрудники (staff.js) — на странице одного заведения с модулем «Сервис в зале»
  const staff = view.kind === "venue" && hasModule(rowOf(view.dailyIds[0]), "service")
    ? await staffStats(env, view.dailyIds[0], venues[0].range).catch((error) => {
        console.error(`staffStats: ${error.message}`);
        return null;
      })
    : null;

  // Баллы (points.js): касса баллов в шапке и раздел — если баллы включены у заведений на экране
  const pointsIds = view.dailyIds.filter((id) => pointsOn(rowOf(id)));
  const points = view.kind !== "card" && pointsIds.length
    ? await pointsStats(env, pointsIds, venues[0].range).catch((error) => {
        console.error(`pointsStats: ${error.message}`);
        return null;
      })
    : null;
  const pointsDesk = extraRows.some(pointsOn);

  // Заказы со столов (menu.js) — рядом с вызовами, если модуль «Сервис в зале»
  const orders = view.kind !== "card" && view.dailyIds.some((id) => hasModule(rowOf(id), "service"))
    ? await orderStats(env, view.dailyIds, venues[0].range).catch((error) => {
        console.error(`orderStats: ${error.message}`);
        return null;
      })
    : null;

  // Оплаты по QR (pay.js): деньги за период + сбор TapReview за прошлый и текущий месяц
  const payIds = view.dailyIds.filter((id) => rowOf(id) && rowOf(id).pay_on);
  const [pay, payFee] = view.kind !== "card" && payIds.length
    ? await Promise.all([payStats(env, payIds, venues[0].range), feeMonths(env, payIds, now)]).catch((error) => {
        console.error(`payStats: ${error.message}`);
        return [null, null];
      })
    : [null, null];

  // Модуль AI (ai.js) — на странице одного заведения
  const ai = view.kind === "venue" && hasModule(rowOf(view.dailyIds[0]), "ai")
    ? await aiStats(env, view.dailyIds[0], venues[0].range).catch((error) => {
        console.error(`aiStats: ${error.message}`);
        return null;
      })
    : null;

  // Подписи причин недовольства: «Еда и напитки» / «Результат услуги»… — по виду заведения на экране
  const reasonNames = reasonLabels(view.kind === "all" ? null : rowOf(view.dailyIds[0]).category);

  const page = { token, period, range: venues[0].range, now, multi, notices, bonusOn, invite, ratings, names, bonus, score, levels, service, staff, reasonNames, points, pointsDesk, ai, orders, pay, payFee, buttonClicks,
    askOn: aiConfigured(env) && extraRows.some((b) => hasModule(b, "ai")),
    canEdit: Boolean(link.can_edit) && anyHas("settings"), wrappedOn: anyHas("wrapped") };
  return html(200, `Статистика · ${view.title}`, renderBody(view, daily, page));
}

// ---------- Касса: проверка и погашение кода подарка ----------
//   /s/:token/bonus — владелец (ссылка статистики): касса + счётчики подарков, ссылка «← Статистика»
//   /k/:token       — персонал (ссылка для кассы): ТОЛЬКО проверка и погашение кода своего заведения
// GET ?code=123456 — проверить; ?code=123456&redeem=1 — погасить (старые коды с буквами тоже). Только коды заведений этой ссылки.

export async function handleBonusDesk(request, env, token) {
  try {
    if (!TOKEN_RE.test(token)) return notFound();
    const links = await db(env, `stats_links?token=eq.${token}&select=business_id,business_ids`);
    if (!links.length) return notFound();
    const link = links[0];
    const ids = [...new Set(link.business_ids && link.business_ids.length ? link.business_ids : [link.business_id])];
    return await renderDesk(request, env, { ids, base: `/s/${token}/bonus`, owner: true, token, by: "владелец" });
  } catch (error) {
    return deskError(error);
  }
}

export async function handleStaffDesk(request, env, token) {
  try {
    if (!TOKEN_RE.test(token)) return notFound();
    const links = await db(env, `staff_links?token=eq.${token}&select=business_id,label`);
    if (!links.length) return notFound();
    const link = links[0];
    return await renderDesk(request, env, {
      ids: [link.business_id],
      base: `/k/${token}`,
      owner: false,
      by: link.label ? `персонал: ${link.label}` : "персонал",
      onRedeem: () =>
        db(env, `staff_links?token=eq.${token}`, {
          method: "PATCH",
          body: { last_used_at: new Date().toISOString() },
          prefer: "return=minimal"
        }).catch(() => {})
    });
  } catch (error) {
    return deskError(error);
  }
}

function deskError(error) {
  console.error(`Bonus desk error: ${error.message}\n${error.stack}`);
  return html(500, "Ошибка", `<main class="wrap wrap-center"><section class="panel"><h1 class="lost">Не удалось проверить код</h1><p>Попробуйте ещё раз через минуту.</p></section></main>`);
}

async function renderDesk(request, env, { ids, base, owner, token, by, onRedeem }) {
    const businesses = await db(env, `businesses?id=in.(${ids.join(",")})&select=id,name,modules,tariff,points_on`);
    if (!businesses.length) return notFound();
    const names = new Map(businesses.map((b) => [b.id, b.name]));
    // Ссылка персонала + «Сервис в зале» → переход на страницу вызовов (service.js); баллы → касса баллов (points.js)
    const callsLink = (!owner && hasModule(businesses[0], "service") ? `<a class="back" href="${base}/calls">🙋 Вызовы гостей</a>` : "") +
      (businesses.some(pointsOn) ? `<a class="back" href="${owner ? `/s/${token}/points` : `${base}/points`}">💰 Баллы гостя</a>` : "") +
      // Та же рабочая ссылка в приложении TapReview (staff-app.js): вызовы, подарки и баллы в Telegram
      (owner ? "" : staffAppButton(env, base.slice(3)));

    const url = new URL(request.url);
    const params = request.method === "POST" ? new URLSearchParams((await request.text()).slice(0, 500)) : url.searchParams;
    const input = String(params.get("code") || "");
    const byReceipt = params.get("proof") === "1";
    const wantRedeem = !byReceipt && params.get("confirm") !== "guest" && (request.method === "POST" || params.get("redeem") === "1");
    // Новые коды — 6 цифр (цифровая клавиатура на телефоне); старые с буквами — по ссылке «Старый код с буквами?»
    const letters = params.get("abc") === "1" || /[^\d\s-]/.test(input);
    let result = "";
    if (input) {
      const found = await findCode(env, input, ids, byReceipt);
      if (wantRedeem && found?.state === "ok") {
        const done = await redeemCode(env, found.row.id, by);
        if (done && onRedeem) await onRedeem();
        // Погашен подарок по приглашению → подарок пригласившему другу (friends.js)
        if (done) await rewardInviter(env, found.row);
        result = done
          ? deskResult("done", { ...found.row, redeemed_at: done.redeemed_at, redeemed_by: by }, names, "Код погашен — можно выдавать подарок")
          : deskState(await findCode(env, input, ids), names, base);
      } else {
        result = deskState(found, names, base, byReceipt);
      }
    }

    const issued = owner && url.searchParams.get("history") === "issued";
    const requestedPage = Number(url.searchParams.get("page"));
    const page = Number.isInteger(requestedPage) && requestedPage >= 1 && requestedPage <= 100000 ? requestedPage : 1;
    const pageSize = 30;
    const rows = await bonusHistory(env, ids, { issued, limit: pageSize + 1, offset: (page - 1) * pageSize });
    const journal = bonusJournal(rows, { issued, page, pageSize, names, base, owner });

    // Счётчики подарков видит только владелец
    let statsPanel = "";
    if (owner) {
      const counts = await bonusCounts(env, ids, 30);
      const prizeRows = Object.entries(counts.byPrize)
        .sort((a, b) => b[1].issued - a[1].issued)
        .map(([prize, c]) => `<tr><td>${esc(prize)}</td><td>${num(c.issued)}</td><td>${num(c.redeemed)}</td></tr>`)
        .join("");
      statsPanel = `
    <section class="panel">
      <h2>Подарки за 30 дней</h2>
      <div class="kpis desk-kpis">
        <div class="kpi"><div class="kpi-label">Выдано кодов</div><div class="kpi-value">${num(counts.issued)}</div></div>
        <div class="kpi"><div class="kpi-label">Погашено</div><div class="kpi-value">${num(counts.redeemed)}</div></div>
      </div>
      ${prizeRows ? `<table class="desk-table"><thead><tr><th>Подарок</th><th>Выдано</th><th>Погашено</th></tr></thead><tbody>${prizeRows}</tbody></table>` : ""}
    </section>`;
    }

    const venueName = businesses.length === 1 ? businesses[0].name : "";
    const body = `
  <header class="top">
    <div class="top-inner">
      <div class="brand">TapReview <span>· касса</span></div>
      ${owner ? `<a class="back" href="/s/${token}">← Статистика</a>` : ""}${callsLink}
      <h1 class="name">Проверка подарка</h1>
      ${venueName ? `<p class="sub">${esc(venueName)}</p>` : ""}
      <p class="range">${byReceipt ? "Введите номер подтверждения из 8 символов" : "Введите код подарка с экрана гостя, например 123-456"}</p>
    </div>
  </header>
  <main class="wrap">
    <section class="panel">
      <form class="desk-form" method="get" action="${base}">
        ${byReceipt ? '<input type="hidden" name="proof" value="1">' : letters ? '<input type="hidden" name="abc" value="1">' : ""}
        <input name="code" value="${esc(byReceipt ? input.slice(0, 12) : prettyInput(input))}" data-proof="${byReceipt ? "1" : "0"}" maxlength="12" autocomplete="off" autocapitalize="characters"
          ${letters || byReceipt ? "" : 'inputmode="numeric"'} spellcheck="false"
          placeholder="${byReceipt ? "ABCD2345" : letters ? "ABC-123" : "123-456"}" aria-label="${byReceipt ? "Номер подтверждения" : "Код подарка"}" required>
        <button type="submit">Проверить</button>
      </form>
      ${byReceipt ? `<a class="desk-abc" href="${base}">Проверить по коду подарка</a>` : `
        <a class="desk-abc" href="${base}${letters ? "" : "?abc=1"}">${letters ? "Обычный код из цифр" : "Старый код с буквами?"}</a>
        <a class="desk-abc" href="${base}?proof=1">По номеру подтверждения</a>`}
      ${result}
    </section>
    ${journal}
    ${statsPanel}
    <section class="note">
      <p>Код действует один раз. Гость получает его, только когда сканирует карту в заведении, и не чаще раза в несколько недель.
        Подарок не зависит от отзыва — так требуют правила Яндекс Карт и 2ГИС.</p>
      ${owner ? "" : "<p>Это рабочая ссылка кассы. Не передавайте её гостям.</p>"}
    </section>
  </main>`;
    return html(200, "Проверка подарка", body, DESK_SCRIPT);
}

// Касса: заглавные буквы, русские буквы-двойники → латиница, тире после 3-го символа,
// и проверка сама, как только набраны все 6 символов. Без скрипта всё тоже работает (сервер нормализует код).
const DESK_SCRIPT = `(function () {
  var input = document.querySelector(".desk-form input[name=code]");
  if (!input) return;
  var RU = { "А": "A", "В": "B", "Е": "E", "К": "K", "М": "M", "Н": "H", "О": "O", "Р": "P", "С": "C", "Т": "T", "Х": "X", "У": "Y" };
  var proof = input.dataset.proof === "1";
  var filled = proof ? 8 : 7;
  function format(value) {
    var raw = value.toUpperCase().replace(/[А-ЯЁ]/g, function (ch) { return RU[ch] || ""; }).replace(/[^A-Z0-9]/g, "").slice(0, proof ? 8 : 6);
    if (proof) return raw;
    return raw.length > 3 ? raw.slice(0, 3) + "-" + raw.slice(3) : raw;
  }
  var sent = false;
  input.addEventListener("input", function () {
    var formatted = format(input.value);
    if (formatted !== input.value) input.value = formatted;
    if (formatted.length === filled && !sent) { sent = true; input.form.submit(); }
    if (formatted.length < filled) sent = false;
  });
  // Сразу готово к вводу следующего кода: курсор в поле, старый код выделен
  if (!document.querySelector(".desk-redeem")) { input.focus(); input.select(); }
})();`;

// «78y-hgy» → «78Y-HGY» (для показа в поле и в сообщении)
function prettyInput(value) {
  const code = normalizeCode(value);
  return code ? `${code.slice(0, 3)}-${code.slice(3)}` : String(value || "").slice(0, 12);
}

function deskState(found, names, base, byReceipt = false) {
  if (!found) return `<div class="desk-res desk-bad"><p class="desk-title">${byReceipt ? "Запись не найдена" : "Такого кода нет"}</p><p>Проверьте номер или код для этого заведения.</p></div>`;
  const { row, state } = found;
  if (state === "ok") {
    return `${deskResult("ok", row, names, byReceipt ? "Код ещё не погашен" : "Код действует")}
      ${byReceipt ? "" : `<a class="desk-redeem" href="${base}?code=${esc(row.code)}&amp;redeem=1" rel="nofollow">Погасить код и выдать подарок</a>`}`;
  }
  if (state === "soon") {
    return deskResult("soon", row, names, `Код начнёт действовать ${formatDayTime(row.valid_from)}`);
  }
  if (state === "expired") return deskResult("bad", row, names, "Срок действия кода истёк");
  return deskResult("used", row, names, row.redeemed_by === GUEST_REDEEMED_BY ? "Код погашен гостем" : "Код уже погашен");
}

function bonusJournal(rows, { issued, page, pageSize, names, base, owner }) {
  const pageUrl = (number) => `${base}?history=${issued ? "issued" : "redeemed"}&amp;page=${number}#bonus-history`;
  const entries = rows.slice(0, pageSize).map((row) => `<li>
    <a href="${base}?code=${esc(row.code)}"><strong>${esc(row.prize)}</strong> · ${esc(prettyInput(row.code))}</a>
    ${names.size > 1 ? `<span>${esc(names.get(row.business_id) || "")}</span>` : ""}
    <span>Код выдан ${esc(bonusDateTime(row.created_at))}</span>
    ${row.redeemed_at ? `<span>Погашен ${esc(bonusDateTime(row.redeemed_at))}${row.redeemed_by ? ` · ${esc(row.redeemed_by)}` : ""}</span>` : "<span>Код не погашен</span>"}
    ${row.guest_receipt ? `<span>Подтверждение <strong>${esc(row.guest_receipt)}</strong></span>` : ""}
    ${bonusCardLocations(row).map((location) => `<span>${esc(location)}</span>`).join("")}
  </li>`).join("");
  return `<section class="panel" id="bonus-history">
    <h2>Журнал подарков</h2>
    <nav class="desk-history-nav" aria-label="Журнал подарков">
      <a href="${base}#bonus-history"${issued ? "" : ' aria-current="page"'}>Погашенные</a>
      ${owner ? `<a href="${base}?history=issued#bonus-history"${issued ? ' aria-current="page"' : ""}>Выданные коды</a>` : ""}
      <a href="${pageUrl(page)}">Обновить</a>
    </nav>
    ${entries ? `<ul class="desk-history">${entries}</ul>` : "<p>Записей пока нет.</p>"}
    ${page > 1 || rows.length > pageSize ? `<nav class="desk-history-nav" aria-label="Страницы журнала">
      ${page > 1 ? `<a href="${pageUrl(page - 1)}">← Новее</a>` : ""}
      ${rows.length > pageSize ? `<a href="${pageUrl(page + 1)}">Старее →</a>` : ""}
    </nav>` : ""}
  </section>`;
}

function deskResult(kind, row, names, title) {
  const tone = kind === "ok" || kind === "done" ? "desk-ok" : kind === "soon" ? "desk-warn" : "desk-bad";
  return `<div class="desk-res ${tone}">
      <p class="desk-title">${kind === "done" ? "✅ " : ""}${esc(title)}</p>
      ${row.vip ? `<p class="desk-vip">⭐ VIP-гость</p>` : ""}
      <p class="desk-prize">${esc(row.prize)}</p>
      <p>${esc(validityText(row))}${names.size > 1 ? ` · ${esc(names.get(row.business_id) || "")}` : ""}</p>
      ${row.conditions ? `<p>Условия: ${esc(row.conditions)}</p>` : ""}
      ${row.redeemed_at ? `<p>Погашен ${esc(bonusDateTime(row.redeemed_at))}${row.redeemed_by ? ` · ${esc(row.redeemed_by)}` : ""}</p>` : ""}
      ${row.guest_receipt ? `<p>Номер подтверждения <strong>${esc(row.guest_receipt)}</strong> · Код подарка ${esc(prettyInput(row.code))}</p>` : ""}
      ${bonusCardLocations(row).map((location) => `<p>${esc(location)}</p>`).join("")}
    </div>`;
}

// «3 ноября в 00:00 по московскому времени» — кассир и гость могут быть в другом часовом поясе
function formatDayTime(iso) {
  return new Date(iso).toLocaleString("ru-RU", {
    day: "numeric",
    month: "long",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Moscow"
  }) + " по московскому времени";
}

// ---------- Подписка ----------

// Напоминания владельцу: скоро закончится / закончилась, идёт отсрочка / на паузе
function billingNotices(venues) {
  const renew = `<a href="${esc(SUPPORT_URL)}" target="_blank" rel="noopener noreferrer">Продлить — написать в Telegram ${esc(SUPPORT_HANDLE)}</a>`;
  return venues
    .map(({ name, billing: b }) => {
      const who = `«${esc(name)}»`;
      if (b.state === "ending") {
        return notice(
          "warn",
          b.daysLeft === 0
            ? `Подписка на ${who} заканчивается сегодня.`
            : `Подписка на ${who} оплачена до ${formatDay(b.paidUntil)} включительно.`,
          "Продлите заранее, чтобы карта и статистика работали без перерыва.",
          renew
        );
      }
      if (b.state === "grace") {
        return notice(
          "bad",
          `Подписка на ${who} закончилась ${formatDay(b.paidUntil)}.`,
          `Карта работает до ${formatDay(b.lastDay)} включительно. После этого гости будут попадать сразу на страницу ` +
            "площадки без вашей страницы отзывов, а статистика встанет на паузу.",
          renew
        );
      }
      if (b.state === "expired") {
        return notice(
          "bad",
          `${who}: подписка закончилась ${formatDay(b.paidUntil)}, статистика на паузе.`,
          "Карта по-прежнему работает: гости попадают сразу на страницу площадки. Открытия мы продолжаем считать — " +
            "после продления они появятся здесь.",
          renew
        );
      }
      return "";
    })
    .join("");
}

function notice(tone, title, text, action) {
  return `<section class="notice notice-${tone}" role="status">
      <p class="notice-title">${title}</p>
      <p>${esc(text)}</p>
      <p class="notice-action">${action}</p>
    </section>`;
}

// Ссылка ведёт на заведение или карту, у которых подписка на паузе
function refersTo(url, paused) {
  const id = Number(url.searchParams.get("b"));
  const code = String(url.searchParams.get("c") || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  return paused.some((v) => v.id === id || (code && v.allCards.some((c) => c.code === code)));
}

function pausedBody(token, allPaused, notices) {
  const title = allPaused
    ? allPaused.length > 1
      ? "Все заведения"
      : allPaused[0].name
    : "Статистика на паузе";
  return `
  <header class="top">
    <div class="top-inner">
      <div class="brand">TapReview <span>· статистика</span></div>
      ${allPaused ? "" : `<a class="back" href="/s/${token}">← Вернуться к статистике</a>`}
      <h1 class="name">${esc(title)}</h1>
      <p class="range">Статистика на паузе</p>
    </div>
  </header>
  <main class="wrap">${notices}</main>
  <footer class="foot">
    <p>Сохраните ссылку — после продления статистика появится здесь же.</p>
  </footer>`;
}

function pickView(url, venues, multi) {
  const params = url.searchParams;

  if (params.has("c")) {
    const code = String(params.get("c")).toUpperCase().replace(/[^A-Z0-9]/g, "");
    for (const venue of venues) {
      const card = venue.allCards.find((c) => c.code === code);
      if (!card) continue;
      const pretty = formatCardCode(card.code);
      const labeled = card.name !== pretty;
      return {
        kind: "card",
        title: labeled ? card.name : `Карта ${pretty}`,
        sub: labeled ? `Карта ${pretty} · ${venue.name}` : venue.name,
        back: { query: multi ? `&b=${venue.id}` : "", label: venue.name },
        query: `&c=${card.code}`,
        cur: card.cur,
        prev: card.prev,
        dailyIds: [venue.id],
        card
      };
    }
    return null;
  }

  if (params.has("b") || !multi) {
    const id = multi ? Number(params.get("b")) : venues[0].id;
    const venue = venues.find((v) => v.id === id);
    if (!venue) return null;
    return {
      kind: "venue",
      title: venue.name,
      back: multi ? { query: "", label: "Все заведения" } : null,
      query: multi ? `&b=${venue.id}` : "",
      cur: venue.cur,
      prev: venue.prev,
      cards: venue.allCards.map((c) => ({ ...c, sub: c.name !== formatCardCode(c.code) ? formatCardCode(c.code) : "" })),
      dailyIds: [venue.id]
    };
  }

  const { cur, prev } = sumTotals(venues);
  return {
    kind: "all",
    title: "Все заведения",
    sub: `${venues.length} ${plural(venues.length, "заведение", "заведения", "заведений")}`,
    query: "",
    cur,
    prev,
    venues,
    cards: venues.flatMap((v) => v.allCards.map((c) => ({ ...c, sub: v.name }))).sort(
      (x, y) => y.cur.views - x.cur.views || y.cur.clicks - x.cur.clicks
    ),
    dailyIds: venues.map((v) => v.id)
  };
}

// ---------- Разметка ----------

function renderBody(view, daily, page) {
  const { token, period, range, now, multi } = page;
  const { cur, prev } = view;
  const p = PERIODS[period];
  const empty = !cur.views && !cur.clicks;
  const href = (query) => `/s/${token}?p=${period}${query}`;

  const tabs = TABS.map(
    (t) =>
      `<a class="tab" href="/s/${token}?p=${t.key}${view.query}"${t.key === period ? ' aria-current="page"' : ""}>${t.label}</a>`
  ).join("");

  const conversion =
    cur.views && cur.clicks ? `<div class="kpi-sub">Это ${Math.round((cur.clicks / cur.views) * 100)}% от открытий</div>` : "";

  let sections = "";
  if (daily) sections += chartSection(daily, period);
  if (view.venues) {
    sections += listSection(
      "Заведения",
      "Заведение",
      view.venues.map((v) => ({ href: href(`&b=${v.id}`), name: v.name, cur: v.cur }))
    );
  }
  if (view.cards && view.cards.length) {
    sections += listSection(
      "Карты",
      "Карта",
      view.cards.slice(0, 100).map((c) => ({
        href: href(`&c=${c.code}`),
        name: c.name,
        sub: c.isActive ? c.sub : [c.sub, "отключена"].filter(Boolean).join(" · "),
        cur: c.cur
      })),
      "Нажмите на карту, чтобы увидеть её статистику отдельно."
    );
  }
  if (!empty) {
    // Почти всё «по ссылке» — обычно это владелец или персонал проверяли страницу, а не гости с карты
    const fromCard = (cur.nfc || 0) + (cur.qr || 0);
    const sourceNote = cur.views && (cur.direct || 0) / cur.views > 0.5
      ? "Больше половины открытий — по ссылке, а не с карты. Обычно это вы или персонал проверяли страницу. Гости с карты попадают в первые две строки."
      : `С карты открыли ${num(fromCard)} ${plural(fromCard, "раз", "раза", "раз")} из ${num(cur.views)}. Числа — сколько раз открыли, а не сколько было людей.`;
    sections += barsSection(
      "Как открыли страницу",
      SOURCES.map((s) => ({ label: s.label, value: cur[s.key] })),
      cur.views,
      "bar-navy",
      sourceNote
    );
    sections += barsSection(
      "Куда перешли оставить отзыв",
      PLATFORMS.map((pl) => ({ label: pl.label, value: cur[pl.key], icon: ICONS[pl.key] })),
      cur.clicks,
      "bar-gold",
      "Сколько раз нажали кнопку площадки. Сам отзыв гость пишет уже там — опубликован ли он, видно на Яндекс Картах, в 2ГИС и Google."
    );
  } else {
    sections += `<section class="panel"><p class="empty">За этот период открытий страницы и переходов к отзыву не было.</p></section>`;
  }
  if (page.buttonClicks?.length) {
    const rows = page.buttonClicks.map(({ businessId, label, value }) => ({
      label: view.kind === "all" ? `${label} · ${page.names.get(businessId)}` : label,
      value
    }));
    sections += barsSection(
      "Клики по кнопкам",
      rows,
      rows.reduce((total, row) => total + row.value, 0),
      "bar-gold",
      "Повторные нажатия одного посетителя на ту же кнопку с той же карты или страницы учитываются один раз за 30-минутный интервал."
    );
  }

  const updated = new Date(now).toLocaleString("ru-RU", {
    day: "numeric",
    month: "long",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Moscow"
  });

  return `
  <header class="top">
    <div class="top-inner">
      <div class="brand">TapReview <span>· статистика</span></div>
      ${view.back ? `<a class="back" href="${href(view.back.query)}">← ${esc(view.back.label)}</a>` : ""}
      <h1 class="name">${esc(view.title)}</h1>
      ${view.sub ? `<p class="sub">${esc(view.sub)}</p>` : ""}
      <p class="range">${p.title} · ${formatDateRange(period, range)}</p>
      <nav class="tabs" aria-label="Период">${tabs}</nav>
      ${page.bonusOn ? `<a class="desk-link" href="/s/${token}/bonus">🎁 Проверить код подарка</a>` : ""}
      ${page.pointsDesk ? `<a class="desk-link" href="/s/${token}/points">💰 Баллы гостя</a>` : ""}
      ${page.askOn ? `<a class="desk-link" href="/s/${token}/ask?p=${period}${view.kind === "all" ? "" : `&amp;b=${view.dailyIds[0]}`}">🤖 Спросить AI</a>` : ""}
      ${page.wrappedOn ? `<a class="desk-link" href="/s/${token}/wrapped${view.kind === "all" ? "" : `?b=${view.dailyIds[0]}`}">✨ Итоги месяца</a>` : ""}
      ${page.canEdit ? `<a class="desk-link" href="/s/${token}/settings${view.kind === "all" ? "" : `?b=${view.dailyIds[0]}`}">⚙ Настройки</a>` : ""}
    </div>
  </header>
  <main class="wrap">
    ${page.notices}
    <section class="kpis">
      <div class="kpi">
        <div class="kpi-label">Открыли страницу</div>
        <div class="kpi-value">${num(cur.views)}</div>
        ${delta(cur.views, prev.views, p.vs)}
      </div>
      <div class="kpi">
        <div class="kpi-label">Перешли к отзыву</div>
        <div class="kpi-value">${num(cur.clicks)}</div>
        ${delta(cur.clicks, prev.clicks, p.vs)}
        ${conversion}
      </div>
    </section>
    ${page.score ? scoreHtml(page.score, { note: "За последние 30 дней. Как заведение работает с гостями: отзывы, оценки, жалобы, возвраты." }) : ""}
    ${empty ? "" : funnelSection(cur, page.ratings, page.bonus)}
    ${aiSection(page.ai, page.reasonNames)}
    ${ratingsSection(page.ratings, page.names, view.kind === "all", token, `p=${period}${view.query}`, page.reasonNames)}
    ${levelsSection(page.levels)}
    ${pointsSection(page.points, token)}
    ${staffSection(page.staff, page.reasonNames)}
    ${serviceSection(page.service)}
    ${orderSection(page.orders, esc)}
    ${paySection(page.pay, page.payFee, esc)}
    ${sections}
    ${page.invite || ""}
    <section class="note">
      <h2>Как считаем</h2>
      <p><b>Открыли страницу</b> — сколько раз страницу отзывов открыли с карты (приложили телефон или отсканировали QR) или по ссылке.
        Один и тот же человек считается не чаще раза в 30 минут, роботы не считаются.</p>
      <p><b>Перешли к отзыву</b> — сколько раз нажали кнопку Яндекс Карт, Google или 2ГИС.
        Сам отзыв человек пишет уже на площадке, поэтому опубликованные отзывы здесь не считаются.</p>
      ${page.score ? `<p><b>TapReview Score</b> — оценка от 0 до 100 за последние 30 дней. Больше всего весят переходы к отзыву (цель — 30% открытий)
        и средняя оценка гостей, дальше — ответ недовольным, возвраты гостей, карты на виду каждый день и Telegram-бот.
        Пункты, по которым пока мало данных, не считаются. Общая оценка появляется после 20 открытий карты. 90+ — высший класс, 70+ — отлично, 40+ — хорошо.</p>` : ""}
      ${view.kind === "card" ? "<p>На этой странице — только переходы с этой карты.</p>" : ""}
      <p>Сравнение — ${p.compare}.</p>
    </section>
  </main>
  <footer class="foot">
    <p>Обновлено ${esc(updated)} по московскому времени. Чтобы увидеть свежие цифры, обновите страницу.</p>
    <p>Сохраните ссылку в закладки или на главный экран телефона. Не пересылайте её посторонним — по ней видна статистика ${multi ? "ваших заведений" : "вашего заведения"}.</p>
  </footer>`;
}

// AI-разбор (ai.js): сводка недели, срочное, темы и тон по размеченным текстам за период
function aiSection(a, reasonNames) {
  if (!a || (!a.total && !a.digest)) return "";
  const when = (iso) => new Date(iso).toLocaleString("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Moscow" });
  const topics = [...a.topics.entries()].sort((x, y) => y[1] - x[1])
    .map(([k, v]) => `<li class="rate-row like-row"><span class="rate-n">${esc(reasonNames[k] || k)}</span><span class="track"><span class="fill bar-low" style="width:${Math.round((v / a.total) * 100)}%"></span></span><span class="rate-v">${num(v)}</span></li>`)
    .join("");
  const urgent = a.urgent.map((u) => `<li class="fb-item"><div class="fb-meta">🔥 ${esc(when(u.created_at))}</div>${u.ai_note ? `<p>${esc(u.ai_note)}</p>` : ""}</li>`).join("");
  const digest = a.digest
    ? `<h3 class="fb-title">Разбор недели</h3><p class="ai-digest">${esc(a.digest.text).replace(/\n/g, "<br>")}</p>
       <p class="hint">Неделя с ${esc(new Date(`${a.digest.week_start}T12:00:00Z`).toLocaleDateString("ru-RU", { day: "numeric", month: "long" }))}. Цифры посчитаны по вашим данным, текст написал AI.</p>`
    : "";
  return `<section class="panel">
    <h2>AI-разбор отзывов</h2>
    <style>.ai-digest{margin:0;line-height:1.5;white-space:normal}</style>
    ${digest}
    ${urgent ? `<h3 class="fb-title">Срочное</h3><ul class="fb-list">${urgent}</ul>` : ""}
    ${a.total ? `<h3 class="fb-title">О чём пишут гости</h3>${topics ? `<ul class="rows rate-rows">${topics}</ul>` : ""}
      <p class="hint">Размечено текстов: ${num(a.total)} — недовольных ${num(a.tones.negative)}, нейтральных ${num(a.tones.neutral)}, довольных ${num(a.tones.positive)}.
        Это сообщения вам и отзывы в каталоге TapReview; телефоны и почту из них AI не получает.</p>` : ""}
  </section>`;
}

// Оценки 1–5, «что понравилось» (4–5) и сообщения гостей с оценкой 1–3 с отметкой «Разобрано»
function ratingsSection(r, names, showVenue, token, back, reasonNames = reasonLabels(null)) {
  if (!r || (!r.count && !r.feedback.length)) return "";
  const avg = r.avg != null ? r.avg.toLocaleString("ru-RU", { minimumFractionDigits: 1, maximumFractionDigits: 1 }) : "—";
  const bars = [5, 4, 3, 2, 1]
    .map((n) => {
      const v = r.dist[n - 1];
      const pct = r.count ? Math.round((v / r.count) * 100) : 0;
      return `<li class="rate-row"><span class="rate-n">${n} ★</span><span class="track"><span class="fill ${n >= 4 ? "bar-gold" : "bar-low"}" style="width:${pct}%"></span></span><span class="rate-v">${num(v)}</span></li>`;
    })
    .join("");
  // «Что понравилось» — доля от довольных гостей, которые что-то отметили; самое частое сверху
  const likeRows = r.liked
    ? LIKES.map((l) => ({ ...l, v: r.likes.get(l.key) || 0 }))
        .filter((l) => l.v)
        .sort((a, b) => b.v - a.v)
        .map((l) => {
          const pct = Math.round((l.v / r.liked) * 100);
          return `<li class="rate-row like-row"><span class="rate-n">${l.label}</span><span class="track"><span class="fill bar-gold" style="width:${pct}%"></span></span><span class="rate-v">${pct}%</span></li>`;
        })
        .join("")
    : "";
  const fbItem = (f) => {
    const when = new Date(f.created_at).toLocaleString("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Moscow" }) + " МСК";
    const venue = showVenue && names.get(f.business_id) ? ` · ${esc(names.get(f.business_id))}` : "";
    const done = Boolean(f.resolved_at);
    const phone = f.phone && !done
      ? `<a class="fb-phone" href="tel:${esc(f.phone)}">📞 ${esc(formatPhone(f.phone))}</a><span class="fb-phone-note">просит перезвонить · номер не проверен</span>`
      : f.phone ? `<span class="fb-phone-note">📞 ${esc(formatPhone(f.phone))}</span>` : "";
    const button = `<form class="fb-act" method="post" action="/s/${token}/fb">
        <input type="hidden" name="id" value="${f.id}"><input type="hidden" name="done" value="${done ? 0 : 1}"><input type="hidden" name="back" value="${esc(back)}">
        <button type="submit" class="${done ? "fb-undo" : "fb-done"}">${done ? "Вернуть" : "✓ Разобрано"}</button>
      </form>`;
    const why = (f.reasons || []).map((k) => reasonNames[k]).filter(Boolean);
    const whyHtml = why.length ? `<p class="fb-why">${why.map((w) => `<span>${esc(w)}</span>`).join("")}</p>` : "";
    return `<li class="fb-item${done ? " fb-closed" : ""}"><div class="fb-meta"><span class="fb-stars">${"★".repeat(f.score)}<span>${"★".repeat(5 - f.score)}</span></span> ${when}${venue}</div>${whyHtml}${f.text ? `<p>${esc(f.text)}</p>` : ""}${phone ? `<div class="fb-contact">${phone}</div>` : ""}${button}</li>`;
  };
  // Причины недовольства и скорость разбора (миграция 044)
  const rec = r.recovery;
  const reasonRows = rec && rec.total
    ? [...rec.reasons.entries()]
        .filter(([, v]) => v)
        .sort((a, b) => b[1] - a[1])
        .map(([k, v]) => {
          const pct = Math.round((v / rec.total) * 100);
          return `<li class="rate-row like-row"><span class="rate-n">${esc(reasonNames[k])}</span><span class="track"><span class="fill bar-low" style="width:${pct}%"></span></span><span class="rate-v">${num(v)}</span></li>`;
        })
        .join("")
    : "";
  const hours = (h) => (h < 1 ? `${Math.max(1, Math.round(h * 60))} мин` : h < 48 ? `${Math.round(h)} ч` : `${Math.round(h / 24)} дн`);
  const recovery = rec && rec.total
    ? `<h3 class="fb-title">На что жалуются</h3>
      ${reasonRows ? `<ul class="rows rate-rows">${reasonRows}</ul>` : `<p class="hint">Гости пока не отмечали причины — только писали текст.</p>`}
      <p class="hint">Разобрано ${num(rec.resolved)} из ${num(rec.total)}${rec.medianHours !== null ? ` · обычно за ${hours(rec.medianHours)}` : ""}.
        Не разобранное за 2 часа бот напомнит вам один раз (ночью не пишет — утром в 9:00).</p>`
    : "";
  const open = r.feedback.filter((f) => !f.resolved_at);
  const closed = r.feedback.filter((f) => f.resolved_at);
  const messages = r.feedback.length
    ? `<h3 class="fb-title" id="fb">Сообщения владельцу ${open.length ? `<span class="fb-count">Не разобрано: ${num(open.length)}</span>` : `<span class="fb-count fb-count-ok">Всё разобрано</span>`}</h3>
      ${open.length ? `<ul class="fb-list">${open.map(fbItem).join("")}</ul>` : ""}
      ${closed.length ? `<details class="fb-closed-list"><summary>Разобранные (${num(closed.length)})</summary><ul class="fb-list">${closed.map(fbItem).join("")}</ul></details>` : ""}`
    : "";
  return `<section class="panel">
    <h2>Оценки гостей</h2>
    <div class="rate-head">
      <div><div class="rate-avg">${avg}</div><div class="kpi-sub">средняя из ${num(r.count)} ${plural(r.count, "оценки", "оценок", "оценок")}</div></div>
      <div><div class="rate-avg rate-low">${num(r.low)}</div><div class="kpi-sub">${plural(r.low, "недовольный гость", "недовольных гостя", "недовольных гостей")} (1–3 ★)</div></div>
    </div>
    <ul class="rows rate-rows">${bars}</ul>
    ${likeRows ? `<h3 class="fb-title">Что нравится гостям</h3><ul class="rows rate-rows">${likeRows}</ul>
      <p class="hint">Из ${num(r.liked)} ${plural(r.liked, "довольного гостя", "довольных гостей", "довольных гостей")} (4–5 ★), которые отметили, что понравилось. Можно выбрать несколько пунктов.</p>` : ""}
    ${recovery}
    ${messages}
    <p class="hint">Гости с оценкой 1–3 пишут вам напрямую — сообщение сразу приходит в Telegram-бот. Если гость просит перезвонить, его номер виден только здесь и удаляется через ${PHONE_KEEP_DAYS} дней. Кнопки Яндекса и 2ГИС доступны всем гостям.</p>
  </section>`;
}

// Гости по уровням: Новые (1–2 визита) / Постоянные (3+) / VIP (с vipFrom визитов, если включено)
function levelsSection(l) {
  if (!l) return "";
  const total = Number(l.new) + Number(l.regular) + Number(l.vip);
  if (!total) return "";
  return `<section class="panel">
    <h2>Гости по уровням</h2>
    <div class="levels" style="grid-template-columns: repeat(${l.vipFrom ? 3 : 2}, 1fr)">
      <div class="level"><b>${num(l.new)}</b><span>новые<br>1–2 визита</span></div>
      <div class="level"><b>${num(l.regular)}</b><span>постоянные<br>${!l.vipFrom ? "3 визита и больше" : l.vipFrom === 4 ? "3 визита" : `3–${l.vipFrom - 1} ${plural(l.vipFrom - 1, "визит", "визита", "визитов")}`}</span></div>
      ${l.vipFrom ? `<div class="level level-vip"><b>${num(l.vip)}</b><span>⭐ VIP<br>${l.vipFrom}+ визитов</span></div>` : ""}
    </div>
    <p class="hint">Гости, которые прикладывали телефон к карте за последние 90 дней. Визит — не чаще раза в день; узнаём по обезличенной метке телефона, без имён и номеров.${l.vipFrom ? "" : " VIP-уровень можно включить во вкладке «Настройки»."}</p>
  </section>`;
}

function formatPhone(p) {
  const d = p.slice(2);
  return `+7 ${d.slice(0, 3)} ${d.slice(3, 6)}-${d.slice(6, 8)}-${d.slice(8)}`;
}

// POST /s/:token/fb — «Разобрано» / «Вернуть». Без скриптов: обычная форма, потом обратно к сообщениям
export async function handleFeedbackResolve(request, env, token) {
  try {
    if (!TOKEN_RE.test(token)) return notFound();
    const text = await request.text();
    if (text.length > 2000) return new Response("Слишком большой запрос", { status: 413 });
    const form = new URLSearchParams(text);
    const links = await db(env, `stats_links?token=eq.${token}&select=business_id,business_ids`);
    if (!links.length) return notFound();
    const ids = [...new Set(links[0].business_ids && links[0].business_ids.length ? links[0].business_ids : [links[0].business_id])];
    await setFeedbackResolved(env, ids, Number(form.get("id")), form.get("done") === "1");
    // Возвращаем на тот же вид статистики: только p, b, c из исходного адреса
    const from = new URLSearchParams(String(form.get("back") || ""));
    const back = new URLSearchParams();
    for (const key of ["p", "b", "c"]) {
      const v = from.get(key);
      if (v && /^[A-Za-z0-9_-]{1,32}$/.test(v)) back.set(key, v);
    }
    const query = back.toString();
    return new Response(null, {
      status: 303,
      headers: { Location: `/s/${token}${query ? `?${query}` : ""}#fb`, "Cache-Control": "no-store" }
    });
  } catch (error) {
    console.error(`Feedback resolve error: ${error.message}`);
    return new Response("Не получилось сохранить, обновите страницу и попробуйте ещё раз", { status: 500 });
  }
}

// Итог графика словами: владельцу проще прочитать фразу, чем сравнивать столбики
function chartSummary(daily) {
  const views = daily.reduce((s, d) => s + d.views, 0);
  const clicks = daily.reduce((s, d) => s + d.clicks, 0);
  if (!views) return `<p class="explain">Карту за этот период не открывали.</p>`;
  const best = daily.reduce((a, d) => (d.views > a.views ? d : a), daily[0]);
  const bestDay = new Date(`${best.day}T12:00:00Z`).toLocaleDateString("ru-RU", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
  const times = (n) => plural(n, "раз", "раза", "раз");
  return `<p class="explain">Карту открыли <b>${num(views)} ${times(views)}</b>, к форме отзыва перешли <b>${num(clicks)} ${times(clicks)}</b>. ` +
    `Больше всего открытий — ${esc(bestDay)} (${num(best.views)}).</p>`;
}

function chartSection(daily, period) {
  const max = Math.max(1, ...daily.map((d) => d.views), ...daily.map((d) => d.clicks));
  const month = period === "month";
  const cols = daily
    .map((d, i) => {
      const date = new Date(`${d.day}T12:00:00Z`);
      const dayNum = date.getUTCDate();
      const label = month
        ? i % 5 === 4 || i === daily.length - 1
          ? String(dayNum)
          : ""
        : `${date.toLocaleDateString("ru-RU", { weekday: "short", timeZone: "UTC" })}<br>${dayNum}`;
      const title = `${date.toLocaleDateString("ru-RU", { day: "numeric", month: "long", timeZone: "UTC" })}: ` +
        `${d.views} ${plural(d.views, "открытие", "открытия", "открытий")}, ` +
        `${d.clicks} ${plural(d.clicks, "переход", "перехода", "переходов")} к отзыву`;
      const hv = Math.round((d.views / max) * 100);
      const hc = Math.round((d.clicks / max) * 100);
      // Числа в кружках над столбиками (только «за неделю»). Высота поля 130px, кружок ~17px:
      // синий сразу над синим столбиком (над полем есть запас 20px), жёлтый всегда под синим, чтобы не наезжали
      const navyAt = Math.round(hv * 1.3) + 3;
      const goldAt = Math.max(2, Math.min(Math.round(hc * 1.3) + 3, navyAt - 19));
      const pins = month
        ? ""
        : (d.views ? `<span class="col-pin col-pin-navy" style="bottom:${navyAt}px">${d.views}</span>` : "") +
          (d.clicks ? `<span class="col-pin col-pin-gold" style="bottom:${goldAt}px">${d.clicks}</span>` : "");
      return `<div class="col" title="${esc(title)}">
          <div class="col-area"><div class="col-views" style="height:${hv}%"></div><div class="col-clicks" style="height:${hc}%"></div>${pins}</div>
          <div class="col-label">${label}</div>
        </div>`;
    })
    .join("");

  return `<section class="panel">
      <h2>По дням</h2>
      ${chartSummary(daily)}
      <div class="legend"><span><i class="dot dot-navy"></i>сколько раз открыли карту</span><span><i class="dot dot-gold"></i>сколько раз перешли к отзыву</span></div>
      <div class="chart${month ? " chart-month" : ""}" role="img" aria-label="График по дням">${cols}</div>
    </section>`;
}

// «Путь гостя»: сколько гостей дошло до каждого шага, доля — от открывших страницу.
// Шаги «Оценили» и подарки показываем, только если они есть у заведения (оценка включена / подарки включены).
function funnelSection(cur, ratings, bonus) {
  const steps = [{ label: "Открыли страницу", value: cur.views, cls: "bar-navy" }];
  if (ratings && ratings.count) steps.push({ label: "Оценили визит", value: ratings.count, cls: "bar-navy" });
  steps.push({ label: "Перешли к отзыву", value: cur.clicks, cls: "bar-gold" });
  if (bonus) {
    steps.push({ label: "Получили подарок", value: bonus.issued, cls: "bar-gold" });
    steps.push({ label: "Пришли за подарком", value: bonus.redeemed, cls: "bar-gold" });
  }
  if (steps.length < 3) return ""; // только «открыли → перешли» — это уже есть в цифрах сверху
  const base = cur.views || 1;
  const items = steps
    .map((s, i) => {
      const share = Math.min(100, Math.round((s.value / base) * 100));
      return `<li class="row funnel-row">
          <span class="row-label"><span class="funnel-n">${i + 1}</span>${esc(s.label)}</span>
          <span class="row-value">${num(s.value)}${i ? `<small>${share}%</small>` : ""}</span>
          <span class="row-bar"><span class="${s.cls}" style="width:${i ? share : 100}%"></span></span>
        </li>`;
    })
    .join("");
  const redeemNote = bonus && bonus.issued
    ? ` «Пришли за подарком» — коды этого периода, погашенные на кассе (часть гостей ещё придёт).`
    : "";
  return `<section class="panel"><h2>Путь гостя</h2><ul class="rows">${items}</ul>
    <p class="hint funnel-hint">Проценты — от тех, кто открыл страницу.${redeemNote}</p></section>`;
}

function barsSection(title, rows, total, barClass, explain = "") {
  const items = rows
    .map((r) => {
      const share = total ? Math.round((r.value / total) * 100) : 0;
      return `<li class="row">
          ${r.icon ? `<span class="row-icon">${r.icon}</span>` : ""}
          <span class="row-label">${esc(r.label)}</span>
          <span class="row-value">${num(r.value)}<small>${share}%</small></span>
          <span class="row-bar"><span class="${barClass}" style="width:${share}%"></span></span>
        </li>`;
    })
    .join("");
  return `<section class="panel"><h2>${esc(title)}</h2>${explain ? `<p class="explain">${explain}</p>` : ""}<ul class="rows">${items}</ul></section>`;
}

// «Пригласите знакомых»: личная ссылка заведения + кнопки «Отправить» в Telegram и WhatsApp
function inviteSection(url, stats) {
  const text = "Мы собираем отзывы с картой TapReview — гость прикладывает телефон и сразу попадает в форму отзыва. " +
    "По моей ссылке первый месяц подписки — в подарок:";
  const tg = `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`;
  const wa = `https://wa.me/?text=${encodeURIComponent(`${text} ${url}`)}`;
  const visits = stats ? stats.visits.card + stats.visits.link : 0;
  const joined = stats ? stats.invited.length : 0;
  const line = stats
    ? `<p class="inv-stats">За 30 дней по вашим ссылкам перешли: <b>${num(visits)}</b>` +
      (stats.visits.card ? ` (со страницы отзывов — ${num(stats.visits.card)})` : "") +
      `. Подключились по вашей рекомендации: <b>${num(joined)}</b>.</p>`
    : "";
  return `<section class="panel invite">
      <h2>Пригласите знакомых владельцев</h2>
      <p class="inv-lead">Порекомендуйте TapReview другому заведению — когда оно подключится и оплатит подписку,
        <b>вы оба получите месяц бесплатно</b>.</p>
      <p class="inv-link">${esc(url)}</p>
      <div class="inv-actions">
        <a class="inv-btn inv-tg" href="${esc(tg)}" target="_blank" rel="noopener">Отправить в Telegram</a>
        <a class="inv-btn inv-wa" href="${esc(wa)}" target="_blank" rel="noopener">Отправить в WhatsApp</a>
      </div>
      ${line}
    </section>`;
}

// Список заведений или карт — каждая строка ведёт на свою страницу
function listSection(title, column, items, hint) {
  const rows = items
    .map(
      (it) => `<li><a class="item" href="${it.href}">
          <span class="item-main"><span class="item-name">${esc(it.name)}</span>${it.sub ? `<span class="item-sub">${esc(it.sub)}</span>` : ""}</span>
          <span class="item-num${it.cur.views ? "" : " zero"}">${num(it.cur.views)}</span>
          <span class="item-num${it.cur.clicks ? "" : " zero"}">${num(it.cur.clicks)}</span>
          <span class="item-go" aria-hidden="true">›</span>
        </a></li>`
    )
    .join("");
  return `<section class="panel">
      <h2>${esc(title)}</h2>
      ${hint ? `<p class="hint">${esc(hint)}</p>` : ""}
      <div class="item item-head" aria-hidden="true"><span>${esc(column)}</span><span>Открыли</span><span>К отзыву</span><span></span></div>
      <ul class="items">${rows}</ul>
    </section>`;
}

function delta(cur, prev, vs) {
  if (!cur && !prev) return "";
  const diff = cur - prev;
  if (diff > 0) return `<div class="delta delta-up">▲ +${num(diff)}<span>${vs}</span></div>`;
  if (diff < 0) return `<div class="delta delta-down">▼ −${num(-diff)}<span>${vs}</span></div>`;
  return `<div class="delta">без изменений<span>${vs}</span></div>`;
}

// ---------- Ответы ----------

function notFound() {
  return html(
    404,
    "Ссылка недействительна",
    `<main class="wrap wrap-center">
      <section class="panel">
        <h1 class="lost">Ссылка недействительна</h1>
        <p>Возможно, её отключили или в ней ошибка. Попросите новую ссылку у TapReview.</p>
      </section>
    </main>`
  );
}

// script — необязательный маленький встроенный скрипт (только для кассы); разрешается разовым nonce
function html(status, title, body, script = "") {
  const nonce = script ? btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16)))) : "";
  // connect-src — страница вызовов персонала обновляет список сама (service.js)
  const scriptCsp = script ? `script-src 'nonce-${nonce}'; connect-src 'self'; ` : "";
  const page = `<!DOCTYPE html>
<html lang="ru">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex, nofollow">
  <meta name="referrer" content="no-referrer">
  <meta name="theme-color" content="#0a2a5c">
  <meta name="apple-mobile-web-app-title" content="Статистика">
  <link rel="apple-touch-icon" href="/assets/apple-touch-icon.png">
  <link rel="icon" href="/assets/favicon.png">
  <title>${esc(title)}</title>
  <style>${CSS}</style>
</head>
<body>${body}
${script ? `<script nonce="${nonce}">${script}</script>` : ""}
</body>
</html>`;
  return new Response(page, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex, nofollow",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy":
        `default-src 'none'; ${scriptCsp}img-src 'self'; font-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`
    }
  });
}

// Для вкладки «Настройки» (owner-settings.js) — та же оболочка страницы
export { html, esc, notFound, TOKEN_RE };

// ---------- Мелочи ----------

function num(n) {
  return Number(n).toLocaleString("ru-RU");
}

function plural(n, one, few, many) {
  const n10 = n % 10;
  const n100 = n % 100;
  if (n10 === 1 && n100 !== 11) return one;
  if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return few;
  return many;
}

function esc(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const CSS = `
  @font-face { font-family: "Montserrat"; font-weight: 100 900; font-display: swap;
    src: url(/fonts/montserrat-var-cyrillic.woff2) format("woff2");
    unicode-range: U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116; }
  @font-face { font-family: "Montserrat"; font-weight: 100 900; font-display: swap;
    src: url(/fonts/montserrat-var-latin.woff2) format("woff2");
    unicode-range: U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+25B2, U+25BC, U+FEFF, U+FFFD; }
  :root {
    --navy: #0a2a5c; --navy-2: #123a78; --gold: #e5aa0c; --gold-soft: #f6d77a;
    --text: #141a2b; --muted: #6b7280; --bg: #f4f6fa; --line: #e4e8f0;
    --up: #15803d; --down: #b91c1c;
  }
  * { box-sizing: border-box; }
  html { -webkit-text-size-adjust: 100%; }
  body { margin: 0; background: var(--bg); color: var(--text);
    font-family: "Montserrat", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif; }
  .top { background: linear-gradient(160deg, var(--navy) 0%, #071d42 100%); color: #fff; padding: 22px 16px 26px;
    border-bottom: 3px solid var(--gold); }
  .top-inner, .wrap, .foot { max-width: 560px; margin: 0 auto; }
  .brand { font-size: 13px; font-weight: 700; letter-spacing: 0.02em; color: var(--gold); }
  .brand span { color: rgba(255,255,255,0.7); font-weight: 500; }
  .name { margin: 10px 0 4px; font-size: 26px; font-weight: 800; line-height: 1.2; overflow-wrap: anywhere; }
  .range { margin: 0 0 18px; font-size: 14px; color: rgba(255,255,255,0.78); }
  .tabs { display: flex; gap: 4px; padding: 4px; background: rgba(255,255,255,0.1); border-radius: 999px; }
  .tab { flex: 1; text-align: center; padding: 9px 6px; border-radius: 999px; color: #fff; text-decoration: none;
    font-size: 14px; font-weight: 600; -webkit-tap-highlight-color: transparent; }
  .tab[aria-current="page"] { background: #fff; color: var(--navy); }
  .tab:focus-visible { outline: 2px solid var(--gold); outline-offset: 2px; }
  .wrap { padding: 16px; }
  .wrap-center { padding-top: 18vh; text-align: center; }
  .kpis { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-top: -2px; }
  .rate-head { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 12px; }
  .rate-avg { font-size: 32px; font-weight: 800; color: var(--navy); line-height: 1.1; }
  .rate-avg::after { content: " ★"; color: var(--gold); font-size: 22px; }
  .rate-avg.rate-low { color: var(--down); }
  .rate-avg.rate-low::after { content: ""; }
  .rate-row { display: grid; grid-template-columns: 38px 1fr 36px; align-items: center; gap: 8px; padding: 4px 0; }
  .rate-n { font-size: 13px; font-weight: 600; color: var(--muted); }
  .rate-v { text-align: right; font-weight: 600; }
  .rate-row .track { display: block; height: 8px; border-radius: 99px; background: var(--bg); overflow: hidden; }
  .rate-row .fill { display: block; height: 100%; border-radius: 99px; }
  .bar-low { background: #e7a39b; }
  .fb-title { margin: 18px 0 8px; font-size: 15px; }
  .fb-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; }
  .fb-item { padding: 10px 12px; border-radius: 12px; background: var(--bg); }
  .fb-why { display: flex; flex-wrap: wrap; gap: 6px; margin: 6px 0 0; }
  .fb-why span { padding: 3px 10px; border-radius: 999px; background: #fdecec; color: #9b2c2c; font-size: 12.5px; font-weight: 600; }
  .fb-item p { margin: 4px 0 0; white-space: pre-wrap; overflow-wrap: anywhere; }
  .fb-meta { font-size: 12.5px; color: var(--muted); }
  .fb-stars { color: var(--gold); letter-spacing: 1px; }
  .fb-stars span { color: var(--line); }
  .like-row { grid-template-columns: 112px 1fr 40px; }
  .fb-count { margin-left: 6px; padding: 2px 9px; border-radius: 99px; background: #fde8e8; color: #b42318; font-size: 12px; font-weight: 700; vertical-align: 1px; }
  .fb-count-ok { background: #e6f6ec; color: #18794e; }
  .fb-contact { margin-top: 8px; display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; }
  .fb-phone { padding: 6px 12px; border-radius: 99px; background: var(--navy); color: #fff; font-size: 14px; font-weight: 700; text-decoration: none; }
  .fb-phone-note { font-size: 12.5px; color: var(--muted); }
  .fb-act { margin: 8px 0 0; }
  .fb-act button { padding: 6px 12px; border-radius: 99px; font: inherit; font-size: 13px; font-weight: 700; cursor: pointer; }
  .fb-done { border: 1px solid #18794e; background: #fff; color: #18794e; }
  .fb-undo { border: 1px solid var(--line); background: #fff; color: var(--muted); }
  .fb-closed { opacity: 0.6; }
  .fb-closed-list { margin-top: 10px; }
  .fb-closed-list summary { cursor: pointer; font-size: 13px; font-weight: 600; color: var(--muted); padding: 4px 0 8px; }
  .kpi, .panel { background: #fff; border-radius: 18px; padding: 16px;
    box-shadow: 0 1px 2px rgba(20,26,43,0.04), 0 8px 24px rgba(20,26,43,0.06); }
  .kpi-label { font-size: 13px; color: var(--muted); font-weight: 600; }
  .kpi-value { margin: 6px 0 4px; font-size: 38px; font-weight: 800; line-height: 1; font-variant-numeric: tabular-nums; }
  .kpi-sub { margin-top: 6px; font-size: 12px; color: var(--muted); }
  .delta { font-size: 13px; font-weight: 700; color: var(--muted); }
  .delta span { display: block; margin-top: 1px; font-size: 12px; font-weight: 500; color: var(--muted); }
  .delta-up { color: var(--up); }
  .delta-down { color: var(--down); }
  .panel { margin-top: 12px; }
  .panel h2, .note h2 { margin: 0 0 12px; font-size: 16px; font-weight: 700; }
  .empty { margin: 0; color: var(--muted); text-align: center; }
  .legend { display: flex; flex-wrap: wrap; gap: 6px 14px; margin: 0 0 12px; font-size: 13px; color: #4b5363; }
  .dot { display: inline-block; width: 10px; height: 10px; border-radius: 3px; margin-right: 6px; vertical-align: -1px; }
  .dot-navy { background: var(--navy); }
  .dot-gold { background: var(--gold); }
  .chart { display: flex; align-items: flex-end; gap: 6px; }
  .chart-month { gap: 2px; }
  .col { flex: 1; min-width: 0; display: flex; flex-direction: column; align-items: stretch; }
  .col-area { position: relative; height: 130px; margin-top: 20px; background: #f1f3f8; border-radius: 6px; }
  .chart-month .col-area { margin-top: 0; overflow: hidden; border-radius: 3px; }
  .col-views, .col-clicks { position: absolute; left: 0; right: 0; bottom: 0; border-radius: 6px 6px 0 0; }
  .col-views { border-radius: 6px; }
  .col-views { background: var(--navy); }
  .col-clicks { left: 22%; right: 22%; background: var(--gold); }
  .chart-month .col-clicks { left: 0; right: 0; opacity: 0.95; }
  /* числа над столбиками: открытия (синий кружок) и переходы к отзыву (жёлтый) */
  .col-pin {
    position: absolute; left: 50%; transform: translateX(-50%); min-width: 20px; padding: 1px 5px; border-radius: 99px;
    font-size: 11px; font-weight: 700; line-height: 15px; text-align: center; box-shadow: 0 1px 3px rgba(0, 0, 0, 0.25);
  }
  .col-pin-navy { background: var(--navy); color: #fff; box-shadow: 0 0 0 1.5px #fff, 0 1px 3px rgba(0, 0, 0, 0.25); }
  .col-pin-gold { background: var(--gold); color: var(--navy); }
  .col-label { min-height: 30px; margin-top: 6px; font-size: 11px; line-height: 1.25; text-align: center; color: var(--muted); }
  .rows { list-style: none; margin: 0; padding: 0; }
  .row { display: grid; grid-template-columns: auto 1fr auto; align-items: center; column-gap: 10px; row-gap: 6px; padding: 8px 0; }
  .row + .row { border-top: 1px solid var(--line); }
  .row-icon { grid-row: span 2; width: 32px; height: 32px; }
  .row-icon svg { display: block; width: 100%; height: 100%; }
  .row-label { font-size: 14px; font-weight: 600; overflow-wrap: anywhere; }
  .row-value { font-size: 16px; font-weight: 800; font-variant-numeric: tabular-nums; text-align: right; }
  .row-value small { margin-left: 6px; font-size: 12px; font-weight: 600; color: var(--muted); }
  .row-bar { grid-column: span 2; height: 6px; background: #f1f3f8; border-radius: 3px; overflow: hidden; }
  .row:not(:has(.row-icon)) { grid-template-columns: 1fr auto; }
  .row:not(:has(.row-icon)) .row-bar { grid-column: 1 / -1; }
  .row-bar span { display: block; height: 100%; border-radius: 3px; }
  .bar-navy { background: var(--navy); }
  .funnel-n { display: inline-grid; place-items: center; width: 20px; height: 20px; margin-right: 8px; border-radius: 50%;
    background: #f1f3f8; color: var(--muted); font-size: 11px; font-weight: 700; vertical-align: 1px; }
  .funnel-hint { margin: 10px 0 0; }
  .bar-gold { background: var(--gold); }
  .back { display: inline-block; margin-top: 10px; padding: 4px 0; color: var(--gold-soft); font-size: 14px;
    font-weight: 600; text-decoration: none; overflow-wrap: anywhere; }
  .back:focus-visible { outline: 2px solid var(--gold); outline-offset: 2px; }
  .back + .name { margin-top: 4px; }
  .sub { margin: 0 0 4px; font-size: 14px; font-weight: 600; color: rgba(255,255,255,0.9); overflow-wrap: anywhere; }
  .notice { margin-bottom: 12px; padding: 14px 16px; border-radius: 16px; font-size: 13px; line-height: 1.5; }
  .notice p { margin: 0 0 6px; }
  .notice p:last-child { margin-bottom: 0; }
  .notice-title { font-size: 14px; font-weight: 700; }
  .notice-warn { background: #fff7e0; color: #6b4a00; border: 1px solid #f3d27a; }
  .notice-bad { background: #fdecec; color: #7f1d1d; border: 1px solid #f5b5b5; }
  .notice-action a { color: inherit; font-weight: 700; }
  .invite { background: linear-gradient(180deg, #fffaf0, #fff); box-shadow: 0 0 0 1px #f3dfa9 inset, 0 8px 24px rgba(20,26,43,0.06); }
  .inv-lead { margin: -4px 0 12px; font-size: 14px; line-height: 1.5; color: var(--text); }
  .inv-link { margin: 0 0 12px; padding: 10px 12px; border-radius: 10px; background: #fff; box-shadow: 0 0 0 1px var(--line) inset;
    font-size: 14px; font-weight: 600; color: var(--navy); overflow-wrap: anywhere; user-select: all; }
  .inv-actions { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
  .inv-btn { display: grid; place-items: center; min-height: 44px; padding: 0 10px; border-radius: 12px; color: #fff;
    font-size: 14px; font-weight: 700; text-align: center; text-decoration: none; }
  .inv-tg { background: #229ed9; }
  .inv-wa { background: #25a244; }
  .inv-stats { margin: 12px 0 0; font-size: 13px; color: var(--muted); }
  .desk-link { display: inline-block; margin-top: 14px; padding: 8px 14px; border-radius: 999px; background: rgba(255,255,255,0.12);
    color: #fff; font-size: 14px; font-weight: 600; text-decoration: none; }
  .desk-link:focus-visible { outline: 2px solid var(--gold); outline-offset: 2px; }
  .desk-link + .desk-link { margin-left: 6px; }
  .desk-vip { display: inline-block; margin: 2px 0 4px; padding: 3px 10px; border-radius: 99px; background: linear-gradient(135deg, #f6d77a, #e5aa0c); color: #3b2a00; font-size: 13px; font-weight: 800; }
  .levels { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
  .level { padding: 12px 10px; border-radius: 14px; background: var(--bg); text-align: center; }
  .level b { display: block; font-size: 26px; font-weight: 800; color: var(--navy); line-height: 1.1; }
  .level span { font-size: 12.5px; font-weight: 600; color: var(--muted); }
  .level-vip { background: linear-gradient(160deg, #fff6d8, #fff); box-shadow: 0 0 0 1px #f3dfa9 inset; }
  /* Настройки владельца (owner-settings.js) */
  .set-preview { color: var(--gold-soft); font-size: 13.5px; text-underline-offset: 3px; }
  .set-hint { margin: -4px 0 12px; font-size: 13px; line-height: 1.5; color: var(--muted); }
  .set-form { display: grid; gap: 12px; }
  .set-form label { display: grid; gap: 5px; font-size: 13px; font-weight: 600; color: var(--muted); }
  .set-form input:not([type=checkbox]), .set-form textarea, .set-form select {
    width: 100%; min-width: 0; padding: 11px 12px; border: 0; border-radius: 12px; box-shadow: 0 0 0 1.5px var(--line) inset;
    background: #fff; font: inherit; font-size: 16px; font-weight: 500; color: var(--text); }
  .set-form textarea { resize: vertical; line-height: 1.4; }
  .set-form input:focus, .set-form textarea:focus, .set-form select:focus { outline: none; box-shadow: 0 0 0 2px var(--navy) inset; }
  .set-form input[type=file] { padding: 9px 10px; font-size: 14px; }
  .set-two { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; align-items: end; }
  .set-prizes { margin: 0; padding: 12px; border: 1px solid var(--line); border-radius: 14px; display: grid; gap: 8px; }
  .set-prizes legend { padding: 0 4px; font-size: 13px; font-weight: 700; color: var(--text); }
  .set-prizes .set-hint { margin: 0 0 4px; }
  .set-prize { display: grid; grid-template-columns: 1fr 76px; gap: 8px; }
  .set-link { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; padding-bottom: 12px; border-bottom: 1px solid var(--line); }
  .set-link input[name^=u] { grid-column: 1 / -1; order: 3; }
  .set-photo { display: flex; align-items: center; gap: 12px; }
  .set-photo img { width: 120px; aspect-ratio: 16 / 9; object-fit: cover; border-radius: 10px; }
  .set-form .set-check { display: flex; align-items: center; gap: 8px; font-weight: 600; color: var(--text); }
  .set-check input { width: 18px; height: 18px; accent-color: var(--navy); }
  .set-save { min-height: 50px; border: 0; border-radius: 12px; background: var(--navy); color: #fff; font: inherit; font-size: 16px; font-weight: 700; cursor: pointer; }
  .set-msg { margin: 0 0 12px; padding: 10px 12px; border-radius: 12px; font-size: 14px; font-weight: 600; }
  .set-ok { background: #e6f6ec; color: #18794e; }
  .set-err { background: #fdecec; color: #991b1b; }
  .set-venues { margin: 0; padding: 0; list-style: none; display: grid; gap: 8px; }
  .set-venue { display: block; padding: 14px; border-radius: 12px; background: var(--bg); color: var(--text); font-weight: 700; text-decoration: none; }
  .back-dark { color: var(--navy); margin-top: 14px; }
  .desk-form { display: flex; gap: 8px; }
  .desk-form input { flex: 1; min-width: 0; padding: 12px 14px; border: 0; border-radius: 12px; box-shadow: 0 0 0 1.5px var(--line) inset;
    font: inherit; font-size: 22px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: var(--text); }
  .desk-form input:focus { outline: none; box-shadow: 0 0 0 2px var(--navy) inset; }
  .desk-abc { display: inline-block; margin-top: 8px; font-size: 12.5px; color: var(--muted); text-underline-offset: 3px; }
  .desk-form button { border: 0; border-radius: 12px; padding: 0 18px; background: var(--navy); color: #fff;
    font: inherit; font-size: 15px; font-weight: 700; cursor: pointer; }
  .desk-redeem { display: grid; place-items: center; min-height: 52px; margin-top: 10px; border-radius: 12px; background: var(--up);
    color: #fff; font-size: 15px; font-weight: 700; text-decoration: none; }
  .desk-redeem:focus-visible { outline: 2px solid var(--navy); outline-offset: 2px; }
  .desk-history-nav { display: flex; gap: 12px; flex-wrap: wrap; font-size: 14px; }
  .desk-history-nav [aria-current] { font-weight: 700; }
  .desk-history { list-style: none; margin: 12px 0; padding: 0; }
  .desk-history li { display: grid; gap: 4px; padding: 10px 0; border-bottom: 1px solid var(--line); font-size: 14px; }
  .desk-history li span { color: var(--muted); }
  .desk-res { margin-top: 14px; padding: 14px 16px; border-radius: 14px; font-size: 14px; line-height: 1.5; }
  .desk-res p { margin: 0 0 4px; }
  .desk-title { font-size: 16px; font-weight: 700; }
  .desk-prize { font-size: 20px; font-weight: 800; }
  .desk-ok { background: #e9f7ef; color: #14532d; }
  .desk-warn { background: #fff7e0; color: #6b4a00; }
  .desk-bad { background: #fdecec; color: #7f1d1d; }
  .desk-kpis { margin: 0 0 12px; }
  .desk-kpis .kpi { box-shadow: none; background: var(--bg); }
  .desk-table { width: 100%; border-collapse: collapse; font-size: 14px; }
  .desk-table th { text-align: left; font-size: 12px; color: var(--muted); font-weight: 600; padding: 0 0 8px; }
  .desk-table td { padding: 8px 0; border-top: 1px solid var(--line); font-variant-numeric: tabular-nums; }
  .desk-table th + th, .desk-table td + td { text-align: right; padding-left: 12px; }
  .hint { margin: -6px 0 10px; font-size: 12px; color: var(--muted); }
  .explain { margin: -4px 0 12px; font-size: 14px; line-height: 1.5; color: #3f4757; }
  .explain b { color: var(--text); }
  .items { list-style: none; margin: 0; padding: 0; }
  .item { display: grid; grid-template-columns: 1fr 64px 64px 14px; align-items: center; column-gap: 8px;
    padding: 10px 0; color: inherit; text-decoration: none; -webkit-tap-highlight-color: transparent; }
  .items .item { border-top: 1px solid var(--line); }
  .item-head { padding: 0 0 8px; font-size: 12px; font-weight: 600; color: var(--muted); }
  .item-head span + span { text-align: right; }
  .item:focus-visible { outline: 2px solid var(--navy); outline-offset: 2px; border-radius: 6px; }
  .item-main { min-width: 0; display: flex; flex-direction: column; }
  .item-name { font-size: 14px; font-weight: 700; overflow-wrap: anywhere; }
  .item-sub { margin-top: 2px; font-size: 12px; color: var(--muted); overflow-wrap: anywhere; }
  .item-num { font-size: 15px; font-weight: 800; text-align: right; font-variant-numeric: tabular-nums; }
  .item-num.zero { font-weight: 600; color: #b3b9c6; }
  .item-go { font-size: 20px; line-height: 1; color: #b3b9c6; text-align: right; }
  @media (hover: hover) { .item:hover .item-name { color: var(--navy-2); text-decoration: underline; } }
  .note { margin-top: 16px; padding: 4px 4px 0; font-size: 13px; line-height: 1.55; color: var(--muted); }
  .note p { margin: 0 0 8px; }
  .note b { color: var(--text); }
  .lost { margin: 0 0 8px; font-size: 22px; }
  .foot { padding: 8px 20px 36px; font-size: 12px; line-height: 1.5; color: var(--muted); }
  .foot p { margin: 0 0 6px; }
  @media (max-width: 360px) {
    .kpi-value { font-size: 32px; }
    .name { font-size: 22px; }
  }
  ${SCORE_CSS}
`;
