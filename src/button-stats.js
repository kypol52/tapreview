import { isBot, logEvent, sha256 } from "./analytics.js";
import { db } from "./supabase.js";

const ENDPOINT = "/venue-button";
const encoder = new TextEncoder();
const DAY = 864e5;

function signingKey(env) {
  const secret = env.HASH_SALT || env.SUPABASE_SECRET_KEY;
  return secret && crypto.subtle.importKey("raw", encoder.encode(`venue-button|${secret}`),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

async function destinationFor(key, label, url) {
  return JSON.stringify([url ? await sha256(JSON.stringify([key, label, url])) : key, label]);
}

// Подписываем только кнопки, которые сервер вывел на странице гостя.
export function buttonTracker(env, request, businessId, source, cardId = null) {
  if (isBot(request) || !(env.HASH_SALT || env.SUPABASE_SECRET_KEY)) return null;
  const buttons = [];
  return {
    attr(key, label, url) {
      const index = buttons.push({ key, label, url }) - 1;
      return ` data-venue-button="${index}"`;
    },
    async script(body) {
      const visible = new Set(Array.from(body.matchAll(/ data-venue-button="(\d+)"/g), (match) => Number(match[1])));
      if (!visible.size) return "";
      const key = await signingKey(env);
      const expires = Date.now() + DAY;
      const tokens = await Promise.all(buttons.map(async (button, index) => {
        if (!visible.has(index)) return null;
        const destination = await destinationFor(button.key, button.label, button.url);
        const payload = JSON.stringify([businessId, source, cardId, expires, destination]);
        const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(payload)));
        return `${btoa(String.fromCharCode(...signature))}.${payload}`;
      }));
      return `(() => {
        const tokens = ${JSON.stringify(tokens).replace(/</g, "\\u003c")};
        const endpoint = "${ENDPOINT}";
        function track(event) {
          if (!event.isTrusted || (event.type === "auxclick" && event.button !== 1)) return;
          const button = event.target.closest("[data-venue-button]");
          if (!button || (button.tagName === "SUMMARY" && button.parentElement.open)) return;
          const token = tokens[button.dataset.venueButton];
          if (!token) return;
          if (!navigator.sendBeacon?.(endpoint, token)) {
            fetch(endpoint, { method: "POST", body: token, keepalive: true }).catch(() => {});
          }
        }
        document.addEventListener("click", track, true);
        document.addEventListener("auxclick", track, true);
      })();`;
    }
  };
}

export async function handleVenueButton(request, env, ctx) {
  const done = new Response(null, { status: 204 });
  if (isBot(request) || request.headers.get("Origin") !== new URL(request.url).origin || !request.body) return done;
  const key = await signingKey(env);
  if (!key) return done;
  const reader = request.body.getReader();
  const bytes = new Uint8Array(2048);
  let length = 0;
  for (;;) {
    const { done: end, value } = await reader.read();
    if (end) break;
    if (length + value.length > bytes.length) {
      await reader.cancel();
      return done;
    }
    bytes.set(value, length);
    length += value.length;
  }
  const token = new TextDecoder().decode(bytes.subarray(0, length));
  const match = /^([A-Za-z0-9+/]{43}=)\.(.+)$/.exec(token);
  if (!match) return done;
  const [, signature, payload] = match;
  if (!await crypto.subtle.verify("HMAC", key, Uint8Array.from(atob(signature), (c) => c.charCodeAt(0)), encoder.encode(payload))) return done;
  const [businessId, source, cardId, expires, destination] = JSON.parse(payload);
  if (expires > Date.now()) {
    ctx.waitUntil(logEvent(request, env, { businessId, source, cardId, destination, eventType: "button_click" }));
  }
  return done;
}

export async function loadButtonStats(env, ids, range, cardId, configured) {
  const events = await db(env, "rpc/venue_button_stats", {
    method: "POST",
    body: {
      p_ids: ids,
      p_card_id: cardId,
      p_from: new Date(range.from).toISOString(),
      p_to: new Date(range.to).toISOString()
    }
  });
  const rows = new Map();
  for (const { businessId, key, label, url } of configured) {
    const destination = await destinationFor(key, label, url);
    rows.set(`${businessId}:${destination}`, { businessId, label, value: 0 });
  }
  for (const { business_id, destination, events: value } of events) {
    const [, label] = JSON.parse(destination);
    rows.set(`${business_id}:${destination}`, { businessId: business_id, label, value: Number(value) });
  }
  return [...rows.values()].sort((a, b) => b.value - a.value);
}
