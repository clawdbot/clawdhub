import { readFileSync } from "node:fs";
import { beforeEach, expect, it, vi } from "vitest";
import { runRelay } from "../../public/oauth/relay/relay.js";

const html = readFileSync("public/oauth/relay/relay.html", "utf8");
const gateway = "https://my-openclaw.example";
const gatewaysKey = "openclaw.oauthRelay.v1.gateways";
const pendingKey = "openclaw.oauthRelay.v1.pending";
const now = 1_800_000_000_000;
let replace;

function open(path, params, options = {}) {
  document.documentElement.innerHTML = new DOMParser().parseFromString(
    html,
    "text/html",
  ).documentElement.innerHTML;
  return runRelay({
    document,
    url: new URL(
      "https://alternate-relay.example/oauth/relay/" + path + "?" + new URLSearchParams(params),
    ),
    storage: () => localStorage,
    replace,
    now: () => now,
    locked: (action) => action(),
    ...options,
  });
}

beforeEach(() => {
  localStorage.clear();
  replace = vi.fn();
});

function trusted(origins = [gateway]) {
  localStorage.setItem(gatewaysKey, JSON.stringify(origins));
}
function saved(key) {
  return JSON.parse(localStorage.getItem(key));
}
function storeSnapshot() {
  return [localStorage.getItem(gatewaysKey), localStorage.getItem(pendingKey)];
}

it("reuses trust without a new confirmation, updates recency, and keeps other live sign-ins", async () => {
  trusted([gateway, "https://other.example"]);
  savePending({ expired: pendingEntry({ expiresAt: now }), other: pendingEntry() });
  await open("start", { gateway, state: "new" });
  expect(replace).toHaveBeenCalledExactlyOnceWith(gateway + "/oauth/provider/continue?state=new");
  expect(saved(gatewaysKey)).toEqual(["https://other.example", gateway]);
  expect(saved(pendingKey)).toEqual({ other: pendingEntry(), new: pendingEntry() });
});

it("cancel does not alter either store, even if other sign-ins have expired", async () => {
  trusted(["https://other.example"]);
  savePending({ old: pendingEntry({ expiresAt: now - 1 }) });
  const before = storeSnapshot();
  await open("start", { gateway, state: "s" });
  expect(document.getElementById("forget").hidden).toBe(true);
  click("cancel");
  expect(document.getElementById("title").textContent).toBe("Nothing was changed");
  expect(storeSnapshot()).toEqual(before);
  expect(replace).not.toHaveBeenCalled();
});

it.each([
  "",
  "relative/path",
  "gate.example",
  "https://gate.example/",
  "https://gate.example/path",
  "https://gate.example?query",
  "https://gate.example#fragment",
  "https://a:b@gate.example",
  "http://gate.example",
  "http://localhost.example",
  "http://127.0.0.2",
  "http://0.0.0.0",
  "ftp://localhost",
  "javascript:alert(1)",
  "https://GATE.EXAMPLE",
  "https://gate.example:443",
  " https://gate.example",
  "null",
  "blob:https://gate.example/id",
])("rejects a non-canonical or insecure gateway: %s", async (value) => {
  await open("start", { gateway: value, state: "valid" });
  expect(message()).toMatch(/invalid/);
  expect(document.getElementById("forget").hidden).toBe(false);
  expect(replace).not.toHaveBeenCalled();
  expect(localStorage.length).toBe(0);
});

it.each([
  "http://127.0.0.1:3000",
  "http://localhost",
  "http://[::1]:8080",
  "https://remote.example:8443",
])("accepts canonical origin %s", async (origin) => {
  await open("start", { gateway: origin, state: "a".repeat(512) });
  click("continue");
  expect(replace).toHaveBeenCalledExactlyOnceWith(
    origin + "/oauth/provider/continue?state=" + "a".repeat(512),
  );
});

it.each(["", "a".repeat(513), "a+b", "a/b", "a%20", "a b", "a\n", "é"])(
  "rejects invalid state on either path: %s",
  async (state) => {
    trusted();
    savePending({ good: pendingEntry() });
    const before = storeSnapshot();
    for (const path of ["start", "callback"]) {
      await open(path, { gateway, state, code: "c" });
      expect(message()).toMatch(/invalid/);
      expect(replace).not.toHaveBeenCalled();
      expect(storeSnapshot()).toEqual(before);
    }
  },
);

it.each(
  [
    [["state", "s"]],
    [["gateway", gateway]],
    [
      ["gateway", gateway],
      ["gateway", gateway],
      ["state", "s"],
    ],
    [
      ["gateway", gateway],
      ["state", "s"],
      ["state", "s"],
    ],
  ].map((params) => [params]),
)("rejects missing or duplicate start parameters", async (params) => {
  await open("start", params);
  expect(message()).toMatch(/invalid/);
  expect(localStorage.length).toBe(0);
  expect(replace).not.toHaveBeenCalled();
});

it.each(["code", "state", "iss", "error", "error_description"])(
  "rejects duplicate callback parameter %s",
  async (duplicate) => {
    savePending({ s: pendingEntry() });
    const params = new URLSearchParams({ state: "s", code: "c" });
    params.set(duplicate, "s");
    params.append(duplicate, "s");
    await open("callback", params);
    expect(message()).toMatch(/invalid/);
    expect(saved(pendingKey)).toEqual({ s: pendingEntry() });
    expect(replace).not.toHaveBeenCalled();
  },
);

it.each([{ state: "s", iss: "x" }, { code: "c" }])(
  "rejects incomplete callbacks",
  async (params) => {
    savePending({ s: pendingEntry() });
    await open("callback", params);
    expect(message()).toMatch(/invalid/);
    expect(replace).not.toHaveBeenCalled();
  },
);

it("passes through a provider error and description without treating them as UI or navigation", async () => {
  savePending({ s: pendingEntry() });
  await open("callback", {
    state: "s",
    error: "access_denied",
    error_description: "No thanks & goodbye",
    next: "unused",
  });
  expect(replace).toHaveBeenCalledExactlyOnceWith(
    gateway +
      "/oauth/provider/callback?state=s&error=access_denied&error_description=No+thanks+%26+goodbye",
  );
});

it("never takes a gateway from a callback, even if that gateway is trusted", async () => {
  trusted();
  await open("callback", { state: "s", code: "c", gateway });
  expect(message()).toMatch(/not started.*expired/);
  expect(replace).not.toHaveBeenCalled();
});

it("expires at the precise deadline and prunes the stored expired entry", async () => {
  savePending({ s: pendingEntry({ expiresAt: now }), other: pendingEntry() });
  await open("callback", { state: "s", code: "c" });
  expect(message()).toMatch(/not started.*expired/);
  expect(replace).not.toHaveBeenCalled();
  expect(saved(pendingKey)).toEqual({ other: pendingEntry() });
});

it.each(["__proto__", "constructor", "toString", "0"])(
  "round-trips opaque state %s without inherited keys",
  async (state) => {
    await open("callback", { state, code: "c" });
    expect(replace).not.toHaveBeenCalled();
    trusted();
    await open("start", { gateway, state });
    await open("callback", { state, code: "c" });
    expect(replace).toHaveBeenLastCalledWith(
      gateway + "/oauth/provider/callback?code=c&state=" + state,
    );
    expect(saved(pendingKey)).toEqual({});
  },
);

it("keeps the 20 most recent gateways and 20 most recent pending states", async () => {
  for (let i = 0; i < 22; i++) {
    await open(
      "start",
      { gateway: "https://g" + i + ".example", state: String(25 - i) },
      { now: () => now + i },
    );
    click("continue");
  }
  expect(saved(gatewaysKey)).toEqual(
    Array.from({ length: 20 }, (_, i) => "https://g" + (i + 2) + ".example"),
  );
  expect(Object.keys(saved(pendingKey))).toEqual(
    Array.from({ length: 20 }, (_, i) => String(i + 4)),
  );
});

it.each(["not-json", "{}", '["http://bad.example"]'])(
  "does not trust corrupt saved gateways",
  async (value) => {
    localStorage.setItem(gatewaysKey, value);
    await open("start", { gateway, state: "s" });
    expect(document.getElementById("actions").hidden).toBe(false);
    expect(replace).not.toHaveBeenCalled();
  },
);

it.each([
  "not-json",
  "[]",
  "null",
  JSON.stringify({ s: { gateway: "http://bad.example", expiresAt: now + 1 } }),
  JSON.stringify({ s: { gateway, expiresAt: "invalid" } }),
])("does not use corrupt pending storage", async (value) => {
  localStorage.setItem(pendingKey, value);
  await open("callback", { state: "s", code: "c" });
  expect(message()).toMatch(/not started.*expired/);
  expect(replace).not.toHaveBeenCalled();
});

it("does not acquire storage or a lock for an invalid start", async () => {
  const storage = vi.fn();
  const locked = vi.fn();
  await open("start", { gateway: gateway + "/", state: "s" }, { storage, locked });
  expect(message()).toMatch(/invalid/);
  expect(locked).not.toHaveBeenCalled();
  expect(storage).not.toHaveBeenCalled();
  expect(replace).not.toHaveBeenCalled();
});

it("does not forward from a trusted origin when the browser cannot lock shared storage", async () => {
  trusted();
  const locked = () => Promise.reject(new Error("locks unavailable"));
  await open("start", { gateway, state: "s" }, { locked });
  expect(message()).toMatch(/storage/);
  expect(saved(pendingKey)).toBeNull();
  expect(replace).not.toHaveBeenCalled();
});

it("explains how to recover when the browser lacks Web Locks", async () => {
  await open("start", { gateway, state: "s" }, { locked: null });
  expect(message()).toMatch(/update or switch browsers/i);
  expect(localStorage.length).toBe(0);
  expect(replace).not.toHaveBeenCalled();
});

it("fails closed when browser storage is unavailable", async () => {
  const storage = () => {
    throw new Error("blocked");
  };
  await open("start", { gateway, state: "s" }, { storage });
  click("continue");
  expect(message()).toMatch(/storage/);
  await open("callback", { state: "s", code: "c" }, { storage });
  expect(message()).toMatch(/not started.*expired/);
  expect(replace).not.toHaveBeenCalled();
});

it.each(["start", "callback"])(
  "does not navigate if pending storage write fails on %s",
  async (path) => {
    trusted();
    savePending({ s: pendingEntry() });
    const storage = () => ({
      getItem: localStorage.getItem.bind(localStorage),
      setItem(key, value) {
        if (key === pendingKey) throw new Error("quota");
        localStorage.setItem(key, value);
      },
    });
    await open(path, { gateway, state: "s", code: "c" }, { storage });
    expect(message()).toMatch(/storage/);
    expect(replace).not.toHaveBeenCalled();
  },
);

it.each([
  ["start", { state: "s" }],
  ["callback", { state: "s", code: "c" }],
])(
  "forgets only the relay’s trust and pending data from the %s error screen",
  async (path, params) => {
    trusted(["https://other.example"]);
    savePending({ other: pendingEntry() });
    localStorage.setItem("unrelated", "keep");
    await open(path, params);
    expect(document.getElementById("forget").hidden).toBe(false);
    click("forget");
    expect(saved(gatewaysKey)).toBeNull();
    expect(saved(pendingKey)).toBeNull();
    expect(localStorage.getItem("unrelated")).toBe("keep");
    expect(replace).not.toHaveBeenCalled();
  },
);

it("asks about a new address with the whole origin as text and Cancel before the confirming button", async () => {
  await open("start", { gateway: "https://my.openclaw.example:8443", state: "s" });
  expect(document.getElementById("title").textContent).toBe("Is this your OpenClaw?");
  const address = document.getElementById("gateway");
  expect(address.textContent).toBe("https://my.openclaw.example:8443");
  expect([...address.children].map((part) => [part.textContent, part.className])).toEqual([
    ["https://", ""],
    ["my.", "host"],
    ["openclaw.", "host"],
    ["example", "host"],
    [":8443", ""],
  ]);
  expect(document.getElementById("risk").hidden).toBe(false);
  expect([...document.getElementById("actions").children].map((button) => button.id)).toEqual([
    "cancel",
    "continue",
  ]);
  expect(document.getElementById("forget").hidden).toBe(true);
  click("cancel");
  expect(address.textContent).toBe("");
  expect(document.getElementById("risk").hidden).toBe(true);
});

function savePending(entries) {
  localStorage.setItem(pendingKey, JSON.stringify(entries));
}
function pendingEntry(overrides = {}) {
  return { gateway, expiresAt: now + 900_000, ...overrides };
}
function message() {
  return document.getElementById("message").textContent;
}
function click(id) {
  document.getElementById(id).click();
}

it("consumes the browser’s pending state before forwarding only allowlisted parameters", async () => {
  savePending({ s: pendingEntry(), other: pendingEntry() });
  let pendingAtNavigation;
  replace.mockImplementation(() => {
    pendingAtNavigation = saved(pendingKey);
  });
  await open("callback", {
    state: "s",
    code: "x+y/=",
    iss: "https://provider.example",
    gateway: "https://unexpected.example",
    access_token: "unused",
  });
  expect(pendingAtNavigation).toEqual({ other: pendingEntry() });
  expect(replace).toHaveBeenCalledExactlyOnceWith(
    gateway +
      "/oauth/provider/callback?code=x%2By%2F%3D&state=s&iss=https%3A%2F%2Fprovider.example",
  );
  await open("callback", { code: "x", state: "s" });
  expect(replace).toHaveBeenCalledTimes(1);
  expect(message()).toMatch(/not started.*expired/);
});

it("only trusts a new gateway after the user confirms its exact origin", async () => {
  await open("start", { gateway, state: "a._~-" });
  expect(document.getElementById("gateway").textContent).toBe(gateway);
  expect(localStorage.length).toBe(0);
  expect(replace).not.toHaveBeenCalled();
  document.getElementById("continue").click();
  expect(JSON.parse(localStorage.getItem(gatewaysKey))).toEqual([gateway]);
  expect(JSON.parse(localStorage.getItem(pendingKey))).toEqual({
    "a._~-": { gateway, expiresAt: now + 900_000 },
  });
  expect(replace).toHaveBeenCalledExactlyOnceWith(gateway + "/oauth/provider/continue?state=a._~-");
});
