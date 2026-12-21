const gatewaysKey = "openclaw.oauthRelay.v1.gateways";
const pendingKey = "openclaw.oauthRelay.v1.pending";
const limit = 20;
const ttl = 15 * 60 * 1000;

function isState(value) {
  return typeof value === "string" && /^[A-Za-z0-9._~-]{1,512}$/.test(value);
}

function isGateway(value) {
  try {
    const url = new URL(value);
    return (
      url.origin === value &&
      (url.protocol === "https:" ||
        (url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)))
    );
  } catch {
    return false;
  }
}

function readJSON(storage, key) {
  try {
    return JSON.parse(storage().getItem(key));
  } catch {
    return null;
  }
}

function trustedGateways(storage) {
  const list = readJSON(storage, gatewaysKey);
  return Array.isArray(list) && list.every(isGateway) ? list.slice(-limit) : [];
}

// Use a Map: valid opaque states include ordinary object keys such as "__proto__".
function pendingSignIns(storage, time) {
  const object = readJSON(storage, pendingKey);
  if (!object || typeof object !== "object" || Array.isArray(object)) return new Map();
  const entries = Object.entries(object);
  if (
    !entries.every(
      ([key, entry]) =>
        isState(key) && isGateway(entry?.gateway) && Number.isFinite(entry.expiresAt),
    )
  )
    return new Map();
  const pending = new Map(
    entries
      .filter(([, entry]) => entry.expiresAt > time)
      .sort((a, b) => a[1].expiresAt - b[1].expiresAt)
      .slice(-limit),
  );
  if (pending.size !== entries.length) writePending(storage, pending);
  return pending;
}

function writePending(storage, pending) {
  storage().setItem(pendingKey, JSON.stringify(Object.fromEntries(pending)));
}

function callbackQuery(params) {
  if (!params.has("code") && !params.has("error")) return null;
  const forwarded = new URLSearchParams();
  for (const key of ["code", "state", "iss", "error", "error_description"]) {
    if (!params.has(key)) continue;
    const value = single(params, key);
    if (value === null) return null;
    forwarded.set(key, value);
  }
  return forwarded;
}

function single(params, key) {
  const values = params.getAll(key);
  return values.length === 1 ? values[0] : null;
}

// The page and the tests both run this module directly; only browser I/O is injected.
export function runRelay({ document, url, storage, replace, now, locked }) {
  const el = (id) => document.getElementById(id);
  // Show the whole origin as text. Separate parts let a long name wrap at a
  // dot and let the host stand out from the scheme and port.
  function showAddress(origin) {
    const box = el("gateway");
    box.textContent = "";
    if (!origin) return;
    const { protocol, hostname, port } = new URL(origin);
    const labels = hostname.split(".");
    const parts = [
      [protocol + "//"],
      ...labels.map((label, index) => [label + (index < labels.length - 1 ? "." : ""), "host"]),
      ...(port ? [[":" + port]] : []),
    ];
    for (const [text, className] of parts) {
      const part = document.createElement("span");
      part.textContent = text;
      if (className) part.className = className;
      box.append(part);
    }
  }
  function screen(title, message, { gateway, forget = false } = {}) {
    const moveFocus = document.activeElement !== document.body;
    el("title").textContent = title;
    el("message").textContent = message;
    showAddress(gateway);
    el("gateway").hidden = !gateway;
    el("risk").hidden = !gateway;
    el("actions").hidden = !gateway;
    el("forget").hidden = !forget;
    if (moveFocus) el("title").focus();
  }
  const error = (message) => screen("Sign-in couldn’t continue", message, { forget: true });
  const storageError = () =>
    error(
      "This browser couldn’t update its saved sign-ins. Check your browser storage settings, then return to OpenClaw and try again.",
    );
  const params = url.searchParams;
  const state = single(params, "state");
  const gateway = single(params, "gateway");

  // Serialize read/modify/write operations across tabs. Otherwise a concurrent
  // start could write back a callback state that another tab just consumed.
  async function withStorage(action) {
    if (!locked) {
      return error(
        "This browser can’t safely coordinate sign-ins across tabs. Update or switch browsers, then start again from OpenClaw.",
      );
    }
    try {
      await locked(action);
    } catch {
      storageError();
    }
  }
  el("forget").onclick = () => {
    screen("Forgetting remembered addresses", "Updating this browser’s saved sign-ins.");
    return withStorage(() => {
      storage().removeItem(pendingKey);
      storage().removeItem(gatewaysKey);
      screen(
        "Remembered addresses forgotten",
        "Remembered addresses and pending sign-ins have been removed from this browser.",
      );
    });
  };
  const invalid = () => error("This sign-in link is invalid. Return to OpenClaw and try again.");
  if (!isState(state)) return invalid();
  if (url.pathname === "/oauth/relay/callback") {
    const query = callbackQuery(params);
    if (!query) return invalid();
    return withStorage(() => {
      const pending = pendingSignIns(storage, now());
      const entry = pending.get(state);
      if (!entry) {
        return error(
          "This sign-in was not started from this browser, or it expired. Return to OpenClaw and try again.",
        );
      }
      pending.delete(state);
      writePending(storage, pending);
      replace(entry.gateway + "/oauth/provider/callback?" + query);
    });
  }
  if (url.pathname !== "/oauth/relay/start" || !isGateway(gateway)) return invalid();
  function start(confirmed) {
    return withStorage(() => {
      const list = trustedGateways(storage);
      if (!confirmed && !list.includes(gateway)) {
        screen(
          "Is this your OpenClaw?",
          "This sign-in will send you back to the address below when you finish.",
          { gateway },
        );
        return;
      }
      storage().setItem(
        gatewaysKey,
        JSON.stringify([...list.filter((origin) => origin !== gateway), gateway].slice(-limit)),
      );
      const time = now();
      const pending = pendingSignIns(storage, time);
      pending.delete(state);
      if (pending.size >= limit) pending.delete(pending.keys().next().value);
      pending.set(state, { gateway, expiresAt: time + ttl });
      writePending(storage, pending);
      replace(gateway + "/oauth/provider/continue?state=" + encodeURIComponent(state));
    });
  }
  el("continue").onclick = () => {
    screen("Connecting to OpenClaw", "Returning to your OpenClaw.");
    return start(true);
  };
  el("cancel").onclick = () =>
    screen("Nothing was changed", "You can close this page and return to OpenClaw.");
  return start(false);
}

if (document.getElementById("relay")) {
  runRelay({
    document,
    url: new URL(location.href),
    storage: () => localStorage,
    now: Date.now,
    replace: (url) => location.replace(url),
    locked: navigator.locks ? (action) => navigator.locks.request(pendingKey, action) : null,
  });
}
