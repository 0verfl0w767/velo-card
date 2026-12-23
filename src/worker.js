import { connect } from "cloudflare:sockets";
import { handleApiRequest } from "./handler.js";
import { parseProxy, postJsonViaCfProxy } from "./cf-proxy.js";

const IGNORED_LOG_USERS = new Set(["velopert", "0verfl0w767"]);

function logApiRequest(url, status, cache, route = null) {
  const name = (url.searchParams.get("name") || url.searchParams.get("username") || "").replace(/^@/, "");
  if (status < 500 && IGNORED_LOG_USERS.has(name.toLowerCase())) return;
  const entry = JSON.stringify({
    message: name || "(no name)",
    path: url.pathname,
    name: name || null,
    layout: url.searchParams.get("layout") || "list",
    theme: url.searchParams.get("theme") || "light",
    meta: url.searchParams.get("meta") || null,
    cache,
    route,
    status,
  });
  if (status >= 500) console.error(entry);
  else console.log(entry);
}

function buildGqlContext(env) {
  const raw = env?.VELOG_PROXY;
  const proxy = parseProxy(raw);
  const state = { route: raw ? (proxy ? "ready" : "invalid-proxy") : "no-env" };
  if (!proxy) return { state, gqlFetch: null };
  const proxyOnly = env?.PROXY_ONLY === "1" || env?.PROXY_ONLY === "true";

  const gqlFetch = async (targetUrl, payload, headers) => {
    if (!proxyOnly) {
      try {
        const res = await fetch(targetUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...headers },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(4500),
        });
        const json = await res.json().catch(() => null);
        const msg = json?.errors?.[0]?.message || "";
        if (res.ok && json && !/challenge required/i.test(msg)) {
          state.route = "direct";
          return { status: res.status, ok: res.ok, json };
        }
      } catch {}
    }
    state.route = "proxy-1";
    const first = await postJsonViaCfProxy(connect, proxy, targetUrl, payload, headers, 10000);
    const firstMsg = first.json?.errors?.[0]?.message || "";
    if (first.ok && first.json && !/challenge required/i.test(firstMsg)) return first;
    state.route = "proxy-2";
    return postJsonViaCfProxy(connect, proxy, targetUrl, payload, headers, 10000);
  };
  return { state, gqlFetch };
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const isApi =
      url.pathname === "/api" ||
      url.pathname === "/api/" ||
      ((url.pathname === "/" || url.pathname === "/index.html") &&
        (url.searchParams.has("name") || url.searchParams.has("username")));

    if (!isApi) return env.ASSETS.fetch(request);

    const cache = typeof caches !== "undefined" ? caches.default : null;
    const cacheKey = new Request(`${url.origin}/__v3${url.pathname}${url.search}`, { method: "GET" });
    if (cache && request.method === "GET") {
      const cached = await cache.match(cacheKey);
      if (cached) {
        logApiRequest(url, cached.status, "hit", "cache");
        return cached;
      }
    }

    const { state, gqlFetch } = buildGqlContext(env);
    const result = await handleApiRequest(url, { gqlFetch });
    const response = new Response(result.body, { status: result.status, headers: result.headers });
    response.headers.set("X-Velo-Route", state.route);
    logApiRequest(url, result.status, "miss", state.route);

    if (cache && request.method === "GET" && result.status === 200) {
      ctx.waitUntil(cache.put(cacheKey, response.clone()));
    }
    return response;
  },
};
