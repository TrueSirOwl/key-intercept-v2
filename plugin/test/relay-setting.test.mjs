// Changing the relay setting asks Discord (Vencord) to allow each relay and moves the loopback to
// them; someone else's config is looked up on each relay until one knows them.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const src = await readFile(join(here, "..", "keyInterceptSelfHosted.tsx"), "utf8");
const slice = (from, to) => {
    const start = src.indexOf(from);
    const end = src.indexOf(to, start);
    assert.ok(start >= 0 && end > start, `source not found: ${from}`);
    return src.slice(start, end);
};
const body = stripTypeScriptTypes([
    slice("function isLoopbackHostname", "function isMobileRuntime"),
    slice("function relayBaseUrl", "async function pushRemoteConfig"),
    slice("function parseErrorStatusCode", "function formatConfigAccessError")
].join("\n"));

function setup({ allowed = false, transport = "desktop_http", setting = "", fetchImpl } = {}) {
    const calls = [];
    const VencordNative = {
        csp: {
            isDomainAllowed: async (url, directives) => { calls.push(["isDomainAllowed", url, directives]); return allowed; },
            requestAddOverride: async (url, directives, caller) => { calls.push(["requestAddOverride", url, directives, caller]); return "ok"; }
        }
    };
    const fetch = fetchImpl ?? async function (url, init) { calls.push(["fetch", url, init.method, init.headers["x-discord-user-id"], JSON.parse(init.body)]); return { ok: true, status: 204 }; };
    const harness = new Function("VencordNative", "fetch", `
        const LOG_PREFIX = "[test]";
        const LOOPBACK = "http://127.0.0.1:35491";
        const DISCORD_SECURE_ORIGINS = new Set(["https://discord.com"]);
        const window = { location: { origin: "https://discord.com" } };
        const activeLoopbackTransport = ${JSON.stringify(transport)};
        const currentUser = () => ({ id: "42" });
        const console = { info() {}, warn() {} };
        const settings = { store: { relayUrl: ${JSON.stringify(setting)} } };
        const cloneDefaultConfig = () => ({ default: true });
        ${body}
        return { applyRelaySetting, onUserRelay, homeRelayUrl, addRelayUrl, removeRelayUrl, makeHomeRelayUrl, checkRelay };
    `)(VencordNative, fetch);
    return { ...harness, calls };
}

{
    const { applyRelaySetting, calls } = setup();
    await applyRelaySetting(" https://relay.example.org/ki-relay/ ");
    assert.deepEqual(calls, [
        ["isDomainAllowed", "https://relay.example.org/ki-relay", ["connect-src"]],
        ["requestAddOverride", "https://relay.example.org/ki-relay", ["connect-src"], "Key Intercept"],
        ["fetch", "http://127.0.0.1:35491/relay", "PUT", "42", { relay_urls: ["https://relay.example.org/ki-relay"] }]
    ], "an unknown relay is asked for, then the loopback moves to it");
}
{
    const { applyRelaySetting, calls } = setup({ allowed: true });
    await applyRelaySetting("http://relay.example.org");
    assert.deepEqual(calls.map(call => call[0]), ["isDomainAllowed", "fetch"], "an allowed relay isn't asked for again");
    assert.deepEqual(calls[1][4].relay_urls, ["https://relay.example.org"], "plain http is upgraded like every other relay request");
}
{
    const { applyRelaySetting, calls } = setup();
    await applyRelaySetting("http://127.0.0.1:46001");
    assert.deepEqual(calls.map(call => call[0]), ["fetch"], "a local relay is already allowed by Vencord");
}
{
    const { applyRelaySetting, calls } = setup({ transport: "in_app_mobile" });
    await applyRelaySetting("https://relay.example.org");
    assert.deepEqual(calls.map(call => call[0]), ["isDomainAllowed", "requestAddOverride"], "without a desktop loopback there is nothing to move");
}
{
    const { applyRelaySetting, calls } = setup();
    await applyRelaySetting("not a url");
    await applyRelaySetting("");
    assert.deepEqual(calls, [], "an unfinished value does nothing");
}

{
    const { applyRelaySetting, calls } = setup({ allowed: true });
    await applyRelaySetting("https://a.example/ki-relay/, https://b.example\nhttps://a.example/ki-relay not-a-url");
    assert.deepEqual(calls.map(call => call[0]), ["isDomainAllowed", "isDomainAllowed", "fetch"], "each relay is checked once");
    assert.deepEqual(calls[2][4].relay_urls, ["https://a.example/ki-relay", "https://b.example"], "the loopback registers with every relay, in order");
}

// Looking someone up across relays.
const notFound = Object.assign(new Error("Relay config read failed: 404"), { status: 404 });
const forbidden = Object.assign(new Error("Relay config read failed: 403"), { status: 403 });
const down = new TypeError("Failed to fetch");
function relays(answers) {
    const asked = [];
    return {
        asked,
        request: async url => {
            asked.push(url);
            const answer = answers[url];
            if (answer instanceof Error) throw answer;
            return answer;
        }
    };
}
{
    const { onUserRelay, homeRelayUrl } = setup({ setting: "https://a.example, https://b.example, https://c.example" });
    assert.equal(homeRelayUrl(), "https://a.example", "the first relay is home");

    const first = relays({ "https://a.example": notFound, "https://b.example": down, "https://c.example": "config" });
    assert.equal(await onUserRelay("7", first.request), "config", "relays that don't know them or are down are skipped");
    assert.deepEqual(first.asked, ["https://a.example", "https://b.example", "https://c.example"]);

    const again = relays({ "https://c.example": "newer" });
    assert.equal(await onUserRelay("7", again.request), "newer");
    assert.deepEqual(again.asked, ["https://c.example"], "the relay that answered is tried first next time");

    const refused = relays({ "https://a.example": forbidden, "https://b.example": "config" });
    await assert.rejects(onUserRelay("8", refused.request), forbidden, "a refusal comes from their relay and is final");
    assert.deepEqual(refused.asked, ["https://a.example"]);

    const badRequest = Object.assign(new Error("Relay config write failed: 400"), { status: 400 });
    const outdated = relays({ "https://a.example": badRequest, "https://b.example": "saved" });
    assert.equal(await onUserRelay("10", outdated.request), "saved", "a relay that can't take the request is skipped");
    assert.deepEqual(outdated.asked, ["https://a.example", "https://b.example"]);
    const again400 = relays({ "https://b.example": "saved again" });
    assert.equal(await onUserRelay("10", again400.request), "saved again");
    assert.deepEqual(again400.asked, ["https://b.example"], "the relay that took it is tried first next time");
    const allRefuse = relays({ "https://a.example": notFound, "https://b.example": down, "https://c.example": badRequest });
    await assert.rejects(onUserRelay("11", allRefuse.request), badRequest, "when no relay takes it, the refusal is shown");

    const unknown = relays({ "https://a.example": notFound, "https://b.example": down, "https://c.example": notFound });
    await assert.rejects(onUserRelay("9", unknown.request), down, "a relay that was down might have known them");
    const nowhere = relays({ "https://a.example": notFound, "https://b.example": notFound, "https://c.example": notFound });
    await assert.rejects(onUserRelay("9", nowhere.request), notFound);
}
{
    const { onUserRelay } = setup();
    await assert.rejects(onUserRelay("7", async () => "never"), err => err.status === 404, "no relay: nobody is found");
}

// The relay list in the plugin settings.
{
    const { addRelayUrl, removeRelayUrl, makeHomeRelayUrl } = setup();
    const setting = "https://a.example, https://b.example";
    assert.deepEqual(addRelayUrl(setting, " http://c.example/ "), { setting: "https://a.example, https://b.example, https://c.example" }, "a relay is added at the end, normalized");
    assert.ok("error" in addRelayUrl(setting, "https://b.example/"), "a relay already in the list isn't added twice");
    assert.ok("error" in addRelayUrl(setting, "not a url"), "only http(s) URLs are added");
    assert.ok("error" in addRelayUrl(setting, "https://c.example, https://d.example"), "one relay at a time");
    assert.deepEqual(addRelayUrl("", "https://a.example"), { setting: "https://a.example" });

    assert.equal(removeRelayUrl(setting, "https://a.example"), "https://b.example");
    assert.equal(removeRelayUrl("https://a.example", "https://a.example"), "https://a.example", "the last relay stays");
    assert.equal(makeHomeRelayUrl(setting, "https://b.example"), "https://b.example, https://a.example", "the home relay moves to the front");
    assert.equal(makeHomeRelayUrl(setting, "https://z.example"), setting, "an unknown relay changes nothing");
}

// The status the relay list shows.
{
    const relay = answers => async (url, init = {}) => {
        const path = new URL(url).pathname;
        const answer = answers[path];
        if (answer instanceof Error) throw answer;
        if (path === "/config-check") assert.deepEqual(JSON.parse(init.body), { config: { default: true } }, "the check sends the plugin's config shape");
        return { ok: answer >= 200 && answer < 300, status: answer };
    };
    const status = (answers, options = {}) => setup({ allowed: true, ...options, fetchImpl: relay(answers) }).checkRelay("https://r.example");
    assert.equal(await status({ "/health": 200, "/config-check": 204 }), "ok");
    assert.equal(await status({ "/health": 200, "/config-check": 404 }), "outdated", "a relay without the check predates it");
    assert.equal(await status({ "/health": 200, "/config-check": 400 }), "outdated", "a relay refusing the config shape is older");
    assert.equal(await status({ "/health": 200, "/config-check": 502 }), "unreachable");
    assert.equal(await status({ "/health": new TypeError("Failed to fetch") }), "unreachable");
    assert.equal(await status({ "/health": 200, "/config-check": 204 }, { allowed: false }), "blocked", "Discord refuses hosts Vencord hasn't allowed");
}

console.log("relay setting test passed");
