import { definePluginSettings, Settings } from "@api/Settings";
import { findGroupChildrenByChildId } from "@api/ContextMenu";
import definePlugin, { OptionType } from "@utils/types";
import { findByPropsLazy } from "@webpack";
import { Menu, React, UserStore } from "@webpack/common";

const LOOPBACK = "http://127.0.0.1:35491";
const DISCORD_SECURE_ORIGINS = new Set(["https://discord.com", "https://ptb.discord.com", "https://canary.discord.com"]);
const LOG_PREFIX = "[key-intercept]";
const MOBILE_STATE_KEY = "key-intercept/mobile-loopback-state/v1";
const PANEL_COLLAPSED_KEY = "panel";
const SECTION_COLLAPSED_KEY_PREFIX = "section/";
const RULE_GROUP_COLLAPSED_KEY_PREFIX = "ruleGroup/";
const RULE_COLLAPSED_KEY_PREFIX = "rule/";
const DEVELOPER_MODE_ENABLED = (() => {
    const values: unknown[] = [];
    try {
        const globalScope = globalThis as Record<string, unknown>;
        values.push(globalScope.KEY_INTERCEPT_DEVELOPER_MODE);
        values.push(globalScope.KEY_INTERCEPT_DEBUG_MODE);
    } catch {}
    try {
        values.push(window.localStorage.getItem("key-intercept/developer-mode"));
    } catch {}
    for (const value of values) {
        const normalized = String(value ?? "").trim().toLowerCase();
        if (normalized === "1" || normalized === "true" || normalized === "yes" || normalized === "on") {
            return true;
        }
    }
    return false;
})();
// The installer puts the relay chosen during install here, making it the default of the relay setting.
const INSTALLER_RELAY_URL = "__KEY_INTERCEPT_INSTALLER_RELAY_URL__";
const DEFAULT_RELAY_URL = /^https?:\/\//.test(INSTALLER_RELAY_URL)
    ? INSTALLER_RELAY_URL
    : DEVELOPER_MODE_ENABLED ? "http://127.0.0.1:46001" : "https://kirelay.thomaslower.com";

type Config = {
    rules_end: string;
    gag_end: string;
    pet_end: string;
    pet_amount: number;
    pet_type: number;
    bimbo_end: string;
    horny_end: string;
    bimbo_word_length: number;
    drone_end: string;
    uwu_end: string;
    censored_end: string;
    censored_replacement: string;
    debug: boolean;
    debug_message: string;
    blocked_by_dom: boolean;
    plugin_locked: boolean;
    safeword: string;
    safeword_duration: string;
    safeword_started: string;
    safeword_end: string;
    safeword_stopped: string;
};

type Rule = {
    id: number;
    rule_regex: string;
    rule_replacement: string;
    regex_normalize: boolean;
    enabled: boolean;
    chance_to_apply: number;
    order: number;
    group_id: number;
    actions: RuleAction[];
};

// A config change a rule makes each time it matches, e.g. { target: "gag.timer", op: "add", value: "5m" }.
// listRuleActionFields defines the targets and ruleActionOps the ops for each kind of target.
type RuleAction = {
    target: string;
    op: string;
    value: number | string | null;
    // Unset: the default for the target (see triggersAfterMessage).
    after_message?: boolean;
    // increase: the ceiling, decrease: the floor (same units as the value). Unset: no limit.
    limit?: number;
};

type RuleGroup = {
    id: number;
    name: string;
    timeout_end: string;
    enabled: boolean;
    order: number;
    disabled_at?: string;
};

type WhitelistItem = {
    server_name: string;
    discord_id: string;
};

type ScopeFilterMode = "whitelist" | "blacklist";

type DroneConfig = {
    drone_health: number;
    speech_header: string;
    speech_footer: string;
    action_header: string;
    action_footer: string;
    whisper_header: string;
    whisper_footer: string;
    loud_header: string;
    loud_footer: string;
    drone_term: string;
};

type LocalConfig = {
    config: Config;
    rules: Rule[];
    rules_groups: RuleGroup[];
    whitelist: WhitelistItem[];
    blacklist: WhitelistItem[];
    filter_mode: ScopeFilterMode;
    pet_words: string[];
    censored_words: string[];
    drone_config: DroneConfig;
};

type LoopbackTransportMode = "auto" | "desktop_http" | "in_app_mobile";
type ActiveLoopbackTransport = "desktop_http" | "in_app_mobile";

type MobilePersistedState = {
    owner_discord_id: string;
    config: LocalConfig;
    allowed_editors: string[];
    revision: number;
    last_writer_id: string;
};

type MobileSyncOperation = {
    revision: number;
    editor_id: string;
    config: LocalConfig;
};

type MobileSyncPayload = {
    owner_id: string;
    revision: number;
    last_writer_id: string;
    config: LocalConfig;
    allowed_editors: string[];
    operations: MobileSyncOperation[];
};

type LoopbackConfigUpdatePayload = {
    revision: number;
    config: LocalConfig;
};

const farFuture = "9999-12-31T23:59:59.000Z";
const epoch = "1970-01-01T00:00:00.000Z";

type ModeTimeoutFieldKey =
    | "gag_end"
    | "pet_end"
    | "bimbo_end"
    | "horny_end"
    | "drone_end"
    | "uwu_end"
    | "censored_end";

const modeTimeoutFields: Array<{ key: ModeTimeoutFieldKey; label: string; }> = [
    { key: "gag_end", label: "Gag timeout" },
    { key: "pet_end", label: "Pet timeout" },
    { key: "bimbo_end", label: "Bimbo timeout" },
    { key: "horny_end", label: "Horny timeout" },
    { key: "drone_end", label: "Drone timeout" },
    { key: "uwu_end", label: "UWU timeout" },
    { key: "censored_end", label: "Censored timeout" }
];

const permanentTimestamp = new Date(farFuture).getTime();

const petTypeOptions = [
    { value: 1, label: "puppy" },
    { value: 2, label: "kitty" },
    { value: 3, label: "cow" },
    { value: 4, label: "fox" },
    { value: 5, label: "birb" },
    { value: 6, label: "bee" },
    { value: 7, label: "bun" }
] as const;

const petWordsByType: Record<number, string[]> = {
    1: ["woof", "ruff", "wruff", "arf"],
    2: ["meow", "mrow", "nya", "mreow", "mew"],
    3: ["moo", "mmmooo"],
    4: ["yip", "eeeekkkk", "waaaaaaaahh", "eeeee", "grrrrr", "grr-uff", "eeeek"],
    5: ["tweet", "squark", "chirp", "caw"],
    6: ["bzzzz", "buzz"],
    7: ["squeak", "pyon"]
};

// Added below a message in debug mode; {original} stands for the message before changes.
const DEFAULT_DEBUG_MESSAGE = "(original message: {original})";

const defaultLocalConfig: LocalConfig = {
    config: {
        rules_end: farFuture,
        gag_end: epoch,
        pet_end: epoch,
        pet_amount: 0,
        pet_type: 1,
        bimbo_end: epoch,
        horny_end: epoch,
        bimbo_word_length: 12,
        drone_end: epoch,
        uwu_end: epoch,
        censored_end: epoch,
        censored_replacement: "*",
        debug: false,
        debug_message: DEFAULT_DEBUG_MESSAGE,
        blocked_by_dom: false,
        plugin_locked: false,
        safeword: "",
        safeword_duration: "1h",
        safeword_started: epoch,
        safeword_end: epoch,
        safeword_stopped: epoch
    },
    rules: [],
    rules_groups: [],
    whitelist: [],
    blacklist: [],
    filter_mode: "whitelist",
    pet_words: [...petWordsByType[1]],
    censored_words: [],
    drone_config: {
        drone_health: 100,
        speech_header: "Acknowledged",
        speech_footer: "Compliance complete",
        action_header: "ACTION",
        action_footer: "ACTION COMPLETE",
        whisper_header: "WHISPER",
        whisper_footer: "WHISPER COMPLETE",
        loud_header: "LOUD",
        loud_footer: "LOUD COMPLETE",
        drone_term: "Drone"
    }
};

function cloneDefaultConfig(): LocalConfig {
    return JSON.parse(JSON.stringify(defaultLocalConfig)) as LocalConfig;
}

let interceptConfig: LocalConfig = cloneDefaultConfig();
let activeLoopbackTransport: ActiveLoopbackTransport = "desktop_http";
const fallbackMobileStateByOwner = new Map<string, MobilePersistedState>();
let stopDesktopConfigSync: (() => void) | null = null;
let desktopConfigSyncGeneration = 0;

function currentUser() {
    return UserStore.getCurrentUser();
}

function mergeScopeFilterItems(value: unknown): WhitelistItem[] {
    return Array.isArray(value)
        ? (value as Array<Record<string, unknown>>).map(item => {
            const server_name = typeof item.server_name === "string" ? item.server_name.trim() : "";
            const discord_id = typeof item.discord_id === "string" && /^\d*$/.test(item.discord_id)
                ? item.discord_id
                : "";
            return { server_name, discord_id };
        })
        : [];
}

function createSharedScopeList(whitelist: unknown, blacklist: unknown): WhitelistItem[] {
    const merged = [
        ...mergeScopeFilterItems(whitelist),
        ...mergeScopeFilterItems(blacklist)
    ];
    const seen = new Set<string>();
    return merged.filter(item => {
        const key = `${item.discord_id}::${item.server_name.toLowerCase()}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

function getSharedScopeList(config: Pick<LocalConfig, "whitelist" | "blacklist">): WhitelistItem[] {
    return createSharedScopeList(config.whitelist, config.blacklist);
}

const MessageStore = findByPropsLazy("getMessage", "getMessages");
const MessageActions = findByPropsLazy("editMessage");
const ChannelStore = findByPropsLazy("getChannel", "getDMFromUserId");
const GuildStore = findByPropsLazy("getGuild", "getGuilds");
const SelectedChannelStore = findByPropsLazy("getChannelId");

// Valid, unique ids are kept; the rest (configs from before rules had ids, duplicates) get the next
// free ids in list order, so every client derives the same ids from the same config.
function assignRuleIds(rawIds: unknown[]): number[] {
    const used = new Set<number>();
    const kept = rawIds.map(raw => {
        const id = Number(raw);
        if (!Number.isInteger(id) || id < 1 || used.has(id)) return 0;
        used.add(id);
        return id;
    });
    let nextId = Math.max(0, ...used) + 1;
    return kept.map(id => id || nextId++);
}

function mergeRuleActions(raw: unknown): RuleAction[] {
    if (!Array.isArray(raw)) return [];
    return (raw as Array<Record<string, unknown>>)
        .filter(action => action && typeof action.target === "string" && typeof action.op === "string")
        .map(action => ({
            target: action.target as string,
            op: action.op as string,
            value: typeof action.value === "number" || typeof action.value === "string" ? action.value : null,
            ...(typeof action.after_message === "boolean" ? { after_message: action.after_message } : {}),
            ...(typeof action.limit === "number" && Number.isFinite(action.limit) ? { limit: action.limit } : {})
        }));
}

function mergeLocalConfig(raw: unknown): LocalConfig {
    if (!raw || typeof raw !== "object") return cloneDefaultConfig();

    const asRecord = raw as Record<string, unknown>;
    const nestedConfig = asRecord.config;
    const source = (
        nestedConfig
        && typeof nestedConfig === "object"
        && (
            Array.isArray((nestedConfig as Record<string, unknown>).rules)
            || Array.isArray((nestedConfig as Record<string, unknown>).rules_groups)
            || Array.isArray((nestedConfig as Record<string, unknown>).whitelist)
            || Array.isArray((nestedConfig as Record<string, unknown>).blacklist)
            || typeof (nestedConfig as Record<string, unknown>).filter_mode === "string"
            || "drone_config" in (nestedConfig as Record<string, unknown>)
            || "pet_words" in (nestedConfig as Record<string, unknown>)
            || "censored_words" in (nestedConfig as Record<string, unknown>)
        )
    ) ? nestedConfig as Record<string, unknown> : asRecord;

    const sourceRules = Array.isArray(source.rules) ? source.rules as Array<Record<string, unknown>> : [];
    const ruleIds = assignRuleIds(sourceRules.map(rule => rule.id));
    const mergedRules = sourceRules.map((rule, index) => ({
        id: ruleIds[index],
        rule_regex: typeof rule.rule_regex === "string" ? rule.rule_regex : "",
        rule_replacement: typeof rule.rule_replacement === "string" ? rule.rule_replacement : "",
        regex_normalize: Boolean(rule.regex_normalize),
        enabled: rule.enabled === undefined ? true : Boolean(rule.enabled),
        chance_to_apply: parseNumericInput(String(rule.chance_to_apply ?? "1"), 1, { min: 0, max: 1 }),
        order: parseNumericInput(String(rule.order ?? index), index, { min: 0 }),
        group_id: parseNumericInput(String(rule.group_id ?? 1), 1, { min: 1 }),
        actions: mergeRuleActions(rule.actions)
    }));
    const mergedGroups = Array.isArray(source.rules_groups)
        ? (source.rules_groups as Array<Record<string, unknown>>).map((group, index) => {
            const fallbackTimeout = typeof group.disabled_at === "string" ? group.disabled_at : farFuture;
            return {
                id: parseNumericInput(String(group.id ?? index + 1), index + 1, { min: 1 }),
                name: typeof group.name === "string" ? group.name : `Group ${index + 1}`,
                timeout_end: typeof group.timeout_end === "string" ? group.timeout_end : fallbackTimeout,
                enabled: group.enabled === undefined
                    ? (typeof group.disabled_at === "string" ? Date.parse(group.disabled_at) > Date.now() : true)
                    : Boolean(group.enabled),
                order: parseNumericInput(String(group.order ?? index), index, { min: 0 }),
                disabled_at: typeof group.disabled_at === "string" ? group.disabled_at : undefined
            };
        })
        : [];
    const sharedScopeList = createSharedScopeList(source.whitelist, source.blacklist);
    const mergedFilterMode: ScopeFilterMode = source.filter_mode === "blacklist" ? "blacklist" : "whitelist";

    const mergedConfig = {
        ...defaultLocalConfig.config,
        ...((source.config as Record<string, unknown>) ?? {})
    } as Config;
    // The loopback rejects an empty replacement (400); fall back while the field is being cleared/retyped.
    if (!mergedConfig.censored_replacement) mergedConfig.censored_replacement = defaultLocalConfig.config.censored_replacement;
    if (typeof mergedConfig.debug_message !== "string") mergedConfig.debug_message = DEFAULT_DEBUG_MESSAGE;
    if (typeof mergedConfig.plugin_locked !== "boolean") mergedConfig.plugin_locked = false;
    for (const key of ["safeword", "safeword_duration", "safeword_started", "safeword_end", "safeword_stopped"] as const) {
        if (typeof mergedConfig[key] !== "string") mergedConfig[key] = defaultLocalConfig.config[key];
    }

    return {
        config: mergedConfig,
        rules: mergedRules,
        rules_groups: mergedGroups,
        whitelist: sharedScopeList,
        blacklist: sharedScopeList,
        filter_mode: mergedFilterMode,
        pet_words: Array.isArray(source.pet_words) ? (source.pet_words as string[]) : [],
        censored_words: Array.isArray(source.censored_words) ? (source.censored_words as string[]) : [],
        drone_config: {
            ...defaultLocalConfig.drone_config,
            ...((source.drone_config as Record<string, unknown>) ?? {})
        } as DroneConfig
    };
}

// Three-way merge of an edited config onto a newer one: what the editor changed since `base` wins,
// everything else comes from `theirs` (so changes made elsewhere meanwhile, e.g. by rule actions,
// survive). Objects merge per key; lists of items with an id (rules, groups) per item; any other
// value or list is one unit, and when both sides changed it, the edit wins.
function mergeConfigEdits(base: unknown, mine: unknown, theirs: unknown): unknown {
    const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
    if (same(mine, base)) return theirs;
    if (same(theirs, base) || same(mine, theirs)) return mine;
    const isRecord = (value: unknown): value is Record<string, unknown> =>
        !!value && typeof value === "object" && !Array.isArray(value);
    const hasIds = (value: unknown): value is { id: number; }[] =>
        Array.isArray(value) && value.every(item => isRecord(item) && typeof item.id === "number");
    if (isRecord(base) && isRecord(mine) && isRecord(theirs)) {
        const merged: Record<string, unknown> = {};
        for (const key of new Set([...Object.keys(theirs), ...Object.keys(mine)])) {
            const value = mergeConfigEdits(base[key], mine[key], theirs[key]);
            if (value !== undefined) merged[key] = value;
        }
        return merged;
    }
    if (hasIds(base) && hasIds(mine) && hasIds(theirs)) {
        const byId = (items: { id: number; }[]) => new Map(items.map(item => [item.id, item]));
        const baseItems = byId(base);
        const theirItems = byId(theirs);
        const merged: unknown[] = [];
        for (const item of mine) {
            const value = mergeConfigEdits(baseItems.get(item.id), item, theirItems.get(item.id));
            // Removed elsewhere and not changed here: stays removed.
            if (value !== undefined) merged.push(value);
        }
        const mineIds = new Set(mine.map(item => item.id));
        for (const item of theirs) {
            // Added elsewhere; one that is in `base` but not in `mine` was removed here.
            if (!mineIds.has(item.id) && !baseItems.has(item.id)) merged.push(item);
        }
        return merged;
    }
    return mine;
}

function getPetWordsForType(petType: number, fallback: string[] = []): string[] {
    return petWordsByType[petType] ?? fallback;
}

function configLogSummary(config: LocalConfig) {
    return {
        rules: config.rules.length,
        groups: config.rules_groups.length,
        whitelist: config.whitelist.length,
        blacklist: config.blacklist.length,
        filterMode: config.filter_mode,
        petAmount: config.config.pet_amount,
        petType: config.config.pet_type,
        timeouts: {
            gag_end: config.config.gag_end,
            pet_end: config.config.pet_end,
            bimbo_end: config.config.bimbo_end,
            horny_end: config.config.horny_end,
            drone_end: config.config.drone_end,
            uwu_end: config.config.uwu_end,
            censored_end: config.config.censored_end
        },
        drone: {
            drone_health: config.drone_config.drone_health,
            drone_term: config.drone_config.drone_term
        }
    };
}

// The config's plugin lock is Vencord's `required`: a locked plugin can't be turned off and starts
// even if it was. Vencord decides that before the config loads, so the lock is also kept in this
// plugin's Vencord settings and read from there when the plugin is defined.
function applyPluginLock(config: LocalConfig) {
    const locked = config.config.plugin_locked === true;
    plugin.required = locked;
    if (settings.store.pluginLocked !== locked) settings.store.pluginLocked = locked;
}

async function readLocalConfig(): Promise<LocalConfig> {
    const userId = currentUser().id;
    const payload = activeLoopbackTransport === "desktop_http"
        ? await readDesktopLoopbackConfig(userId)
        : readInAppLoopbackConfig(userId);
    interceptConfig = payload;
    applyPluginLock(payload);
    return payload;
}

async function saveLocalConfig(userId: string, config: LocalConfig) {
    if (activeLoopbackTransport === "desktop_http") {
        await saveDesktopLoopbackConfig(userId, config);
        const refreshed = await readDesktopLoopbackConfig(userId);
        interceptConfig = refreshed;
        applyPluginLock(refreshed);
        return refreshed;
    } else {
        await saveInAppLoopbackConfig(userId, config);
        await syncInAppLoopback(homeRelayUrl(), userId).catch(() => {});
        const refreshed = readInAppLoopbackConfig(userId);
        interceptConfig = refreshed;
        applyPluginLock(refreshed);
        return refreshed;
    }
}

async function getAllowedEditors(requesterId: string) {
    if (activeLoopbackTransport === "in_app_mobile") {
        return { allowed_editors: readMobileState(requesterId).allowed_editors.slice().sort() };
    }
    const response = await fetch(`${LOOPBACK}/allowed-editors`, {
        cache: "no-store"
    });
    if (!response.ok) throw new Error(`Failed loading editors: ${response.status}`);
    return response.json() as Promise<{ allowed_editors: string[] }>;
}

async function addAllowedEditor(requesterId: string, editorId: string) {
    if (activeLoopbackTransport === "in_app_mobile") {
        addInAppAllowedEditor(requesterId, editorId);
        await uploadMobileSnapshot(homeRelayUrl(), requesterId);
        return;
    }
    const response = await fetch(`${LOOPBACK}/allowed-editors`, {
        method: "POST",
        headers: {
            "content-type": "application/json",
            "x-discord-user-id": requesterId
        },
        body: JSON.stringify({ editor_id: editorId })
    });

    if (!response.ok) throw new Error(`Failed adding editor: ${response.status}`);
}

async function removeAllowedEditor(requesterId: string, editorId: string) {
    if (activeLoopbackTransport === "in_app_mobile") {
        removeInAppAllowedEditor(requesterId, editorId);
        await uploadMobileSnapshot(homeRelayUrl(), requesterId);
        return;
    }
    const response = await fetch(`${LOOPBACK}/allowed-editors/${encodeURIComponent(editorId)}`, {
        method: "DELETE",
        headers: {
            "x-discord-user-id": requesterId
        }
    });

    if (!response.ok) throw new Error(`Failed removing editor: ${response.status}`);
}

async function readDesktopLoopbackConfig(userId: string): Promise<LocalConfig> {
    const response = await fetch(`${LOOPBACK}/config`, {
        cache: "no-store",
        headers: {
            "x-discord-user-id": userId
        }
    });
    if (!response.ok) throw new Error(`Failed reading local config: ${response.status}`);
    return mergeLocalConfig(await response.json());
}

async function waitDesktopLoopbackConfigUpdate(
    userId: string,
    afterRevision: number,
): Promise<LoopbackConfigUpdatePayload | null> {
    const response = await fetch(
        `${LOOPBACK}/config/updates?requester_id=${encodeURIComponent(userId)}&after_revision=${Math.max(0, Math.floor(afterRevision))}&timeout_ms=25000`,
        {
            cache: "no-store"
        },
    );
    if (response.status === 204) return null;
    if (!response.ok) throw new Error(`Failed watching local config: ${response.status}`);
    const payload = await response.json() as LoopbackConfigUpdatePayload;
    return {
        revision: Number.isFinite(payload?.revision) ? payload.revision : afterRevision,
        config: mergeLocalConfig(payload?.config),
    };
}

function waitMs(ms: number) {
    return new Promise<void>(resolve => setTimeout(resolve, ms));
}

// The Discord account the PC's loopback belongs to. Its config only changes that account's
// messages: other accounts logged in to this Discord (an account switch, an allowed editor)
// send theirs unchanged.
let loopbackOwnerId = "";

async function readLoopbackOwner(): Promise<string> {
    const response = await fetch(`${LOOPBACK}/owner`, { cache: "no-store" });
    if (!response.ok) throw new Error(`Failed loading the loopback owner: ${response.status}`);
    const { owner_discord_id } = await response.json() as { owner_discord_id: unknown };
    return normalizeDiscordId(owner_discord_id);
}

function isLoopbackOwnerLoggedIn(): boolean {
    if (activeLoopbackTransport !== "desktop_http") return true;
    const userId = currentUser()?.id;
    return Boolean(userId) && userId === loopbackOwnerId;
}

// On start and whenever Discord (re)connects, which includes switching accounts.
async function loadForCurrentAccount() {
    await configureLoopbackTransport();
    const userId = currentUser().id;
    if (activeLoopbackTransport === "in_app_mobile") {
        await syncInAppLoopback(homeRelayUrl(), userId).catch(() => {});
        await uploadMobileSnapshot(homeRelayUrl(), userId).catch(() => {});
    } else {
        loopbackOwnerId = await readLoopbackOwner();
        if (!isLoopbackOwnerLoggedIn()) {
            stopDesktopConfigBackgroundSync();
            console.info(`${LOG_PREFIX} logged in as ${userId}, not the loopback owner: messages go out unchanged`);
            return;
        }
    }
    await readLocalConfig();
    startDesktopConfigBackgroundSync();
}

function stopDesktopConfigBackgroundSync() {
    desktopConfigSyncGeneration += 1;
    if (stopDesktopConfigSync) {
        stopDesktopConfigSync();
        stopDesktopConfigSync = null;
    }
}

function startDesktopConfigBackgroundSync() {
    stopDesktopConfigBackgroundSync();
    if (activeLoopbackTransport !== "desktop_http") return;
    const userId = currentUser()?.id;
    if (!userId) return;
    const runId = desktopConfigSyncGeneration;
    let stopped = false;
    stopDesktopConfigSync = () => {
        stopped = true;
    };
    let lastRevision = -1;
    void (async () => {
        while (!stopped && runId === desktopConfigSyncGeneration) {
            try {
                const update = await waitDesktopLoopbackConfigUpdate(userId, lastRevision);
                if (!update) continue;
                lastRevision = Math.max(lastRevision, Math.floor(update.revision));
                interceptConfig = update.config;
                applyPluginLock(update.config);
            } catch (err) {
                console.warn(`${LOG_PREFIX} config watch failed`, err);
                await waitMs(2000);
            }
        }
    })();
}

async function saveDesktopLoopbackConfig(userId: string, config: LocalConfig) {
    const response = await fetch(`${LOOPBACK}/config`, {
        method: "PUT",
        headers: {
            "content-type": "application/json",
            "x-discord-user-id": userId
        },
        body: JSON.stringify({ config })
    });
    if (!response.ok) throw new Error(`Failed saving local config: ${response.status}`);
}

function isDiscordId(value: string): boolean {
    return /^\d+$/.test(value);
}

function normalizeDiscordId(value: unknown): string {
    const normalized = String(value ?? "").trim();
    return isDiscordId(normalized) ? normalized : "";
}

function resolveSessionUserId(props: any): string {
    const candidates = [
        currentUser()?.id,
        props?.currentUserId,
        props?.viewerId,
        props?.requesterId,
        props?.account?.id
    ];
    for (const candidate of candidates) {
        const normalized = normalizeDiscordId(candidate);
        if (normalized) return normalized;
    }
    return "";
}

function getStorageBackend() {
    try {
        if (typeof window !== "undefined" && window.localStorage) return window.localStorage;
    } catch {
        // ignore
    }
    return null;
}

function readMobileState(ownerId: string): MobilePersistedState {
    const key = `${MOBILE_STATE_KEY}:${ownerId}`;
    const storage = getStorageBackend();
    const fallback = fallbackMobileStateByOwner.get(ownerId);
    if (!storage) {
        return fallback ?? {
            owner_discord_id: ownerId,
            config: cloneDefaultConfig(),
            allowed_editors: [],
            revision: 0,
            last_writer_id: ownerId
        };
    }

    const raw = storage.getItem(key);
    if (!raw) {
        const fresh: MobilePersistedState = {
            owner_discord_id: ownerId,
            config: cloneDefaultConfig(),
            allowed_editors: [],
            revision: 0,
            last_writer_id: ownerId
        };
        storage.setItem(key, JSON.stringify(fresh));
        return fresh;
    }

    try {
        const parsed = JSON.parse(raw) as Partial<MobilePersistedState>;
        const normalized: MobilePersistedState = {
            owner_discord_id: typeof parsed.owner_discord_id === "string" ? parsed.owner_discord_id : ownerId,
            config: mergeLocalConfig(parsed.config),
            allowed_editors: Array.isArray(parsed.allowed_editors)
                ? parsed.allowed_editors.filter((id): id is string => typeof id === "string" && isDiscordId(id))
                : [],
            revision: Number.isFinite(parsed.revision) ? Math.max(0, Math.floor(parsed.revision as number)) : 0,
            last_writer_id: typeof parsed.last_writer_id === "string" && isDiscordId(parsed.last_writer_id)
                ? parsed.last_writer_id
                : ownerId
        };
        return normalized;
    } catch {
        return {
            owner_discord_id: ownerId,
            config: cloneDefaultConfig(),
            allowed_editors: [],
            revision: 0,
            last_writer_id: ownerId
        };
    }
}

function writeMobileState(state: MobilePersistedState) {
    const config = mergeLocalConfig(state.config);
    config.config = withSafewordKept(
        readMobileState(state.owner_discord_id).config.config,
        config.config,
        !isDiscordId(state.last_writer_id) || state.last_writer_id === state.owner_discord_id
    );
    const normalized: MobilePersistedState = {
        owner_discord_id: state.owner_discord_id,
        config,
        allowed_editors: state.allowed_editors.filter(isDiscordId),
        revision: Math.max(0, Math.floor(state.revision)),
        last_writer_id: isDiscordId(state.last_writer_id) ? state.last_writer_id : state.owner_discord_id
    };
    fallbackMobileStateByOwner.set(normalized.owner_discord_id, normalized);
    const storage = getStorageBackend();
    if (storage) {
        storage.setItem(`${MOBILE_STATE_KEY}:${normalized.owner_discord_id}`, JSON.stringify(normalized));
    }
}

function readInAppLoopbackConfig(ownerId: string): LocalConfig {
    return mergeLocalConfig(readMobileState(ownerId).config);
}

async function saveInAppLoopbackConfig(ownerId: string, config: LocalConfig) {
    const state = readMobileState(ownerId);
    const normalizedConfig = mergeLocalConfig(config);
    writeMobileState({
        ...state,
        config: normalizedConfig,
        revision: state.revision + 1,
        last_writer_id: ownerId
    });
    await uploadMobileSnapshot(homeRelayUrl(), ownerId);
}

function addInAppAllowedEditor(ownerId: string, editorId: string) {
    if (!isDiscordId(editorId)) throw new Error("editor_id must be numeric");
    const state = readMobileState(ownerId);
    const nextEditors = new Set(state.allowed_editors);
    nextEditors.add(editorId);
    writeMobileState({
        ...state,
        allowed_editors: [...nextEditors],
        revision: state.revision + 1,
        last_writer_id: ownerId
    });
}

function removeInAppAllowedEditor(ownerId: string, editorId: string) {
    const state = readMobileState(ownerId);
    const nextEditors = state.allowed_editors.filter(id => id !== editorId);
    writeMobileState({
        ...state,
        allowed_editors: nextEditors,
        revision: state.revision + 1,
        last_writer_id: ownerId
    });
}

function isLoopbackHostname(hostname: string): boolean {
    return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1";
}

function isMobileRuntime(): boolean {
    if (typeof navigator === "undefined") return false;
    return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent ?? "");
}

async function configureLoopbackTransport() {
    const configured = settings.store.loopbackTransportMode as LoopbackTransportMode;
    if (configured === "desktop_http" || configured === "in_app_mobile") {
        activeLoopbackTransport = configured;
        return;
    }
    activeLoopbackTransport = isMobileRuntime() ? "in_app_mobile" : "desktop_http";
}

function relayBaseUrl(relayUrl: string): string {
    const trimmed = relayUrl.trim();
    try {
        const parsed = new URL(trimmed);
        if (
            typeof window !== "undefined"
            && DISCORD_SECURE_ORIGINS.has(window.location.origin)
            && parsed.protocol === "http:"
            && !isLoopbackHostname(parsed.hostname)
        ) {
            parsed.protocol = "https:";
        }
        return parsed.toString().replace(/\/$/, "");
    } catch {
        return trimmed.replace(/\/$/, "");
    }
}

// The http(s) relays in the relay setting (separated by commas or spaces), in order, without
// duplicates. The first is the home relay, where a phone without a loopback keeps its config.
function relayUrls(setting: string): string[] {
    const urls = String(setting ?? "").split(/[\s,]+/).filter(Boolean).map(relayBaseUrl).filter(url => {
        try {
            const { protocol } = new URL(url);
            return protocol === "https:" || protocol === "http:";
        } catch {
            return false;
        }
    });
    return [...new Set(urls)];
}

function homeRelayUrl(): string {
    return relayUrls(settings.store.relayUrl)[0] ?? "";
}

// The edits the relay list in the plugin settings makes to the relay setting. Adding returns an
// error to show instead when the input isn't one new relay. The last relay can't be removed: the
// loopback needs at least one.
function addRelayUrl(setting: string, input: string): { setting: string; } | { error: string; } {
    const urls = relayUrls(setting);
    const added = relayUrls(input);
    if (added.length !== 1) return { error: "Enter one http(s) relay URL" };
    if (urls.includes(added[0])) return { error: "That relay is already in the list" };
    return { setting: [...urls, added[0]].join(", ") };
}

function removeRelayUrl(setting: string, url: string): string {
    const urls = relayUrls(setting);
    const kept = urls.filter(other => other !== url);
    return (kept.length > 0 ? kept : urls).join(", ");
}

function makeHomeRelayUrl(setting: string, url: string): string {
    const urls = relayUrls(setting);
    return (urls.includes(url) ? [url, ...urls.filter(other => other !== url)] : urls).join(", ");
}

type RelayStatus = "blocked" | "unreachable" | "outdated" | "ok";

// What the relay list shows for a relay. Discord only connects to hosts Vencord allows ("blocked"
// until then). A relay that answers but has no config check, or refuses this plugin's config
// shape, is on an older version and would refuse edits.
async function checkRelay(url: string): Promise<RelayStatus> {
    const csp = VencordNative?.csp;
    if (csp && !isLoopbackHostname(new URL(url).hostname) && !await csp.isDomainAllowed(url, ["connect-src"])) {
        return "blocked";
    }
    try {
        const health = await fetch(`${url}/health`, { signal: AbortSignal.timeout(5000) });
        if (!health.ok) return "unreachable";
        const check = await fetch(`${url}/config-check`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ config: cloneDefaultConfig() }),
            signal: AbortSignal.timeout(5000)
        });
        if (check.ok) return "ok";
        return [400, 404, 405].includes(check.status) ? "outdated" : "unreachable";
    } catch {
        return "unreachable";
    }
}

// The relay that last answered for each user, tried first next time.
const relayByUser = new Map<string, string>();

// Runs a request for someone else's config on each relay in turn until one knows them: a 404 means
// that relay doesn't, and an unreachable relay (or one whose peer for them is gone) is skipped. A
// 400 is a relay that can't take the request, say one on an older version refusing a config with
// newer fields; it is refused before reaching their loopback, so the next relay is tried. Any other
// answer, a 403 say, comes from their relay and is final.
async function onUserRelay<T>(userId: string, request: (relayUrl: string) => Promise<T>): Promise<T> {
    const urls = relayUrls(settings.store.relayUrl);
    const known = relayByUser.get(userId);
    const ordered = known && urls.includes(known) ? [known, ...urls.filter(url => url !== known)] : urls;
    let rejected: unknown = null;
    let unavailable: unknown = null;
    let notFound: unknown = null;
    for (const url of ordered) {
        try {
            const result = await request(url);
            relayByUser.set(userId, url);
            return result;
        } catch (err) {
            const status = parseErrorStatusCode(err);
            if (status === 404) {
                notFound ??= err;
            } else if (status === 400) {
                rejected ??= err;
            } else if (status === null || status >= 500) {
                unavailable ??= err;
            } else {
                relayByUser.set(userId, url);
                throw err;
            }
        }
    }
    if (rejected ?? unavailable ?? notFound) throw rejected ?? unavailable ?? notFound;
    throw Object.assign(new Error("No relay set: 404"), { status: 404 });
}

// The relay setting is all it takes to choose the relays: Discord is asked to allow connections to
// each (Vencord shows a confirmation, then Discord needs a restart), and the loopback is told to
// register with all of them, so others reach this user's config through any of them.
async function applyRelaySetting(setting: string) {
    const urls = relayUrls(setting);
    if (urls.length === 0) return;

    const csp = VencordNative?.csp;
    for (const url of urls) {
        const { hostname, host } = new URL(url);
        if (csp && !isLoopbackHostname(hostname) && !await csp.isDomainAllowed(url, ["connect-src"])) {
            const result = await csp.requestAddOverride(url, ["connect-src"], "Key Intercept");
            console.info(`${LOG_PREFIX} relay permission for ${host}: ${result}`);
        }
    }

    if (activeLoopbackTransport !== "desktop_http") return;
    const response = await fetch(`${LOOPBACK}/relay`, {
        method: "PUT",
        headers: {
            "content-type": "application/json",
            "x-discord-user-id": currentUser().id
        },
        body: JSON.stringify({ relay_urls: urls })
    });
    if (!response.ok) throw new Error(`Failed switching the loopback to ${urls.join(", ")}: ${response.status}`);
}

let relaySettingTimer: ReturnType<typeof setTimeout> | undefined;

// The setting changes on every keystroke; act once typing has paused.
function scheduleApplyRelaySetting() {
    clearTimeout(relaySettingTimer);
    relaySettingTimer = setTimeout(() => {
        applyRelaySetting(settings.store.relayUrl)
            .catch(err => console.warn(`${LOG_PREFIX} applying the relay setting failed`, err));
    }, 1500);
}

async function pushRemoteConfig(
    relayUrl: string,
    editorId: string,
    targetUserId: string,
    config: LocalConfig,
    expectedRevision?: number,
    source: "auto" | "pc" | "mobile" = "auto"
): Promise<number | null> {
    const normalizedEditorId = normalizeDiscordId(editorId);
    const normalizedTargetUserId = normalizeDiscordId(targetUserId);
    if (!normalizedEditorId || !normalizedTargetUserId) {
        const err = new Error("Relay update failed: 400") as Error & { status?: number };
        err.status = 400;
        throw err;
    }
    const sourceQuery = source === "auto" ? "" : `?source=${encodeURIComponent(source)}`;
    const response = await fetch(`${relayBaseUrl(relayUrl)}/users/${normalizedTargetUserId}/config${sourceQuery}`, {
        method: "PUT",
        headers: {
            "content-type": "application/json"
        },
        body: JSON.stringify({
            editor_id: normalizedEditorId,
            config,
            expected_revision: Number.isFinite(expectedRevision) ? expectedRevision : null
        })
    });

    if (!response.ok) {
        const payload = await response.json().catch(() => null) as { error?: unknown } | null;
        const detail = payload?.error ? ` (${String(payload.error)})` : "";
        throw new Error(`Relay update failed: ${response.status}${detail}`);
    }
    // A phone's snapshot answers with its new revision; a PC answers without a body.
    const payload = await response.json().catch(() => null) as { revision?: unknown } | null;
    return typeof payload?.revision === "number" ? payload.revision : null;
}

function deriveRelayConfigReadStatus(status: number, payload: unknown): number {
    if (status !== 502 || !payload || typeof payload !== "object") return status;
    const error = (payload as { error?: unknown }).error;
    const match = /target returned status (\d{3})/.exec(String(error ?? ""));
    if (!match) return status;
    const parsed = Number(match[1]);
    return Number.isFinite(parsed) ? parsed : status;
}

function parseErrorStatusCode(error: unknown): number | null {
    const status = Number((error as { status?: unknown })?.status);
    if (Number.isFinite(status)) return status;
    const message = String((error as { message?: unknown })?.message ?? error ?? "");
    const match = /(?:failed|status)\D+(\d{3})/i.exec(message);
    if (!match) return null;
    const parsed = Number(match[1]);
    return Number.isFinite(parsed) ? parsed : null;
}

function formatConfigAccessError(error: unknown, targetUserId: string): string {
    const status = parseErrorStatusCode(error);
    if (status === 403) return "You do not have access to this user's config.";
    if (status === 404) return "This user is not using Key Intercept.";
    if (status === 400) return "This config request was invalid. Please try again.";
    if (status === 409) return "This config changed elsewhere. Reload and try again.";
    if (status === 429) return "Too many requests. Please wait and try again.";
    if (status !== null && status >= 500) return "Key Intercept relay is unavailable right now. Please try again later.";
    if (status !== null) return `Unable to load ${targetUserId}'s profile config (error ${status}).`;
    return "Unable to load this profile config.";
}

function getIdentityValidationError(requesterId: string, targetUserId: string, isOwnProfile: boolean): string | null {
    if (!isDiscordId(requesterId)) {
        return "Unable to determine your Discord account for this session. Close and reopen the profile, then try again.";
    }
    if (!isOwnProfile && !isDiscordId(targetUserId)) {
        return "Unable to determine the viewed profile. Reopen the target profile and try again.";
    }
    return null;
}

async function readRemoteConfig(
    relayUrl: string,
    requesterId: string,
    targetUserId: string,
    source: "auto" | "pc" | "mobile" = "auto"
): Promise<{ config: LocalConfig; revision: number | null; }> {
    const normalizedRequesterId = normalizeDiscordId(requesterId);
    const normalizedTargetUserId = normalizeDiscordId(targetUserId);
    if (!normalizedRequesterId || !normalizedTargetUserId) {
        console.warn(`${LOG_PREFIX} readRemoteConfig:invalid_ids`, { requesterId, targetUserId });
        const err = new Error("Relay config read failed: 400") as Error & { status?: number };
        err.status = 400;
        throw err;
    }
    console.info(`${LOG_PREFIX} readRemoteConfig:start`, {
        requesterId: normalizedRequesterId,
        targetUserId: normalizedTargetUserId,
        relayUrl: relayBaseUrl(relayUrl)
    });
    const sourceQuery = source === "auto" ? "" : `&source=${encodeURIComponent(source)}`;
    const profileStateUrl = `${relayBaseUrl(relayUrl)}/users/${normalizedTargetUserId}/profile-state?requester_id=${encodeURIComponent(normalizedRequesterId)}${sourceQuery}`;
    const legacyConfigUrl = `${relayBaseUrl(relayUrl)}/users/${normalizedTargetUserId}/config?requester_id=${encodeURIComponent(normalizedRequesterId)}${sourceQuery}`;
    let response = await fetch(profileStateUrl, { cache: "no-store" });
    let endpoint = "profile-state";
    let fallbackSourceStatus: number | null = null;
    if (!response.ok) {
        fallbackSourceStatus = response.status;
        response = await fetch(legacyConfigUrl, { cache: "no-store" });
        endpoint = "legacy-config";
    }
    if (!response.ok) {
        let payload: unknown = null;
        try {
            payload = await response.json();
        } catch {}
        const status = deriveRelayConfigReadStatus(response.status, payload);
        console.error(`${LOG_PREFIX} readRemoteConfig:failed`, {
            requesterId: normalizedRequesterId,
            targetUserId: normalizedTargetUserId,
            status,
            relayStatus: response.status,
            fallbackSourceStatus,
            endpoint
        });
        const err = new Error(`Relay config read failed: ${status}`) as Error & { status?: number };
        err.status = status;
        throw err;
    }
    const body = await response.json();
    const payload = mergeLocalConfig(body);
    // Only a phone's snapshot has a revision the relay checks on save; a PC's is reported as 0.
    const revision = body?.source === "mobile" && typeof body.revision === "number" ? body.revision : null;
    console.info(`${LOG_PREFIX} readRemoteConfig:success`, {
        requesterId: normalizedRequesterId,
        targetUserId: normalizedTargetUserId,
        revision,
        summary: configLogSummary(payload)
    });
    return { config: payload, revision };
}

// What the editor knows of a remote config: `base` is what its current edits started from,
// `config` and `revision` the latest version seen on the relay (revision null: not checked).
type RemoteConfigState = { userId: string; base: LocalConfig; config: LocalConfig; revision: number | null; };

// Saves an edit to someone else's config. With a known revision the relay refuses the save if the
// config changed meanwhile (say a rule action on their phone); the edit is then merged onto the
// newer version and saved again, so neither side's change is lost.
async function pushRemoteConfigEdits(
    relayUrl: string,
    editorId: string,
    edited: LocalConfig,
    known: RemoteConfigState,
    source: "auto" | "pc" | "mobile"
): Promise<RemoteConfigState> {
    let latest = known;
    for (let attempt = 1; ; attempt++) {
        const config = withoutDanglingRuleActions(mergeLocalConfig(mergeConfigEdits(latest.base, edited, latest.config)));
        try {
            const revision = await pushRemoteConfig(relayUrl, editorId, known.userId, config, latest.revision ?? undefined, source);
            return { userId: known.userId, base: edited, config, revision };
        } catch (err) {
            if (parseErrorStatusCode(err) !== 409 || latest.revision === null || attempt >= 3) throw err;
            const fresh = await readRemoteConfig(relayUrl, editorId, known.userId, source);
            latest = { ...latest, config: fresh.config, revision: fresh.revision };
        }
    }
}

async function requestRemoteAccess(relayUrl: string, requesterId: string, targetUserId: string) {
    const normalizedRequesterId = normalizeDiscordId(requesterId);
    const normalizedTargetUserId = normalizeDiscordId(targetUserId);
    if (!normalizedRequesterId || !normalizedTargetUserId) {
        console.warn(`${LOG_PREFIX} requestRemoteAccess:invalid_ids`, { requesterId, targetUserId });
        const err = new Error("Relay access request failed: 400") as Error & { status?: number };
        err.status = 400;
        throw err;
    }
    console.info(`${LOG_PREFIX} requestRemoteAccess:start`, {
        requesterId: normalizedRequesterId,
        targetUserId: normalizedTargetUserId,
        relayUrl: relayBaseUrl(relayUrl)
    });
    const response = await fetch(`${relayBaseUrl(relayUrl)}/users/${normalizedTargetUserId}/access-requests`, {
        method: "POST",
        headers: {
            "content-type": "application/json"
        },
        body: JSON.stringify({ requester_id: normalizedRequesterId })
    });
    if (!response.ok) {
        console.error(`${LOG_PREFIX} requestRemoteAccess:failed`, {
            requesterId: normalizedRequesterId,
            targetUserId: normalizedTargetUserId,
            status: response.status
        });
        throw new Error(`Relay access request failed: ${response.status}`);
    }
    console.info(`${LOG_PREFIX} requestRemoteAccess:success`, {
        requesterId: normalizedRequesterId,
        targetUserId: normalizedTargetUserId,
        status: response.status
    });
}

async function getAccessRequests(relayUrl: string, ownerId: string) {
    const normalizedOwnerId = normalizeDiscordId(ownerId);
    if (!normalizedOwnerId) {
        const err = new Error("Failed loading access requests: 400") as Error & { status?: number };
        err.status = 400;
        throw err;
    }
    const response = await fetch(
        `${relayBaseUrl(relayUrl)}/users/${normalizedOwnerId}/access-requests?requester_id=${encodeURIComponent(normalizedOwnerId)}`,
        { cache: "no-store" }
    );
    if (!response.ok) throw new Error(`Failed loading access requests: ${response.status}`);
    return response.json() as Promise<{ requests: string[] }>;
}

// Which relays hold each pending request: a request reaches this account through whichever of its
// relays the requester found it on, and is answered there.
const accessRequestRelays = new Map<string, string[]>();

async function getAllAccessRequests(ownerId: string) {
    const urls = relayUrls(settings.store.relayUrl);
    const results = await Promise.allSettled(urls.map(url => getAccessRequests(url, ownerId)));
    accessRequestRelays.clear();
    results.forEach((result, index) => {
        if (result.status !== "fulfilled") return;
        for (const requesterId of result.value.requests) {
            accessRequestRelays.set(requesterId, [...accessRequestRelays.get(requesterId) ?? [], urls[index]]);
        }
    });
    return { requests: [...accessRequestRelays.keys()] };
}

async function answerAccessRequest(
    ownerId: string,
    requesterId: string,
    answer: (relayUrl: string, ownerId: string, requesterId: string) => Promise<void>
) {
    for (const url of accessRequestRelays.get(requesterId) ?? [homeRelayUrl()]) {
        await answer(url, ownerId, requesterId);
    }
}

async function approveAccessRequest(relayUrl: string, ownerId: string, requesterId: string) {
    const normalizedOwnerId = normalizeDiscordId(ownerId);
    const normalizedRequesterId = normalizeDiscordId(requesterId);
    if (!normalizedOwnerId || !normalizedRequesterId) {
        const err = new Error("Failed approving access request: 400") as Error & { status?: number };
        err.status = 400;
        throw err;
    }
    const response = await fetch(
        `${relayBaseUrl(relayUrl)}/users/${normalizedOwnerId}/access-requests/${encodeURIComponent(normalizedRequesterId)}/approve`,
        {
            method: "POST",
            headers: {
                "content-type": "application/json"
            },
            body: JSON.stringify({ owner_id: normalizedOwnerId })
        }
    );
    if (!response.ok) throw new Error(`Failed approving access request: ${response.status}`);
}

async function denyAccessRequest(relayUrl: string, ownerId: string, requesterId: string) {
    const normalizedOwnerId = normalizeDiscordId(ownerId);
    const normalizedRequesterId = normalizeDiscordId(requesterId);
    if (!normalizedOwnerId || !normalizedRequesterId) {
        const err = new Error("Failed denying access request: 400") as Error & { status?: number };
        err.status = 400;
        throw err;
    }
    const response = await fetch(
        `${relayBaseUrl(relayUrl)}/users/${normalizedOwnerId}/access-requests/${encodeURIComponent(normalizedRequesterId)}?requester_id=${encodeURIComponent(normalizedOwnerId)}`,
        { method: "DELETE" }
    );
    if (!response.ok) throw new Error(`Failed denying access request: ${response.status}`);
}

async function uploadMobileSnapshot(relayUrl: string, ownerId: string) {
    if (!relayUrl?.trim()) return;
    const state = readMobileState(ownerId);
    const response = await fetch(`${relayBaseUrl(relayUrl)}/users/${ownerId}/mobile/snapshot`, {
        method: "POST",
        headers: {
            "content-type": "application/json"
        },
        body: JSON.stringify({
            owner_id: ownerId,
            revision: state.revision,
            last_writer_id: state.last_writer_id,
            config: state.config,
            allowed_editors: state.allowed_editors
        })
    });
    if (!response.ok && response.status !== 404) {
        throw new Error(`Mobile snapshot sync failed: ${response.status}`);
    }
}

async function syncInAppLoopback(relayUrl: string, ownerId: string) {
    if (!relayUrl?.trim()) return;
    const local = readMobileState(ownerId);
    const response = await fetch(
        `${relayBaseUrl(relayUrl)}/users/${ownerId}/mobile/sync?requester_id=${encodeURIComponent(ownerId)}&after_revision=${local.revision}`,
        { cache: "no-store" }
    );
    if (response.status === 404) {
        await uploadMobileSnapshot(relayUrl, ownerId);
        return;
    }
    if (response.status === 204) return;
    if (!response.ok) throw new Error(`Mobile relay sync failed: ${response.status}`);
    const payload = await response.json() as MobileSyncPayload;
    const relayRevision = Number.isFinite(payload.revision) ? payload.revision : local.revision;
    const relayConfig = mergeLocalConfig(payload.config);
    const localConfig = mergeLocalConfig(local.config);
    const configChanged = JSON.stringify(relayConfig) !== JSON.stringify(localConfig);
    const relayEditors = Array.isArray(payload.allowed_editors) ? payload.allowed_editors.filter(isDiscordId).sort() : [];
    const localEditors = Array.isArray(local.allowed_editors) ? local.allowed_editors.filter(isDiscordId).sort() : [];
    const editorsChanged = relayEditors.length !== localEditors.length
        || relayEditors.some((editorId, index) => editorId !== localEditors[index]);
    if (relayRevision <= local.revision && !configChanged && !editorsChanged) return;
    writeMobileState({
        owner_discord_id: ownerId,
        config: relayRevision > local.revision || configChanged ? relayConfig : localConfig,
        allowed_editors: Array.isArray(payload.allowed_editors) ? payload.allowed_editors.filter(isDiscordId) : local.allowed_editors,
        revision: Math.max(local.revision, relayRevision),
        last_writer_id: typeof payload.last_writer_id === "string" && isDiscordId(payload.last_writer_id)
            ? payload.last_writer_id
            : ownerId
    });
}

function toLines(values: string[]): string {
    return values.join("\n");
}

function fromLines(value: string): string[] {
    return value
        .split("\n")
        .map(v => v.trim())
        .filter(Boolean);
}

function parseNumericInput(
    rawValue: string,
    previousValue: number,
    options?: { min?: number; max?: number; }
): number {
    if (rawValue.trim() === "") return previousValue;
    const nextValue = Number(rawValue);
    if (!Number.isFinite(nextValue)) return previousValue;

    let output = nextValue;
    if (options?.min !== undefined) output = Math.max(options.min, output);
    if (options?.max !== undefined) output = Math.min(options.max, output);
    return output;
}

function isDebugEnabled(): boolean {
    return Boolean(interceptConfig?.config?.debug);
}

function debugLog(event: string, payload: unknown): void {
    console.info(`${LOG_PREFIX} ${event}`, payload);
}

function createTimeoutAdjustmentDefaults(): Record<ModeTimeoutFieldKey, string> {
    return modeTimeoutFields.reduce((acc, field) => {
        acc[field.key] = "1";
        return acc;
    }, {} as Record<ModeTimeoutFieldKey, string>);
}

function formatCountdown(msRemaining: number): string {
    if (msRemaining <= 0) return "Expired";
    const totalSeconds = Math.floor(msRemaining / 1000);
    const days = Math.floor(totalSeconds / 86400);
    const hours = Math.floor((totalSeconds % 86400) / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    const parts: string[] = [];
    if (days > 0) parts.push(`${days}d`);
    if (hours > 0 || days > 0) parts.push(`${hours}h`);
    if (minutes > 0 || hours > 0 || days > 0) parts.push(`${minutes}m`);
    parts.push(`${seconds}s`);
    return parts.join(" ");
}

// Adds time to a timeout. A running timeout is extended; an expired, invalid or permanent one
// starts from now (extending "permanent" would only push year 9999 further out).
function extendTimeout(endIso: string, nowMs: number, seconds: number): string {
    const endMs = Date.parse(endIso);
    const isRunning = Number.isFinite(endMs) && endMs > nowMs && endMs < permanentTimestamp - 1000;
    return new Date((isRunning ? endMs : nowMs) + seconds * 1000).toISOString();
}

function formatTimeoutStatus(endIso: string, nowMs: number): string {
    const endMs = Date.parse(endIso);
    if (!Number.isFinite(endMs)) return "Invalid timestamp";
    if (endMs >= permanentTimestamp - 1000) return "Permanent";
    return formatCountdown(endMs - nowMs);
}

// Ends a running timer earlier (into the past ends it). One that isn't running is left alone:
// there is no time to take from an off timer, and none to count down from a permanent one.
function shortenTimeout(endIso: string, nowMs: number, seconds: number): string {
    const endMs = Date.parse(endIso);
    const isRunning = Number.isFinite(endMs) && endMs > nowMs && endMs < permanentTimestamp - 1000;
    return isRunning ? new Date(endMs - seconds * 1000).toISOString() : endIso;
}

const durationUnitSeconds: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400 };

// "30s", "5m", "1h 30m", "2d" -> seconds; null for anything else, including a number without a unit.
function parseDuration(text: string): number | null {
    const normalized = String(text ?? "").trim().toLowerCase();
    if (!/^(\d+(\.\d+)?\s*[smhd]\s*)+$/.test(normalized)) return null;
    let seconds = 0;
    for (const [, amount, unit] of normalized.matchAll(/(\d+(?:\.\d+)?)\s*([smhd])/g)) {
        seconds += Number(amount) * durationUnitSeconds[unit];
    }
    return seconds;
}

// timer: an ISO end timestamp. percent: 0..1, entered as 0..100. words: a list of strings.
type RuleActionKind = "timer" | "switch" | "percent" | "number" | "text" | "words" | "pet_type";

type RuleActionField = {
    target: string;
    // What the target belongs to ("pet", "group.3", "rule.7"); the editor picks this first, then field and op.
    entity: string;
    entityLabel: string;
    label: string;
    kind: RuleActionKind;
    min?: number;
    max?: number;
    get: (config: LocalConfig) => any;
    set: (config: LocalConfig, value: any) => LocalConfig;
};

const ruleActionAdjustOps = [
    { op: "increase", label: "Increase {field} by" },
    { op: "decrease", label: "Decrease {field} by" },
    { op: "set", label: "Set {field} to" }
];
const ruleActionOps: Record<RuleActionKind, Array<{ op: string; label: string; }>> = {
    timer: [
        { op: "add", label: "Add time" },
        { op: "remove", label: "Remove time" },
        { op: "permanent", label: "Make permanent" },
        { op: "off", label: "Turn off" }
    ],
    switch: [{ op: "enable", label: "Enable" }, { op: "disable", label: "Disable" }],
    percent: ruleActionAdjustOps,
    number: ruleActionAdjustOps,
    text: [{ op: "set", label: "Set {field} to" }],
    words: [{ op: "add", label: "Add {field}" }, { op: "remove", label: "Remove {field}" }],
    pet_type: [{ op: "set", label: "Set {field} to" }]
};

function ruleActionTakesValue(kind: RuleActionKind, op: string): boolean {
    return kind === "timer" ? op === "add" || op === "remove" : kind !== "switch";
}

function truncateLabel(text: string, max: number): string {
    return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

// Everything a rule action can change. Sub Control and the scope filter are left out on purpose:
// a rule must not be able to lift the lock someone else put on this config, and the scope filter
// is a setting of this device's owner only.
function listRuleActionFields(config: LocalConfig): RuleActionField[] {
    const fields: RuleActionField[] = [];
    const add = (entity: string, entityLabel: string, key: string, label: string, kind: RuleActionKind, get: RuleActionField["get"], set: RuleActionField["set"], limits?: { min?: number; max?: number; }) => {
        fields.push({ target: `${entity}.${key}`, entity, entityLabel, label, kind, get, set, ...limits });
    };
    const configField = (key: keyof Config) => [
        (c: LocalConfig) => c.config[key],
        (c: LocalConfig, value: unknown) => ({ ...c, config: { ...c.config, [key]: value } })
    ] as const;
    const droneField = (key: keyof DroneConfig) => [
        (c: LocalConfig) => c.drone_config[key],
        (c: LocalConfig, value: unknown) => ({ ...c, drone_config: { ...c.drone_config, [key]: value } })
    ] as const;

    for (const { key, label } of modeTimeoutFields) {
        const mode = key.slice(0, -"_end".length);
        add(mode, label.replace(/ timeout$/, ""), "timer", "time", "timer", ...configField(key));
    }
    add("pet", "Pet", "amount", "pet amount", "percent", ...configField("pet_amount"), { min: 0, max: 1 });
    add("pet", "Pet", "type", "pet type", "pet_type",
        c => c.config.pet_type,
        (c, value) => ({ ...c, config: { ...c.config, pet_type: value }, pet_words: getPetWordsForType(value, c.pet_words) }));
    add("bimbo", "Bimbo", "word_length", "max word length", "number", ...configField("bimbo_word_length"), { min: 1 });
    add("drone", "Drone", "health", "drone health", "number", ...droneField("drone_health"), { min: 0, max: 100 });
    for (const [key, label] of [
        ["drone_term", "drone term"],
        ["speech_header", "speech header"],
        ["speech_footer", "speech footer"],
        ["action_header", "action header"],
        ["action_footer", "action footer"],
        ["whisper_header", "whisper header"],
        ["whisper_footer", "whisper footer"],
        ["loud_header", "loud header"],
        ["loud_footer", "loud footer"]
    ] as const) {
        add("drone", "Drone", key, label, "text", ...droneField(key));
    }
    add("censored", "Censored", "replacement", "censor replacement", "text", ...configField("censored_replacement"));
    add("censored", "Censored", "words", "censored word", "words",
        c => c.censored_words,
        (c, value) => ({ ...c, censored_words: value }));
    add("debug", "Debug mode", "enabled", "debug mode", "switch", ...configField("debug"));
    add("debug", "Debug mode", "message", "debug message", "text", ...configField("debug_message"));

    const groups = [...config.rules_groups].sort((a, b) => a.order - b.order);
    const groupLabel = (group: RuleGroup) => group.name || `Group ${group.id}`;
    const setGroup = (groupId: number, key: keyof RuleGroup) => (c: LocalConfig, value: unknown) => ({
        ...c,
        rules_groups: c.rules_groups.map(group => (group.id === groupId ? { ...group, [key]: value } : group))
    });
    for (const group of groups) {
        const entity = `group.${group.id}`;
        const entityLabel = `Group: ${truncateLabel(groupLabel(group), 40)}`;
        const get = (key: keyof RuleGroup) => (c: LocalConfig) => c.rules_groups.find(candidate => candidate.id === group.id)?.[key];
        add(entity, entityLabel, "timer", "time", "timer", get("timeout_end"), setGroup(group.id, "timeout_end"));
        add(entity, entityLabel, "enabled", "group", "switch", get("enabled"), setGroup(group.id, "enabled"));
    }
    const setRule = (ruleId: number, key: keyof Rule) => (c: LocalConfig, value: unknown) => ({
        ...c,
        rules: c.rules.map(rule => (rule.id === ruleId ? { ...rule, [key]: value } : rule))
    });
    for (const group of groups) {
        const groupRules = config.rules.filter(rule => rule.group_id === group.id).sort((a, b) => a.order - b.order);
        for (const rule of groupRules) {
            const entity = `rule.${rule.id}`;
            const entityLabel = `Rule: ${truncateLabel(`${groupLabel(group)} › ${rule.rule_regex || "(empty regex)"}`, 50)}`;
            const get = (key: keyof Rule) => (c: LocalConfig) => c.rules.find(candidate => candidate.id === rule.id)?.[key];
            add(entity, entityLabel, "enabled", "rule", "switch", get("enabled"), setRule(rule.id, "enabled"));
            add(entity, entityLabel, "chance", "chance", "percent", get("chance_to_apply"), setRule(rule.id, "chance_to_apply"), { min: 0, max: 1 });
            add(entity, entityLabel, "replacement", "replacement", "text", get("rule_replacement"), setRule(rule.id, "rule_replacement"));
        }
    }
    return fields;
}

// Leaves the config as it is when the action can't apply (unknown op, unusable value).
function applyRuleAction(config: LocalConfig, action: RuleAction, nowMs: number): LocalConfig {
    // No field: its rule or group was removed, or a newer plugin version wrote the action.
    const field = listRuleActionFields(config).find(candidate => candidate.target === action.target);
    if (!field) return config;
    const current = field.get(config);
    const { op, value } = action;
    let next: unknown;
    switch (field.kind) {
        case "timer": {
            if (op === "permanent") next = farFuture;
            else if (op === "off") next = epoch;
            else {
                const seconds = parseDuration(String(value ?? ""));
                if (seconds !== null && op === "add") next = extendTimeout(current, nowMs, seconds);
                if (seconds !== null && op === "remove") next = shortenTimeout(current, nowMs, seconds);
            }
            break;
        }
        case "switch":
            if (op === "enable" || op === "disable") next = op === "enable";
            break;
        case "percent":
        case "number": {
            if (typeof value !== "number" || !Number.isFinite(value)) break;
            const raw = op === "increase" ? current + value : op === "decrease" ? current - value : op === "set" ? value : NaN;
            if (Number.isNaN(raw)) break;
            // An increase stops at its ceiling and a decrease at its floor; a value already past the
            // limit is left as it is rather than pulled back to it.
            let limited = raw;
            if (typeof action.limit === "number") {
                if (op === "increase") limited = current >= action.limit ? current : Math.min(raw, action.limit);
                if (op === "decrease") limited = current <= action.limit ? current : Math.max(raw, action.limit);
            }
            const clamped = Math.min(field.max ?? Infinity, Math.max(field.min ?? -Infinity, limited));
            next = field.kind === "percent" ? Math.round(clamped * 100) / 100 : Math.round(clamped);
            break;
        }
        case "text":
            if (op === "set" && typeof value === "string") next = value;
            break;
        case "words": {
            const word = typeof value === "string" ? value.trim() : "";
            const words = current as string[];
            const isWord = (candidate: string) => candidate.toLowerCase() === word.toLowerCase();
            if (!word) break;
            if (op === "add") next = words.some(isWord) ? words : [...words, word];
            if (op === "remove") next = words.filter(candidate => !isWord(candidate));
            break;
        }
        case "pet_type":
            if (op === "set" && petTypeOptions.some(option => option.value === value)) next = value;
            break;
    }
    return next === undefined ? config : field.set(config, next);
}

function defaultRuleActionValue(kind: RuleActionKind, op: string): RuleAction["value"] {
    if (!ruleActionTakesValue(kind, op)) return null;
    if (kind === "timer") return "5m";
    if (kind === "percent") return 0.1;
    if (kind === "number") return 10;
    if (kind === "pet_type") return petTypeOptions[0].value;
    return "";
}

function createRuleAction(field: RuleActionField, op = ruleActionOps[field.kind][0].op): RuleAction {
    return { target: field.target, op, value: defaultRuleActionValue(field.kind, op) };
}

// Run after removing rules or groups: drops actions aimed at them, so a rule or group created later
// with the same id isn't targeted by surprise.
function withoutDanglingRuleActions(config: LocalConfig): LocalConfig {
    const targets = new Set(listRuleActionFields(config).map(field => field.target));
    return {
        ...config,
        rules: config.rules.map(rule => (
            rule.actions.every(action => targets.has(action.target))
                ? rule
                : { ...rule, actions: rule.actions.filter(action => targets.has(action.target)) }
        ))
    };
}

type FiredRuleAction = { action: RuleAction; nowMs: number; };

function applyFiredRuleActions(config: LocalConfig, fired: FiredRuleAction[]): LocalConfig {
    return fired.reduce((next, { action, nowMs }) => applyRuleAction(next, action, nowMs), config);
}

// Fired while sending and not saved yet. Saving applies them to the freshly loaded config rather
// than writing a snapshot, so edits that reached the config in the meantime (e.g. from a remote
// editor) survive.
let pendingRuleActions: FiredRuleAction[] = [];
let ruleActionSaveQueue = Promise.resolve();

// An action triggers before the message (it already changes the message that triggered it) or after
// it (held until the message is done, so a "gag me" rule doesn't gag its own message). Each action can
// choose; by default changes to rules and groups trigger before, so a rule can switch itself off after
// one match or switch on a later group for the same message, and everything else (modes and their
// settings) triggers after.
let heldRuleActions: FiredRuleAction[] = [];

function triggersAfterMessage(action: RuleAction): boolean {
    return action.after_message ?? !(action.target.startsWith("rule.") || action.target.startsWith("group."));
}

function fireRuleActions(actions: RuleAction[]) {
    if (!actions.length) return;
    const nowMs = Date.now();
    const fired = actions.map(action => ({ action, nowMs }));
    heldRuleActions.push(...fired.filter(({ action }) => triggersAfterMessage(action)));
    commitRuleActions(fired.filter(({ action }) => !triggersAfterMessage(action)));
}

// Called once the message is done.
function applyHeldRuleActions() {
    const held = heldRuleActions;
    heldRuleActions = [];
    commitRuleActions(held);
}

function commitRuleActions(fired: FiredRuleAction[]) {
    if (!fired.length) return;
    interceptConfig = applyFiredRuleActions(interceptConfig, fired);
    pendingRuleActions.push(...fired);
    ruleActionSaveQueue = ruleActionSaveQueue
        .then(saveFiredRuleActions)
        .catch(err => console.error(`${LOG_PREFIX} saving rule action changes failed`, err));
}

async function saveFiredRuleActions() {
    if (!pendingRuleActions.length) return;
    const fired = pendingRuleActions;
    pendingRuleActions = [];
    const userId = currentUser().id;
    const latest = activeLoopbackTransport === "desktop_http"
        ? await readDesktopLoopbackConfig(userId)
        : readInAppLoopbackConfig(userId);
    await saveLocalConfig(userId, applyFiredRuleActions(latest, fired));
    // saveLocalConfig reloaded interceptConfig from the saved config; keep what fired since.
    interceptConfig = applyFiredRuleActions(interceptConfig, pendingRuleActions);
}

function getProfileUserId(props: any): string | null {
    const candidates = [
        props?.user?.id,
        props?.user?.user?.id,
        props?.profileUserId,
        props?.userId,
        props?.profile?.id,
        props?.profile?.user?.id,
        props?.profile?.userId,
        props?.displayProfile?.userId,
        props?.account?.id
    ];
    for (const candidate of candidates) {
        const normalized = normalizeDiscordId(candidate);
        if (normalized) return normalized;
    }
    return null;
}

function getProfilePanelOpenInfo(props: any): { isOpen: boolean; hasExplicitState: boolean } {
    const openStateCandidates = [
        props?.isOpen,
        props?.open,
        props?.isActive,
        props?.active,
        props?.isVisible,
        props?.visible
    ];
    const explicitState = openStateCandidates.find((value): value is boolean => typeof value === "boolean");
    return {
        isOpen: explicitState ?? true,
        hasExplicitState: explicitState !== undefined
    };
}

class NormalizedString {
    str: string;
    nfkdStr: string;
    indices: { pre: [number, number]; post: [number, number] }[];

    constructor(str: string) {
        this.str = str;
        this.nfkdStr = "";
        this.indices = [];
        this.rebuild();
    }

    replace(regex: RegExp, fn: (match: string) => string): string {
        const regexWithIndices = new RegExp(regex, "gid");
        let match;
        while ((match = regexWithIndices.exec(this.nfkdStr)) != null) {
            const [postStart, postEnd] = match.indices![0]!;
            const isEmpty = postStart === postEnd;
            const [preStart, preEnd] = isEmpty ? [this.toPre(postStart), this.toPre(postStart)] : this.convert(postStart, postEnd);
            const replacement = fn(match[0]);
            this.str = this.str.substring(0, preStart) + replacement + this.str.substring(preEnd);
            this.rebuild();
            // Resume after the inserted text so a replacement containing a match isn't matched
            // again forever, and step past empty matches, which exec() never advances over.
            const resumeAt = this.toPost(preStart + replacement.length);
            regexWithIndices.lastIndex = isEmpty ? resumeAt + 1 : resumeAt;
        }
        return this.str;
    }

    // Original-string offset of the first character starting at or after a normalized offset.
    toPre(post: number): number {
        for (const index of this.indices) {
            if (index.post[0] >= post) return index.pre[0];
        }
        return this.str.length;
    }

    // Normalized-string offset of the first character starting at or after an original offset.
    toPost(pre: number): number {
        for (const index of this.indices) {
            if (index.pre[0] >= pre) return index.post[0];
        }
        return this.nfkdStr.length;
    }

    rebuild() {
        this.nfkdStr = "";
        this.indices = [];

        for (let i = 0; i < this.str.length; i++) {
            let char = this.str[i];
            let preEnd = i + 1;
            const charCode = char.charCodeAt(0);

            if (charCode >= 0xd800 && charCode <= 0xdfff) {
                char = this.str.substring(i, i + 2);
                preEnd = i + 2;
                i++;
            }

            const normalized = char.normalize("NFKD");
            const postStart = this.nfkdStr.length;
            const postEnd = postStart + normalized.length;

            this.indices.push({ pre: [preEnd - char.length, preEnd], post: [postStart, postEnd] });
            this.nfkdStr += normalized;
        }
    }

    convert(postStart: number, postEnd: number): [number, number] {
        let preStart = -1;
        let preEnd = -1;

        for (const index of this.indices) {
            if (preStart === -1 && index.post[0] <= postStart && index.post[1] > postStart) {
                preStart = index.pre[0];
            }
            if (preEnd === -1 && index.post[0] < postEnd && index.post[1] >= postEnd) {
                preEnd = index.pre[1];
            }
        }

        return [preStart, preEnd];
    }
}

function isLink(word: string): boolean {
    return word.startsWith("http");
}

function shouldApply(endIso: string): boolean {
    return Date.now() <= new Date(endIso).getTime();
}

// Whether a message is exactly the safeword, ignoring case and surrounding spaces.
function isSafeword(message: string, safeword: string): boolean {
    const normalize = (text: string) => String(text ?? "").normalize("NFKC").trim().toLowerCase();
    const word = normalize(safeword);
    return word !== "" && normalize(message) === word;
}

// The safeword and its pause are the owner's alone: saves by others keep them as they were. A save's
// pause counts only if it started after the stored one, and the owner's stop only moves later, so a
// save from a panel or device that hasn't seen the latest pause can't end, stop or restart it. The
// loopback's store does the same for the desktop config.
function withSafewordKept(stored: Config, incoming: Config, byOwner: boolean): Config {
    const kept = byOwner ? incoming : stored;
    const pause = byOwner && Date.parse(incoming.safeword_started) > (Date.parse(stored.safeword_started) || 0) ? incoming : stored;
    const stopped = byOwner && Date.parse(incoming.safeword_stopped) > (Date.parse(stored.safeword_stopped) || 0) ? incoming : stored;
    return {
        ...incoming,
        safeword: kept.safeword,
        safeword_duration: kept.safeword_duration,
        safeword_started: pause.safeword_started,
        safeword_end: pause.safeword_end,
        safeword_stopped: stopped.safeword_stopped
    };
}

// Running unless the owner stopped it after it started.
function isSafewordPaused(config: Config): boolean {
    return shouldApply(config.safeword_end) && !(Date.parse(config.safeword_stopped) >= Date.parse(config.safeword_started));
}

const DEFAULT_SAFEWORD_SECONDS = 3600;

// Called for every message before anything changes it. While the safeword's pause runs nothing is
// changed; a message that is just the safeword goes out unchanged and starts (or extends) the pause.
function safewordPausesMessage(message: string): boolean {
    const config = interceptConfig?.config;
    if (!config) return false;
    if (isSafewordPaused(config)) return true;
    if (!isSafeword(message, config.safeword)) return false;

    const seconds = parseDuration(config.safeword_duration) ?? DEFAULT_SAFEWORD_SECONDS;
    // Always after the last pause and stop, so it counts as the newer pause.
    const startMs = Math.max(Date.now(), (Date.parse(config.safeword_started) || 0) + 1, (Date.parse(config.safeword_stopped) || 0) + 1);
    const pause = { safeword_started: new Date(startMs).toISOString(), safeword_end: new Date(startMs + seconds * 1000).toISOString() };
    interceptConfig = { ...interceptConfig, config: { ...config, ...pause } };
    console.info(`${LOG_PREFIX} safeword: paused until ${pause.safeword_end}`);
    ruleActionSaveQueue = ruleActionSaveQueue.then(async () => {
        const userId = currentUser().id;
        const latest = activeLoopbackTransport === "desktop_http"
            ? await readDesktopLoopbackConfig(userId)
            : readInAppLoopbackConfig(userId);
        await saveLocalConfig(userId, { ...latest, config: { ...latest.config, ...pause } });
        // saveLocalConfig reloaded interceptConfig from the saved config; keep what fired since.
        interceptConfig = applyFiredRuleActions(interceptConfig, pendingRuleActions);
    }).catch(err => console.error(`${LOG_PREFIX} saving the safeword pause failed`, err));
    return true;
}

function shouldApplyRules(config: Config): boolean {
    if (!config) return false;
    if (!interceptConfig.rules.length || !interceptConfig.rules_groups.length) return false;
    return interceptConfig.rules_groups.some(group => group.enabled && shouldApply(group.timeout_end));
}

function shouldApplyGag(config: Config): boolean {
    return shouldApply(config.gag_end);
}

function shouldApplyPet(config: Config): boolean {
    return shouldApply(config.pet_end) && config.pet_amount !== 0;
}

function shouldApplyBimbo(config: Config): boolean {
    return shouldApply(config.bimbo_end);
}

function shouldApplyHorny(config: Config): boolean {
    return shouldApply(config.horny_end);
}

function shouldApplyDrone(config: Config): boolean {
    return shouldApply(config.drone_end);
}

function shouldApplyUWU(config: Config): boolean {
    return shouldApply(config.uwu_end);
}

function shouldApplyCensored(config: Config): boolean {
    return shouldApply(config.censored_end);
}

// Shared by applyRules and the rules editor so the editor flags exactly what would fail at runtime.
function compileRuleRegex(source: string, flags = ""): RegExp {
    return new RegExp(source.replaceAll("\\\\", "\\"), flags);
}

function getRuleRegexError(source: string): string {
    if (!source) return "";
    try {
        compileRuleRegex(source, "gi");
        return "";
    } catch (err) {
        return err instanceof Error ? err.message : String(err);
    }
}

// The rule as the config has it now, or null while it, its group or the group's timer is off.
// Looked up live because rule actions can change any of these in the middle of a message.
function getActiveRule(ruleId: number): Rule | null {
    const rule = interceptConfig.rules.find(candidate => candidate.id === ruleId);
    if (!rule?.enabled || !rule.rule_regex) return null;
    const group = interceptConfig.rules_groups.find(candidate => candidate.id === rule.group_id);
    return group?.enabled && shouldApply(group.timeout_end) ? rule : null;
}

function applyRules(msg: string): string {
    if (!shouldApplyRules(interceptConfig.config)) return msg;

    let output = msg.normalize("NFKC");
    // The order is fixed up front (groups by order, then their rules by order); whether a rule runs
    // is checked when its turn comes, so actions that switch later rules or groups count right away.
    const groupPosition = new Map([...interceptConfig.rules_groups]
        .sort((a, b) => a.order - b.order)
        .map((group, position) => [group.id, position]));
    const ruleIds = interceptConfig.rules
        .filter(rule => groupPosition.has(rule.group_id))
        .sort((a, b) => groupPosition.get(a.group_id)! - groupPosition.get(b.group_id)! || a.order - b.order)
        .map(rule => rule.id);

    for (const ruleId of ruleIds) {
        const rule = getActiveRule(ruleId);
        if (!rule) continue;
        const temp = compileRuleRegex(rule.rule_regex);
        const matchCallback = (match: string): string => {
            const current = getActiveRule(ruleId);
            if (!current || Math.random() > current.chance_to_apply) return match;
            const replaced = match.replace(new RegExp(temp, "i"), current.rule_replacement);
            fireRuleActions(current.actions);
            return replaced;
        };

        if (rule.regex_normalize) {
            output = new NormalizedString(output).replace(new RegExp(temp, "gi"), matchCallback);
        } else {
            output = output.replace(new RegExp(temp, "gi"), matchCallback);
        }
    }

    return output;
}

function applyUWU(msg: string): string {
    if (!shouldApplyUWU(interceptConfig.config)) return msg;

    let output = "";
    for (let word of msg.split(" ")) {
        if (isLink(word)) {
            output += `${word} `;
            continue;
        }

        word = word.replace(new RegExp("th", "gi"), "d");
        word = word.replace(new RegExp("r|l", "gi"), "w");
        word = word.replace(new RegExp("u", "gi"), "uw");
        word = word.replace(new RegExp("n([aeiou])", "gi"), "ny$1");
        word = word.replace(new RegExp("ove", "gi"), "uv");
        output += `${word} `;
    }

    return output;
}

function applyHorny(msg: string): string {
    if (!shouldApplyHorny(interceptConfig.config)) return msg;

    const hornyWords = ["hmmph", "nngh", "ahhh", "ooh", "oohh", "mmm", "hehe", "hehehe", "heheh", "eheh", "ehehe", "eheheh", "guhh", "pleasee", "need to cumm", "oh goshh", "ohhh", "ahhh", "cummm", "gggg"];
    let output = "";

    for (const word of msg.split(" ")) {
        if (!isLink(word) && Math.random() < 0.75) {
            output += `${hornyWords[Math.floor(Math.random() * hornyWords.length)]} `;
        }
        output += `${word} `;
    }

    return output;
}

function applyPet(msg: string): string {
    if (!shouldApplyPet(interceptConfig.config)) return msg;

    const petWords = getPetWordsForType(interceptConfig.config.pet_type, interceptConfig.pet_words);
    if (petWords.length === 0) return msg;

    let output = "";
    for (const word of msg.split(" ")) {
        if (isLink(word)) {
            output += `${word} `;
            continue;
        }

        if (word.startsWith(":") && word.endsWith(":")) {
            output += `${word} `;
            continue;
        }

        if (Math.random() < interceptConfig.config.pet_amount) {
            output += petWords[Math.floor(Math.random() * petWords.length)];
        } else {
            output += word;
        }
        output += " ";
    }

    return output;
}

function applyBimbo(msg: string): string {
    if (!shouldApplyBimbo(interceptConfig.config)) return msg;

    let output = "";
    const pronouns = ["i", "you", "he", "she", "it", "we", "they", "is"];
    const maxWordLength = interceptConfig.config.bimbo_word_length;
    const likeChance = 0.1;
    const gargleWords = ["like", "hehe", "uhh", "totally", "so dumbb", "ummm", "hhhhh"];
    const punctuation = [".", ",", "!", "<", ">", "[", "]", "{", "}", "/", "?", ";", ":", "'", "@", "#", "~", "-", "_", "\"", ")", "(", "*", "&", "&", "^", "%", "$", "£", "+", "=", "`", "¬", "|", "\\"];

    for (const word of msg.split(" ")) {
        let changed = false;

        if (!isLink(word)) {
            if (pronouns.includes(word.toLowerCase())) {
                output += `${word} like totally `;
                changed = true;
            }

            let punctuationCount = 0;
            for (const char of word) {
                if (punctuation.includes(char)) punctuationCount++;
            }

            if (word.length - punctuationCount > maxWordLength) {
                output += `${word.substring(0, Math.max(maxWordLength - 2, 1))}uhhhh long words harddd hehe`;
                return output;
            }
        }

        if (!changed) output += `${word} `;
        if (Math.random() < likeChance && !isLink(word)) {
            output += `${gargleWords[Math.floor(Math.random() * (gargleWords.length - 1))]} `;
        }
    }

    return output;
}

function applyCensored(msg: string): string {
    if (!shouldApplyCensored(interceptConfig.config)) return msg;

    for (const word of interceptConfig.censored_words) {
        let replacement = "";
        for (let i = 0; i < word.length; i += interceptConfig.config.censored_replacement.length) {
            replacement += interceptConfig.config.censored_replacement;
        }
        msg = msg.replace(new RegExp(word, "gi"), replacement);
    }

    return msg;
}

function applyGag(msg: string): string {
    if (!shouldApplyGag(interceptConfig.config)) return msg;

    let output = "";
    let inEmote = false;
    const remainChars = ["a", "e", "i", "o", "u", "g", "h", "A", "E", "I", "O", "U", "G", "H", "?", "!", ".", ",", ":", ";", "#", "*", "-", "(", ")", "~"];

    for (const word of msg.split(" ")) {
        if (isLink(word)) {
            output += `${word} `;
            continue;
        }

        let outWord = "";
        for (const char of word) {
            if (char === ":" && !inEmote) {
                inEmote = true;
                outWord += char;
                continue;
            } else if (char === ":" && inEmote) {
                inEmote = false;
                outWord += char;
                continue;
            }

            if (inEmote) {
                outWord += char;
                continue;
            }

            if (remainChars.includes(char)) {
                outWord += char;
            } else {
                if (!(char.charCodeAt(0) >= 97 && char.charCodeAt(0) <= 122)) {
                    outWord += ["G", "H"][Math.floor(Math.random() * 2)];
                } else {
                    outWord += ["g", "h"][Math.floor(Math.random() * 2)];
                }
            }
        }
        output += `${outWord} `;
    }

    return output;
}

function getPreviousMessage(channelId: string) {
    const messages = MessageStore?.getMessages?.(channelId);
    if (!messages) return null;

    const list = Array.isArray(messages) ? messages : messages._array ?? Object.values(messages);
    return list.at(-1) ?? null;
}

function editPreviousMessage(channelId: string, messageId: string, newContent: string) {
    if (!MessageActions?.editMessage) return;
    MessageActions.editMessage(channelId, messageId, { content: newContent });
}

function applyDrone(msg: string, channelId: string): { message: string; editPreviousMessage?: { channelId: string; messageId: string; newContent: string } } {
    if (!shouldApplyDrone(interceptConfig.config)) return { message: msg };

    const drone = interceptConfig.drone_config;
    if (drone.drone_health < 10) {
        return { message: `\`${drone.drone_term} haaaaas receieved bzzzzt, ppplease provide repaiirs using beep '/repair', tthank youu. Returned Error: 0x7547372482\`` };
    }

    let containsLink = false;
    for (const word of msg.split(" ")) {
        if (isLink(word)) {
            containsLink = true;
        }
    }

    let output = "";
    if (!containsLink) {
        msg = msg
            .replace(new RegExp("\\bMe\\b", "gi"), drone.drone_term)
            .replace(new RegExp("\\bMy\\b", "gi"), "Its'")
            .replace(new RegExp("\\bI am\\b", "gi"), "It is")
            .replace(new RegExp("\\bI(')?m\\b", "gi"), "It is")
            .replace(new RegExp("\\bI\\b", "gi"), drone.drone_term);
    }

    for (const word of msg.split(" ")) {
        if (!isLink(word)) {
            if (Math.random() > (drone.drone_health / 100)) {
                output += Math.random() > 0.5 ? "`beep` " : "`bzzzt` ";
            }
        }
        output += `${word} `;
    }

    const tempOutput = output;
    output = "";
    let lastTriggered = 0;
    for (const word of tempOutput.split(" ")) {
        let outWord = "";
        if (!isLink(word)) {
            for (const char of word) {
                outWord += char;
                lastTriggered += 1;
                if (Math.random() + (lastTriggered / 100) - 1 > (drone.drone_health / 100) && char !== "`") {
                    lastTriggered = 0;
                    for (let i = 0; i < Math.floor(Math.random() * 10); i++) {
                        outWord += char;
                    }
                }
            }
        } else {
            outWord = word;
        }
        output += `${outWord} `;
    }

    const previousMessage = getPreviousMessage(channelId);
    const previousSenderId = previousMessage?.author?.id ?? null;
    const currentUserId = currentUser().id;

    let header = drone.speech_header;
    let footer = drone.speech_footer;

    if (msg.startsWith("**")) {
        header = drone.loud_header;
        footer = drone.loud_footer;
    } else if (msg.startsWith("*")) {
        header = drone.action_header;
        footer = drone.action_footer;
    } else if (msg.startsWith("-#")) {
        header = drone.whisper_header;
        footer = drone.whisper_footer;
    }

    const footerSuffix = `\n\`${footer}\``;
    const previousHadMatchingFooter = previousMessage?.content?.endsWith(footerSuffix) ?? false;
    const continuingOwnBlock = previousSenderId != null && previousSenderId === currentUserId;

    const editPrevious = continuingOwnBlock && previousHadMatchingFooter
        ? {
            channelId,
            messageId: previousMessage.id,
            newContent: previousMessage.content.replace(footerSuffix, "")
        }
        : undefined;

    output = `${output.trimEnd()}${footerSuffix}`;
    if (!continuingOwnBlock || !previousHadMatchingFooter) {
        output = `\`${header}\`\n${output}`;
    }

    return {
        message: output,
        editPreviousMessage: editPrevious
    };
}

function applyReplacements(msg: string, channelId: string): string {
    try {
        return transformMessage(msg, channelId);
    } finally {
        applyHeldRuleActions();
    }
}

function transformMessage(msg: string, channelId: string): string {
    if (!interceptConfig?.config) return msg;

    const originalMsg = msg;
    const modeEligibility = {
        rules: shouldApplyRules(interceptConfig.config),
        uwu: shouldApplyUWU(interceptConfig.config),
        horny: shouldApplyHorny(interceptConfig.config),
        pet: shouldApplyPet(interceptConfig.config),
        bimbo: shouldApplyBimbo(interceptConfig.config),
        censored: shouldApplyCensored(interceptConfig.config),
        gag: shouldApplyGag(interceptConfig.config),
        drone: shouldApplyDrone(interceptConfig.config)
    };
    const modeResults: Array<{ name: string; eligible: boolean; changed: boolean }> = [];

    const applyStep = (name: keyof typeof modeEligibility, transformer: (input: string) => string) => {
        const before = msg;
        msg = transformer(msg);
        modeResults.push({
            name,
            eligible: modeEligibility[name],
            changed: msg !== before
        });
    };

    applyStep("rules", applyRules);
    applyStep("uwu", applyUWU);
    applyStep("horny", applyHorny);
    applyStep("pet", applyPet);
    applyStep("bimbo", applyBimbo);
    applyStep("censored", applyCensored);
    applyStep("gag", applyGag);

    const droneResult = applyDrone(msg, channelId);
    const beforeDrone = msg;
    msg = droneResult.message;
    modeResults.push({ name: "drone", eligible: modeEligibility.drone, changed: msg !== beforeDrone });

    if (droneResult.editPreviousMessage) {
        editPreviousMessage(
            droneResult.editPreviousMessage.channelId,
            droneResult.editPreviousMessage.messageId,
            droneResult.editPreviousMessage.newContent
        );
    }

    debugLog("applyReplacements:result", {
        channelId,
        eligibility: modeEligibility,
        modeResults,
        petType: interceptConfig.config.pet_type,
        petAmount: interceptConfig.config.pet_amount,
        original: originalMsg,
        transformed: msg
    });

    if (interceptConfig.config.debug) {
        const note = interceptConfig.config.debug_message.split("{original}").join(originalMsg);
        return note ? `${msg}\n${note}` : msg;
    }

    return msg;
}

function scopeItemMatches(item: WhitelistItem, targetName: string | null, targetId: string | null): boolean {
    return (!!targetName && item.server_name === targetName) || (!!targetId && item.discord_id === targetId);
}

function normalizeScopeName(name: string | null): string {
    return (name ?? "").trim();
}

function normalizeScopeId(id: string | null): string {
    return id && /^\d+$/.test(id) ? id : "";
}

type ScopeTarget = {
    server_name: string;
    discord_id: string;
    label: string;
};

function removeScopeItem(list: WhitelistItem[], target: ScopeTarget): WhitelistItem[] {
    const targetName = normalizeScopeName(target.server_name);
    const targetId = normalizeScopeId(target.discord_id);
    return list.filter(item => !scopeItemMatches(item, targetName || null, targetId || null));
}

function upsertScopeItem(list: WhitelistItem[], target: ScopeTarget): WhitelistItem[] {
    const withoutTarget = removeScopeItem(list, target);
    return [...withoutTarget, { server_name: target.server_name, discord_id: target.discord_id }];
}

async function updateCurrentScopeList(target: ScopeTarget) {
    const nextConfig = mergeLocalConfig(interceptConfig);
    const currentList = getSharedScopeList(nextConfig);
    const exists = currentList.some(item => scopeItemMatches(item, target.server_name || null, target.discord_id || null));
    const nextList = exists
        ? removeScopeItem(currentList, target)
        : upsertScopeItem(currentList, target);
    nextConfig.whitelist = nextList;
    nextConfig.blacklist = nextList;
    await saveLocalConfig(currentUser().id, nextConfig);
    return { listName: nextConfig.filter_mode, exists };
}

function buildScopeTargetFromGuild(guild?: { name?: string; id?: string; }): ScopeTarget | null {
    if (!guild) return null;
    const server_name = normalizeScopeName(guild.name ?? null);
    const discord_id = normalizeScopeId(guild.id ?? null);
    if (!server_name && !discord_id) return null;
    return {
        server_name,
        discord_id,
        label: server_name || discord_id
    };
}

function buildScopeTargetFromChannel(channel?: { guild_id?: string; id?: string; name?: string; recipients?: string[]; }): ScopeTarget | null {
    if (!channel || channel.guild_id) return null;
    const activeUser = UserStore.getCurrentUser();
    const recipientNames = (channel.recipients ?? [])
        .filter((id: string) => id !== activeUser.id)
        .map((id: string) => UserStore.getUser(id)?.username)
        .filter(Boolean) as string[];
    const server_name = normalizeScopeName(recipientNames.join(", ") || channel.name || "");
    const discord_id = normalizeScopeId(channel.id ?? null);
    if (!server_name && !discord_id) return null;
    return {
        server_name,
        discord_id,
        label: server_name || discord_id
    };
}

function getChannelFromContextProps(props: any): { guild_id?: string; id?: string; name?: string; recipients?: string[]; } | null {
    const candidates = [
        props?.channel,
        props?.channel?.channel,
        props?.conversation?.channel,
        props?.thread?.channel
    ];
    for (const candidate of candidates) {
        if (candidate && typeof candidate === "object") {
            return candidate;
        }
    }
    return null;
}

function buildScopeTargetFromContext(props: any): ScopeTarget | null {
    const directTarget = buildScopeTargetFromChannel(getChannelFromContextProps(props) ?? undefined);
    if (directTarget) return directTarget;
    const selectedChannelId = SelectedChannelStore?.getChannelId?.();
    if (!selectedChannelId) return null;
    const selectedChannel = ChannelStore?.getChannel?.(selectedChannelId);
    const selectedTarget = buildScopeTargetFromChannel(selectedChannel);
    if (!selectedTarget) return null;
    const contextUserId = typeof props?.user?.id === "string" ? props.user.id : null;
    if (contextUserId) {
        const recipients = Array.isArray(selectedChannel?.recipients) ? selectedChannel.recipients : [];
        if (!recipients.includes(contextUserId)) return null;
    }
    return selectedTarget;
}

const sectionStyle: React.CSSProperties = {
    background: "#2b2d31",
    border: "1px solid #3f4147",
    borderRadius: "8px",
    padding: "8px 10px"
};
const sectionHeaderStyle: React.CSSProperties = {
    margin: 0,
    fontSize: "14px"
};
// A stylesheet (not inline styles) so the toggle can keep a :focus-visible ring.
const COLLAPSE_TOGGLE_CLASS = "key-intercept-collapse-toggle";
// Moves sorted[from] to just before/after sorted[target]. Returns null when there is nothing to move.
function placeInOrder<T>(sorted: T[], from: number, target: number, placeAfter: boolean): T[] | null {
    if (from < 0 || target < 0 || from === target) return null;
    const next = [...sorted];
    const [moved] = next.splice(from, 1);
    const targetAfterRemoval = target - (from < target ? 1 : 0);
    next.splice(targetAfterRemoval + (placeAfter ? 1 : 0), 0, moved);
    return next;
}

// Rules editor reordering: cards carry data-flip-key ("g-<group id>" / "r-<rule key>") so moves can be
// animated (FLIP) and dragged. The custom MIME type keeps a drop elsewhere in Discord from inserting text.
const FLIP_KEY_ATTR = "data-flip-key";
const RULE_DRAG_MIME = "application/x-key-intercept-reorder";

// Rules editor layers, darkest to lightest (Discord's own shades): popup #1e1f22 > group > rule.
const GROUP_BG = "#2b2d31";
const RULE_BG = "#313338";
// Text input that reads as plain text until hovered or focused (used for the editable group name).
const INLINE_INPUT_CLASS = "key-intercept-inline-input";
// Animated open/close of a rule group's rules: the grid row animates 0fr <-> 1fr, which tweens to the
// content's natural height. visibility flips after the close animation (and before the open one), so
// collapsed rules can't be tabbed into. The -8px margin cancels the parent's grid gap; the spacing is
// re-added inside the clipped box, so a closed group leaves no empty strip.
const RULES_COLLAPSE_CLASS = "key-intercept-rules-collapse";
// Rule group header: buttons and inputs take the header's text size instead of the browser's small default.
const GROUP_HEADER_CLASS = "key-intercept-group-header";
const RULES_EDITOR_CLASS = "key-intercept-rules-editor";
const COLLAPSE_TOGGLE_CSS = `
.${RULES_EDITOR_CLASS}::backdrop { background: transparent; }
.${RULES_COLLAPSE_CLASS} { display: grid; grid-template-rows: 1fr; margin-top: -8px; transition: grid-template-rows 160ms ease-out, visibility 160ms; }
.${RULES_COLLAPSE_CLASS}[data-collapsed="true"] { grid-template-rows: 0fr; visibility: hidden; }
.${RULES_COLLAPSE_CLASS} > div { overflow: hidden; min-height: 0; }
@media (prefers-reduced-motion: reduce) { .${RULES_COLLAPSE_CLASS} { transition: none; } }
.${GROUP_HEADER_CLASS} button, .${GROUP_HEADER_CLASS} input { font-size: inherit; }
.${GROUP_HEADER_CLASS} .${COLLAPSE_TOGGLE_CLASS}:hover { background: rgba(255, 255, 255, 0.08); }
.${INLINE_INPUT_CLASS} { flex: 0 1 auto; min-width: 0; max-width: 100%; box-sizing: border-box; background: transparent; color: #f2f3f5; font-weight: 700; padding: 2px 6px; border: 1px solid transparent; border-radius: 4px; }
.${INLINE_INPUT_CLASS}:hover { border-color: #3f4147; }
.${INLINE_INPUT_CLASS}:focus { border-color: #5865f2; background: #1e1f22; outline: none; }
.${COLLAPSE_TOGGLE_CLASS} { all: unset; cursor: pointer; display: flex; justify-content: space-between; align-items: center; width: 100%; box-sizing: border-box; border-radius: 4px; }
.${COLLAPSE_TOGGLE_CLASS}:focus-visible { outline: 2px solid #5865f2; outline-offset: 2px; }
`;

// Profile user id the panel is showing; open/closed state is remembered separately per user.
// Created on first render: Vencord's React only exists once Discord's webpack has loaded, so
// calling it at module load throws and takes all of Vencord down with it.
const createCollapseScope = () => React.createContext("");
let collapseScope: ReturnType<typeof createCollapseScope> | undefined;
const getCollapseScope = () => collapseScope ??= createCollapseScope();

// Open/closed state lives in a hidden plugin setting so it survives panel remounts
// and restarts (Discord desktop has no localStorage). Keys are "<userId>/<key>"; a user
// with no saved state yet inherits the old unscoped value, then false.
function readCollapsed(key: string, scope: string): boolean {
    const stored = settings.store.collapsedSections ?? {};
    return stored[`${scope}/${key}`] ?? stored[key] ?? false;
}

// For a variable set of keys in one scope, e.g. one per rule group.
function usePersistedCollapsedKeys(scope: string) {
    // Read from the setting on every render so switching profiles shows that user's state.
    const [, rerender] = React.useReducer((n: number) => n + 1, 0);
    const isCollapsed = (key: string) => readCollapsed(key, scope);
    const toggle = React.useCallback((key: string) => {
        settings.store.collapsedSections = {
            ...settings.store.collapsedSections,
            [`${scope}/${key}`]: !readCollapsed(key, scope)
        };
        rerender();
    }, [scope]);
    return [isCollapsed, toggle] as const;
}

function usePersistedCollapsed(key: string, scopeOverride?: string) {
    const contextScope = React.useContext(getCollapseScope());
    const [isCollapsed, toggleKey] = usePersistedCollapsedKeys(scopeOverride ?? contextScope);
    const toggle = React.useCallback(() => toggleKey(key), [toggleKey, key]);
    return [isCollapsed(key), toggle] as const;
}

function CollapseToggle({ collapsed, onToggle, children }: { collapsed: boolean; onToggle: () => void; children: React.ReactNode; }) {
    return (
        <button type="button" aria-expanded={!collapsed} onClick={onToggle} className={COLLAPSE_TOGGLE_CLASS}>
            {children}
            <span style={{ fontSize: "10px", color: "#b5bac1", transform: collapsed ? "rotate(-90deg)" : "none", transition: "transform 0.15s ease" }}>
                ▼
            </span>
        </button>
    );
}

function CollapsibleSection({ id, title, children }: { id: string; title: string; children: React.ReactNode; }) {
    const [collapsed, toggleCollapsed] = usePersistedCollapsed(`${SECTION_COLLAPSED_KEY_PREFIX}${id}`);
    return (
        <div style={sectionStyle}>
            <CollapseToggle collapsed={collapsed} onToggle={toggleCollapsed}>
                <span style={{ ...sectionHeaderStyle, fontWeight: 600 }}>{title}</span>
            </CollapseToggle>
            {!collapsed && children}
        </div>
    );
}

function ConfigPanel(props: any) {
    const activeUserId = resolveSessionUserId(props);
    const profileUserId = getProfileUserId(props) ?? activeUserId;
    const CollapseScope = getCollapseScope();
    const hasValidProfileTarget = isDiscordId(profileUserId);
    const isOwnProfile = !hasValidProfileTarget || profileUserId === activeUserId;
    const panelOpenInfo = getProfilePanelOpenInfo(props);
    const isPanelOpen = panelOpenInfo.isOpen;
    const hasExplicitPanelOpenState = panelOpenInfo.hasExplicitState;

    const [newEditorId, setNewEditorId] = React.useState("");
    const [allowedEditors, setAllowedEditors] = React.useState<string[]>([]);
    const [pendingRequests, setPendingRequests] = React.useState<string[]>([]);
    const [status, setStatus] = React.useState("");
    const [editableConfig, setEditableConfig] = React.useState<LocalConfig>(() => mergeLocalConfig(interceptConfig));
    const [censoredWordsText, setCensoredWordsText] = React.useState(() => toLines(interceptConfig.censored_words));
    const [timeoutAdjustments, setTimeoutAdjustments] = React.useState<Record<ModeTimeoutFieldKey, string>>(
        () => createTimeoutAdjustmentDefaults()
    );
    const [groupTimeoutAdjustments, setGroupTimeoutAdjustments] = React.useState<Record<number, string>>({});
    const [isRulesEditorOpen, setIsRulesEditorOpen] = React.useState(false);
    const [advancedRuleGroups, setAdvancedRuleGroups] = React.useState<Record<number, boolean>>({});
    const rulesEditorScrollRef = React.useRef<HTMLDivElement>(null);
    const flipSnapshotRef = React.useRef<Map<string, number> | null>(null);
    const dragSourceRef = React.useRef<{ kind: "g" | "r"; key: string; groupId: number; id: number; } | null>(null);
    const [draggingKey, setDraggingKey] = React.useState<string | null>(null);
    const [dropIndicator, setDropIndicator] = React.useState<{ key: string; after: boolean; } | null>(null);
    const rulesEditorDialogRef = React.useRef<HTMLDivElement>(null);
    // Rules have no id, so keys live in a list parallel to editableConfig.rules. It survives
    // autosave reloads (same rules, same positions) and is spliced on removal, so inputs keep
    // their focus and state instead of shifting onto a neighbouring rule.
    const ruleKeysRef = React.useRef<number[]>([]);
    const nextRuleKeyRef = React.useRef(0);
    const [nowMs, setNowMs] = React.useState(() => Date.now());
    const [canViewRemote, setCanViewRemote] = React.useState(isOwnProfile);
    const [isPanelCollapsed, togglePanelCollapsed] = usePersistedCollapsed(PANEL_COLLAPSED_KEY, profileUserId);
    const [isRulesEditorKeyCollapsed, toggleRulesEditorKey] = usePersistedCollapsedKeys(profileUserId);
    const skipAutosaveRef = React.useRef(true);
    const lastSavedSnapshotRef = React.useRef("");
    const saveQueueRef = React.useRef(Promise.resolve());
    const remoteStateRef = React.useRef<RemoteConfigState | null>(null);
    const refreshInFlightRef = React.useRef(false);
    // Snapshot of what the editor currently shows. Async loads/saves compare against it so a
    // result that lands after the user kept typing doesn't overwrite the newer edits.
    const editorSnapshot = JSON.stringify(mergeLocalConfig({
        ...editableConfig,
        pet_words: getPetWordsForType(editableConfig.config.pet_type, editableConfig.pet_words),
        censored_words: fromLines(censoredWordsText)
    }));
    const editorSnapshotRef = React.useRef(editorSnapshot);
    editorSnapshotRef.current = editorSnapshot;
    const remoteSourceRef = React.useRef<"auto" | "pc" | "mobile">("mobile");
    const stopKeyPropagation = React.useCallback((event: React.KeyboardEvent) => {
        event.stopPropagation();
    }, []);
    const stopMousePropagation = React.useCallback((event: React.MouseEvent) => {
        event.stopPropagation();
    }, []);

    const blocked_by_dom = editableConfig.config.blocked_by_dom;

    const inputStyle: React.CSSProperties = {
        width: "100%",
        boxSizing: "border-box",
        borderRadius: "6px",
        border: "1px solid #3f4147",
        background: "#1e1f22",
        color: "#f2f3f5",
        padding: "5px 8px"
    };
    const buttonStyle: React.CSSProperties = {
        borderRadius: "6px",
        border: "1px solid #5865f2",
        background: "#5865f2",
        color: "white",
        padding: "5px 10px",
        cursor: "pointer"
    };

    const updateFromConfig = React.useCallback((config: LocalConfig) => {
        skipAutosaveRef.current = true;
        setEditableConfig(config);
        setCensoredWordsText(toLines(config.censored_words));
        lastSavedSnapshotRef.current = JSON.stringify({
            ...config,
            pet_words: config.pet_words,
            censored_words: config.censored_words
        });
    }, []);

    const refresh = React.useCallback(async () => {
        if (refreshInFlightRef.current) return;
        refreshInFlightRef.current = true;
        const snapshotAtStart = editorSnapshotRef.current;
        const editedSinceStart = () => editorSnapshotRef.current !== snapshotAtStart;
        console.info(`${LOG_PREFIX} refresh:start`, { activeUserId, profileUserId, isOwnProfile });
        try {
            const identityError = getIdentityValidationError(activeUserId, profileUserId, isOwnProfile);
            if (identityError) {
                setCanViewRemote(false);
                setStatus(identityError);
                console.warn(`${LOG_PREFIX} refresh:blocked_invalid_identity`, { activeUserId, profileUserId, isOwnProfile });
                return;
            }
            if (isOwnProfile) {
                if (activeLoopbackTransport === "in_app_mobile") {
                    await syncInAppLoopback(homeRelayUrl(), activeUserId).catch(() => {});
                }
                const [config, editors, requests] = await Promise.all([
                    readLocalConfig(),
                    getAllowedEditors(activeUserId),
                    getAllAccessRequests(activeUserId)
                ]);
                if (!editedSinceStart()) updateFromConfig(config);
                setAllowedEditors(editors.allowed_editors.sort());
                setPendingRequests(requests.requests.sort());
                setCanViewRemote(true);
                console.info(`${LOG_PREFIX} refresh:success`, {
                    activeUserId,
                    profileUserId,
                    isOwnProfile,
                    summary: configLogSummary(config)
                });
                return;
            }

            let remote: { config: LocalConfig; revision: number | null; };
            try {
                remote = await onUserRelay(profileUserId, relay => readRemoteConfig(relay, activeUserId, profileUserId, "mobile"));
                remoteSourceRef.current = "mobile";
            } catch (err) {
                const status = parseErrorStatusCode(err);
                if (status !== 404) throw err;
                remote = await onUserRelay(profileUserId, relay => readRemoteConfig(relay, activeUserId, profileUserId, "auto"));
                remoteSourceRef.current = "auto";
            }
            if (!editedSinceStart()) {
                updateFromConfig(remote.config);
                remoteStateRef.current = { userId: profileUserId, base: remote.config, config: remote.config, revision: remote.revision };
            }
            setCanViewRemote(true);
            console.info(`${LOG_PREFIX} refresh:success`, {
                activeUserId,
                profileUserId,
                isOwnProfile,
                summary: configLogSummary(remote.config)
            });
        } catch (err) {
            setCanViewRemote(false);
            setStatus(formatConfigAccessError(err, profileUserId));
            console.error(`${LOG_PREFIX} refresh:failed`, { activeUserId, profileUserId, isOwnProfile, error: String(err) });
        } finally {
            refreshInFlightRef.current = false;
        }
    }, [activeUserId, isOwnProfile, profileUserId, updateFromConfig]);

    React.useEffect(() => {
        if (!isPanelOpen) return;
        skipAutosaveRef.current = true;
        setCanViewRemote(isOwnProfile);
        if (!isOwnProfile) {
            setAllowedEditors([]);
            setPendingRequests([]);
            setStatus(`Loading ${profileUserId}'s profile config...`);
        } else {
            setStatus("Loading your profile config...");
        }
    }, [activeUserId, isOwnProfile, isPanelOpen, profileUserId]);

    React.useEffect(() => {
        if (!isPanelOpen) return;
        refresh().catch(err => setStatus(formatConfigAccessError(err, profileUserId)));
    }, [isPanelOpen, refresh]);

    React.useEffect(() => {
        if (!isPanelOpen || hasExplicitPanelOpenState) return;
        const handle = setInterval(() => {
            const currentSnapshot = JSON.stringify({
                ...editableConfig,
                pet_words: getPetWordsForType(editableConfig.config.pet_type, editableConfig.pet_words),
                censored_words: fromLines(censoredWordsText)
            });
            if (currentSnapshot !== lastSavedSnapshotRef.current) return;
            refresh().catch(err => setStatus(formatConfigAccessError(err, profileUserId)));
        }, 1500);
        return () => clearInterval(handle);
    }, [censoredWordsText, editableConfig, hasExplicitPanelOpenState, isPanelOpen, refresh]);

    React.useEffect(() => {
        const handle = setInterval(() => {
            setNowMs(Date.now());
        }, 1000);
        return () => clearInterval(handle);
    }, []);

    const setTimeoutValue = React.useCallback((field: ModeTimeoutFieldKey, nextIso: string) => {
        setEditableConfig(prev => ({
            ...prev,
            config: {
                ...prev.config,
                [field]: nextIso
            }
        }));
    }, []);

    const addTimeoutAmount = React.useCallback((field: ModeTimeoutFieldKey, multiplierSeconds: number) => {
        const amount = Number(timeoutAdjustments[field]);
        if (!Number.isFinite(amount) || amount <= 0) {
            setStatus(`Enter a positive number for ${field}`);
            return;
        }

        const nextIso = extendTimeout(editableConfig.config[field], nowMs, amount * multiplierSeconds);
        setTimeoutValue(field, nextIso);
        setStatus(`${field}: ${formatTimeoutStatus(nextIso, nowMs)}`);
    }, [editableConfig.config, nowMs, setTimeoutValue, timeoutAdjustments]);

    const setPermanentTimeout = React.useCallback((field: ModeTimeoutFieldKey) => {
        setTimeoutValue(field, farFuture);
        setStatus(`${field}: Permanent`);
    }, [setTimeoutValue]);

    const setTimeoutOff = React.useCallback((field: ModeTimeoutFieldKey) => {
        setTimeoutValue(field, epoch);
        setStatus(`${field}: Off`);
    }, [setTimeoutValue]);

    const setGroupTimeout = React.useCallback((groupId: number, nextIso: string) => {
        setEditableConfig(prev => ({
            ...prev,
            rules_groups: prev.rules_groups.map(group => (
                group.id === groupId ? { ...group, timeout_end: nextIso } : group
            ))
        }));
    }, []);

    const addGroupTimeoutAmount = React.useCallback((groupId: number, multiplierSeconds: number) => {
        const amount = Number(groupTimeoutAdjustments[groupId] ?? "1");
        if (!Number.isFinite(amount) || amount <= 0) {
            setStatus(`Enter a positive number for group ${groupId}`);
            return;
        }

        setEditableConfig(prev => ({
            ...prev,
            rules_groups: prev.rules_groups.map(group => {
                if (group.id !== groupId) return group;
                return { ...group, timeout_end: extendTimeout(group.timeout_end, nowMs, amount * multiplierSeconds) };
            })
        }));
    }, [groupTimeoutAdjustments, nowMs]);

    const setGroupPermanentTimeout = React.useCallback((groupId: number) => {
        setGroupTimeout(groupId, farFuture);
    }, [setGroupTimeout]);

    const addRuleGroup = React.useCallback(() => {
        setEditableConfig(prev => {
            const nextGroupId = prev.rules_groups.reduce((maxId, group) => Math.max(maxId, group.id), 0) + 1;
            const nextOrder = prev.rules_groups.length;
            return {
                ...prev,
                rules_groups: [
                    ...prev.rules_groups,
                    { id: nextGroupId, name: `Group ${nextGroupId}`, timeout_end: farFuture, enabled: true, order: nextOrder }
                ]
            };
        });
    }, []);

    const removeRuleGroup = React.useCallback((groupId: number) => {
        ruleKeysRef.current = ruleKeysRef.current.filter((_, index) => editableConfig.rules[index]?.group_id !== groupId);
        setEditableConfig(prev => withoutDanglingRuleActions({
            ...prev,
            rules_groups: prev.rules_groups.filter(group => group.id !== groupId),
            rules: prev.rules.filter(rule => rule.group_id !== groupId)
        }));
    }, [editableConfig.rules]);

    // Both renumber the whole list (0, 1, 2, ...) so duplicate or gapped order values can't make a move a no-op.
    const reorderRuleGroup = React.useCallback((groupId: number, targetGroupId: number, placeAfter: boolean) => {
        setEditableConfig(prev => {
            const sorted = [...prev.rules_groups].sort((a, b) => a.order - b.order);
            const next = placeInOrder(sorted, sorted.findIndex(group => group.id === groupId), sorted.findIndex(group => group.id === targetGroupId), placeAfter);
            if (!next) return prev;
            const orderById = new Map(next.map((group, order) => [group.id, order]));
            return {
                ...prev,
                rules_groups: prev.rules_groups.map(group => ({ ...group, order: orderById.get(group.id) ?? group.order }))
            };
        });
    }, []);

    // Rules only move within their own group; a target in another group is ignored.
    const reorderRule = React.useCallback((ruleIndex: number, targetIndex: number, placeAfter: boolean) => {
        setEditableConfig(prev => {
            const groupId = prev.rules[ruleIndex]?.group_id;
            const siblings = prev.rules
                .map((rule, index) => ({ rule, index }))
                .filter(item => item.rule.group_id === groupId)
                .sort((a, b) => a.rule.order - b.rule.order);
            const next = placeInOrder<{ rule: Rule; index: number; }>(siblings, siblings.findIndex(item => item.index === ruleIndex), siblings.findIndex(item => item.index === targetIndex), placeAfter);
            if (!next) return prev;
            const orderByIndex = new Map(next.map((item, order) => [item.index, order]));
            return {
                ...prev,
                rules: prev.rules.map((rule, index) => {
                    const order = orderByIndex.get(index);
                    return order === undefined ? rule : { ...rule, order };
                })
            };
        });
    }, []);

    const updateRuleGroup = React.useCallback((groupId: number, updater: (group: RuleGroup) => RuleGroup) => {
        setEditableConfig(prev => ({
            ...prev,
            rules_groups: prev.rules_groups.map(group => (group.id === groupId ? updater(group) : group))
        }));
    }, []);

    const addRuleToGroup = React.useCallback((groupId: number) => {
        setEditableConfig(prev => {
            const nextOrder = prev.rules
                .filter(rule => rule.group_id === groupId)
                .reduce((maxOrder, rule) => Math.max(maxOrder, rule.order), -1) + 1;
            return {
                ...prev,
                rules: [
                    ...prev.rules,
                    {
                        id: prev.rules.reduce((maxId, rule) => Math.max(maxId, rule.id), 0) + 1,
                        rule_regex: "",
                        rule_replacement: "",
                        regex_normalize: false,
                        enabled: true,
                        chance_to_apply: 1,
                        order: nextOrder,
                        group_id: groupId,
                        actions: []
                    }
                ]
            };
        });
    }, []);

    const updateRuleAtIndex = React.useCallback((ruleIndex: number, updater: (rule: Rule) => Rule) => {
        setEditableConfig(prev => ({
            ...prev,
            rules: prev.rules.map((rule, index) => (index === ruleIndex ? updater(rule) : rule))
        }));
    }, []);

    const removeRuleAtIndex = React.useCallback((ruleIndex: number) => {
        ruleKeysRef.current.splice(ruleIndex, 1);
        setEditableConfig(prev => withoutDanglingRuleActions({
            ...prev,
            rules: prev.rules.filter((_, index) => index !== ruleIndex)
        }));
    }, []);

    const saveConfig = React.useCallback(async (baseConfig: LocalConfig, options?: { quiet?: boolean }) => {
        const mergedConfig = mergeLocalConfig({
            ...baseConfig,
            pet_words: getPetWordsForType(baseConfig.config.pet_type, baseConfig.pet_words),
            censored_words: fromLines(censoredWordsText)
        });
        let appliedConfig = mergedConfig;
        console.info(`${LOG_PREFIX} saveConfig:start`, {
            activeUserId,
            profileUserId,
            isOwnProfile,
            quiet: Boolean(options?.quiet),
            summary: configLogSummary(mergedConfig)
        });
        if (isOwnProfile) {
            appliedConfig = await saveLocalConfig(activeUserId, mergedConfig);
            // If the editor moved on while this save was queued or running, newer saves follow;
            // applying this result would revert those edits.
            if (editorSnapshotRef.current === JSON.stringify(mergedConfig)) updateFromConfig(appliedConfig);
            if (!options?.quiet) setStatus("Auto-saved local config");
        } else {
            // Without a loaded version of this profile (none read yet) it saves unchecked, as before.
            const known = remoteStateRef.current?.userId === profileUserId
                ? remoteStateRef.current
                : { userId: profileUserId, base: mergedConfig, config: mergedConfig, revision: null };
            // A merged result reaches the editor with the next refresh.
            remoteStateRef.current = await onUserRelay(profileUserId, relay => pushRemoteConfigEdits(
                relay,
                activeUserId,
                mergedConfig,
                known,
                remoteSourceRef.current
            ));
            if (!options?.quiet) setStatus(`Auto-saved ${profileUserId}'s config via relay`);
        }
        lastSavedSnapshotRef.current = JSON.stringify(appliedConfig);
        console.info(`${LOG_PREFIX} saveConfig:success`, {
            activeUserId,
            profileUserId,
            isOwnProfile,
            summary: configLogSummary(appliedConfig)
        });
    }, [activeUserId, censoredWordsText, isOwnProfile, profileUserId, updateFromConfig]);

    React.useEffect(() => {
        if (!(isOwnProfile || canViewRemote)) return;
        if (skipAutosaveRef.current) {
            skipAutosaveRef.current = false;
            return;
        }

        const nextConfig = mergeLocalConfig({
            ...editableConfig,
            pet_words: getPetWordsForType(editableConfig.config.pet_type, editableConfig.pet_words),
            censored_words: fromLines(censoredWordsText)
        });
        const nextSnapshot = JSON.stringify(nextConfig);
        const forcePushToLoopback = isOwnProfile && activeLoopbackTransport === "in_app_mobile";
        if (!forcePushToLoopback && nextSnapshot === lastSavedSnapshotRef.current) return;

        console.info(`${LOG_PREFIX} autosave:enqueue`, {
            activeUserId,
            profileUserId,
            isOwnProfile,
            summary: configLogSummary(nextConfig)
        });
        saveQueueRef.current = saveQueueRef.current
            .catch(() => {})
            .then(() => saveConfig(nextConfig))
            .catch(err => setStatus(`Auto-save failed: ${String(err)}`));
    }, [canViewRemote, censoredWordsText, editableConfig, isOwnProfile, saveConfig]);

    const renderTimeoutControls = (field: ModeTimeoutFieldKey, label: string) => (
        <div style={{ display: "grid", gap: "6px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: "6px", flexWrap: "wrap" }}>
                <strong>{label}</strong>
                <span style={{ color: "#b5bac1" }}>{formatTimeoutStatus(editableConfig.config[field], nowMs)}</span>
            </div>
            <div style={{ display: "flex", gap: "6px", alignItems: "center", flexWrap: "wrap" }}>
                <input
                    style={{ ...inputStyle, width: "110px" }}
                    type="number"
                    min={1}
                    value={timeoutAdjustments[field]}
                    onChange={e => {
                        const nextValue = e.currentTarget.value;
                        setTimeoutAdjustments(prev => ({
                            ...prev,
                            [field]: nextValue
                        }));
                    }}
                />
                <button style={buttonStyle} onClick={() => addTimeoutAmount(field, 1)}>Add Seconds</button>
                <button style={buttonStyle} onClick={() => addTimeoutAmount(field, 60)}>Add Minutes</button>
                <button style={buttonStyle} onClick={() => addTimeoutAmount(field, 3600)}>Add Hours</button>
                <button style={buttonStyle} onClick={() => setPermanentTimeout(field)}>Permanent</button>
                <button style={buttonStyle} onClick={() => setTimeoutOff(field)}>Off</button>
            </div>
        </div>
    );

    // Start focus on the dialog itself, not on its first button as showModal() would.
    React.useEffect(() => {
        if (isRulesEditorOpen) rulesEditorDialogRef.current?.focus();
    }, [isRulesEditorOpen]);

    // FLIP: after a reorder renders, slide each moved card from where it was to where it is now.
    React.useLayoutEffect(() => {
        const before = flipSnapshotRef.current;
        if (!before) return;
        flipSnapshotRef.current = null;
        if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
        rulesEditorScrollRef.current?.querySelectorAll<HTMLElement>(`[${FLIP_KEY_ATTR}]`).forEach(el => {
            const previousTop = before.get(el.getAttribute(FLIP_KEY_ATTR)!);
            if (previousTop === undefined) return;
            const dy = previousTop - el.getBoundingClientRect().top;
            if (Math.abs(dy) < 1) return;
            el.animate([{ transform: `translateY(${dy}px)` }, { transform: "translateY(0)" }], { duration: 180, easing: "ease-out" });
        });
    });

    const ruleKeys = ruleKeysRef.current;
    if (ruleKeys.length > editableConfig.rules.length) ruleKeys.length = editableConfig.rules.length;
    while (ruleKeys.length < editableConfig.rules.length) ruleKeys.push(nextRuleKeyRef.current++);

    const dangerButtonStyle: React.CSSProperties = { ...buttonStyle, background: "#da373c", borderColor: "#da373c" };
    const closeRulesEditor = () => setIsRulesEditorOpen(false);
    // The editor is a modal <dialog> rendered inside the panel, not portaled to <body>: the browser's
    // top layer shows it above everything, and its DOM stays inside the profile popout, whose
    // outside-click check would otherwise close the popout (and the editor with it) on every click.
    const showRulesEditorModal = React.useCallback((dialog: HTMLDialogElement | null) => {
        if (dialog && !dialog.open) dialog.showModal();
    }, []);

    // Records where the cards of one kind are, then applies the reorder; the layout effect animates the difference.
    // Only one kind is recorded so rules don't double-move when their whole group slides.
    const animateReorder = (kind: "g" | "r", change: () => void) => {
        const snapshot = new Map<string, number>();
        rulesEditorScrollRef.current?.querySelectorAll<HTMLElement>(`[${FLIP_KEY_ATTR}^="${kind}-"]`).forEach(el => {
            snapshot.set(el.getAttribute(FLIP_KEY_ATTR)!, el.getBoundingClientRect().top);
        });
        flipSnapshotRef.current = snapshot;
        change();
    };

    const endDrag = () => {
        dragSourceRef.current = null;
        setDraggingKey(null);
        setDropIndicator(null);
    };

    // A card only becomes draggable while its handle is held, so text selection in its inputs keeps working.
    const armDrag = (e: React.MouseEvent<HTMLElement>) => {
        const card = e.currentTarget.closest<HTMLElement>(`[${FLIP_KEY_ATTR}]`);
        if (!card) return;
        card.draggable = true;
        document.addEventListener("mouseup", () => { card.draggable = false; }, { once: true });
    };

    // Drag & drop props for a group ("g") or rule ("r") card. Rules only accept rules from the same group.
    const reorderDragProps = (kind: "g" | "r", key: string, groupId: number, id: number, dropOnto: (sourceId: number, placeAfter: boolean) => void) => {
        const flipKey = `${kind}-${key}`;
        const accepts = () => {
            const source = dragSourceRef.current;
            return source && source.kind === kind && (kind === "g" || source.groupId === groupId) ? source : null;
        };
        const isLowerHalf = (e: React.DragEvent<HTMLElement>) => {
            const rect = e.currentTarget.getBoundingClientRect();
            return e.clientY > rect.top + rect.height / 2;
        };
        return {
            [FLIP_KEY_ATTR]: flipKey,
            onDragStart: (e: React.DragEvent<HTMLElement>) => {
                if (e.target !== e.currentTarget) return; // a rule drag bubbling through its group
                e.stopPropagation();
                dragSourceRef.current = { kind, key, groupId, id };
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData(RULE_DRAG_MIME, flipKey);
                setDraggingKey(flipKey);
            },
            onDragOver: (e: React.DragEvent<HTMLElement>) => {
                const source = accepts();
                if (!source) return;
                e.preventDefault();
                e.stopPropagation();
                e.dataTransfer.dropEffect = "move";
                const after = isLowerHalf(e);
                setDropIndicator(prev => (
                    source.key === key ? null : prev?.key === flipKey && prev.after === after ? prev : { key: flipKey, after }
                ));
            },
            onDrop: (e: React.DragEvent<HTMLElement>) => {
                const source = accepts();
                if (!source) return;
                e.preventDefault();
                e.stopPropagation();
                if (source.key !== key) dropOnto(source.id, isLowerHalf(e));
                endDrag();
            },
            onDragEnd: (e: React.DragEvent<HTMLElement>) => {
                e.currentTarget.draggable = false;
                endDrag();
            }
        };
    };

    // Visual state of a card while dragging: the dragged card fades, the drop target shows a line on the side it will land.
    const reorderDragStyle = (flipKey: string): React.CSSProperties => ({
        ...(draggingKey === flipKey ? { opacity: 0.4 } : {}),
        ...(dropIndicator?.key === flipKey ? { boxShadow: `0 ${dropIndicator.after ? 3 : -3}px 0 0 #5865f2` } : {})
    });
    // Opening/closing a group animates its height. Keep its header where it was on screen for the
    // whole animation (a pinned header would otherwise be carried off-screen when its group shrinks),
    // so the cursor stays over the toggle.
    const toggleRuleGroupCollapsed = (groupId: number, trigger: HTMLElement) => {
        toggleRulesEditorKey(`${RULE_GROUP_COLLAPSED_KEY_PREFIX}${groupId}`);
        const header = trigger.closest(`.${GROUP_HEADER_CLASS}`);
        const scroller = rulesEditorScrollRef.current;
        if (!header || !scroller) return;
        const anchorTop = header.getBoundingClientRect().top;
        const stopAt = performance.now() + 250;
        const keepHeaderInPlace = () => {
            scroller.scrollTop += header.getBoundingClientRect().top - anchorTop;
            if (performance.now() < stopAt) requestAnimationFrame(keepHeaderInPlace);
        };
        requestAnimationFrame(keepHeaderInPlace);
    };
    const smallButtonStyle: React.CSSProperties = { ...buttonStyle, padding: "3px 8px" };
    // Green "Enabled" / red "Disabled" toggle, shared by rule groups and rules.
    const renderEnabledToggle = (label: string, enabled: boolean, onToggle: () => void) => (
        <button
            type="button"
            aria-pressed={enabled}
            aria-label={`${label} enabled`}
            onClick={onToggle}
            style={{
                ...smallButtonStyle,
                minWidth: "80px",
                fontWeight: 600,
                background: enabled ? "#248046" : "#da373c",
                borderColor: enabled ? "#248046" : "#da373c"
            }}
        >
            {enabled ? "Enabled" : "Disabled"}
        </button>
    );
    // order number, ↑, ↓. The number is the stored order value as plain text; only the arrows change it.
    const renderOrderControls = (label: string, order: number, isFirst: boolean, isLast: boolean, move: (direction: -1 | 1) => void) => {
        const arrowStyle = (disabled: boolean): React.CSSProperties => ({
            ...buttonStyle,
            padding: "3px 8px",
            opacity: disabled ? 0.4 : 1,
            cursor: disabled ? "default" : "pointer"
        });
        return (
            // marginLeft auto pushes the controls (and anything after them) to the right edge of the row.
            <div role="group" aria-label={`${label} order`} style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: "4px" }}>
                {/* Knurled grip (2x3 dot grid). Padding widens the grab area; the dots stay inside the content box. */}
                <span
                    aria-hidden="true"
                    title={`Drag to reorder ${label}`}
                    onMouseDown={armDrag}
                    style={{
                        width: "10px",
                        height: "15px",
                        padding: "4px 6px",
                        cursor: "grab",
                        backgroundImage: "radial-gradient(circle, #b5bac1 1.1px, transparent 1.6px)",
                        backgroundSize: "5px 5px",
                        backgroundOrigin: "content-box",
                        backgroundClip: "content-box"
                    }}
                />
                <span style={{ minWidth: "1.5em", textAlign: "right", fontSize: "0.8em", color: "#b5bac1" }}>{order}</span>
                <button style={arrowStyle(isFirst)} disabled={isFirst} aria-label={`Move ${label} up`} onClick={() => move(-1)}>↑</button>
                <button style={arrowStyle(isLast)} disabled={isLast} aria-label={`Move ${label} down`} onClick={() => move(1)}>↓</button>
            </div>
        );
    };
    // Shared by the per-group column headings and each rule row so they line up.
    // First column: the rule's collapse toggle.
    const ruleColumnsStyle: React.CSSProperties = { display: "grid", gridTemplateColumns: "28px minmax(0, 1fr) 1em minmax(0, 1fr)", gap: "8px" };

    // Rule actions: pick what to change (a mode, setting, group or rule), then the change, then its value.
    const ruleActionFields = listRuleActionFields(editableConfig);
    const ruleActionEntities = ruleActionFields.filter((field, position) => ruleActionFields.findIndex(other => other.entity === field.entity) === position);
    const ruleActionEntitySections: Array<[string, RuleActionField[]]> = [
        ["Modes & settings", ruleActionEntities.filter(entity => !/^(group|rule)\./.test(entity.entity))],
        ["Rule groups", ruleActionEntities.filter(entity => entity.entity.startsWith("group."))],
        ["Rules", ruleActionEntities.filter(entity => entity.entity.startsWith("rule."))]
    ];
    const compactInputStyle: React.CSSProperties = { ...inputStyle, width: "auto", padding: "3px 6px" };
    const renderRuleActionValue = (field: RuleActionField, action: RuleAction, setAction: (next: RuleAction) => void, invalid: boolean) => {
        const { value } = action;
        switch (field.kind) {
            case "timer":
                return (
                    <input
                        aria-label="Duration"
                        aria-invalid={invalid || undefined}
                        placeholder="5m"
                        style={{ ...compactInputStyle, width: "90px", ...(invalid ? { borderColor: "#da373c" } : {}) }}
                        value={String(value ?? "")}
                        onChange={e => setAction({ ...action, value: e.currentTarget.value })}
                    />
                );
            case "percent": {
                const percent = Math.round(Number(value) * 100);
                return (
                    <label style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                        <input aria-label="Percent" type="number" min={0} max={100} step={1} style={{ ...compactInputStyle, width: "64px" }} value={percent} onChange={e => {
                            setAction({ ...action, value: parseNumericInput(e.currentTarget.value, percent, { min: 0, max: 100 }) / 100 });
                        }} />%
                    </label>
                );
            }
            case "number": {
                // An amount to add or take away is never negative; a value to set stays in the field's range.
                const limits = action.op === "set" ? { min: field.min, max: field.max } : { min: 0 };
                return (
                    <input aria-label="Amount" type="number" step={1} min={limits.min} max={limits.max} style={{ ...compactInputStyle, width: "70px" }} value={Number(value)} onChange={e => {
                        setAction({ ...action, value: Math.round(parseNumericInput(e.currentTarget.value, Number(value), limits)) });
                    }} />
                );
            }
            case "pet_type":
                return (
                    <select aria-label="Pet type" style={compactInputStyle} value={Number(value)} onChange={e => setAction({ ...action, value: Number(e.currentTarget.value) })}>
                        {petTypeOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                    </select>
                );
            default:
                return <input aria-label={field.label} style={{ ...compactInputStyle, flex: "1 1 140px" }} value={String(value ?? "")} onChange={e => setAction({ ...action, value: e.currentTarget.value })} />;
        }
    };
    // The optional ceiling of an increase or floor of a decrease; empty means no limit.
    const renderRuleActionLimit = (field: RuleActionField, action: RuleAction, setAction: (next: RuleAction) => void) => {
        if (action.op !== "increase" && action.op !== "decrease") return null;
        const isPercent = field.kind === "percent";
        const shown = action.limit === undefined ? "" : String(isPercent ? Math.round(action.limit * 100) : action.limit);
        const range = isPercent ? { min: 0, max: 100 } : { min: field.min, max: field.max };
        return (
            <label style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                {action.op === "increase" ? "but not above" : "but not below"}
                <input
                    aria-label={action.op === "increase" ? "Ceiling" : "Floor"}
                    type="number"
                    step={1}
                    min={range.min}
                    max={range.max}
                    placeholder="no limit"
                    style={{ ...compactInputStyle, width: "80px" }}
                    value={shown}
                    onChange={e => {
                        const { limit: _previous, ...withoutLimit } = action;
                        const text = e.currentTarget.value.trim();
                        if (!text || !Number.isFinite(Number(text))) return setAction(withoutLimit);
                        const entered = parseNumericInput(text, 0, range);
                        setAction({ ...withoutLimit, limit: isPercent ? entered / 100 : Math.round(entered) });
                    }}
                />{isPercent && "%"}
            </label>
        );
    };
    const renderRuleAction = (ruleIndex: number, ruleId: number, action: RuleAction, actionIndex: number) => {
        const field = ruleActionFields.find(candidate => candidate.target === action.target);
        const setAction = (next: RuleAction) => updateRuleAtIndex(ruleIndex, current => ({
            ...current,
            actions: current.actions.map((existing, position) => (position === actionIndex ? next : existing))
        }));
        const choices = field
            ? ruleActionFields
                .filter(candidate => candidate.entity === field.entity)
                .flatMap(candidate => ruleActionOps[candidate.kind].map(({ op, label }) => ({ field: candidate, op, label: label.replace("{field}", candidate.label) })))
            : [];
        const takesValue = field ? ruleActionTakesValue(field.kind, action.op) : false;
        const durationInvalid = field?.kind === "timer" && takesValue && parseDuration(String(action.value ?? "")) === null;
        // A new target or change keeps the before/after choice made for this action.
        const keepTiming = (next: RuleAction): RuleAction => (action.after_message === undefined ? next : { ...next, after_message: action.after_message });
        const after = triggersAfterMessage(action);
        return (
            <div key={actionIndex} role="group" aria-label={`Action ${actionIndex + 1}`} style={{ display: "flex", gap: "6px", alignItems: "center", flexWrap: "wrap" }}>
                <select aria-label="Action target" style={compactInputStyle} value={field?.entity ?? ""} onChange={e => {
                    const entity = e.currentTarget.value;
                    const first = ruleActionFields.find(candidate => candidate.entity === entity);
                    if (first) setAction(keepTiming(createRuleAction(first)));
                }}>
                    {!field && <option value="">Removed target, pick another</option>}
                    {ruleActionEntitySections.map(([label, entities]) => entities.length > 0 && (
                        <optgroup key={label} label={label}>
                            {entities.map(entity => (
                                <option key={entity.entity} value={entity.entity}>
                                    {entity.entityLabel}{entity.entity === `rule.${ruleId}` ? " (this rule)" : ""}
                                </option>
                            ))}
                        </optgroup>
                    ))}
                </select>
                {field && (
                    <select aria-label="Change" style={compactInputStyle} value={`${action.target} ${action.op}`} onChange={e => {
                        const choice = choices.find(candidate => `${candidate.field.target} ${candidate.op}` === e.currentTarget.value);
                        if (!choice) return;
                        const keepValue = choice.field.kind === field.kind && takesValue && ruleActionTakesValue(choice.field.kind, choice.op);
                        // A limit belongs to one field and direction, so a new change starts without one.
                        const { limit: _limit, ...withoutLimit } = action;
                        setAction(keepValue ? { ...withoutLimit, target: choice.field.target, op: choice.op } : keepTiming(createRuleAction(choice.field, choice.op)));
                    }}>
                        {choices.map(choice => (
                            <option key={`${choice.field.target} ${choice.op}`} value={`${choice.field.target} ${choice.op}`}>{choice.label}</option>
                        ))}
                    </select>
                )}
                {field && takesValue && renderRuleActionValue(field, action, setAction, durationInvalid)}
                {field && takesValue && (field.kind === "percent" || field.kind === "number") && renderRuleActionLimit(field, action, setAction)}
                {field && (
                    <button style={smallButtonStyle} aria-pressed={after} title="Before: the change already applies to the message that triggered it. After: it starts with the next message." onClick={() => setAction({ ...action, after_message: !after })}>
                        {after ? "Trigger after the message" : "Trigger before the message"}
                    </button>
                )}
                <button
                    style={{ ...smallButtonStyle, background: "#da373c", borderColor: "#da373c" }}
                    onClick={() => updateRuleAtIndex(ruleIndex, current => ({ ...current, actions: current.actions.filter((_, position) => position !== actionIndex) }))}
                >
                    Remove
                </button>
                {durationInvalid && <span role="alert" style={{ color: "#f23f43", fontSize: "12px" }}>Use a duration like 30s, 5m, 1h 30m or 2d.</span>}
            </div>
        );
    };

    return (
        <div
            style={{ width: "100%", maxWidth: "760px", margin: "0 auto", color: "#f2f3f5", background: "#313338", border: "1px solid #3f4147", borderRadius: isPanelCollapsed ? "8px" : "12px", padding: isPanelCollapsed ? "4px 10px" : "10px", boxSizing: "border-box", display: "grid", gap: "6px" }}
            onKeyDown={stopKeyPropagation}
            onKeyUp={stopKeyPropagation}
            onMouseDown={stopMousePropagation}
            onClick={stopMousePropagation}
        >
            <style>{COLLAPSE_TOGGLE_CSS}</style>
            <CollapseToggle collapsed={isPanelCollapsed} onToggle={togglePanelCollapsed}>
                <span style={{ fontSize: "14px", fontWeight: 600 }}>key intercept</span>
            </CollapseToggle>

            {!isPanelCollapsed && (
            <CollapseScope.Provider value={profileUserId}>
            <div style={sectionStyle}>
                <h3 style={{ margin: 0, fontSize: "16px" }}>Control Center</h3>
                <p style={{ margin: "4px 0 0 0", color: "#b5bac1" }}>
                    {!isOwnProfile ?`Viewing profile ${profileUserId}`:
                    blocked_by_dom ? "Your profile configuration is locked" : "Your profile configuration" }
                </p>
            </div>

            {!isOwnProfile && canViewRemote && (
                <CollapsibleSection id="sub-control" title="Sub Control">
                    <div style={{ display: "flex", alignItems: "center", gap: "6px", marginTop: "6px", flexWrap: "wrap" }}>
                        <button
                            style={{
                                ...buttonStyle,
                                background: "#5865f2",
                                borderColor: "#5865f2"
                            }}
                            onClick={() => {
                                setEditableConfig(prev => ({
                                    ...prev,
                                    config: {
                                        ...prev.config,
                                        blocked_by_dom: !prev.config.blocked_by_dom
                                    }
                                }));
                            }}
                        >
                            Toggle Sub Control
                        </button>
                        <span
                            style={{
                                color: editableConfig.config.blocked_by_dom ? "#da373c" : "#3ba55d",
                                fontWeight: 600
                            }}
                        >
                            {editableConfig.config.blocked_by_dom ? "Sub Control Blocked" : "Sub Control Allowed"}
                        </span>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: "6px", marginTop: "6px", flexWrap: "wrap" }}>
                        <button
                            style={buttonStyle}
                            onClick={() => {
                                setEditableConfig(prev => ({
                                    ...prev,
                                    config: { ...prev.config, plugin_locked: !prev.config.plugin_locked }
                                }));
                            }}
                        >
                            {editableConfig.config.plugin_locked ? "Unlock Plugin" : "Lock Plugin On"}
                        </button>
                        <span style={{ color: editableConfig.config.plugin_locked ? "#da373c" : "#3ba55d", fontWeight: 600 }}>
                            {editableConfig.config.plugin_locked ? "Plugin locked on" : "Plugin can be turned off"}
                        </span>
                    </div>
                    {isSafewordPaused(editableConfig.config) && (
                        <p style={{ margin: "6px 0 0 0", color: "#f0b232", fontWeight: 600 }}>
                            Turned off by their safeword: {formatTimeoutStatus(editableConfig.config.safeword_end, nowMs)} left
                        </p>
                    )}
                </CollapsibleSection>
            )}

            {isOwnProfile && (
                <CollapsibleSection id="safeword" title="Safeword">
                    <p style={{ margin: "6px 0 0 0", color: "#b5bac1" }}>
                        Sending just the safeword as a message sends it unchanged and turns everything off for the time below,
                        or until you turn it back on. Only you can change these.
                    </p>
                    <div style={{ display: "grid", gap: "6px", marginTop: "6px" }}>
                        <label>Safeword<input style={inputStyle} value={editableConfig.config.safeword} placeholder="none" onChange={e => {
                            const safeword = e.currentTarget.value;
                            setEditableConfig(prev => ({ ...prev, config: { ...prev.config, safeword } }));
                        }} /></label>
                        <label>Turned off for (e.g. 30m, 1h, 1d)<input style={inputStyle} value={editableConfig.config.safeword_duration} onChange={e => {
                            const safeword_duration = e.currentTarget.value;
                            setEditableConfig(prev => ({ ...prev, config: { ...prev.config, safeword_duration } }));
                        }} /></label>
                        {parseDuration(editableConfig.config.safeword_duration) === null && (
                            <span style={{ color: "#f23f43" }}>Not a duration: 1h is used.</span>
                        )}
                        {isSafewordPaused(editableConfig.config) && (
                            <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                                <span style={{ color: "#f0b232", fontWeight: 600 }}>
                                    Turned off by the safeword: {formatTimeoutStatus(editableConfig.config.safeword_end, nowMs)} left
                                </span>
                                <button
                                    style={buttonStyle}
                                    onClick={() => {
                                        setEditableConfig(prev => ({ ...prev, config: { ...prev.config, safeword_stopped: new Date(Math.max(Date.now(), Date.parse(prev.config.safeword_started) || 0)).toISOString() } }));
                                    }}
                                >
                                    Turn Back On
                                </button>
                            </div>
                        )}
                    </div>
                </CollapsibleSection>
            )}

            {isOwnProfile && (
                <CollapsibleSection id="plugin-lock" title="Plugin Lock">
                    <div style={{ display: "flex", alignItems: "center", gap: "6px", marginTop: "6px", flexWrap: "wrap" }}>
                        {editableConfig.config.plugin_locked ? (
                            <span style={{ color: "#da373c", fontWeight: 600 }}>
                                Locked on: Vencord can't turn this plugin off. Only an allowed editor can unlock it.
                            </span>
                        ) : (
                            <>
                                <button
                                    style={buttonStyle}
                                    onClick={() => {
                                        setEditableConfig(prev => ({ ...prev, config: { ...prev.config, plugin_locked: true } }));
                                    }}
                                >
                                    Lock Plugin On
                                </button>
                                <span style={{ color: "#b5bac1" }}>Once locked, only an allowed editor can unlock it.</span>
                            </>
                        )}
                    </div>
                </CollapsibleSection>
            )}

            {!isOwnProfile && !canViewRemote && (
                <div style={sectionStyle}>
                    <p style={{ marginTop: 0 }}>You do not currently have permission to view this profile config.</p>
                    <button
                        style={buttonStyle}
                        onClick={async () => {
                            const identityError = getIdentityValidationError(activeUserId, profileUserId, false);
                            if (identityError) {
                                setStatus(identityError);
                                return;
                            }
                            try {
                                await onUserRelay(profileUserId, relay => requestRemoteAccess(relay, activeUserId, profileUserId));
                                setStatus(`Requested config access from ${profileUserId}`);
                            } catch (err) {
                                setStatus(formatConfigAccessError(err, profileUserId));
                            }
                        }}
                    >
                        Request Access
                    </button>
                </div>
            )}

            {((isOwnProfile && !blocked_by_dom) || (!isOwnProfile && canViewRemote)) && (
                <>
                    <CollapsibleSection id="gag" title="Gag">
                        <div style={{ marginTop: "6px" }}>{renderTimeoutControls("gag_end", "Gag timeout")}</div>
                    </CollapsibleSection>

                    <CollapsibleSection id="pet" title="Pet">
                        <div style={{ display: "grid", gap: "6px", marginTop: "6px" }}>
                            {renderTimeoutControls("pet_end", "Pet timeout")}
                            <label>
                                Pet type
                                <select
                                    style={inputStyle}
                                    value={petTypeOptions.some(option => option.value === editableConfig.config.pet_type) ? editableConfig.config.pet_type : petTypeOptions[0].value}
                                    onChange={e => {
                                        const nextValue = Number(e.currentTarget.value);
                                        setEditableConfig(prev => ({
                                            ...prev,
                                            config: {
                                                ...prev.config,
                                                pet_type: nextValue
                                            }
                                        }));
                                    }}
                                >
                                    {petTypeOptions.map(option => (
                                        <option key={option.value} value={option.value}>{option.label}</option>
                                    ))}
                                </select>
                            </label>
                            <label>
                                Pet amount ({Math.round(editableConfig.config.pet_amount * 100)}%)
                                <input
                                    style={inputStyle}
                                    type="range"
                                    min={0}
                                    max={100}
                                    step={1}
                                    value={Math.round(editableConfig.config.pet_amount * 100)}
                                    onChange={e => {
                                        const nextValue = parseNumericInput(e.currentTarget.value, 100, { min: 0, max: 100 });
                                        setEditableConfig(prev => ({
                                            ...prev,
                                            config: {
                                                ...prev.config,
                                                pet_amount: nextValue / 100
                                            }
                                        }));
                                    }}
                                />
                            </label>
                        </div>
                    </CollapsibleSection>

                    <CollapsibleSection id="bimbo" title="Bimbo">
                        <div style={{ display: "grid", gap: "6px", marginTop: "6px" }}>
                            {renderTimeoutControls("bimbo_end", "Bimbo timeout")}
                            <label>Bimbo word length<input style={inputStyle} type="number" min={1} value={editableConfig.config.bimbo_word_length} onChange={e => {
                                const nextValue = e.currentTarget.value;
                                setEditableConfig(prev => ({ ...prev, config: { ...prev.config, bimbo_word_length: Math.floor(parseNumericInput(nextValue, prev.config.bimbo_word_length, { min: 1 })) } }));
                            }} /></label>
                        </div>
                    </CollapsibleSection>

                    <CollapsibleSection id="horny" title="Horny">
                        <div style={{ marginTop: "6px" }}>{renderTimeoutControls("horny_end", "Horny timeout")}</div>
                    </CollapsibleSection>

                    <CollapsibleSection id="drone" title="Drone">
                        <div style={{ display: "grid", gap: "6px", marginTop: "6px" }}>
                            {renderTimeoutControls("drone_end", "Drone timeout")}
                            <label>Drone term<input style={inputStyle} value={editableConfig.drone_config.drone_term} onChange={e => {
                                const nextValue = e.currentTarget.value;
                                setEditableConfig(prev => ({ ...prev, drone_config: { ...prev.drone_config, drone_term: nextValue } }));
                            }} /></label>
                            <label>Drone speech header<input style={inputStyle} value={editableConfig.drone_config.speech_header} onChange={e => {
                                const nextValue = e.currentTarget.value;
                                setEditableConfig(prev => ({ ...prev, drone_config: { ...prev.drone_config, speech_header: nextValue } }));
                            }} /></label>
                            <label>Drone speech footer<input style={inputStyle} value={editableConfig.drone_config.speech_footer} onChange={e => {
                                const nextValue = e.currentTarget.value;
                                setEditableConfig(prev => ({ ...prev, drone_config: { ...prev.drone_config, speech_footer: nextValue } }));
                            }} /></label>
                            <label>Drone action header<input style={inputStyle} value={editableConfig.drone_config.action_header} onChange={e => {
                                const nextValue = e.currentTarget.value;
                                setEditableConfig(prev => ({ ...prev, drone_config: { ...prev.drone_config, action_header: nextValue } }));
                            }} /></label>
                            <label>Drone action footer<input style={inputStyle} value={editableConfig.drone_config.action_footer} onChange={e => {
                                const nextValue = e.currentTarget.value;
                                setEditableConfig(prev => ({ ...prev, drone_config: { ...prev.drone_config, action_footer: nextValue } }));
                            }} /></label>
                            <label>Drone whisper header<input style={inputStyle} value={editableConfig.drone_config.whisper_header} onChange={e => {
                                const nextValue = e.currentTarget.value;
                                setEditableConfig(prev => ({ ...prev, drone_config: { ...prev.drone_config, whisper_header: nextValue } }));
                            }} /></label>
                            <label>Drone whisper footer<input style={inputStyle} value={editableConfig.drone_config.whisper_footer} onChange={e => {
                                const nextValue = e.currentTarget.value;
                                setEditableConfig(prev => ({ ...prev, drone_config: { ...prev.drone_config, whisper_footer: nextValue } }));
                            }} /></label>
                            <label>Drone loud header<input style={inputStyle} value={editableConfig.drone_config.loud_header} onChange={e => {
                                const nextValue = e.currentTarget.value;
                                setEditableConfig(prev => ({ ...prev, drone_config: { ...prev.drone_config, loud_header: nextValue } }));
                            }} /></label>
                            <label>Drone loud footer<input style={inputStyle} value={editableConfig.drone_config.loud_footer} onChange={e => {
                                const nextValue = e.currentTarget.value;
                                setEditableConfig(prev => ({ ...prev, drone_config: { ...prev.drone_config, loud_footer: nextValue } }));
                            }} /></label>
                        </div>
                    </CollapsibleSection>

                    <CollapsibleSection id="uwu" title="UWU">
                        <div style={{ marginTop: "6px" }}>{renderTimeoutControls("uwu_end", "UWU timeout")}</div>
                    </CollapsibleSection>

                    <CollapsibleSection id="censored" title="Censored">
                        <div style={{ display: "grid", gap: "6px", marginTop: "6px" }}>
                            {renderTimeoutControls("censored_end", "Censored timeout")}
                            <label>Censored replacement<input style={inputStyle} value={editableConfig.config.censored_replacement} onChange={e => {
                                const nextValue = e.currentTarget.value;
                                setEditableConfig(prev => ({ ...prev, config: { ...prev.config, censored_replacement: nextValue } }));
                            }} /></label>
                            <label>Censored words (one per line)<textarea style={{ ...inputStyle, minHeight: "90px" }} value={censoredWordsText} onChange={e => setCensoredWordsText(e.currentTarget.value)} /></label>
                        </div>
                    </CollapsibleSection>

                    <CollapsibleSection id="custom-rules" title="Custom Rules">
                        <div style={{ display: "grid", gap: "6px", marginTop: "6px" }}>
                            <p style={{ margin: 0, color: "#b5bac1" }}>{editableConfig.rules_groups.length} group(s), {editableConfig.rules.length} rule(s)</p>
                            <button style={buttonStyle} onClick={() => setIsRulesEditorOpen(true)}>Open rules editor popup</button>
                            <label style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                                <input
                                    type="checkbox"
                                    checked={editableConfig.config.debug}
                                    onChange={e => {
                                        const nextValue = e.currentTarget.checked;
                                        setEditableConfig(prev => ({ ...prev, config: { ...prev.config, debug: nextValue } }));
                                    }}
                                />
                                Debug mode
                            </label>
                            <label>Debug message ({"{original}"} is the message before changes; empty adds nothing)<input style={inputStyle} value={editableConfig.config.debug_message} onChange={e => {
                                const nextValue = e.currentTarget.value;
                                setEditableConfig(prev => ({ ...prev, config: { ...prev.config, debug_message: nextValue } }));
                            }} /></label>
                        </div>
                    </CollapsibleSection>

                    <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                        <button style={buttonStyle} onClick={() => refresh().then(() => setStatus("Reloaded config")).catch(err => setStatus(String(err)))}>Reload</button>
                    </div>
                </>
            )}

            {((isOwnProfile && !blocked_by_dom) || (!isOwnProfile && canViewRemote)) && isRulesEditorOpen && (
                <dialog
                    ref={showRulesEditorModal}
                    className={RULES_EDITOR_CLASS}
                    style={{ position: "fixed", inset: 0, width: "100vw", height: "100vh", maxWidth: "none", maxHeight: "none", margin: 0, border: "none", boxSizing: "border-box", background: "rgba(0,0,0,0.7)", color: "#f2f3f5", display: "grid", placeItems: "center", padding: "20px" }}
                    // mousedown, not click: a text selection dragged out of the dialog must not close it.
                    onMouseDown={e => { if (e.target === e.currentTarget) closeRulesEditor(); }}
                    // Escape: keep React in charge of closing instead of the browser hiding the dialog.
                    onCancel={e => { e.preventDefault(); closeRulesEditor(); }}
                >
                    <div
                        ref={rulesEditorDialogRef}
                        role="dialog"
                        aria-modal="true"
                        aria-labelledby="key-intercept-rules-editor-title"
                        tabIndex={-1}
                        style={{ width: "min(980px, 95vw)", height: "90vh", ...sectionStyle, padding: 0, background: "#1e1f22", display: "flex", flexDirection: "column", outline: "none", overflow: "hidden" }}
                    >
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", padding: "10px", borderBottom: "1px solid #3f4147" }}>
                            <h4 id="key-intercept-rules-editor-title" style={sectionHeaderStyle}>Custom Rules Editor</h4>
                            <div style={{ display: "flex", gap: "8px" }}>
                                <button style={buttonStyle} onClick={addRuleGroup}>Add rule group</button>
                                <button style={buttonStyle} onClick={closeRulesEditor}>Close</button>
                            </div>
                        </div>

                        <div ref={rulesEditorScrollRef} style={{ overflow: "auto", overflowAnchor: "none", padding: "10px", display: "grid", gap: "10px", alignContent: "start" }}>
                        {editableConfig.rules_groups.length === 0 && (
                            <p style={{ margin: 0, color: "#b5bac1" }}>No rule groups yet. Add one to start.</p>
                        )}

                        {[...editableConfig.rules_groups].sort((a, b) => a.order - b.order).map((group, groupPosition, sortedGroups) => {
                            const groupRules = editableConfig.rules
                                .map((rule, index) => ({ rule, index }))
                                .filter(item => item.rule.group_id === group.id)
                                .sort((a, b) => a.rule.order - b.rule.order);
                            const isGroupCollapsed = isRulesEditorKeyCollapsed(`${RULE_GROUP_COLLAPSED_KEY_PREFIX}${group.id}`);
                            const isGroupAdvancedOpen = advancedRuleGroups[group.id] ?? false;

                            return (
                                <div
                                    key={group.id}
                                    {...reorderDragProps("g", String(group.id), group.id, group.id, (sourceId, placeAfter) => animateReorder("g", () => reorderRuleGroup(sourceId, group.id, placeAfter)))}
                                    style={{ background: GROUP_BG, border: "1px solid #3f4147", borderRadius: "10px", padding: "0 10px 10px", display: "grid", gap: "8px", ...reorderDragStyle(`g-${group.id}`) }}
                                >
                                    {/* Sticky within the scroll area, but only while this group is in view. */}
                                    <div className={GROUP_HEADER_CLASS} style={{ position: "sticky", top: "-10px", zIndex: 1, background: GROUP_BG, fontSize: "15px", padding: "10px 0 6px", borderBottom: "1px solid", borderBottomColor: isGroupCollapsed ? "transparent" : "#3f4147", transition: "border-color 160ms", display: "grid", gap: "8px" }}>
                                    {/* Three equal-weight cells so Enabled sits in the exact middle. */}
                                    <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) auto minmax(0, 1fr)", alignItems: "center", gap: "8px" }}>
                                        <div style={{ display: "flex", alignItems: "center", gap: "4px", minWidth: 0 }}>
                                            <button
                                                type="button"
                                                className={COLLAPSE_TOGGLE_CLASS}
                                                aria-expanded={!isGroupCollapsed}
                                                aria-label={isGroupCollapsed ? "Expand group" : "Collapse group"}
                                                onClick={e => toggleRuleGroupCollapsed(group.id, e.currentTarget)}
                                                // 32px square target, much easier to hit than the bare arrow; the arrow stays small inside it.
                                                style={{ width: "32px", height: "32px", flex: "none", justifyContent: "center", fontSize: "0.75em", color: "#b5bac1" }}
                                            >
                                                <span style={{ transform: isGroupCollapsed ? "rotate(-90deg)" : "none", transition: "transform 0.15s ease" }}>▼</span>
                                            </button>
                                            {/* A label, so clicking the pencil also starts editing. */}
                                            <label style={{ display: "flex", alignItems: "center", gap: "2px", minWidth: 0, cursor: "text" }}>
                                                <input
                                                    type="text"
                                                    className={INLINE_INPUT_CLASS}
                                                    // Sized to the text so the pencil sits right after the name.
                                                    style={{ fontSize: "18px", width: `${Math.max((group.name || `Group ${group.id}`).length, 4) + 2}ch` }}
                                                    aria-label="Group name"
                                                    placeholder={`Group ${group.id}`}
                                                    value={group.name}
                                                    onChange={e => {
                                                        const newname = e.currentTarget.value;
                                                        updateRuleGroup(group.id, current => ({ ...current, name: newname }));
                                                    }}
                                                />
                                                <span aria-hidden="true" style={{ color: "#b5bac1" }}>✎</span>
                                            </label>
                                        </div>
                                        {renderEnabledToggle("Group", group.enabled, () => updateRuleGroup(group.id, current => ({ ...current, enabled: !current.enabled })))}
                                        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                                            {renderOrderControls("group", group.order, groupPosition === 0, groupPosition === sortedGroups.length - 1, direction => {
                                                const target = sortedGroups[groupPosition + direction];
                                                if (target) animateReorder("g", () => reorderRuleGroup(group.id, target.id, direction === 1));
                                            })}
                                            <button style={dangerButtonStyle} onClick={() => removeRuleGroup(group.id)}>Remove Group</button>
                                        </div>
                                    </div>
                                    {/* Rule count | timeout (centered) | Add Rule */}
                                    <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) auto minmax(0, 1fr)", alignItems: "center", gap: "8px" }}>
                                        <strong>{groupRules.length} {groupRules.length === 1 ? "Rule" : "Rules"}</strong>
                                        <div role="group" aria-label="Group timeout" style={{ display: "flex", gap: "4px", alignItems: "center" }}>
                                            <span style={{ color: "#b5bac1", whiteSpace: "nowrap", marginRight: "4px" }}>Timeout: {formatTimeoutStatus(group.timeout_end, nowMs)}</span>
                                            <input
                                                style={{ ...inputStyle, width: "60px", padding: "3px 6px" }}
                                                type="number"
                                                min={1}
                                                aria-label="Amount to add"
                                                value={groupTimeoutAdjustments[group.id] ?? "1"}
                                                onChange={e => {
                                                    const nextAdjustment = e.currentTarget.value;
                                                    setGroupTimeoutAdjustments(prev => ({ ...prev, [group.id]: nextAdjustment }));
                                                }}
                                            />
                                            <button style={smallButtonStyle} onClick={() => addGroupTimeoutAmount(group.id, 1)}>+Sec</button>
                                            <button style={smallButtonStyle} onClick={() => addGroupTimeoutAmount(group.id, 60)}>+Min</button>
                                            <button style={smallButtonStyle} onClick={() => addGroupTimeoutAmount(group.id, 3600)}>+Hour</button>
                                            <button style={smallButtonStyle} onClick={() => setGroupPermanentTimeout(group.id)}>Permanent</button>
                                            <button
                                                type="button"
                                                aria-expanded={isGroupAdvancedOpen}
                                                onClick={() => setAdvancedRuleGroups(prev => ({ ...prev, [group.id]: !isGroupAdvancedOpen }))}
                                                style={{ ...smallButtonStyle, background: "transparent", borderColor: "#4e5058", color: "#b5bac1" }}
                                            >
                                                Advanced {isGroupAdvancedOpen ? "▲" : "▼"}
                                            </button>
                                        </div>
                                        <button style={{ ...buttonStyle, justifySelf: "end" }} onClick={() => addRuleToGroup(group.id)}>Add Rule</button>
                                    </div>
                                    {isGroupAdvancedOpen && (
                                        <label style={{ color: "#b5bac1" }}>Timeout end (ISO timestamp)
                                            <input style={inputStyle} value={group.timeout_end} onChange={e => setGroupTimeout(group.id, e.currentTarget.value)} />
                                        </label>
                                    )}
                                    {groupRules.length > 0 && (
                                        <div className={RULES_COLLAPSE_CLASS} data-collapsed={isGroupCollapsed} aria-hidden="true">
                                            <div>
                                                <div style={{ ...ruleColumnsStyle, padding: "8px 9px 0", color: "#b5bac1", fontWeight: 600 }}>
                                                    <span />
                                                    <span>Regex</span>
                                                    <span />
                                                    <span>Replacement</span>
                                                </div>
                                            </div>
                                        </div>
                                    )}
                                    </div>

                                    <div className={RULES_COLLAPSE_CLASS} data-collapsed={isGroupCollapsed} aria-hidden={isGroupCollapsed}>
                                    <div>
                                    <div style={{ display: "grid", gap: "8px", paddingTop: "8px" }}>
                                    {groupRules.length === 0 && (
                                        <p style={{ margin: 0, color: "#b5bac1" }}>No rules in this group.</p>
                                    )}
                                    {groupRules.map(({ rule, index }, rulePosition) => {
                                        const ruleKey = ruleKeys[index];
                                        const regexError = getRuleRegexError(rule.rule_regex);
                                        const regexErrorId = `key-intercept-rule-${ruleKey}-regex-error`;
                                        // Collapsed: only regex -> replacement stays, with a short summary of the rest.
                                        const isRuleCollapsed = isRulesEditorKeyCollapsed(`${RULE_COLLAPSED_KEY_PREFIX}${rule.id}`);
                                        const ruleSummary = [
                                            `${rule.actions.length} ${rule.actions.length === 1 ? "action" : "actions"}`,
                                            `${Math.round(rule.chance_to_apply * 100)}% chance`,
                                            ...(rule.enabled ? [] : ["disabled"])
                                        ].join(" · ");
                                        return (
                                        <div
                                            key={ruleKey}
                                            {...reorderDragProps("r", String(ruleKey), group.id, index, (sourceIndex, placeAfter) => animateReorder("r", () => reorderRule(sourceIndex, index, placeAfter)))}
                                            style={{ background: RULE_BG, border: "1px solid #3f4147", borderRadius: "8px", padding: "8px", display: "grid", gap: "6px", opacity: rule.enabled ? 1 : 0.6, ...reorderDragStyle(`r-${ruleKey}`) }}
                                        >
                                            <div style={{ ...ruleColumnsStyle, alignItems: "center" }}>
                                                <button
                                                    type="button"
                                                    className={COLLAPSE_TOGGLE_CLASS}
                                                    aria-expanded={!isRuleCollapsed}
                                                    aria-label={isRuleCollapsed ? "Expand rule" : "Collapse rule"}
                                                    onClick={() => toggleRulesEditorKey(`${RULE_COLLAPSED_KEY_PREFIX}${rule.id}`)}
                                                    style={{ width: "28px", height: "28px", justifyContent: "center", fontSize: "0.75em", color: "#b5bac1" }}
                                                >
                                                    <span style={{ transform: isRuleCollapsed ? "rotate(-90deg)" : "none", transition: "transform 0.15s ease" }}>▼</span>
                                                </button>
                                                <input
                                                    style={{ ...inputStyle, fontFamily: "monospace", ...(regexError ? { borderColor: "#da373c" } : {}) }}
                                                    aria-label="Regex"
                                                    value={rule.rule_regex}
                                                    aria-invalid={regexError ? true : undefined}
                                                    aria-describedby={regexError ? regexErrorId : undefined}
                                                    onChange={e => {
                                                        const nextRegex = e.currentTarget.value;
                                                        updateRuleAtIndex(index, current => ({ ...current, rule_regex: nextRegex }));
                                                    }}
                                                />
                                                <span aria-hidden="true" style={{ color: "#b5bac1" }}>→</span>
                                                <input style={inputStyle} aria-label="Replacement" value={rule.rule_replacement} onChange={e => {
                                                    const nextReplacement = e.currentTarget.value;
                                                    updateRuleAtIndex(index, current => ({ ...current, rule_replacement: nextReplacement }));
                                                }} />
                                            </div>
                                            {regexError && (
                                                <span id={regexErrorId} role="alert" style={{ color: "#f23f43", fontSize: "12px" }}>Invalid regex, this rule is skipped: {regexError}</span>
                                            )}
                                            {isRuleCollapsed && (
                                                <span style={{ color: "#b5bac1", fontSize: "12px", paddingLeft: "36px" }}>{ruleSummary}</span>
                                            )}
                                            {!isRuleCollapsed && (<>
                                            <div style={{ display: "flex", gap: "12px", alignItems: "center", flexWrap: "wrap" }}>
                                                {renderEnabledToggle("Rule", rule.enabled, () => updateRuleAtIndex(index, current => ({ ...current, enabled: !current.enabled })))}
                                                <label style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                                                    Chance
                                                    <input aria-label="Chance to apply (percent)" style={{ ...inputStyle, width: "64px", fontVariantNumeric: "tabular-nums" }} type="number" min={0} max={100} step={1} value={Math.round(rule.chance_to_apply * 100)} onChange={e => {
                                                        const nextValue = Math.round(parseNumericInput(e.currentTarget.value, Math.round(rule.chance_to_apply * 100), { min: 0, max: 100 }));
                                                        updateRuleAtIndex(index, current => ({ ...current, chance_to_apply: nextValue / 100 }));
                                                    }} />%
                                                    <input aria-label="Chance to apply" style={{ width: "120px" }} type="range" min={0} max={100} step={1} value={Math.round(rule.chance_to_apply * 100)} onChange={e => {
                                                        const nextValue = parseNumericInput(e.currentTarget.value, 100, { min: 0, max: 100 });
                                                        updateRuleAtIndex(index, current => ({ ...current, chance_to_apply: nextValue / 100 }));
                                                    }} />
                                                </label>
                                                <label style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                                                    <input type="checkbox" checked={rule.regex_normalize} onChange={e => {
                                                        const nextNormalize = e.currentTarget.checked;
                                                        updateRuleAtIndex(index, current => ({ ...current, regex_normalize: nextNormalize }));
                                                    }} />
                                                    Normalize regex
                                                </label>
                                                <button style={smallButtonStyle} onClick={() => updateRuleAtIndex(index, current => ({ ...current, actions: [...current.actions, createRuleAction(ruleActionFields[0])] }))}>
                                                    Add action
                                                </button>
                                                {renderOrderControls("rule", rule.order, rulePosition === 0, rulePosition === groupRules.length - 1, direction => {
                                                    const target = groupRules[rulePosition + direction];
                                                    if (target) animateReorder("r", () => reorderRule(index, target.index, direction === 1));
                                                })}
                                                <button style={dangerButtonStyle} onClick={() => removeRuleAtIndex(index)}>Remove Rule</button>
                                            </div>
                                            {rule.actions.length > 0 && (
                                                <div style={{ display: "grid", gap: "6px", borderTop: "1px solid #3f4147", paddingTop: "6px" }}>
                                                    <span style={{ color: "#b5bac1", fontSize: "12px" }}>
                                                        Actions run each time this rule replaces a match. To keep the matched text unchanged, use $&amp; as the replacement.
                                                    </span>
                                                    {rule.actions.map((action, actionIndex) => renderRuleAction(index, rule.id, action, actionIndex))}
                                                </div>
                                            )}
                                            </>)}
                                        </div>
                                        );
                                    })}
                                    </div>
                                    </div>
                                    </div>
                                </div>
                            );
                        })}
                        </div>
                    </div>
                </dialog>
            )}

            {isOwnProfile && (
            <>
                <CollapsibleSection id="scope-filter" title="Scope Filter">
                        <div style={{ display: "grid", gap: "6px", marginTop: "6px" }}>
                            <label>
                                Filter mode
                                <select
                                    style={inputStyle}
                                    value={editableConfig.filter_mode}
                                    onChange={e => {
                                        const nextMode: ScopeFilterMode = e.currentTarget.value === "blacklist" ? "blacklist" : "whitelist";
                                        setEditableConfig(prev => ({ ...prev, filter_mode: nextMode }));
                                    }}
                                >
                                    <option value="whitelist">Whitelist mode (only listed servers/DMs are transformed)</option>
                                    <option value="blacklist">Blacklist mode (listed servers/DMs are skipped)</option>
                                </select>
                            </label>
                            <p style={{ margin: 0, color: "#b5bac1" }}>
                                Use the server or DM right-click menu to add/remove entries from the shared scope list.
                            </p>
                            <ul style={{ margin: "6px 0 0 0", paddingLeft: "18px" }}>
                                {getSharedScopeList(editableConfig).map((item, index) => (
                                    <li key={`${item.discord_id}-${item.server_name}-${index}`} style={{ display: "flex", justifyContent: "space-between", gap: "8px" }}>
                                        <span>{item.server_name || item.discord_id}</span>
                                        <button
                                            style={{ ...buttonStyle, background: "#da373c", borderColor: "#da373c" }}
                                            onClick={() => {
                                                setEditableConfig(prev => {
                                                    const nextList = getSharedScopeList(prev).filter((_, itemIndex) => itemIndex !== index);
                                                    return { ...prev, whitelist: nextList, blacklist: nextList };
                                                });
                                            }}
                                        >
                                            Remove
                                        </button>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    </CollapsibleSection>
                    <CollapsibleSection id="allowed-editors" title="Allowed Editors">
                        <div style={{ display: "flex", gap: "6px", marginTop: "6px" }}>
                            <input
                                placeholder="Discord ID"
                                value={newEditorId}
                                onChange={e => setNewEditorId(e.currentTarget.value)}
                                style={inputStyle}
                            />
                            <button
                                style={buttonStyle}
                                onClick={async () => {
                                    try {
                                        await addAllowedEditor(activeUserId, newEditorId);
                                        setNewEditorId("");
                                        await refresh();
                                        setStatus("Added allowed editor");
                                    } catch (err) {
                                        setStatus(String(err));
                                    }
                                }}
                            >
                                Add
                            </button>
                        </div>
                        <ul style={{ margin: "6px 0 0 0", paddingLeft: "18px" }}>
                            {allowedEditors.map(editor => (
                                <li key={editor} style={{ display: "flex", justifyContent: "space-between", gap: "8px" }}>
                                    <span>{editor}</span>
                                    <button
                                        style={{ ...buttonStyle, background: "#da373c", borderColor: "#da373c" }}
                                        onClick={async () => {
                                            try {
                                                await removeAllowedEditor(activeUserId, editor);
                                                await refresh();
                                                setStatus(`Removed ${editor}`);
                                            } catch (err) {
                                                setStatus(String(err));
                                            }
                                        }}
                                    >
                                        Remove
                                    </button>
                                </li>
                            ))}
                        </ul>
                    </CollapsibleSection>

                    <CollapsibleSection id="pending-requests" title="Pending Requests">
                        <ul style={{ margin: "6px 0 0 0", paddingLeft: "18px" }}>
                            {pendingRequests.length === 0 && <li>No pending requests</li>}
                            {pendingRequests.map(requesterId => (
                                <li key={requesterId} style={{ display: "flex", justifyContent: "space-between", gap: "8px" }}>
                                    <span>{requesterId}</span>
                                    <div style={{ display: "flex", gap: "8px" }}>
                                        <button
                                            style={buttonStyle}
                                            onClick={async () => {
                                                try {
                                                    await answerAccessRequest(activeUserId, requesterId, approveAccessRequest);
                                                    await refresh();
                                                    setStatus(`Approved ${requesterId}`);
                                                } catch (err) {
                                                    setStatus(String(err));
                                                }
                                            }}
                                        >
                                            Approve
                                        </button>
                                        <button
                                            style={{ ...buttonStyle, background: "#da373c", borderColor: "#da373c" }}
                                            onClick={async () => {
                                                try {
                                                    await answerAccessRequest(activeUserId, requesterId, denyAccessRequest);
                                                    await refresh();
                                                    setStatus(`Denied ${requesterId}`);
                                                } catch (err) {
                                                    setStatus(String(err));
                                                }
                                            }}
                                        >
                                            Deny
                                        </button>
                                    </div>
                                </li>
                            ))}
                        </ul>
                    </CollapsibleSection>
                </>
            )}

            </CollapseScope.Provider>
            )}

            {(!isPanelCollapsed || status) && <p style={{ margin: 0, color: "#b5bac1" }}>{status}</p>}
        </div>
    );
}

// The relays in the plugin settings: this machine registers with all of them and profiles are
// looked up on each. Edits go to the relayUrl setting, whose onChange moves the loopback.
function RelayListSetting() {
    const { relayUrl } = settings.use(["relayUrl"]);
    const urls = relayUrls(relayUrl);
    const [input, setInput] = React.useState("");
    const [error, setError] = React.useState("");
    const [notice, setNotice] = React.useState("");
    const [statuses, setStatuses] = React.useState<Record<string, RelayStatus | undefined>>({});
    const urlsKey = urls.join("\n");

    React.useEffect(() => {
        let cancelled = false;
        for (const url of urlsKey.split("\n").filter(Boolean)) {
            checkRelay(url).then(status => {
                if (!cancelled) setStatuses(previous => ({ ...previous, [url]: status }));
            });
        }
        return () => { cancelled = true; };
    }, [urlsKey]);

    const allow = async (url: string) => {
        const result = await VencordNative.csp.requestAddOverride(url, ["connect-src"], "Key Intercept");
        const { host } = new URL(url);
        if (result === "ok" || result === "conflict") setNotice(`${host} is allowed. Fully restart Discord to connect to it.`);
        else if (result === "unchecked") setNotice(`Not allowed: tick "I fully trust ${host}" in the dialog, then Allow.`);
        else setNotice("");
    };
    const statusLabels: Record<RelayStatus, [string, string, string]> = {
        ok: ["Up to date", "#23a55a", "Reachable and accepts this plugin's config"],
        outdated: ["Outdated", "#f0b232", "Runs an older relay version: it can't take edits to configs from this plugin. Ask its owner to update it, or make another relay home."],
        unreachable: ["Not reachable", "#f23f43", "No answer from the relay. If you just allowed it, fully restart Discord."],
        blocked: ["Not allowed by Discord", "#f23f43", "Discord blocks connections to this host until Vencord allows it"]
    };

    const buttonStyle: React.CSSProperties = {
        borderRadius: "4px",
        border: "1px solid #5865f2",
        background: "#5865f2",
        color: "white",
        padding: "4px 10px",
        cursor: "pointer"
    };
    const removeStyle: React.CSSProperties = { ...buttonStyle, background: "#da373c", borderColor: "#da373c" };
    const add = () => {
        const result = addRelayUrl(relayUrl, input);
        if ("error" in result) {
            setError(result.error);
            return;
        }
        settings.store.relayUrl = result.setting;
        setInput("");
        setError("");
    };

    return (
        <div style={{ display: "flex", flexDirection: "column", gap: "8px", color: "var(--text-normal, #dbdee1)" }}>
            <div style={{ fontWeight: 600 }}>Relays</div>
            <div style={{ fontSize: "13px", color: "var(--text-muted, #b5bac1)" }}>
                This machine registers with every relay and profiles are looked up on each. The home relay keeps
                the phone's config. Discord asks to allow each new relay, then needs a restart before it can reach it.
                A removed relay still lists you until it restarts.
            </div>
            {urls.length === 0 && <div>No relay set</div>}
            {urls.map((url, index) => {
                const status = statuses[url];
                const [label, color, explanation] = status ? statusLabels[status] : ["Checking…", "#b5bac1", ""];
                return (
                    <div key={url} style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                        <span style={{ flex: "1 1 220px", overflowWrap: "anywhere" }}>{url}</span>
                        {index === 0 && <span style={{ fontSize: "12px", fontWeight: 600 }}>Home</span>}
                        <span style={{ fontSize: "12px", color }} title={explanation}>{label}</span>
                        {status === "blocked" && (
                            <button style={buttonStyle} onClick={() => { allow(url).catch(err => setNotice(String(err))); }}>
                                Allow
                            </button>
                        )}
                        {index > 0 && (
                            <button style={buttonStyle} onClick={() => { settings.store.relayUrl = makeHomeRelayUrl(relayUrl, url); }}>
                                Make home
                            </button>
                        )}
                        <button
                            style={{ ...removeStyle, opacity: urls.length > 1 ? 1 : 0.5, cursor: urls.length > 1 ? "pointer" : "not-allowed" }}
                            disabled={urls.length <= 1}
                            title={urls.length > 1 ? undefined : "Add another relay before removing this one"}
                            onClick={() => { settings.store.relayUrl = removeRelayUrl(relayUrl, url); }}
                        >
                            Remove
                        </button>
                    </div>
                );
            })}
            <div style={{ display: "flex", gap: "8px" }}>
                <input
                    style={{
                        flex: 1,
                        borderRadius: "4px",
                        border: "1px solid #3f4147",
                        background: "#1e1f22",
                        color: "#f2f3f5",
                        padding: "4px 8px"
                    }}
                    placeholder="https://relay.example.org"
                    value={input}
                    onChange={event => { setInput(event.currentTarget.value); setError(""); }}
                    onKeyDown={event => { if (event.key === "Enter") add(); }}
                />
                <button style={buttonStyle} onClick={add}>Add</button>
            </div>
            {error && <div style={{ fontSize: "13px", color: "#f23f43" }}>{error}</div>}
            {notice && <div style={{ fontSize: "13px" }}>{notice}</div>}
        </div>
    );
}

const settings = definePluginSettings({
    relayUrl: {
        type: OptionType.STRING,
        description: "Relay URLs, separated by commas; edited through the relay list.",
        default: DEFAULT_RELAY_URL,
        hidden: true,
        onChange: scheduleApplyRelaySetting
    },
    relayList: {
        type: OptionType.COMPONENT,
        component: RelayListSetting
    },
    loopbackTransportMode: {
        type: OptionType.STRING,
        description: "Loopback transport mode: auto, desktop_http, or in_app_mobile",
        default: "auto"
    },
    collapsedSections: {
        type: OptionType.CUSTOM,
        default: {} as Record<string, boolean>
    },
    // The config's plugin lock as last loaded, for Vencord to see at start (see applyPluginLock).
    pluginLocked: {
        type: OptionType.CUSTOM,
        default: false
    }
});

const plugin = definePlugin({
    name: "key-intercept",
    required: Settings.plugins["key-intercept"]?.pluginLocked === true,
    description: "Original key-intercept behavior with self-hosted loopback/relay config",
    authors: [{ name: "Tom", id: 277137325342064640n }],
    settings,
    async start() {
        try {
            await loadForCurrentAccount();
        } catch (err) {
            console.error("key-intercept failed to load local config", err);
        }
        // Not awaited: the permission dialog waits for the user.
        applyRelaySetting(settings.store.relayUrl)
            .catch(err => console.warn(`${LOG_PREFIX} applying the relay setting failed`, err));
    },
    stop() {
        stopDesktopConfigBackgroundSync();
        clearTimeout(relaySettingTimer);
    },
    flux: {
        CONNECTION_OPEN() {
            loadForCurrentAccount()
                .catch(err => console.error(`${LOG_PREFIX} reloading the config for this account failed`, err));
        }
    },
    onBeforeMessageSend(channelId: string, msg: { content: string }) {
        if (!isLoopbackOwnerLoggedIn()) return;
        if (safewordPausesMessage(msg.content)) return;
        const channel = ChannelStore?.getChannel?.(channelId);
        if (!channel || !interceptConfig?.config) return;

        const scopeTarget = channel.guild_id
            ? buildScopeTargetFromGuild(GuildStore?.getGuild(channel.guild_id))
            : buildScopeTargetFromChannel(channel);
        const scopeName = scopeTarget?.server_name ?? null;
        const scopeId = scopeTarget?.discord_id ?? null;
        const scopeKnown = Boolean(scopeName || scopeId);

        const scopeList = getSharedScopeList(interceptConfig);
        if (interceptConfig.filter_mode === "blacklist") {
            if (scopeList.some(item => scopeItemMatches(item, scopeName, scopeId))) {
                debugLog("onBeforeMessageSend:blocked_blacklist_scope", { channelId, scopeName, scopeId });
                return;
            }
        } else if (scopeList.length > 0) {
            const whitelistMatch = scopeList.some(item => scopeItemMatches(item, scopeName, scopeId));
            if (scopeKnown && !whitelistMatch) {
                debugLog("onBeforeMessageSend:blocked_whitelist_scope", { channelId, scopeName, scopeId });
                return;
            }
        }

        const channelName = channel?.name?.toLowerCase?.() ?? "";
        if (channelName.includes("sfw") && !channelName.includes("nsfw")) {
            debugLog("onBeforeMessageSend:blocked_sfw_channel", { channelId, channelName });
            return;
        }

        msg.content = applyReplacements(msg.content, channelId);
    },
    contextMenus: {
        "guild-context": (children, props) => {
            const target = buildScopeTargetFromGuild(props?.guild);
            if (!target) return;
            const listKey = interceptConfig.filter_mode === "blacklist" ? "blacklist" : "whitelist";
            const itemExists = getSharedScopeList(interceptConfig).some(item => scopeItemMatches(item, target.server_name || null, target.discord_id || null));
            const anchor = findGroupChildrenByChildId("privacy", children);
            const menuItem = (
                <Menu.MenuItem
                    id="key-intercept-scope-filter-guild"
                    label={`${itemExists ? "Remove from" : "Add to"} ${listKey}: ${target.label}`}
                    action={() => {
                        updateCurrentScopeList(target).catch(err => {
                            console.error(`${LOG_PREFIX} failed to update scope list`, err);
                        });
                    }}
                />
            );
            if (anchor) {
                anchor.push(menuItem);
            } else {
                children.push(<Menu.MenuGroup>{menuItem}</Menu.MenuGroup>);
            }
        },
        "channel-context": (children, props) => {
            const target = buildScopeTargetFromContext(props);
            if (!target) return;
            const listKey = interceptConfig.filter_mode === "blacklist" ? "blacklist" : "whitelist";
            const itemExists = getSharedScopeList(interceptConfig).some(item => scopeItemMatches(item, target.server_name || null, target.discord_id || null));
            const anchor = findGroupChildrenByChildId(["mute-channel", "unmute-channel", "close-dm", "mark-read"], children);
            const menuItem = (
                <Menu.MenuItem
                    id="key-intercept-scope-filter-dm"
                    label={`${itemExists ? "Remove from" : "Add to"} ${listKey}: ${target.label}`}
                    action={() => {
                        updateCurrentScopeList(target).catch(err => {
                            console.error(`${LOG_PREFIX} failed to update scope list`, err);
                        });
                    }}
                />
            );
            if (anchor) {
                anchor.push(menuItem);
            } else {
                children.push(<Menu.MenuGroup>{menuItem}</Menu.MenuGroup>);
            }
        },
        "user-context": (children, props) => {
            const target = buildScopeTargetFromContext(props);
            if (!target) return;
            const listKey = interceptConfig.filter_mode === "blacklist" ? "blacklist" : "whitelist";
            const itemExists = getSharedScopeList(interceptConfig).some(item => scopeItemMatches(item, target.server_name || null, target.discord_id || null));
            children.push(
                <Menu.MenuGroup>
                    <Menu.MenuItem
                        id="key-intercept-scope-filter-user-dm"
                        label={`${itemExists ? "Remove from" : "Add to"} ${listKey}: ${target.label}`}
                        action={() => {
                            updateCurrentScopeList(target).catch(err => {
                                console.error(`${LOG_PREFIX} failed to update scope list`, err);
                            });
                        }}
                    />
                </Menu.MenuGroup>
            );
        }
    },
    userProfileBadge: {
        id: "key-intercept-controls",
        key: "key-intercept-controls",
        description: "key-intercept controls",
        component: ConfigPanel
    }
});

export default plugin;
