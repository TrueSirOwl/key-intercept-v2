const LOG_PREFIX = "[key-intercept/kettu]";
const MOBILE_STATE_KEY = "key-intercept/mobile-loopback-state/v1";
const RELAY_URL_STORAGE_KEY = "key-intercept/relay-url";
const DEVELOPER_MODE_ENABLED = "__KEY_INTERCEPT_DEVELOPER_MODE__" === "true";
const DEFAULT_RELAY_URL = DEVELOPER_MODE_ENABLED
    ? "http://127.0.0.1:46001"
    : "https://kirelay.thomaslower.com";
const BOOTSTRAP_USER_RETRY_LIMIT = 20;
const BOOTSTRAP_USER_RETRY_DELAY_MS = 1500;
const farFuture = "9999-12-31T23:59:59.000Z";
const epoch = "1970-01-01T00:00:00.000Z";
const permanentTimestamp = new Date(farFuture).getTime();

const modeTimeoutFields = [
    { key: "gag_end", label: "Gag timeout" },
    { key: "pet_end", label: "Pet timeout" },
    { key: "bimbo_end", label: "Bimbo timeout" },
    { key: "horny_end", label: "Horny timeout" },
    { key: "drone_end", label: "Drone timeout" },
    { key: "uwu_end", label: "UWU timeout" },
    { key: "censored_end", label: "Censored timeout" }
];

const petTypeOptions = [
    { value: 1, label: "puppy" },
    { value: 2, label: "kitty" },
    { value: 3, label: "cow" },
    { value: 4, label: "fox" },
    { value: 5, label: "birb" },
    { value: 6, label: "bee" },
    { value: 7, label: "bun" }
];

const petWordsByType = {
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

const defaultLocalConfig = {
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

let interceptConfig = cloneDefaultConfig();
let unpatchSendMessage = null;
let findByProps = null;
let ReactRef = null;
let ReactNativeRef = null;
let pendingProfileEditorLaunch = null;
let registeredProfileActionFallback = null;
const fallbackMobileStateByOwner = new Map();
let cachedStorageBackend = null;
let cachedMMKVStore = null;
let lastResolvedSessionUserId = "";
let mobileBackgroundSyncInterval = null;
let mobileBackgroundSyncRunning = false;

function getMMKVStore() {
    if (cachedMMKVStore && typeof cachedMMKVStore === "object") return cachedMMKVStore;
    try {
        const vendettaStorage = globalThis?.vendetta?.storage ?? globalThis?.vendetta?.default?.storage;
        const createMMKVBackend = vendettaStorage?.createMMKVBackend;
        const createStorage = vendettaStorage?.createStorage;
        const wrapSync = vendettaStorage?.wrapSync;
        if (!createMMKVBackend || !createStorage || !wrapSync) return null;
        const store = wrapSync(createStorage(createMMKVBackend("key-intercept-kettu-plugin")));
        if (!store || typeof store !== "object") return null;
        cachedMMKVStore = store;
        return store;
    } catch {
        return null;
    }
}

function cloneDefaultConfig() {
    return JSON.parse(JSON.stringify(defaultLocalConfig));
}

function parseNumericInput(raw, fallback, options = {}) {
    const value = Number(raw);
    if (!Number.isFinite(value)) return fallback;
    let output = value;
    if (options.min !== undefined) output = Math.max(options.min, output);
    if (options.max !== undefined) output = Math.min(options.max, output);
    return output;
}

function isDebugEnabled() {
    return Boolean(interceptConfig?.config?.debug);
}

function debugLog(event, payload) {
    if (!isDebugEnabled()) return;
    console.log(`${LOG_PREFIX} ${event}`, payload);
}

function toLines(values) {
    return values.join("\n");
}

function fromLines(value) {
    return String(value || "")
        .split("\n")
        .map(v => v.trim())
        .filter(Boolean);
}

function buildConfigSnapshot(config, censoredWordsText) {
    const merged = mergeLocalConfig({
        ...config,
        pet_words: getPetWordsForType(config?.config?.pet_type, config?.pet_words),
        censored_words: fromLines(censoredWordsText)
    });
    return {
        merged,
        snapshot: JSON.stringify(merged)
    };
}

function createTimeoutAdjustmentDefaults() {
    return modeTimeoutFields.reduce((acc, field) => {
        acc[field.key] = "1";
        return acc;
    }, {});
}

function formatCountdown(msRemaining) {
    if (msRemaining <= 0) return "Expired";
    const totalSeconds = Math.floor(msRemaining / 1000);
    const days = Math.floor(totalSeconds / 86400);
    const hours = Math.floor((totalSeconds % 86400) / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    const parts = [];
    if (days > 0) parts.push(`${days}d`);
    if (hours > 0 || days > 0) parts.push(`${hours}h`);
    if (minutes > 0 || hours > 0 || days > 0) parts.push(`${minutes}m`);
    parts.push(`${seconds}s`);
    return parts.join(" ");
}

// Adds time to a timeout. A running timeout is extended; an expired, invalid or permanent one
// starts from now (extending "permanent" would only push year 9999 further out).
function extendTimeout(endIso, nowMs, seconds) {
    const endMs = Date.parse(endIso);
    const isRunning = Number.isFinite(endMs) && endMs > nowMs && endMs < permanentTimestamp - 1000;
    return new Date((isRunning ? endMs : nowMs) + seconds * 1000).toISOString();
}

function formatTimeoutStatus(endIso, nowMs) {
    const endMs = Date.parse(endIso);
    if (!Number.isFinite(endMs)) return "Invalid timestamp";
    if (endMs >= permanentTimestamp - 1000) return "Permanent";
    return formatCountdown(endMs - nowMs);
}

// Ends a running timer earlier (into the past ends it). One that isn't running is left alone:
// there is no time to take from an off timer, and none to count down from a permanent one.
function shortenTimeout(endIso, nowMs, seconds) {
    const endMs = Date.parse(endIso);
    const isRunning = Number.isFinite(endMs) && endMs > nowMs && endMs < permanentTimestamp - 1000;
    return isRunning ? new Date(endMs - seconds * 1000).toISOString() : endIso;
}

const durationUnitSeconds = { s: 1, m: 60, h: 3600, d: 86400 };

// "30s", "5m", "1h 30m", "2d" -> seconds; null for anything else, including a number without a unit.
function parseDuration(text) {
    const normalized = String(text ?? "").trim().toLowerCase();
    if (!/^(\d+(\.\d+)?\s*[smhd]\s*)+$/.test(normalized)) return null;
    let seconds = 0;
    for (const [, amount, unit] of normalized.matchAll(/(\d+(?:\.\d+)?)\s*([smhd])/g)) {
        seconds += Number(amount) * durationUnitSeconds[unit];
    }
    return seconds;
}

const ruleActionAdjustOps = [
    { op: "increase", label: "Increase {field} by" },
    { op: "decrease", label: "Decrease {field} by" },
    { op: "set", label: "Set {field} to" }
];
// Field kinds: timer (ISO end timestamp), switch, percent (0..1, entered as 0..100), number, text,
// words (list of strings), pet_type.
const ruleActionOps = {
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

function ruleActionTakesValue(kind, op) {
    return kind === "timer" ? op === "add" || op === "remove" : kind !== "switch";
}

function truncateLabel(text, max) {
    return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

// Everything a rule action can change. Sub Control and the scope filter are left out on purpose:
// a rule must not be able to lift the lock someone else put on this config, and the scope filter
// is a setting of this device's owner only.
// Each field: target ("pet.amount"), the entity it belongs to ("pet", "group.3", "rule.7"; the editor
// picks this first, then field and op), labels, kind, optional min/max, and get/set on a config.
function listRuleActionFields(config) {
    const fields = [];
    const add = (entity, entityLabel, key, label, kind, get, set, limits) => {
        fields.push({ target: `${entity}.${key}`, entity, entityLabel, label, kind, get, set, ...limits });
    };
    const configField = key => [
        c => c.config[key],
        (c, value) => ({ ...c, config: { ...c.config, [key]: value } })
    ];
    const droneField = key => [
        c => c.drone_config[key],
        (c, value) => ({ ...c, drone_config: { ...c.drone_config, [key]: value } })
    ];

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
    ]) {
        add("drone", "Drone", key, label, "text", ...droneField(key));
    }
    add("censored", "Censored", "replacement", "censor replacement", "text", ...configField("censored_replacement"));
    add("censored", "Censored", "words", "censored word", "words",
        c => c.censored_words,
        (c, value) => ({ ...c, censored_words: value }));
    add("debug", "Debug mode", "enabled", "debug mode", "switch", ...configField("debug"));
    add("debug", "Debug mode", "message", "debug message", "text", ...configField("debug_message"));

    const groups = [...config.rules_groups].sort((a, b) => a.order - b.order);
    const groupLabel = group => group.name || `Group ${group.id}`;
    // Getters and setters take the id as a parameter instead of closing over the loop variable:
    // Hermes (Discord on phones) gives `const` in a loop one binding for all iterations, so a
    // closure over `group` or `rule` would read the last one (every rule's chance read as the
    // last rule's).
    const getGroup = (groupId, key) => c => c.rules_groups.find(candidate => candidate.id === groupId)?.[key];
    const setGroup = (groupId, key) => (c, value) => ({
        ...c,
        rules_groups: c.rules_groups.map(group => (group.id === groupId ? { ...group, [key]: value } : group))
    });
    for (const group of groups) {
        const entity = `group.${group.id}`;
        const entityLabel = `Group: ${truncateLabel(groupLabel(group), 40)}`;
        add(entity, entityLabel, "timer", "time", "timer", getGroup(group.id, "timeout_end"), setGroup(group.id, "timeout_end"));
        add(entity, entityLabel, "enabled", "group", "switch", getGroup(group.id, "enabled"), setGroup(group.id, "enabled"));
    }
    const getRule = (ruleId, key) => c => c.rules.find(candidate => candidate.id === ruleId)?.[key];
    const setRule = (ruleId, key) => (c, value) => ({
        ...c,
        rules: c.rules.map(rule => (rule.id === ruleId ? { ...rule, [key]: value } : rule))
    });
    for (const group of groups) {
        const groupRules = config.rules.filter(rule => rule.group_id === group.id).sort((a, b) => a.order - b.order);
        for (const rule of groupRules) {
            const entity = `rule.${rule.id}`;
            const entityLabel = `Rule: ${truncateLabel(`${groupLabel(group)} › ${rule.rule_regex || "(empty regex)"}`, 50)}`;
            add(entity, entityLabel, "enabled", "rule", "switch", getRule(rule.id, "enabled"), setRule(rule.id, "enabled"));
            add(entity, entityLabel, "chance", "chance", "percent", getRule(rule.id, "chance_to_apply"), setRule(rule.id, "chance_to_apply"), { min: 0, max: 1 });
            add(entity, entityLabel, "replacement", "replacement", "text", getRule(rule.id, "rule_replacement"), setRule(rule.id, "rule_replacement"));
        }
    }
    return fields;
}

// Leaves the config as it is when the action can't apply (unknown op, unusable value).
function applyRuleAction(config, action, nowMs) {
    // No field: its rule or group was removed, or a newer plugin version wrote the action.
    const field = listRuleActionFields(config).find(candidate => candidate.target === action.target);
    if (!field) return config;
    const current = field.get(config);
    const { op, value } = action;
    let next;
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
            const words = current;
            const isWord = candidate => candidate.toLowerCase() === word.toLowerCase();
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

function defaultRuleActionValue(kind, op) {
    if (!ruleActionTakesValue(kind, op)) return null;
    if (kind === "timer") return "5m";
    if (kind === "percent") return 0.1;
    if (kind === "number") return 10;
    if (kind === "pet_type") return petTypeOptions[0].value;
    return "";
}

function createRuleAction(field, op = ruleActionOps[field.kind][0].op) {
    return { target: field.target, op, value: defaultRuleActionValue(field.kind, op) };
}

// Run after removing rules or groups: drops actions aimed at them, so a rule or group created later
// with the same id isn't targeted by surprise.
function withoutDanglingRuleActions(config) {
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

// fired: [{ action, nowMs }]
function applyFiredRuleActions(config, fired) {
    return fired.reduce((next, { action, nowMs }) => applyRuleAction(next, action, nowMs), config);
}

// Fired while sending and not saved yet. Saving applies them to the freshly loaded config rather
// than writing a snapshot, so edits that reached the config in the meantime (e.g. from a remote
// editor) survive.
let pendingRuleActions = [];
let ruleActionSaveQueue = Promise.resolve();

// An action triggers before the message (it already changes the message that triggered it) or after
// it (held until the message is done, so a "gag me" rule doesn't gag its own message). Each action can
// choose; by default changes to rules and groups trigger before, so a rule can switch itself off after
// one match or switch on a later group for the same message, and everything else (modes and their
// settings) triggers after.
let heldRuleActions = [];

function triggersAfterMessage(action) {
    return action.after_message ?? !(action.target.startsWith("rule.") || action.target.startsWith("group."));
}

function fireRuleActions(actions) {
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

function commitRuleActions(fired) {
    if (!fired.length) return;
    interceptConfig = applyFiredRuleActions(interceptConfig, fired);
    pendingRuleActions.push(...fired);
    ruleActionSaveQueue = ruleActionSaveQueue
        .then(saveFiredRuleActions)
        .catch(err => console.error(`${LOG_PREFIX} saving rule action changes failed`, err));
}

function saveFiredRuleActions() {
    const ownerId = resolveSessionUserId(null);
    // Without a known user they stay pending and are saved with the next fired action.
    if (!pendingRuleActions.length || !validateDiscordId(ownerId)) return Promise.resolve();
    const fired = pendingRuleActions;
    pendingRuleActions = [];
    // Pull remote edits first, so the changes build on them instead of uploading over them.
    return syncInAppLoopback(currentRelayUrl(), ownerId).catch(() => null).then(
        () => saveLocalConfig(ownerId, applyFiredRuleActions(readLocalConfig(ownerId), fired))
    ).then(() => {
        // saveLocalConfig reloaded interceptConfig from the saved config; keep what fired since.
        interceptConfig = applyFiredRuleActions(interceptConfig, pendingRuleActions);
    });
}

function NormalizedString(str) {
    this.str = str;
    this.nfkdStr = "";
    this.indices = [];
    this.rebuild();
}

NormalizedString.prototype.replace = function (regex, fn) {
    const regexWithIndices = new RegExp(regex, "gi");
    let match;
    while ((match = regexWithIndices.exec(this.nfkdStr)) != null) {
        const postStart = match.index;
        const postEnd = postStart + match[0].length;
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
};

// Original-string offset of the first character starting at or after a normalized offset.
NormalizedString.prototype.toPre = function (post) {
    for (const index of this.indices) {
        if (index.post[0] >= post) return index.pre[0];
    }
    return this.str.length;
};

// Normalized-string offset of the first character starting at or after an original offset.
NormalizedString.prototype.toPost = function (pre) {
    for (const index of this.indices) {
        if (index.pre[0] >= pre) return index.post[0];
    }
    return this.nfkdStr.length;
};

NormalizedString.prototype.rebuild = function () {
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
};

NormalizedString.prototype.convert = function (postStart, postEnd) {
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
};

function mergeScopeFilterItems(value) {
    return Array.isArray(value)
        ? value.map(item => {
            const server_name = typeof item.server_name === "string" ? item.server_name.trim() : "";
            const discord_id = typeof item.discord_id === "string" && /^\d*$/.test(item.discord_id)
                ? item.discord_id
                : "";
            return { server_name, discord_id };
        })
        : [];
}

function createSharedScopeList(whitelist, blacklist) {
    const merged = [...mergeScopeFilterItems(whitelist), ...mergeScopeFilterItems(blacklist)];
    const seen = new Set();
    return merged.filter(item => {
        const key = `${item.discord_id}::${item.server_name.toLowerCase()}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

// Valid, unique ids are kept; the rest (configs from before rules had ids, duplicates) get the next
// free ids in list order, so every client derives the same ids from the same config.
function assignRuleIds(rawIds) {
    const used = new Set();
    const kept = rawIds.map(raw => {
        const id = Number(raw);
        if (!Number.isInteger(id) || id < 1 || used.has(id)) return 0;
        used.add(id);
        return id;
    });
    let nextId = Math.max(0, ...used) + 1;
    return kept.map(id => id || nextId++);
}

function mergeRuleActions(raw) {
    if (!Array.isArray(raw)) return [];
    return raw
        .filter(action => action && typeof action.target === "string" && typeof action.op === "string")
        .map(action => ({
            target: action.target,
            op: action.op,
            value: typeof action.value === "number" || typeof action.value === "string" ? action.value : null,
            ...(typeof action.after_message === "boolean" ? { after_message: action.after_message } : {}),
            ...(typeof action.limit === "number" && Number.isFinite(action.limit) ? { limit: action.limit } : {})
        }));
}

function mergeLocalConfig(raw) {
    if (!raw || typeof raw !== "object") return cloneDefaultConfig();

    const asRecord = raw;
    const nestedConfig = asRecord.config;
    const source = (
        nestedConfig
        && typeof nestedConfig === "object"
        && (
            Array.isArray(nestedConfig.rules)
            || Array.isArray(nestedConfig.rules_groups)
            || Array.isArray(nestedConfig.whitelist)
            || Array.isArray(nestedConfig.blacklist)
            || typeof nestedConfig.filter_mode === "string"
            || "drone_config" in nestedConfig
            || "pet_words" in nestedConfig
            || "censored_words" in nestedConfig
        )
    ) ? nestedConfig : asRecord;

    const sourceRules = Array.isArray(source.rules) ? source.rules : [];
    const ruleIds = assignRuleIds(sourceRules.map(rule => rule?.id));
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
        ? source.rules_groups.map((group, index) => {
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
    const mergedFilterMode = source.filter_mode === "blacklist" ? "blacklist" : "whitelist";
    const mergedConfig = {
        ...defaultLocalConfig.config,
        ...((source.config) ?? {})
    };
    if (typeof mergedConfig.debug_message !== "string") mergedConfig.debug_message = DEFAULT_DEBUG_MESSAGE;
    for (const key of ["safeword", "safeword_duration", "safeword_started", "safeword_end", "safeword_stopped"]) {
        if (typeof mergedConfig[key] !== "string") mergedConfig[key] = defaultLocalConfig.config[key];
    }

    return {
        config: mergedConfig,
        rules: mergedRules,
        rules_groups: mergedGroups,
        whitelist: sharedScopeList,
        blacklist: sharedScopeList,
        filter_mode: mergedFilterMode,
        pet_words: Array.isArray(source.pet_words) ? source.pet_words : [],
        censored_words: Array.isArray(source.censored_words) ? source.censored_words : [],
        drone_config: {
            ...defaultLocalConfig.drone_config,
            ...((source.drone_config) ?? {})
        }
    };
}

function getPetWordsForType(petType, fallback = []) {
    return petWordsByType[petType] ?? fallback;
}

function applyRawJsonConfigPatch(currentConfig, rawJsonText) {
    const payload = JSON.parse(String(rawJsonText ?? "").trim());
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        throw new Error("Raw JSON must be a JSON object.");
    }
    const base = mergeLocalConfig(currentConfig);
    const next = mergeLocalConfig(base);
    const applied = [];
    const rejected = [];
    const candidateConfig = payload.config && typeof payload.config === "object" && !Array.isArray(payload.config)
        ? payload.config
        : payload;
    const configFieldSpecs = {
        rules_end: value => typeof value === "string",
        gag_end: value => typeof value === "string",
        pet_end: value => typeof value === "string",
        pet_amount: value => Number.isFinite(value),
        pet_type: value => Number.isFinite(value) && petWordsByType[Math.trunc(value)],
        bimbo_end: value => typeof value === "string",
        horny_end: value => typeof value === "string",
        bimbo_word_length: value => Number.isFinite(value) && value >= 1,
        drone_end: value => typeof value === "string",
        uwu_end: value => typeof value === "string",
        censored_end: value => typeof value === "string",
        censored_replacement: value => typeof value === "string",
        debug: value => typeof value === "boolean",
        debug_message: value => typeof value === "string",
        blocked_by_dom: value => typeof value === "boolean",
        plugin_locked: value => typeof value === "boolean",
        safeword: value => typeof value === "string",
        safeword_duration: value => typeof value === "string"
    };
    Object.keys(configFieldSpecs).forEach(key => {
        if (!(key in candidateConfig)) return;
        const value = candidateConfig[key];
        if (!configFieldSpecs[key](value)) {
            rejected.push(`config.${key}`);
            return;
        }
        next.config[key] = key === "pet_type"
            ? Math.trunc(value)
            : key === "pet_amount"
                ? Math.max(0, Math.min(1, Number(value)))
                : key === "bimbo_word_length"
                    ? Math.trunc(Number(value))
                    : value;
        applied.push(`config.${key}`);
    });
    const applyObjectSubset = (source, target, spec, prefix) => {
        if (!source || typeof source !== "object" || Array.isArray(source)) {
            rejected.push(prefix);
            return;
        }
        Object.keys(spec).forEach(key => {
            if (!(key in source)) return;
            const value = source[key];
            if (!spec[key](value)) {
                rejected.push(`${prefix}.${key}`);
                return;
            }
            target[key] = value;
            applied.push(`${prefix}.${key}`);
        });
    };
    if ("drone_config" in payload) {
        applyObjectSubset(
            payload.drone_config,
            next.drone_config,
            {
                drone_health: value => Number.isFinite(value),
                speech_header: value => typeof value === "string",
                speech_footer: value => typeof value === "string",
                action_header: value => typeof value === "string",
                action_footer: value => typeof value === "string",
                whisper_header: value => typeof value === "string",
                whisper_footer: value => typeof value === "string",
                loud_header: value => typeof value === "string",
                loud_footer: value => typeof value === "string",
                drone_term: value => typeof value === "string"
            },
            "drone_config"
        );
    }
    if ("rules" in payload) {
        if (Array.isArray(payload.rules)) {
            next.rules = payload.rules;
            applied.push("rules");
        } else rejected.push("rules");
    }
    if ("rules_groups" in payload) {
        if (Array.isArray(payload.rules_groups)) {
            next.rules_groups = payload.rules_groups;
            applied.push("rules_groups");
        } else rejected.push("rules_groups");
    }
    if ("whitelist" in payload) {
        if (Array.isArray(payload.whitelist)) {
            next.whitelist = payload.whitelist;
            applied.push("whitelist");
        } else rejected.push("whitelist");
    }
    if ("blacklist" in payload) {
        if (Array.isArray(payload.blacklist)) {
            next.blacklist = payload.blacklist;
            applied.push("blacklist");
        } else rejected.push("blacklist");
    }
    if ("filter_mode" in payload) {
        if (payload.filter_mode === "whitelist" || payload.filter_mode === "blacklist") {
            next.filter_mode = payload.filter_mode;
            applied.push("filter_mode");
        } else rejected.push("filter_mode");
    }
    if ("pet_words" in payload) {
        if (Array.isArray(payload.pet_words) && payload.pet_words.every(value => typeof value === "string")) {
            next.pet_words = payload.pet_words;
            applied.push("pet_words");
        } else rejected.push("pet_words");
    }
    if ("censored_words" in payload) {
        if (Array.isArray(payload.censored_words) && payload.censored_words.every(value => typeof value === "string")) {
            next.censored_words = payload.censored_words;
            applied.push("censored_words");
        } else rejected.push("censored_words");
    }
    return {
        config: mergeLocalConfig(next),
        applied,
        rejected
    };
}

function getStorageBackend() {
    try {
        if (typeof window !== "undefined" && window.localStorage) return window.localStorage;
    } catch {
        // ignore
    }
    const mmkvStore = getMMKVStore();
    if (mmkvStore && typeof mmkvStore === "object") {
        if (!cachedStorageBackend || cachedStorageBackend.__raw !== mmkvStore) {
            cachedStorageBackend = {
                __raw: mmkvStore,
                getItem(key) {
                    const value = mmkvStore[key];
                    if (value === undefined || value === null) return null;
                    return typeof value === "string" ? value : String(value);
                },
                setItem(key, value) {
                    mmkvStore[key] = String(value);
                }
            };
        }
        return cachedStorageBackend;
    }
    const pluginStorage = globalThis?.vendetta?.plugin?.storage;
    if (pluginStorage && typeof pluginStorage === "object") {
        if (!cachedStorageBackend || cachedStorageBackend.__raw !== pluginStorage) {
            cachedStorageBackend = {
                __raw: pluginStorage,
                getItem(key) {
                    const value = pluginStorage[key];
                    if (value === undefined || value === null) return null;
                    return typeof value === "string" ? value : String(value);
                },
                setItem(key, value) {
                    pluginStorage[key] = String(value);
                }
            };
        }
        return cachedStorageBackend;
    }
    return null;
}

function relayBaseUrl(relayUrl) {
    return String(relayUrl || "").trim().replace(/\/$/, "");
}

function normalizeConfigSource(value) {
    const normalized = String(value ?? "").trim().toLowerCase();
    if (normalized === "pc" || normalized === "desktop") return "pc";
    if (normalized === "mobile") return "mobile";
    return "auto";
}

function isLikelyMobileRuntime() {
    const platformOs = String(
        globalThis?.vendetta?.metro?.common?.ReactNative?.Platform?.OS
        ?? ReactNativeRef?.Platform?.OS
        ?? ""
    ).toLowerCase();
    if (platformOs === "android" || platformOs === "ios") return true;
    if (typeof navigator !== "undefined" && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent ?? "")) {
        return true;
    }
    return false;
}

function currentRelayUrl() {
    const storage = getStorageBackend();
    const configured = storage?.getItem(RELAY_URL_STORAGE_KEY)?.trim();
    return configured || DEFAULT_RELAY_URL;
}

function readMobileState(ownerId) {
    if (ownerId === null || ownerId === undefined) ownerId = currentUser()?.id ?? "";
    const storage = getStorageBackend();
    const key = `${MOBILE_STATE_KEY}:${ownerId}`;
    const fallback = fallbackMobileStateByOwner.get(ownerId);
    const raw = storage?.getItem(key) ?? (fallback ? JSON.stringify(fallback) : null);
    if (!raw) {
        const fresh = {
            owner_discord_id: ownerId,
            config: cloneDefaultConfig(),
            allowed_editors: [],
            revision: 0,
            last_writer_id: ownerId
        };
        fallbackMobileStateByOwner.set(ownerId, fresh);
        if (storage) storage.setItem(key, JSON.stringify(fresh));
        return fresh;
    }

    try {
        const parsed = JSON.parse(raw);
        const normalized = {
            owner_discord_id: typeof parsed.owner_discord_id === "string" ? parsed.owner_discord_id : ownerId,
            config: mergeLocalConfig(parsed.config),
            allowed_editors: Array.isArray(parsed.allowed_editors)
                ? parsed.allowed_editors.filter(validateDiscordId)
                : [],
            revision: Number.isFinite(parsed.revision) ? Math.max(0, Math.floor(parsed.revision)) : 0,
            last_writer_id: validateDiscordId(parsed.last_writer_id) ? parsed.last_writer_id : ownerId
        };
        fallbackMobileStateByOwner.set(ownerId, normalized);
        return normalized;
    } catch {
        const fresh = {
            owner_discord_id: ownerId,
            config: cloneDefaultConfig(),
            allowed_editors: [],
            revision: 0,
            last_writer_id: ownerId
        };
        fallbackMobileStateByOwner.set(ownerId, fresh);
        return fresh;
    }
}

function writeMobileState(state) {
    const storage = getStorageBackend();
    const key = `${MOBILE_STATE_KEY}:${state.owner_discord_id}`;
    const config = mergeLocalConfig(state.config);
    config.config = withSafewordKept(
        readMobileState(state.owner_discord_id).config.config,
        config.config,
        !validateDiscordId(state.last_writer_id) || state.last_writer_id === state.owner_discord_id
    );
    const normalized = {
        owner_discord_id: state.owner_discord_id,
        config,
        allowed_editors: Array.isArray(state.allowed_editors) ? state.allowed_editors.filter(validateDiscordId) : [],
        revision: Math.max(0, Math.floor(state.revision || 0)),
        last_writer_id: validateDiscordId(state.last_writer_id) ? state.last_writer_id : state.owner_discord_id
    };
    fallbackMobileStateByOwner.set(state.owner_discord_id, normalized);
    if (storage) storage.setItem(key, JSON.stringify(normalized));
    return normalized;
}

function uploadMobileSnapshot(relayUrl, ownerId) {
    const state = readMobileState(ownerId);
    debugLog("uploadMobileSnapshot:start", { ownerId, revision: state.revision, relayUrl: relayBaseUrl(relayUrl) });
    return fetch(`${relayBaseUrl(relayUrl)}/users/${ownerId}/mobile/snapshot`, {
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
    }).then(response => {
        if (!response.ok && response.status !== 404) {
            debugLog("uploadMobileSnapshot:failed", { ownerId, status: response.status });
            throw new Error(`Mobile snapshot sync failed: ${response.status}`);
        }
        debugLog("uploadMobileSnapshot:success", { ownerId, status: response.status });
    });
}

function syncInAppLoopback(relayUrl, ownerId) {
    const local = readMobileState(ownerId);
    debugLog("syncInAppLoopback:start", { ownerId, localRevision: local.revision, relayUrl: relayBaseUrl(relayUrl) });
    return fetch(
        `${relayBaseUrl(relayUrl)}/users/${ownerId}/mobile/sync?requester_id=${encodeURIComponent(ownerId)}&after_revision=${local.revision}`,
        { cache: "no-store" }
    ).then(response => {
        if (response.status === 404) {
            debugLog("syncInAppLoopback:not_found", { ownerId });
            return null;
        }
        if (response.status === 204) {
            debugLog("syncInAppLoopback:no_content", { ownerId, localRevision: local.revision });
            return null;
        }
        if (!response.ok) throw new Error(`Mobile relay sync failed: ${response.status}`);
        return response.json().then(payload => {
            // Compare with the state as it is now, not as it was when the request went out: a save
            // (e.g. from a rule action) may have written and uploaded a newer state meanwhile, and the
            // relay copy must not overwrite it. Every change on the relay (remote edits, approved
            // editors) raises its revision, so only a higher one is newer.
            const current = readMobileState(ownerId);
            const relayRevision = Number.isFinite(payload.revision) ? payload.revision : current.revision;
            if (relayRevision <= current.revision) {
                debugLog("syncInAppLoopback:no_change", { ownerId, relayRevision, localRevision: current.revision });
                return;
            }

            writeMobileState({
                owner_discord_id: ownerId,
                config: mergeLocalConfig(payload.config),
                allowed_editors: Array.isArray(payload.allowed_editors) ? payload.allowed_editors : current.allowed_editors,
                revision: relayRevision,
                last_writer_id: typeof payload.last_writer_id === "string" ? payload.last_writer_id : ownerId
            });
            debugLog("syncInAppLoopback:applied", { ownerId, relayRevision, localRevision: current.revision });
            return payload;
        });
    });
}

function ensureMobileRelayPresence(relayUrl, ownerId, reason) {
    if (!validateDiscordId(ownerId)) return Promise.resolve(false);
    return uploadMobileSnapshot(relayUrl, ownerId).then(
        () => {
            debugLog("ensureMobileRelayPresence:success", { ownerId, reason });
            return true;
        },
        err => {
            debugLog("ensureMobileRelayPresence:failed", { ownerId, reason, error: String(err) });
            return false;
        }
    );
}

function currentUser() {
    const UserStore = findByProps?.("getCurrentUser", "getUser");
    return UserStore?.getCurrentUser?.() ?? { id: "" };
}

function validateDiscordId(value) {
    return typeof value === "string" && /^[0-9]+$/.test(value);
}

function extractDiscordIdCandidate(value, depth = 0) {
    if (depth > 3) return "";
    if (typeof value === "string") return value.trim();
    if (typeof value === "bigint") return value.toString();
    if (typeof value === "number" && Number.isFinite(value) && value > 0) {
        return Math.trunc(value).toString();
    }
    if (!value || typeof value !== "object") return "";
    const nestedCandidates = [
        value.id,
        value.userId,
        value.user_id,
        value.value,
        value.raw
    ];
    for (let i = 0; i < nestedCandidates.length; i++) {
        const nested = extractDiscordIdCandidate(nestedCandidates[i], depth + 1);
        if (nested) return nested;
    }
    const toString = value.toString;
    if (typeof toString === "function" && toString !== Object.prototype.toString) {
        const stringified = extractDiscordIdCandidate(toString.call(value), depth + 1);
        if (stringified) return stringified;
    }
    return "";
}

function normalizeDiscordId(value) {
    const normalized = extractDiscordIdCandidate(value);
    return validateDiscordId(normalized) ? normalized : "";
}

function resolveSessionUserId(props) {
    const candidates = [
        currentUser()?.id,
        globalThis?.vendetta?.metro?.common?.UserStore?.getCurrentUser?.()?.id,
        globalThis?.vendetta?.stores?.UserStore?.getCurrentUser?.()?.id,
        globalThis?.vendetta?.metro?.common?.SessionStore?.getSession?.()?.user?.id,
        props?.currentUserId,
        props?.viewerId,
        props?.requesterId,
        props?.currentUser?.id,
        props?.account?.id
    ];
    for (let i = 0; i < candidates.length; i++) {
        const normalized = normalizeDiscordId(candidates[i]);
        if (normalized) {
            lastResolvedSessionUserId = normalized;
            return normalized;
        }
    }
    return lastResolvedSessionUserId;
}

function requestProfileEditorLaunch(targetUserId, source) {
    if (!validateDiscordId(targetUserId)) {
        console.log(`${LOG_PREFIX} launcher ignored invalid target`, { targetUserId, source });
        return false;
    }
    pendingProfileEditorLaunch = { targetUserId, source };
    console.log(`${LOG_PREFIX} launcher requested`, { targetUserId, source });

    const openSettingsCandidates = [
        globalThis?.vendetta?.ui?.openSettings,
        globalThis?.vendetta?.ui?.plugins?.openSettings,
        globalThis?.vendetta?.plugins?.openSettings
    ];
    for (let i = 0; i < openSettingsCandidates.length; i++) {
        const openSettings = openSettingsCandidates[i];
        if (typeof openSettings !== "function") continue;
        try {
            try {
                openSettings("key-intercept");
            } catch (innerErr) {
                openSettings("key intercept");
            }
            if (interceptConfig?.config?.debug) {
                console.log(`${LOG_PREFIX} launcher attempted to open plugin settings`, { source, strategy: i + 1 });
            }
            break;
        } catch (err) {
            if (interceptConfig?.config?.debug) {
                console.log(`${LOG_PREFIX} launcher failed to open plugin settings`, err);
            }
        }
    }
    return true;
}

function openProfileEditorPopup(targetUserId, source) {
    if (!validateDiscordId(targetUserId)) return false;
    const { React } = getReactTools();
    const h = resolveReactHook(React, "createElement");
    if (!h) return false;

    const modalRender = modalProps => h(
        ConfigPanel,
        {
            ...(modalProps ?? {}),
            forcedProfileUserId: targetUserId,
            entrypoint: `context-popup:${source}`,
            isOpen: true
        }
    );

    const modalAPIs = [
        globalThis?.vendetta?.ui?.openModal,
        globalThis?.vendetta?.ui?.modals?.openModal,
        findByProps?.("openModal", "closeModal")?.openModal
    ];
    for (let i = 0; i < modalAPIs.length; i++) {
        const openModal = modalAPIs[i];
        if (typeof openModal !== "function") continue;
        try {
            openModal(modalRender);
            console.log(`${LOG_PREFIX} popup opened`, { targetUserId, source, strategy: i + 1 });
            return true;
        } catch (err) {
            console.log(`${LOG_PREFIX} popup open failed`, err);
        }
    }
    console.log(`${LOG_PREFIX} popup api unavailable`, { targetUserId, source });
    return false;
}

function consumePendingProfileEditorLaunch() {
    const pending = pendingProfileEditorLaunch;
    pendingProfileEditorLaunch = null;
    return pending;
}

function getContextTargetUserId(props) {
    const candidates = [
        props?.user?.id,
        props?.userId,
        props?.message?.author?.id,
        props?.message?.authorId,
        props?.author?.id,
        props?.targetUser?.id,
        props?.profileUserId,
        props?.account?.id
    ];
    for (let i = 0; i < candidates.length; i++) {
        const normalized = normalizeDiscordId(candidates[i]);
        if (normalized) return normalized;
    }
    return null;
}

function readLocalConfig(ownerId) {
    return mergeLocalConfig(readMobileState(ownerId).config);
}

function saveLocalConfig(ownerId, config, editorId = ownerId) {
    const previous = readMobileState(ownerId);
    const mergedConfig = mergeLocalConfig(config);
    writeMobileState({
        owner_discord_id: ownerId,
        config: mergedConfig,
        allowed_editors: previous.allowed_editors,
        revision: previous.revision + 1,
        last_writer_id: editorId
    });
    return uploadMobileSnapshot(currentRelayUrl(), ownerId).then(
        () => syncInAppLoopback(currentRelayUrl(), ownerId).catch(() => null)
    ).then(() => {
        const latest = readLocalConfig(ownerId);
        interceptConfig = latest;
        return latest;
    });
}

function startBackgroundMobileSyncWatcher() {
    if (mobileBackgroundSyncInterval) return;
    mobileBackgroundSyncInterval = setInterval(() => {
        if (mobileBackgroundSyncRunning) return;
        const ownerId = resolveSessionUserId(null);
        if (!validateDiscordId(ownerId)) return;
        mobileBackgroundSyncRunning = true;
        syncInAppLoopback(currentRelayUrl(), ownerId)
            .catch(() => null)
            .then(syncPayload => {
                if (!syncPayload) {
                    return ensureMobileRelayPresence(currentRelayUrl(), ownerId, "background-sync")
                        .then(() => syncInAppLoopback(currentRelayUrl(), ownerId).catch(() => null));
                }
                return syncPayload;
            })
            .then(() => {
                const latest = readLocalConfig(ownerId);
                interceptConfig = latest;
            })
            .finally(() => {
                mobileBackgroundSyncRunning = false;
            });
    }, 2500);
}

function stopBackgroundMobileSyncWatcher() {
    if (mobileBackgroundSyncInterval) {
        clearInterval(mobileBackgroundSyncInterval);
        mobileBackgroundSyncInterval = null;
    }
    mobileBackgroundSyncRunning = false;
}

function pushRemoteConfig(relayUrl, editorId, targetUserId, config, expectedRevision, source) {
    const normalizedEditorId = normalizeDiscordId(editorId);
    const normalizedTargetUserId = normalizeDiscordId(targetUserId);
    if (!normalizedEditorId || !normalizedTargetUserId) {
        const err = new Error("Relay update failed: 400");
        err.status = 400;
        return Promise.reject(err);
    }
    debugLog("pushRemoteConfig:start", { editorId: normalizedEditorId, targetUserId: normalizedTargetUserId, relayUrl: relayBaseUrl(relayUrl) });
    const normalizedSource = normalizeConfigSource(source);
    const sourceQuery = normalizedSource === "auto" ? "" : `?source=${encodeURIComponent(normalizedSource)}`;
    return fetch(`${relayBaseUrl(relayUrl)}/users/${normalizedTargetUserId}/config${sourceQuery}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
            editor_id: normalizedEditorId,
            config: mergeLocalConfig(config),
            expected_revision: Number.isFinite(expectedRevision) ? expectedRevision : null
        })
    }).then(response => {
        if (!response.ok) throw new Error(`Relay update failed: ${response.status}`);
        debugLog("pushRemoteConfig:success", { editorId: normalizedEditorId, targetUserId: normalizedTargetUserId, status: response.status });
    });
}

function deriveRelayConfigReadStatus(status, payload) {
    if (status !== 502) return status;
    const match = /target returned status (\d{3})/.exec(String(payload?.error ?? ""));
    if (!match) return status;
    const parsed = Number(match[1]);
    return Number.isFinite(parsed) ? parsed : status;
}

function parseErrorStatusCode(error) {
    const status = Number(error?.status);
    if (Number.isFinite(status)) return status;
    const message = String(error?.message ?? error ?? "");
    const match = /(?:failed|status)\D+(\d{3})/i.exec(message);
    if (!match) return null;
    const parsed = Number(match[1]);
    return Number.isFinite(parsed) ? parsed : null;
}

function formatConfigAccessError(error, targetUserId) {
    const status = parseErrorStatusCode(error);
    if (status === 403) return "You do not have access to this user's config.";
    if (status === 404) return "This user is not using Key Intercept yet, or has not opened Key Intercept on mobile to publish their profile config.";
    if (status === 400) return "Config request failed due to an incompatible or malformed Discord ID shape. Reopen the profile or use Open by Discord ID from settings.";
    if (status === 409) return "This config changed elsewhere. Reload the profile and try saving again.";
    if (status === 429) return "Too many requests. Please wait and try again.";
    if (status !== null && status >= 500) return "Key Intercept relay is unavailable right now. Please try again later.";
    if (status !== null) return `Unable to load ${targetUserId}'s profile config (error ${status}).`;
    return "Unable to load this profile config.";
}

function getIdentityValidationError(requesterId, targetUserId, isOwnProfile, options = {}) {
    const allowOwnProfileFallbackRequester = Boolean(options.allowOwnProfileFallbackRequester);
    if (!validateDiscordId(requesterId)) {
        if (isOwnProfile && allowOwnProfileFallbackRequester && validateDiscordId(targetUserId)) {
            return null;
        }
        return "Unable to determine your Discord account for this session. Close and reopen the profile, then try again.";
    }
    if (!isOwnProfile && !validateDiscordId(targetUserId)) {
        return "Unable to determine the viewed profile. Reopen the target profile and try again.";
    }
    return null;
}

function readRemoteConfig(relayUrl, requesterId, targetUserId, source) {
    const normalizedRequesterId = normalizeDiscordId(requesterId);
    const normalizedTargetUserId = normalizeDiscordId(targetUserId);
    if (!normalizedRequesterId || !normalizedTargetUserId) {
        const err = new Error("Relay config read failed: 400");
        err.status = 400;
        return Promise.reject(err);
    }
    debugLog("readRemoteConfig:start", {
        requesterId: normalizedRequesterId,
        targetUserId: normalizedTargetUserId,
        source: normalizeConfigSource(source),
        relayUrl: relayBaseUrl(relayUrl)
    });
    const normalizedSource = normalizeConfigSource(source);
    const sourceQuery = normalizedSource === "auto" ? "" : `&source=${encodeURIComponent(normalizedSource)}`;
    const profileStateUrl = `${relayBaseUrl(relayUrl)}/users/${normalizedTargetUserId}/profile-state?requester_id=${encodeURIComponent(normalizedRequesterId)}${sourceQuery}`;
    const legacyConfigUrl = `${relayBaseUrl(relayUrl)}/users/${normalizedTargetUserId}/config?requester_id=${encodeURIComponent(normalizedRequesterId)}${sourceQuery}`;
    return fetch(profileStateUrl, { cache: "no-store" }).then(response => {
        if (response.ok) {
            debugLog("readRemoteConfig:success", { requesterId: normalizedRequesterId, targetUserId: normalizedTargetUserId, status: response.status, endpoint: "profile-state" });
            return response.json();
        }
        if (!response.ok) {
            const fallbackSourceStatus = response.status;
            return fetch(legacyConfigUrl, { cache: "no-store" }).then(legacyResponse => {
                if (!legacyResponse.ok) {
                    return legacyResponse.text().then(body => {
                        let payload = null;
                        try {
                            payload = body ? JSON.parse(body) : null;
                        } catch {}
                        const relayStatus = legacyResponse.status;
                        const relayError = typeof payload?.error === "string"
                            ? payload.error
                            : String(body || "").slice(0, 300);
                        const status = deriveRelayConfigReadStatus(legacyResponse.status, payload);
                        const remappedStatus = status === 400 ? 404 : status;
                        const err = new Error(`Relay config read failed: ${remappedStatus}`);
                        err.status = remappedStatus;
                        err.relayStatus = relayStatus;
                        err.relayError = relayError;
                        err.endpoint = "legacy-config";
                        debugLog("readRemoteConfig:failed", {
                            requesterId: normalizedRequesterId,
                            targetUserId: normalizedTargetUserId,
                            status: remappedStatus,
                            rawStatus: status,
                            relayStatus,
                            relayError,
                            fallbackSourceStatus,
                            endpoint: "legacy-config"
                        });
                        throw err;
                    });
                }
                debugLog("readRemoteConfig:success", {
                    requesterId: normalizedRequesterId,
                    targetUserId: normalizedTargetUserId,
                    status: legacyResponse.status,
                    fallbackSourceStatus,
                    endpoint: "legacy-config"
                });
                return legacyResponse.json();
            });
        }
        return response.text().then(body => {
            let payload = null;
            try {
                payload = body ? JSON.parse(body) : null;
            } catch {}
            const relayStatus = response.status;
            const relayError = typeof payload?.error === "string"
                ? payload.error
                : String(body || "").slice(0, 300);
            const status = deriveRelayConfigReadStatus(response.status, payload);
            const err = new Error(`Relay config read failed: ${status}`);
            err.status = status;
            err.relayStatus = relayStatus;
            err.relayError = relayError;
            err.endpoint = "profile-state";
            debugLog("readRemoteConfig:failed", {
                requesterId: normalizedRequesterId,
                targetUserId: normalizedTargetUserId,
                status,
                relayStatus,
                relayError,
                endpoint: "profile-state"
            });
            throw err;
        });
    }).then(payload => mergeLocalConfig(payload?.config ?? payload));
}

function readRemoteProfileState(relayUrl, requesterId, targetUserId, source) {
    const normalizedRequesterId = normalizeDiscordId(requesterId);
    const normalizedTargetUserId = normalizeDiscordId(targetUserId);
    if (!normalizedRequesterId || !normalizedTargetUserId) {
        const err = new Error("Relay profile-state read failed: 400");
        err.status = 400;
        return Promise.reject(err);
    }
    const normalizedSource = normalizeConfigSource(source);
    const sourceQuery = normalizedSource === "auto" ? "" : `&source=${encodeURIComponent(normalizedSource)}`;
    const profileStateUrl = `${relayBaseUrl(relayUrl)}/users/${normalizedTargetUserId}/profile-state?requester_id=${encodeURIComponent(normalizedRequesterId)}${sourceQuery}`;
    debugLog("readRemoteProfileState:start", {
        requesterId: normalizedRequesterId,
        targetUserId: normalizedTargetUserId,
        source: normalizedSource,
        relayUrl: relayBaseUrl(relayUrl)
    });
    return fetch(profileStateUrl, { cache: "no-store" }).then(response => {
        if (!response.ok) {
            return response.text().then(body => {
                let payload = null;
                try {
                    payload = body ? JSON.parse(body) : null;
                } catch {}
                const relayError = typeof payload?.error === "string"
                    ? payload.error
                    : String(body || "").slice(0, 300);
                const err = new Error(`Relay profile-state read failed: ${response.status}`);
                err.status = response.status;
                err.relayStatus = response.status;
                err.relayError = relayError;
                err.endpoint = "profile-state";
                err.source = normalizedSource;
                debugLog("readRemoteProfileState:failed", {
                    requesterId: normalizedRequesterId,
                    targetUserId: normalizedTargetUserId,
                    source: normalizedSource,
                    status: response.status,
                    relayError
                });
                throw err;
            });
        }
        return response.json().then(payload => {
            const resolvedSource = normalizeConfigSource(payload?.source || normalizedSource);
            const availableSources = Array.isArray(payload?.available_sources)
                ? payload.available_sources.map(normalizeConfigSource).filter(value => value !== "auto")
                : [];
            debugLog("readRemoteProfileState:success", {
                requesterId: normalizedRequesterId,
                targetUserId: normalizedTargetUserId,
                source: normalizedSource,
                resolvedSource,
                availableSources,
                status: response.status
            });
            return payload;
        });
    });
}

function requestRemoteAccess(relayUrl, requesterId, targetUserId) {
    const normalizedRequesterId = normalizeDiscordId(requesterId);
    const normalizedTargetUserId = normalizeDiscordId(targetUserId);
    if (!normalizedRequesterId || !normalizedTargetUserId) {
        debugLog("requestRemoteAccess:invalid_ids", { requesterId, targetUserId });
        const err = new Error("Relay access request failed: 400");
        err.status = 400;
        return Promise.reject(err);
    }
    debugLog("requestRemoteAccess:start", { requesterId: normalizedRequesterId, targetUserId: normalizedTargetUserId, relayUrl: relayBaseUrl(relayUrl) });
    return fetch(`${relayBaseUrl(relayUrl)}/users/${normalizedTargetUserId}/access-requests`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ requester_id: normalizedRequesterId })
    }).then(response => {
        if (!response.ok) {
            debugLog("requestRemoteAccess:failed", { requesterId: normalizedRequesterId, targetUserId: normalizedTargetUserId, status: response.status });
            throw new Error(`Relay access request failed: ${response.status}`);
        }
        debugLog("requestRemoteAccess:success", { requesterId: normalizedRequesterId, targetUserId: normalizedTargetUserId, status: response.status });
    });
}

function getAccessRequests(relayUrl, ownerId) {
    const normalizedOwnerId = normalizeDiscordId(ownerId);
    if (!normalizedOwnerId) {
        const err = new Error("Failed loading access requests: 400");
        err.status = 400;
        return Promise.reject(err);
    }
    debugLog("getAccessRequests:start", { ownerId: normalizedOwnerId, relayUrl: relayBaseUrl(relayUrl) });
    return fetch(
        `${relayBaseUrl(relayUrl)}/users/${normalizedOwnerId}/access-requests?requester_id=${encodeURIComponent(normalizedOwnerId)}`,
        { cache: "no-store" }
    ).then(response => {
        if (!response.ok) throw new Error(`Failed loading access requests: ${response.status}`);
        debugLog("getAccessRequests:success", { ownerId: normalizedOwnerId, status: response.status });
        return response.json();
    }).then(payload => ({
        requests: Array.isArray(payload?.requests) ? payload.requests.filter(validateDiscordId) : []
    }));
}

function approveAccessRequest(relayUrl, ownerId, requesterId) {
    const normalizedOwnerId = normalizeDiscordId(ownerId);
    const normalizedRequesterId = normalizeDiscordId(requesterId);
    if (!normalizedOwnerId || !normalizedRequesterId) {
        const err = new Error("Failed approving access request: 400");
        err.status = 400;
        return Promise.reject(err);
    }
    debugLog("approveAccessRequest:start", { ownerId: normalizedOwnerId, requesterId: normalizedRequesterId, relayUrl: relayBaseUrl(relayUrl) });
    return fetch(
        `${relayBaseUrl(relayUrl)}/users/${normalizedOwnerId}/access-requests/${encodeURIComponent(normalizedRequesterId)}/approve`,
        {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ owner_id: normalizedOwnerId })
        }
    ).then(response => {
        if (!response.ok) throw new Error(`Failed approving access request: ${response.status}`);
        debugLog("approveAccessRequest:success", { ownerId: normalizedOwnerId, requesterId: normalizedRequesterId, status: response.status });
    });
}

function denyAccessRequest(relayUrl, ownerId, requesterId) {
    const normalizedOwnerId = normalizeDiscordId(ownerId);
    const normalizedRequesterId = normalizeDiscordId(requesterId);
    if (!normalizedOwnerId || !normalizedRequesterId) {
        const err = new Error("Failed denying access request: 400");
        err.status = 400;
        return Promise.reject(err);
    }
    debugLog("denyAccessRequest:start", { ownerId: normalizedOwnerId, requesterId: normalizedRequesterId, relayUrl: relayBaseUrl(relayUrl) });
    return fetch(
        `${relayBaseUrl(relayUrl)}/users/${normalizedOwnerId}/access-requests/${encodeURIComponent(normalizedRequesterId)}?requester_id=${encodeURIComponent(normalizedOwnerId)}`,
        { method: "DELETE" }
    ).then(response => {
        if (!response.ok) throw new Error(`Failed denying access request: ${response.status}`);
        debugLog("denyAccessRequest:success", { ownerId: normalizedOwnerId, requesterId: normalizedRequesterId, status: response.status });
    });
}

function getAllowedEditors(ownerId) {
    const state = readMobileState(ownerId);
    return {
        allowed_editors: Array.isArray(state.allowed_editors) ? state.allowed_editors.filter(validateDiscordId) : []
    };
}

function addAllowedEditor(ownerId, editorId) {
    if (!validateDiscordId(editorId)) throw new Error("Editor ID must be a numeric Discord ID");
    const state = readMobileState(ownerId);
    if (state.allowed_editors.includes(editorId)) return Promise.resolve();
    writeMobileState({
        ...state,
        allowed_editors: [...state.allowed_editors, editorId],
        revision: state.revision + 1,
        last_writer_id: ownerId
    });
    return uploadMobileSnapshot(currentRelayUrl(), ownerId).catch(err => {
        if (parseErrorStatusCode(err) !== 409) throw err;
        return syncInAppLoopback(currentRelayUrl(), ownerId).catch(() => null).then(() => {
            const latest = readMobileState(ownerId);
            if (latest.allowed_editors.includes(editorId)) return;
            writeMobileState({
                ...latest,
                allowed_editors: [...latest.allowed_editors, editorId],
                revision: latest.revision + 1,
                last_writer_id: ownerId
            });
            return uploadMobileSnapshot(currentRelayUrl(), ownerId);
        });
    });
}

function removeAllowedEditor(ownerId, editorId) {
    const state = readMobileState(ownerId);
    if (!state.allowed_editors.includes(editorId)) return Promise.resolve();
    return writeMobileState({
        ...state,
        allowed_editors: state.allowed_editors.filter(value => value !== editorId),
        revision: state.revision + 1,
        last_writer_id: ownerId
    }) && uploadMobileSnapshot(currentRelayUrl(), ownerId);
}

function getPreviousMessage(channelId) {
    const MessageStore = findByProps?.("getMessage", "getMessages");
    const messages = MessageStore?.getMessages?.(channelId);
    if (!messages) return null;
    const list = Array.isArray(messages) ? messages : messages._array ?? Object.values(messages);
    return list.at(-1) ?? null;
}

function editPreviousMessage(channelId, messageId, newContent) {
    const MessageActions = findByProps?.("editMessage");
    if (!MessageActions?.editMessage) return;
    MessageActions.editMessage(channelId, messageId, { content: newContent });
}

function isLink(word) {
    return word.startsWith("http");
}

function shouldApply(endIso) {
    return Date.now() <= new Date(endIso).getTime();
}

// Whether a message is exactly the safeword, ignoring case and surrounding spaces.
function isSafeword(message, safeword) {
    const normalize = text => String(text ?? "").normalize("NFKC").trim().toLowerCase();
    const word = normalize(safeword);
    return word !== "" && normalize(message) === word;
}

// The safeword and its pause are the owner's alone: saves by others (edits pulled from the relay)
// keep them as they were. A save's pause counts only if it started after the stored one, and the
// owner's stop only moves later, so a save from a panel or device that hasn't seen the latest pause
// can't end, stop or restart it. The desktop loopback's store does the same.
function withSafewordKept(stored, incoming, byOwner) {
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
function isSafewordPaused(config) {
    return shouldApply(config.safeword_end) && !(Date.parse(config.safeword_stopped) >= Date.parse(config.safeword_started));
}

const DEFAULT_SAFEWORD_SECONDS = 3600;

// Called for every message before anything changes it. While the safeword's pause runs nothing is
// changed; a message that is just the safeword goes out unchanged and starts (or extends) the pause.
function safewordPausesMessage(message) {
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
    ruleActionSaveQueue = ruleActionSaveQueue.then(() => {
        const ownerId = resolveSessionUserId(null);
        if (!validateDiscordId(ownerId)) return;
        const latest = readLocalConfig(ownerId);
        return Promise.resolve(saveLocalConfig(ownerId, { ...latest, config: { ...latest.config, ...pause } })).then(() => {
            // saveLocalConfig reloaded interceptConfig from the saved config; keep what fired since.
            interceptConfig = applyFiredRuleActions(interceptConfig, pendingRuleActions);
        });
    }).catch(err => console.error(`${LOG_PREFIX} saving the safeword pause failed`, err));
    return true;
}

function shouldApplyRules(config) {
    if (!config) return false;
    if (!interceptConfig.rules.length || !interceptConfig.rules_groups.length) return false;
    return interceptConfig.rules_groups.some(group => group.enabled && shouldApply(group.timeout_end));
}

// The rule as the config has it now, or null while it, its group or the group's timer is off.
// Looked up live because rule actions can change any of these in the middle of a message.
function getActiveRule(ruleId) {
    const rule = interceptConfig.rules.find(candidate => candidate.id === ruleId);
    if (!rule?.enabled || !rule.rule_regex) return null;
    const group = interceptConfig.rules_groups.find(candidate => candidate.id === rule.group_id);
    return group?.enabled && shouldApply(group.timeout_end) ? rule : null;
}

function applyRules(msg) {
    if (!shouldApplyRules(interceptConfig.config)) return msg;

    let output = msg.normalize("NFKC");
    // The order is fixed up front (groups by order, then their rules by order); whether a rule runs
    // is checked when its turn comes, so actions that switch later rules or groups count right away.
    const groupPosition = new Map([...interceptConfig.rules_groups]
        .sort((a, b) => a.order - b.order)
        .map((group, position) => [group.id, position]));
    const ruleIds = interceptConfig.rules
        .filter(rule => groupPosition.has(rule.group_id))
        .sort((a, b) => groupPosition.get(a.group_id) - groupPosition.get(b.group_id) || a.order - b.order)
        .map(rule => rule.id);

    for (const ruleId of ruleIds) {
        const rule = getActiveRule(ruleId);
        if (!rule) continue;
        let temp;
        try {
            temp = new RegExp(rule.rule_regex.toString().replaceAll("\\\\", "\\"));
        } catch {
            continue;
        }
        const matchCallback = match => {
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

function applyUWU(msg) {
    if (!shouldApply(interceptConfig.config.uwu_end)) return msg;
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

function applyHorny(msg) {
    if (!shouldApply(interceptConfig.config.horny_end)) return msg;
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

function applyPet(msg) {
    if (!shouldApply(interceptConfig.config.pet_end) || interceptConfig.config.pet_amount === 0) return msg;
    const petWords = getPetWordsForType(interceptConfig.config.pet_type, interceptConfig.pet_words);
    if (!petWords.length) return msg;
    let output = "";
    for (const word of msg.split(" ")) {
        if (isLink(word) || (word.startsWith(":") && word.endsWith(":"))) {
            output += `${word} `;
            continue;
        }
        output += Math.random() < interceptConfig.config.pet_amount
            ? petWords[Math.floor(Math.random() * petWords.length)]
            : word;
        output += " ";
    }
    return output;
}

function applyBimbo(msg) {
    if (!shouldApply(interceptConfig.config.bimbo_end)) return msg;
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

function applyCensored(msg) {
    if (!shouldApply(interceptConfig.config.censored_end)) return msg;
    for (const word of interceptConfig.censored_words) {
        let replacement = "";
        for (let i = 0; i < word.length; i += interceptConfig.config.censored_replacement.length) {
            replacement += interceptConfig.config.censored_replacement;
        }
        msg = msg.replace(new RegExp(word, "gi"), replacement);
    }
    return msg;
}

function applyGag(msg) {
    if (!shouldApply(interceptConfig.config.gag_end)) return msg;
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
                outWord += (char.charCodeAt(0) >= 97 && char.charCodeAt(0) <= 122)
                    ? ["g", "h"][Math.floor(Math.random() * 2)]
                    : ["G", "H"][Math.floor(Math.random() * 2)];
            }
        }
        output += `${outWord} `;
    }
    return output;
}

function applyDrone(msg, channelId) {
    if (!shouldApply(interceptConfig.config.drone_end)) return { message: msg };
    const drone = interceptConfig.drone_config;
    if (drone.drone_health < 10) {
        return { message: `\`${drone.drone_term} haaaaas receieved bzzzzt, ppplease provide repaiirs using beep '/repair', tthank youu. Returned Error: 0x7547372482\`` };
    }

    let containsLink = false;
    for (const word of msg.split(" ")) {
        if (isLink(word)) containsLink = true;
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
        if (!isLink(word) && Math.random() > (drone.drone_health / 100)) {
            output += Math.random() > 0.5 ? "`beep` " : "`bzzzt` ";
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

    const UserStore = findByProps?.("getCurrentUser", "getUser");
    const previousMessage = getPreviousMessage(channelId);
    const previousSenderId = previousMessage?.author?.id ?? null;
    const currentUserId = UserStore?.getCurrentUser?.()?.id ?? null;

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
    return { message: output, editPreviousMessage: editPrevious };
}

function applyReplacements(msg, channelId) {
    try {
        return transformMessage(msg, channelId);
    } finally {
        applyHeldRuleActions();
    }
}

function transformMessage(msg, channelId) {
    if (!interceptConfig?.config) return msg;
    const originalMsg = msg;
    const modeEligibility = {
        rules: shouldApplyRules(interceptConfig.config),
        uwu: shouldApply(interceptConfig.config.uwu_end),
        horny: shouldApply(interceptConfig.config.horny_end),
        pet: shouldApply(interceptConfig.config.pet_end) && interceptConfig.config.pet_amount !== 0,
        bimbo: shouldApply(interceptConfig.config.bimbo_end),
        censored: shouldApply(interceptConfig.config.censored_end),
        gag: shouldApply(interceptConfig.config.gag_end),
        drone: shouldApply(interceptConfig.config.drone_end)
    };
    const modeResults = [];

    const applyStep = (name, transformer) => {
        const before = msg;
        msg = transformer(msg);
        modeResults.push({
            name,
            eligible: modeEligibility[name],
            changed: msg !== before
        });
    };

    msg = applyRules(msg);
    modeResults.push({ name: "rules", eligible: modeEligibility.rules, changed: msg !== originalMsg });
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

function scopeItemMatches(item, targetName, targetId) {
    return (!!targetName && item.server_name === targetName) || (!!targetId && item.discord_id === targetId);
}

function getSharedScopeList(config) {
    return createSharedScopeList(config.whitelist, config.blacklist);
}

function buildScopeTargetFromChannel(channel, UserStore) {
    if (!channel) return null;
    if (channel.guild_id) return null;
    const activeUser = UserStore?.getCurrentUser?.();
    const recipientNames = (channel.recipients ?? [])
        .filter(id => id !== activeUser?.id)
        .map(id => UserStore?.getUser?.(id)?.username)
        .filter(Boolean);
    const server_name = String(recipientNames.join(", ") || channel.name || "").trim();
    const discord_id = typeof channel.id === "string" && /^\d+$/.test(channel.id) ? channel.id : "";
    if (!server_name && !discord_id) return null;
    return { server_name, discord_id };
}

function buildScopeTargetFromGuild(guild) {
    if (!guild) return null;
    const server_name = String(guild.name ?? "").trim();
    const discord_id = typeof guild.id === "string" && /^\d+$/.test(guild.id) ? guild.id : "";
    if (!server_name && !discord_id) return null;
    return { server_name, discord_id };
}

function shouldApplyToScope(channelId) {
    const ChannelStore = findByProps?.("getChannel", "getDMFromUserId");
    const GuildStore = findByProps?.("getGuild", "getGuilds");
    const UserStore = findByProps?.("getCurrentUser", "getUser");
    const channel = ChannelStore?.getChannel?.(channelId);
    if (!channel) return true;

    const scopeTarget = channel.guild_id
        ? buildScopeTargetFromGuild(GuildStore?.getGuild?.(channel.guild_id))
        : buildScopeTargetFromChannel(channel, UserStore);
    const scopeName = scopeTarget?.server_name ?? null;
    const scopeId = scopeTarget?.discord_id ?? null;
    const scopeKnown = Boolean(scopeName || scopeId);
    const scopeList = getSharedScopeList(interceptConfig);

    if (interceptConfig.filter_mode === "blacklist") {
        if (scopeList.some(item => scopeItemMatches(item, scopeName, scopeId))) return false;
    } else if (scopeList.length > 0) {
        const whitelistMatch = scopeList.some(item => scopeItemMatches(item, scopeName, scopeId));
        if (scopeKnown && !whitelistMatch) return false;
    }

    const channelName = channel?.name?.toLowerCase?.() ?? "";
    if (channelName.includes("sfw") && !channelName.includes("nsfw")) return false;
    return true;
}

function bootstrapConfig() {
    const UserStore = findByProps?.("getCurrentUser", "getUser");
    const syncForCurrentUser = () => {
        const currentUser = UserStore?.getCurrentUser?.();
        if (!validateDiscordId(currentUser?.id)) return false;
        const bootstrapSource = "mobile";
        if (bootstrapSource === "mobile") {
            interceptConfig = mergeLocalConfig(readMobileState(currentUser.id).config);
            ensureMobileRelayPresence(currentRelayUrl(), currentUser.id, "bootstrap-mobile")
                .then(() => syncInAppLoopback(currentRelayUrl(), currentUser.id))
                .catch(() => null)
                .then(() => {
                    interceptConfig = mergeLocalConfig(readMobileState(currentUser.id).config);
                    console.log(`${LOG_PREFIX} config ready`);
                })
                .catch(err => {
                    interceptConfig = mergeLocalConfig(readMobileState(currentUser.id).config);
                    console.log(`${LOG_PREFIX} config bootstrap mobile fallback`, err);
                });
            return true;
        }
        readRemoteConfig(
            currentRelayUrl(),
            currentUser.id,
            currentUser.id,
            bootstrapSource
        ).then(remoteConfig => {
            interceptConfig = mergeLocalConfig(remoteConfig);
            const previous = readMobileState(currentUser.id);
            writeMobileState({
                owner_discord_id: currentUser.id,
                config: interceptConfig,
                allowed_editors: previous.allowed_editors,
                revision: previous.revision + 1,
                last_writer_id: currentUser.id
            });
            return ensureMobileRelayPresence(currentRelayUrl(), currentUser.id, "bootstrap").then(
                () => syncInAppLoopback(currentRelayUrl(), currentUser.id)
            );
        }).then(() => {
            interceptConfig = mergeLocalConfig(readMobileState(currentUser.id).config);
            console.log(`${LOG_PREFIX} config ready`);
        }).catch(err => {
            const local = readMobileState(currentUser.id);
            interceptConfig = mergeLocalConfig(local.config);
            ensureMobileRelayPresence(currentRelayUrl(), currentUser.id, "bootstrap-fallback").catch(() => null);
            console.log(`${LOG_PREFIX} config bootstrap fallback`, err);
        });
        return true;
    };

    if (syncForCurrentUser()) return Promise.resolve();
    console.log(`${LOG_PREFIX} waiting for current user before initial relay sync`);
    let attempt = 0;
    const retry = () => {
        if (syncForCurrentUser()) return;
        attempt += 1;
        if (attempt >= BOOTSTRAP_USER_RETRY_LIMIT) {
            console.log(`${LOG_PREFIX} skipped initial relay sync: current user unavailable`);
            return;
        }
        setTimeout(retry, BOOTSTRAP_USER_RETRY_DELAY_MS);
    };
    setTimeout(retry, BOOTSTRAP_USER_RETRY_DELAY_MS);
    return Promise.resolve();
}

function patchSendMessage() {
    if (typeof unpatchSendMessage === "function") {
        try {
            unpatchSendMessage();
        } catch {}
        unpatchSendMessage = null;
    }
    const before = globalThis?.vendetta?.patcher?.before;
    const MessageActions = findByProps?.("sendMessage");
    if (!before || !MessageActions?.sendMessage) {
        throw new Error("Could not find sendMessage patch target");
    }

    unpatchSendMessage = before("sendMessage", MessageActions, args => {
        try {
            const [channelId, messageData] = args;
            if (!channelId || !messageData || typeof messageData.content !== "string") return args;
            if (safewordPausesMessage(messageData.content)) return args;
            if (!shouldApplyToScope(channelId)) {
                debugLog("patchSendMessage:skipped_scope", { channelId });
                return args;
            }
            messageData.content = applyReplacements(messageData.content, channelId);
            return args;
        } catch (err) {
            console.log(`${LOG_PREFIX} interception error`, err);
            return args;
        }
    });
}

function getProfileUserId(props) {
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
    for (let i = 0; i < candidates.length; i++) {
        const normalized = normalizeDiscordId(candidates[i]);
        if (normalized) return normalized;
    }
    return null;
}

function getProfilePanelOpenInfo(props) {
    const openStateCandidates = [
        props?.isOpen,
        props?.open,
        props?.isActive,
        props?.active,
        props?.isVisible,
        props?.visible
    ];
    let explicitState;
    for (let i = 0; i < openStateCandidates.length; i++) {
        const value = openStateCandidates[i];
        if (typeof value === "boolean") {
            explicitState = value;
            break;
        }
    }
    return {
        isOpen: explicitState ?? true,
        hasExplicitState: explicitState !== undefined
    };
}

function getReactTools() {
    const React = ReactRef ?? globalThis?.vendetta?.metro?.common?.React ?? null;
    const ReactNative = ReactNativeRef ?? globalThis?.vendetta?.metro?.common?.ReactNative ?? null;
    return { React, ReactNative };
}

function resolveReactHook(React, hookName) {
    const directHook = React?.[hookName];
    if (typeof directHook === "function") return directHook;
    const defaultHook = React.default?.[hookName];
    if (typeof defaultHook === "function") return defaultHook;
    return null;
}

function ConfigPanel(props) {
    const { React, ReactNative } = getReactTools();
    if (!React || !ReactNative) return null;
    const { ScrollView, View, Text, TextInput, Pressable, Dimensions } = ReactNative;
    if (!ScrollView || !View || !Text || !TextInput || !Pressable) return null;
    const h = resolveReactHook(React, "createElement");
    const useState = resolveReactHook(React, "useState");
    const useEffect = resolveReactHook(React, "useEffect");
    const useRef = resolveReactHook(React, "useRef");
    const useCallback = resolveReactHook(React, "useCallback") ?? (callback => callback);
    if (!h || !useState || !useEffect || !useRef) return null;
    const initialActiveUserId = resolveSessionUserId(props);
    let activeUserState;
    try {
        activeUserState = useState(initialActiveUserId);
    } catch {
        return null;
    }
    const [resolvedActiveUserId, setResolvedActiveUserId] = activeUserState;
    const activeUserId = validateDiscordId(resolvedActiveUserId)
        ? resolvedActiveUserId
        : resolveSessionUserId(props);
    const forcedProfileUserId = normalizeDiscordId(props?.forcedProfileUserId);
    const launcherSource = typeof props?.launcherSource === "string" ? props.launcherSource : "";
    const launcherSelfUserId = normalizeDiscordId(props?.launcherSelfUserId);
    const normalizedRequesterId = validateDiscordId(activeUserId)
        ? activeUserId
        : (launcherSelfUserId || lastResolvedSessionUserId);
    const profileUserId = forcedProfileUserId ?? getProfileUserId(props) ?? activeUserId;
    const entrypoint = typeof props?.entrypoint === "string" ? props.entrypoint : "unknown";
    const hasValidProfileTarget = validateDiscordId(profileUserId);
    const effectiveOwnUserId = validateDiscordId(normalizedRequesterId)
        ? normalizedRequesterId
        : (launcherSource.startsWith("settings:self") ? (launcherSelfUserId || forcedProfileUserId) : "");
    const ownerProfileId = validateDiscordId(effectiveOwnUserId) ? effectiveOwnUserId : normalizedRequesterId;
    const isOwnProfile = !hasValidProfileTarget
        || (validateDiscordId(normalizedRequesterId) && profileUserId === normalizedRequesterId)
        || (validateDiscordId(effectiveOwnUserId) && profileUserId === effectiveOwnUserId);
    const panelOpenInfo = getProfilePanelOpenInfo(props);
    const isEmbeddedSettingsLauncher = entrypoint.startsWith("settings-launcher:");
    const isPanelOpen = isEmbeddedSettingsLauncher ? true : panelOpenInfo.isOpen;
    const hasExplicitPanelOpenState = isEmbeddedSettingsLauncher ? false : panelOpenInfo.hasExplicitState;
    const requestedPanelHeight = Number(props?.maxPanelHeight);
    const windowHeight = Number(Dimensions?.get?.("window")?.height);
    const defaultMaxPanelHeight = Number.isFinite(windowHeight)
        ? Math.max(300, Math.floor(windowHeight * 0.82))
        : 720;
    const maxPanelHeight = Number.isFinite(requestedPanelHeight) && requestedPanelHeight > 0
        ? Math.floor(requestedPanelHeight)
        : defaultMaxPanelHeight;

    
    let relayUrlState;
    try {
        relayUrlState = useState(currentRelayUrl());
    } catch {
        return null;
    }
    const [relayUrl, setRelayUrl] = relayUrlState;
    const [status, setStatus] = useState("");
    const ownConfigSource = "mobile";
    const [availableProfileSources, setAvailableProfileSources] = useState([]);
    const [resolvedProfileSource, setResolvedProfileSource] = useState(ownConfigSource);
    const [newEditorId, setNewEditorId] = useState("");
    const [manualScopeId, setManualScopeId] = useState("");
    const [allowedEditors, setAllowedEditors] = useState(() => {
        if (!validateDiscordId(ownerProfileId)) return [];
        return getAllowedEditors(ownerProfileId).allowed_editors.sort();
    });
    const [pendingRequests, setPendingRequests] = useState([]);
    const [canViewRemote, setCanViewRemote] = useState(isOwnProfile);
    const [editableConfig, setEditableConfig] = useState(() => mergeLocalConfig(interceptConfig));
    const [censoredWordsText, setCensoredWordsText] = useState(() => toLines(interceptConfig.censored_words));
    const [timeoutAdjustments, setTimeoutAdjustments] = useState(() => createTimeoutAdjustmentDefaults());
    const [groupTimeoutAdjustments, setGroupTimeoutAdjustments] = useState({});
    const [isRulesEditorOpen, setIsRulesEditorOpen] = useState(false);
    const [isPetTypeDropdownOpen, setIsPetTypeDropdownOpen] = useState(false);
    // Which rule action chooser is expanded: "<rule id>-<action index>:entity" or ":op".
    const [openActionPicker, setOpenActionPicker] = useState(null);
    // Rule ids whose details are hidden, so rules with many actions stay short.
    const [collapsedRuleIds, setCollapsedRuleIds] = useState({});
    const [isRawJsonEditorOpen, setIsRawJsonEditorOpen] = useState(false);
    const [rawJsonInput, setRawJsonInput] = useState("");
    const [nowMs, setNowMs] = useState(() => Date.now());
    const skipAutosaveRef = useRef(true);
    const lastSavedSnapshotRef = useRef("");
    const saveQueueRef = useRef(null);
    const refreshInFlightRef = useRef(false);
    const remoteSourceRef = useRef("mobile");

    const blocked_by_dom = editableConfig.config.blocked_by_dom;

    useEffect(() => {
        const update = () => {
            const nextUserId = resolveSessionUserId(props);
            if (!validateDiscordId(nextUserId)) return;
            setResolvedActiveUserId(current => (current === nextUserId ? current : nextUserId));
        };
        update();
        const handle = setInterval(update, 1200);
        return () => clearInterval(handle);
    }, [entrypoint, profileUserId, setResolvedActiveUserId]);

    const updateFromConfig = useCallback(config => {
        const merged = mergeLocalConfig(config);
        interceptConfig = merged;
        skipAutosaveRef.current = true;
        setEditableConfig(merged);
        setCensoredWordsText(toLines(merged.censored_words));
        lastSavedSnapshotRef.current = JSON.stringify(merged);
    }, []);

    const refresh = useCallback(async () => {
        if (!isPanelOpen) return;
        if (refreshInFlightRef.current) return;
        refreshInFlightRef.current = true;
        // Only Save writes the relay field to storage; this runs every few seconds, so it must not
        // overwrite what is being typed into the field.
        const nextRelayUrl = currentRelayUrl();
        try {
            const requesterId = ownerProfileId;
            const ownOwnerId = isOwnProfile && validateDiscordId(effectiveOwnUserId) ? effectiveOwnUserId : requesterId;
            const identityError = getIdentityValidationError(requesterId, profileUserId, isOwnProfile, {
                allowOwnProfileFallbackRequester: Boolean(ownOwnerId)
            });
            if (identityError) {
                setCanViewRemote(false);
                setStatus(identityError);
                debugLog("refresh:blocked_invalid_identity", { activeUserId, profileUserId, isOwnProfile });
                return;
            }
            if (isOwnProfile) {
                const preferredSource = ownConfigSource;
                let loadedRemote = false;
                let syncedEditors = null;
                if (preferredSource !== "mobile") {
                    try {
                        const remoteState = await readRemoteProfileState(nextRelayUrl, ownOwnerId, ownOwnerId, preferredSource);
                        updateFromConfig(remoteState?.config ?? remoteState);
                        const nextSources = Array.isArray(remoteState?.available_sources)
                            ? remoteState.available_sources.map(normalizeConfigSource).filter(value => value !== "auto")
                            : [];
                        if (nextSources.length > 0) {
                            setAvailableProfileSources(nextSources);
                        }
                        const resolvedSource = normalizeConfigSource(remoteState?.source || preferredSource);
                        setResolvedProfileSource(resolvedSource);
                        loadedRemote = true;
                        setCanViewRemote(true);
                        setStatus(`Loaded profile config (${resolvedSource})`);
                    } catch {}
                }
                try {
                    let syncPayload = await syncInAppLoopback(nextRelayUrl, ownOwnerId);
                    if (!syncPayload) {
                        await ensureMobileRelayPresence(nextRelayUrl, ownOwnerId, "refresh-self-retry");
                        syncPayload = await syncInAppLoopback(nextRelayUrl, ownOwnerId);
                    }
                    if (Array.isArray(syncPayload?.allowed_editors)) {
                        syncedEditors = syncPayload.allowed_editors.filter(validateDiscordId);
                    }
                } catch {}
                if (!loadedRemote) {
                    const local = readLocalConfig(ownOwnerId);
                    updateFromConfig(local);
                    setResolvedProfileSource("mobile");
                    setAvailableProfileSources(["mobile"]);
                }
                setAllowedEditors((syncedEditors ?? getAllowedEditors(ownOwnerId).allowed_editors).sort());
                let access = { requests: [] };
                try {
                    access = await getAccessRequests(nextRelayUrl, ownOwnerId);
                } catch {}
                setPendingRequests(access.requests.sort());
                setCanViewRemote(true);
                if (!loadedRemote) setStatus("Loaded local profile config");
                return;
            }
            let remoteState;
            try {
                remoteState = await readRemoteProfileState(nextRelayUrl, requesterId, profileUserId, "mobile");
                const resolvedSource = normalizeConfigSource(remoteState?.source || "mobile");
                remoteSourceRef.current = resolvedSource;
                setResolvedProfileSource(resolvedSource);
                const nextSources = Array.isArray(remoteState?.available_sources)
                    ? remoteState.available_sources.map(normalizeConfigSource).filter(value => value !== "auto")
                    : [];
                setAvailableProfileSources(nextSources.length > 0 ? nextSources : [resolvedSource]);
            } catch (err) {
                const status = parseErrorStatusCode(err);
                if (status !== 404) throw err;
                try {
                    remoteState = await readRemoteProfileState(nextRelayUrl, requesterId, profileUserId, "auto");
                    const resolvedSource = normalizeConfigSource(remoteState?.source || "auto");
                    remoteSourceRef.current = resolvedSource;
                    setResolvedProfileSource(resolvedSource);
                    const nextSources = Array.isArray(remoteState?.available_sources)
                        ? remoteState.available_sources.map(normalizeConfigSource).filter(value => value !== "auto")
                        : [];
                    if (nextSources.length > 0) setAvailableProfileSources(nextSources);
                } catch (fallbackErr) {
                    const fallbackStatus = parseErrorStatusCode(fallbackErr);
                    if (fallbackStatus !== 404) throw fallbackErr;
                    const legacyRemote = await readRemoteConfig(nextRelayUrl, requesterId, profileUserId, "auto");
                    remoteSourceRef.current = "auto";
                    setResolvedProfileSource("auto");
                    setAvailableProfileSources([]);
                    updateFromConfig(legacyRemote);
                    setCanViewRemote(true);
                    setStatus(`Loaded ${profileUserId}'s profile config (${remoteSourceRef.current})`);
                    return;
                }
            }
            updateFromConfig(remoteState?.config ?? remoteState);
            setCanViewRemote(true);
            setStatus(`Loaded ${profileUserId}'s profile config (${remoteSourceRef.current})`);
        } catch (err) {
            setCanViewRemote(false);
            setStatus(formatConfigAccessError(err, profileUserId));
        } finally {
            refreshInFlightRef.current = false;
        }
    }, [activeUserId, effectiveOwnUserId, isOwnProfile, isPanelOpen, ownConfigSource, profileUserId, updateFromConfig]);

    useEffect(() => {
        if (!isPanelOpen) return;
        skipAutosaveRef.current = true;
        setCanViewRemote(isOwnProfile);
        if (!isOwnProfile) {
            setAvailableProfileSources([]);
            setResolvedProfileSource("auto");
            remoteSourceRef.current = "mobile";
        }
        if (!isOwnProfile) {
            setAllowedEditors([]);
            setPendingRequests([]);
            setStatus(`Loading ${profileUserId}'s profile config...`);
        } else {
            setStatus("Loading your profile config...");
        }
    }, [activeUserId, isOwnProfile, isPanelOpen, profileUserId]);

    useEffect(() => {
        try {
            const pending = refresh();
            if (pending && typeof pending.then === "function") {
                pending.then(undefined, err => setStatus(formatConfigAccessError(err, profileUserId)));
            }
        } catch (err) {
            setStatus(formatConfigAccessError(err, profileUserId));
        }
    }, [refresh, isPanelOpen]);

    useEffect(() => {
        if (!isPanelOpen || hasExplicitPanelOpenState) return;
        const handle = setInterval(() => {
            const { snapshot } = buildConfigSnapshot(editableConfig, censoredWordsText);
            if (snapshot !== lastSavedSnapshotRef.current) return;
            try {
                const pending = refresh();
                if (pending && typeof pending.then === "function") {
                    pending.then(undefined, err => setStatus(formatConfigAccessError(err, profileUserId)));
                }
            } catch (err) {
                setStatus(formatConfigAccessError(err, profileUserId));
            }
        }, 1500);
        return () => clearInterval(handle);
    }, [censoredWordsText, editableConfig, hasExplicitPanelOpenState, isPanelOpen, refresh]);

    useEffect(() => {
        if (!isPanelOpen || isOwnProfile || canViewRemote) return;
        const handle = setInterval(() => {
            try {
                const pending = refresh();
                if (pending && typeof pending.then === "function") {
                    pending.then(undefined, err => setStatus(formatConfigAccessError(err, profileUserId)));
                }
            } catch (err) {
                setStatus(formatConfigAccessError(err, profileUserId));
            }
        }, 5000);
        return () => clearInterval(handle);
    }, [canViewRemote, isOwnProfile, isPanelOpen, profileUserId, refresh]);

    useEffect(() => {
        const handle = setInterval(() => setNowMs(Date.now()), 1000);
        return () => clearInterval(handle);
    }, []);

    useEffect(() => {
        if (!isPetTypeDropdownOpen) return;
        if (!isPanelOpen) setIsPetTypeDropdownOpen(false);
    }, [isPanelOpen, isPetTypeDropdownOpen]);

    const saveRelayUrl = useCallback(() => {
        const next = relayUrl.trim();
        const storage = getStorageBackend();
        if (!next) {
            setStatus("Relay URL cannot be empty");
            return;
        }
        storage?.setItem(RELAY_URL_STORAGE_KEY, next);
        setRelayUrl(next);
        setStatus("Saved relay URL");
    }, [relayUrl]);

    const saveStructuredConfig = useCallback(baseConfig => {
        const requesterId = ownerProfileId;
        const ownOwnerId = isOwnProfile && validateDiscordId(effectiveOwnUserId) ? effectiveOwnUserId : requesterId;
        if (!requesterId && !ownOwnerId) {
            setStatus("Unable to determine your Discord account for saving config.");
            return null;
        }
        const { merged } = buildConfigSnapshot(baseConfig, censoredWordsText);
        if (isOwnProfile) {
            const preferredSource = ownConfigSource;
            if (preferredSource === "mobile") {
                return saveLocalConfig(ownOwnerId, merged, ownOwnerId).then(latest => {
                    updateFromConfig(latest);
                    setResolvedProfileSource("mobile");
                    setStatus("Auto-saved profile config (mobile)");
                }, err => setStatus(`Auto-save failed: ${String(err)}`));
            }
            const previous = readMobileState(ownOwnerId);
            return pushRemoteConfig(
                currentRelayUrl(),
                ownOwnerId,
                ownOwnerId,
                merged,
                previous.revision,
                preferredSource
            ).then(() => {
                return syncInAppLoopback(currentRelayUrl(), ownOwnerId).catch(() => null).then(syncPayload => {
                    if (!syncPayload) {
                        writeMobileState({
                            owner_discord_id: ownOwnerId,
                            config: merged,
                            allowed_editors: previous.allowed_editors,
                            revision: previous.revision + 1,
                            last_writer_id: ownOwnerId
                        });
                    }
                    const latest = readLocalConfig(ownOwnerId);
                    interceptConfig = latest;
                    updateFromConfig(latest);
                });
            }).then(() => {
                setStatus("Auto-saved profile config");
            }, err => {
                const status = parseErrorStatusCode(err);
                if (status === 404) {
                    return saveLocalConfig(ownOwnerId, merged, ownOwnerId).then(latest => {
                        updateFromConfig(latest);
                        setStatus("Auto-saved profile config");
                    }, fallbackErr => setStatus(`Auto-save failed: ${String(fallbackErr)}`));
                }
                if (status === 409) {
                    return syncInAppLoopback(currentRelayUrl(), ownOwnerId).catch(() => null).then(() => {
                        const latest = readMobileState(ownOwnerId);
                        return readRemoteProfileState(currentRelayUrl(), ownOwnerId, ownOwnerId, preferredSource).then(
                            remote => {
                                const remoteRevision = Number(remote?.revision);
                                const expectedRevision = Number.isFinite(remoteRevision)
                                    ? Math.max(latest.revision, remoteRevision)
                                    : latest.revision;
                                const allowedEditors = Array.isArray(remote?.allowed_editors)
                                    ? remote.allowed_editors
                                    : latest.allowed_editors;
                                return { expectedRevision, allowedEditors };
                            },
                            () => ({ expectedRevision: latest.revision, allowedEditors: latest.allowed_editors })
                        ).then(({ expectedRevision, allowedEditors }) => pushRemoteConfig(
                            currentRelayUrl(),
                            ownOwnerId,
                            ownOwnerId,
                            merged,
                            expectedRevision,
                            preferredSource
                        ).then(() => {
                            return syncInAppLoopback(currentRelayUrl(), ownOwnerId).catch(() => null).then(syncPayload => {
                                if (!syncPayload) {
                                    writeMobileState({
                                        owner_discord_id: ownOwnerId,
                                        config: merged,
                                        allowed_editors: allowedEditors,
                                        revision: expectedRevision + 1,
                                        last_writer_id: ownOwnerId
                                    });
                                }
                            });
                        }).then(() => {
                            const latest = readLocalConfig(ownOwnerId);
                            interceptConfig = latest;
                            updateFromConfig(latest);
                            setStatus("Auto-saved profile config");
                        }));
                    }).catch(retryErr => {
                        setStatus(`Auto-save failed after conflict retry: ${String(retryErr)}`);
                    });
                }
                setStatus(`Auto-save failed: ${String(err)}`);
            });
        }
        return pushRemoteConfig(
            currentRelayUrl(),
            requesterId,
            profileUserId,
            merged,
            undefined,
            remoteSourceRef.current
        ).then(() => {
            lastSavedSnapshotRef.current = JSON.stringify(merged);
            setStatus(`Auto-saved ${profileUserId}'s profile config`);
        }, err => setStatus(`Auto-save failed: ${String(err)}`));
    }, [censoredWordsText, effectiveOwnUserId, isOwnProfile, ownConfigSource, profileUserId, updateFromConfig]);

    useEffect(() => {
        if (!(isOwnProfile || canViewRemote) || !isPanelOpen) return;
        if (skipAutosaveRef.current) {
            skipAutosaveRef.current = false;
            return;
        }
        const { merged, snapshot } = buildConfigSnapshot(editableConfig, censoredWordsText);
        if (!isOwnProfile && snapshot === lastSavedSnapshotRef.current) return;
        setStatus("Auto-saving...");
        const enqueueSave = () => saveStructuredConfig(merged);
        const previous = saveQueueRef.current;
        if (previous && typeof previous.then === "function") {
            saveQueueRef.current = previous.then(enqueueSave, enqueueSave);
            return;
        }
        try {
            const pending = enqueueSave();
            saveQueueRef.current = pending && typeof pending.then === "function" ? pending : null;
        } catch (err) {
            saveQueueRef.current = null;
            setStatus(`Auto-save failed: ${String(err)}`);
        }
    }, [canViewRemote, censoredWordsText, editableConfig, isOwnProfile, isPanelOpen, saveStructuredConfig]);

    const setTimeoutValue = useCallback((field, nextIso) => {
        setEditableConfig(prev => ({
            ...prev,
            config: {
                ...prev.config,
                [field]: nextIso
            }
        }));
    }, []);

    const addTimeoutAmount = useCallback((field, multiplierSeconds) => {
        const amount = Number(timeoutAdjustments[field]);
        if (!Number.isFinite(amount) || amount <= 0) {
            setStatus(`Enter a positive number for ${field}`);
            return;
        }
        const nextIso = extendTimeout(editableConfig.config[field], nowMs, amount * multiplierSeconds);
        setTimeoutValue(field, nextIso);
        setStatus(`${field}: ${formatTimeoutStatus(nextIso, nowMs)}`);
    }, [editableConfig.config, nowMs, setTimeoutValue, timeoutAdjustments]);

    const setPermanentTimeout = useCallback(field => {
        setTimeoutValue(field, farFuture);
        setStatus(`${field}: Permanent`);
    }, [setTimeoutValue]);

    const setTimeoutOff = useCallback(field => {
        setTimeoutValue(field, epoch);
        setStatus(`${field}: Off`);
    }, [setTimeoutValue]);

    const setGroupTimeout = useCallback((groupId, nextIso) => {
        setEditableConfig(prev => ({
            ...prev,
            rules_groups: prev.rules_groups.map(group => (
                group.id === groupId ? { ...group, timeout_end: nextIso } : group
            ))
        }));
    }, []);

    const addGroupTimeoutAmount = useCallback((groupId, multiplierSeconds) => {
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

    const addRuleGroup = useCallback(() => {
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

    const removeRuleGroup = useCallback(groupId => {
        setEditableConfig(prev => withoutDanglingRuleActions({
            ...prev,
            rules_groups: prev.rules_groups.filter(group => group.id !== groupId),
            rules: prev.rules.filter(rule => rule.group_id !== groupId)
        }));
    }, []);

    const addRuleToGroup = useCallback(groupId => {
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

    const updateRuleAtIndex = useCallback((ruleIndex, updater) => {
        setEditableConfig(prev => ({
            ...prev,
            rules: prev.rules.map((rule, index) => (index === ruleIndex ? updater(rule) : rule))
        }));
    }, []);

    const removeRuleAtIndex = useCallback(ruleIndex => {
        setEditableConfig(prev => withoutDanglingRuleActions({
            ...prev,
            rules: prev.rules.filter((_, index) => index !== ruleIndex)
        }));
    }, []);

    const cardStyle = {
        marginTop: 12,
        padding: 12,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: "#3f4147",
        backgroundColor: "#2b2d31"
    };

    const inputStyle = {
        color: "#f2f3f5",
        borderWidth: 1,
        borderColor: "#3f4147",
        borderRadius: 8,
        paddingHorizontal: 10,
        paddingVertical: 8,
        marginTop: 6
    };

    const button = (label, onPress, options = {}) => h(
        Pressable,
        {
            key: options.key ?? label,
            onPress,
            style: {
                paddingVertical: 10,
                paddingHorizontal: 12,
                borderRadius: 8,
                backgroundColor: options.danger ? "#da373c" : (options.active ? "#3ba55d" : "#5865f2"),
                marginTop: options.noTopMargin ? 0 : 6,
                marginRight: 6
            }
        },
        h(Text, { style: { color: "#ffffff", fontWeight: "600" } }, label)
    );

    const renderTimeoutControls = (field, label) => h(
        View,
        { style: { marginTop: 8 } },
        h(Text, { style: { color: "#f2f3f5", fontWeight: "600" } }, label),
        h(Text, { style: { color: "#b5bac1", marginTop: 4 } }, formatTimeoutStatus(editableConfig.config[field], nowMs)),
        h(TextInput, {
            value: timeoutAdjustments[field],
            onChangeText: value => setTimeoutAdjustments(prev => ({ ...prev, [field]: value })),
            keyboardType: "numeric",
            style: inputStyle
        }),
        h(View, { style: { marginTop: 6, flexDirection: "row", flexWrap: "wrap" } },
            button("+Sec", () => addTimeoutAmount(field, 1), { key: `${field}-sec`, noTopMargin: true }),
            button("+Min", () => addTimeoutAmount(field, 60), { key: `${field}-min`, noTopMargin: true }),
            button("+Hour", () => addTimeoutAmount(field, 3600), { key: `${field}-hour`, noTopMargin: true }),
            button("Permanent", () => setPermanentTimeout(field), { key: `${field}-perm`, noTopMargin: true }),
            button("Off", () => setTimeoutOff(field), { key: `${field}-off`, noTopMargin: true })
        )
    );

    const section = (key, title, children) => h(
        View,
        { key, style: cardStyle },
        h(Text, { style: { color: "#f2f3f5", fontWeight: "700", fontSize: 15 } }, title),
        children
    );

    const scopeList = getSharedScopeList(editableConfig);

    const addManualScopeId = useCallback(() => {
        const nextId = manualScopeId.trim();
        if (!validateDiscordId(nextId)) {
            setStatus("Enter a numeric server/channel ID");
            return;
        }
        let duplicate = false;
        setEditableConfig(prev => {
            const nextList = getSharedScopeList(prev);
            if (nextList.some(item => item.discord_id === nextId)) {
                duplicate = true;
                return prev;
            }
            const updated = [...nextList, { server_name: "", discord_id: nextId }];
            return { ...prev, whitelist: updated, blacklist: updated };
        });
        if (duplicate) {
            setStatus(`Scope ID already added: ${nextId}`);
            return;
        }
        setManualScopeId("");
        setStatus(`Added scope ID ${nextId}`);
    }, [manualScopeId]);

    const applyRawJsonInput = useCallback(() => {
        if (!isOwnProfile) {
            setStatus("Raw JSON apply is only available for your own profile.");
            return;
        }
        if (!rawJsonInput.trim()) {
            setStatus("Enter a raw JSON object to apply.");
            return;
        }
        try {
            const { config: nextConfig, applied, rejected } = applyRawJsonConfigPatch(editableConfig, rawJsonInput);
            if (applied.length === 0) {
                setStatus("Raw JSON parsed, but no supported fields were found.");
                return;
            }
            setEditableConfig(nextConfig);
            setCensoredWordsText(toLines(nextConfig.censored_words));
            let message = `Applied ${applied.length} field(s): ${applied.join(", ")}`;
            if (rejected.length > 0) {
                message += `. Rejected ${rejected.length}: ${rejected.join(", ")}`;
            }
            setStatus(message);
        } catch (err) {
            setStatus(`Raw JSON apply failed: ${String(err?.message ?? err)}`);
        }
    }, [editableConfig, isOwnProfile, rawJsonInput]);

    // Rule actions: pick what to change (a mode, setting, group or rule), then the change, then its value.
    const ruleActionFields = listRuleActionFields(editableConfig);
    const ruleActionEntities = ruleActionFields.filter((field, position) => ruleActionFields.findIndex(other => other.entity === field.entity) === position);
    const chipRow = (key, children) => h(View, { key, style: { marginTop: 4, flexDirection: "row", flexWrap: "wrap" } }, ...children);
    const renderRuleActionValue = (field, action, setAction, pickerKey, invalid) => {
        const caption = text => h(Text, { style: { color: "#b5bac1", marginTop: 6 } }, text);
        const textInput = (value, onChangeText, extra = {}) => h(TextInput, {
            value,
            onChangeText,
            autoCapitalize: "none",
            autoCorrect: false,
            style: inputStyle,
            ...extra
        });
        switch (field.kind) {
            case "timer":
                return h(View, null,
                    caption("Duration (e.g. 30s, 5m, 1h 30m, 2d)"),
                    textInput(String(action.value ?? ""), value => setAction({ ...action, value }), {
                        placeholder: "5m",
                        style: invalid ? { ...inputStyle, borderColor: "#da373c" } : inputStyle
                    }));
            case "percent": {
                const percent = Math.round(Number(action.value) * 100);
                return h(View, null,
                    caption(`Percent (${percent}%)`),
                    textInput(String(percent), value => {
                        setAction({ ...action, value: parseNumericInput(value, percent, { min: 0, max: 100 }) / 100 });
                    }, { keyboardType: "numeric" }));
            }
            case "number": {
                // An amount to add or take away is never negative; a value to set stays in the field's range.
                const limits = action.op === "set" ? { min: field.min, max: field.max } : { min: 0 };
                return h(View, null,
                    caption("Amount"),
                    textInput(String(Number(action.value)), value => {
                        setAction({ ...action, value: Math.round(parseNumericInput(value, Number(action.value), limits)) });
                    }, { keyboardType: "numeric" }));
            }
            case "pet_type":
                return chipRow(`${pickerKey}-pet`, petTypeOptions.map(option => button(option.label, () => setAction({ ...action, value: option.value }), {
                    key: `${pickerKey}-pet-${option.value}`,
                    active: action.value === option.value,
                    noTopMargin: true
                })));
            default:
                return h(View, null, caption(field.label), textInput(String(action.value ?? ""), value => setAction({ ...action, value })));
        }
    };
    // The optional ceiling of an increase or floor of a decrease; empty means no limit.
    const renderRuleActionLimit = (field, action, setAction) => {
        if (action.op !== "increase" && action.op !== "decrease") return null;
        const isPercent = field.kind === "percent";
        const shown = action.limit === undefined ? "" : String(isPercent ? Math.round(action.limit * 100) : action.limit);
        const range = isPercent ? { min: 0, max: 100 } : { min: field.min, max: field.max };
        return h(View, null,
            h(Text, { style: { color: "#b5bac1", marginTop: 6 } }, `${action.op === "increase" ? "But not above" : "But not below"}${isPercent ? " (%)" : ""}, empty for no limit`),
            h(TextInput, {
                value: shown,
                onChangeText: text => {
                    const { limit: _previous, ...withoutLimit } = action;
                    if (!text.trim() || !Number.isFinite(Number(text))) return setAction(withoutLimit);
                    const entered = parseNumericInput(text, 0, range);
                    setAction({ ...withoutLimit, limit: isPercent ? entered / 100 : Math.round(entered) });
                },
                placeholder: "no limit",
                keyboardType: "numeric",
                autoCapitalize: "none",
                autoCorrect: false,
                style: inputStyle
            }));
    };
    const renderRuleAction = (ruleIndex, ruleId, action, actionIndex) => {
        const field = ruleActionFields.find(candidate => candidate.target === action.target);
        const pickerKey = `${ruleId}-${actionIndex}`;
        const setAction = next => updateRuleAtIndex(ruleIndex, current => ({
            ...current,
            actions: current.actions.map((existing, position) => (position === actionIndex ? next : existing))
        }));
        const togglePicker = which => setOpenActionPicker(open => (open === `${pickerKey}:${which}` ? null : `${pickerKey}:${which}`));
        const entityLabel = entity => `${entity.entityLabel}${entity.entity === `rule.${ruleId}` ? " (this rule)" : ""}`;
        const choices = field
            ? ruleActionFields
                .filter(candidate => candidate.entity === field.entity)
                .flatMap(candidate => ruleActionOps[candidate.kind].map(({ op, label }) => ({ field: candidate, op, label: label.replace("{field}", candidate.label) })))
            : [];
        const currentChoice = choices.find(choice => choice.field.target === action.target && choice.op === action.op);
        const takesValue = field ? ruleActionTakesValue(field.kind, action.op) : false;
        const durationInvalid = field?.kind === "timer" && takesValue && parseDuration(String(action.value ?? "")) === null;
        // A new target or change keeps the before/after choice made for this action.
        const keepTiming = next => (action.after_message === undefined ? next : { ...next, after_message: action.after_message });
        const after = triggersAfterMessage(action);
        return h(
            View,
            { key: `action-${pickerKey}`, style: { marginTop: 6, borderWidth: 1, borderColor: "#3f4147", borderRadius: 8, padding: 8 } },
            button(field ? entityLabel(field) : "Removed target, pick another", () => togglePicker("entity"), { key: `${pickerKey}-entity`, noTopMargin: true }),
            openActionPicker === `${pickerKey}:entity` ? chipRow(`${pickerKey}-entities`, ruleActionEntities.map(entity => button(entityLabel(entity), () => {
                setAction(keepTiming(createRuleAction(entity)));
                setOpenActionPicker(null);
            }, { key: `${pickerKey}-entity-${entity.entity}`, active: entity.entity === field?.entity, noTopMargin: true }))) : null,
            field ? button(currentChoice?.label ?? action.op, () => togglePicker("op"), { key: `${pickerKey}-op` }) : null,
            openActionPicker === `${pickerKey}:op` ? chipRow(`${pickerKey}-ops`, choices.map(choice => button(choice.label, () => {
                const keepValue = choice.field.kind === field.kind && takesValue && ruleActionTakesValue(choice.field.kind, choice.op);
                // A limit belongs to one field and direction, so a new change starts without one.
                const { limit: _limit, ...withoutLimit } = action;
                setAction(keepValue ? { ...withoutLimit, target: choice.field.target, op: choice.op } : keepTiming(createRuleAction(choice.field, choice.op)));
                setOpenActionPicker(null);
            }, { key: `${pickerKey}-op-${choice.field.target}-${choice.op}`, active: choice === currentChoice, noTopMargin: true }))) : null,
            field && takesValue ? renderRuleActionValue(field, action, setAction, pickerKey, durationInvalid) : null,
            field && takesValue && (field.kind === "percent" || field.kind === "number") ? renderRuleActionLimit(field, action, setAction) : null,
            durationInvalid ? h(Text, { style: { color: "#f23f43", marginTop: 4 } }, "Use a duration like 30s, 5m, 1h 30m or 2d.") : null,
            field ? button(after ? "Trigger after the message" : "Trigger before the message", () => setAction({ ...action, after_message: !after }), { key: `${pickerKey}-timing` }) : null,
            field ? h(Text, { style: { color: "#b5bac1", marginTop: 4 } }, "Before: the change already applies to the message that triggered it. After: it starts with the next message.") : null,
            button("Remove action", () => updateRuleAtIndex(ruleIndex, current => ({
                ...current,
                actions: current.actions.filter((_, position) => position !== actionIndex)
            })), { danger: true, key: `${pickerKey}-remove` })
        );
    };

    const rulesEditor = !isRulesEditorOpen ? null : h(
        View,
        { style: cardStyle },
        h(Text, { style: { color: "#f2f3f5", fontWeight: "700", fontSize: 15 } }, "Custom Rules Editor"),
        button("Add rule group", addRuleGroup),
        ...[...editableConfig.rules_groups].sort((a, b) => a.order - b.order).map(group => {
            const groupRules = editableConfig.rules
                .map((rule, index) => ({ rule, index }))
                .filter(item => item.rule.group_id === group.id)
                .sort((a, b) => a.rule.order - b.rule.order);
            return h(
                View,
                {
                    key: `group-${group.id}`,
                    style: {
                        marginTop: 10,
                        borderWidth: 1,
                        borderColor: "#3f4147",
                        borderRadius: 10,
                        padding: 10
                    }
                },
                h(Text, { style: { color: "#f2f3f5", fontWeight: "700" } }, group.name || `Group ${group.id}`),
                h(View, { style: { marginTop: 6, flexDirection: "row", flexWrap: "wrap" } },
                    button(group.enabled ? "Enabled" : "Disabled", () => {
                        setEditableConfig(prev => ({
                            ...prev,
                            rules_groups: prev.rules_groups.map(current => (
                                current.id === group.id ? { ...current, enabled: !current.enabled } : current
                            ))
                        }));
                    }, { active: group.enabled, noTopMargin: true, key: `group-enabled-${group.id}` }),
                    button("Remove Group", () => removeRuleGroup(group.id), { danger: true, noTopMargin: true, key: `group-remove-${group.id}` }),
                    button("Add Rule", () => addRuleToGroup(group.id), { noTopMargin: true, key: `group-add-rule-${group.id}` })
                ),
                h(Text, { style: { color: "#b5bac1", marginTop: 6 } }, `Order: ${group.order}`),
                h(TextInput, {
                    value: String(group.order),
                    onChangeText: value => {
                        const nextValue = parseNumericInput(value, group.order, { min: 0 });
                        setEditableConfig(prev => ({
                            ...prev,
                            rules_groups: prev.rules_groups.map(current => (
                                current.id === group.id ? { ...current, order: nextValue } : current
                            ))
                        }));
                    },
                    keyboardType: "numeric",
                    style: inputStyle
                }),
                h(Text, { style: { color: "#b5bac1", marginTop: 6 } }, `Timeout: ${formatTimeoutStatus(group.timeout_end, nowMs)}`),
                h(TextInput, {
                    value: group.timeout_end,
                    onChangeText: value => setGroupTimeout(group.id, value),
                    autoCapitalize: "none",
                    autoCorrect: false,
                    style: inputStyle
                }),
                h(TextInput, {
                    value: groupTimeoutAdjustments[group.id] ?? "1",
                    onChangeText: value => setGroupTimeoutAdjustments(prev => ({ ...prev, [group.id]: value })),
                    keyboardType: "numeric",
                    style: inputStyle
                }),
                h(View, { style: { marginTop: 6, flexDirection: "row", flexWrap: "wrap" } },
                    button("+Sec", () => addGroupTimeoutAmount(group.id, 1), { noTopMargin: true, key: `group-sec-${group.id}` }),
                    button("+Min", () => addGroupTimeoutAmount(group.id, 60), { noTopMargin: true, key: `group-min-${group.id}` }),
                    button("+Hour", () => addGroupTimeoutAmount(group.id, 3600), { noTopMargin: true, key: `group-hour-${group.id}` }),
                    button("Permanent", () => setGroupTimeout(group.id, farFuture), { noTopMargin: true, key: `group-perm-${group.id}` })
                ),
                groupRules.length === 0
                    ? h(Text, { style: { color: "#b5bac1", marginTop: 6 } }, "No rules in this group")
                    : null,
                ...groupRules.map(({ rule, index }) => h(
                    View,
                    {
                        key: `rule-${group.id}-${index}`,
                        style: {
                            marginTop: 8,
                            borderWidth: 1,
                            borderColor: "#3f4147",
                            borderRadius: 8,
                            padding: 8
                        }
                    },
                    button(collapsedRuleIds[rule.id] ? "▶ Show details" : "▼ Hide details", () => {
                        setCollapsedRuleIds(prev => ({ ...prev, [rule.id]: !prev[rule.id] }));
                    }, { noTopMargin: true, key: `rule-collapse-${group.id}-${index}` }),
                    h(Text, { style: { color: "#f2f3f5", marginTop: 6 } }, "Regex"),
                    h(TextInput, {
                        value: rule.rule_regex,
                        onChangeText: value => updateRuleAtIndex(index, current => ({ ...current, rule_regex: value })),
                        autoCapitalize: "none",
                        autoCorrect: false,
                        style: inputStyle
                    }),
                    h(Text, { style: { color: "#f2f3f5", marginTop: 6 } }, "Replacement"),
                    h(TextInput, {
                        value: rule.rule_replacement,
                        onChangeText: value => updateRuleAtIndex(index, current => ({ ...current, rule_replacement: value })),
                        autoCapitalize: "none",
                        autoCorrect: false,
                        style: inputStyle
                    }),
                    // Collapsed: only regex and replacement stay, with a short summary of the rest.
                    ...(collapsedRuleIds[rule.id] ? [h(Text, { key: `rule-summary-${group.id}-${index}`, style: { color: "#b5bac1", marginTop: 6 } }, [
                        `${rule.actions.length} ${rule.actions.length === 1 ? "action" : "actions"}`,
                        `${Math.round(rule.chance_to_apply * 100)}% chance`,
                        ...(rule.enabled ? [] : ["disabled"])
                    ].join(" · "))] : [
                    h(Text, { style: { color: "#b5bac1", marginTop: 6 } }, `Chance: ${Math.round(rule.chance_to_apply * 100)}%`),
                    h(TextInput, {
                        value: String(Math.round(rule.chance_to_apply * 100)),
                        onChangeText: value => {
                            const nextValue = parseNumericInput(value, Math.round(rule.chance_to_apply * 100), { min: 0, max: 100 });
                            updateRuleAtIndex(index, current => ({ ...current, chance_to_apply: nextValue / 100 }));
                        },
                        keyboardType: "numeric",
                        style: inputStyle
                    }),
                    h(Text, { style: { color: "#b5bac1", marginTop: 6 } }, `Order: ${rule.order}`),
                    h(TextInput, {
                        value: String(rule.order),
                        onChangeText: value => {
                            const nextValue = parseNumericInput(value, rule.order, { min: 0 });
                            updateRuleAtIndex(index, current => ({ ...current, order: nextValue }));
                        },
                        keyboardType: "numeric",
                        style: inputStyle
                    }),
                    h(View, { style: { marginTop: 6, flexDirection: "row", flexWrap: "wrap" } },
                        button(rule.enabled ? "Rule Enabled" : "Rule Disabled", () => {
                            updateRuleAtIndex(index, current => ({ ...current, enabled: !current.enabled }));
                        }, { active: rule.enabled, noTopMargin: true, key: `rule-enabled-${group.id}-${index}` }),
                        button(rule.regex_normalize ? "Normalize On" : "Normalize Off", () => {
                            updateRuleAtIndex(index, current => ({ ...current, regex_normalize: !current.regex_normalize }));
                        }, { active: rule.regex_normalize, noTopMargin: true, key: `rule-normalize-${group.id}-${index}` }),
                        button("Remove Rule", () => removeRuleAtIndex(index), { danger: true, noTopMargin: true, key: `rule-remove-${group.id}-${index}` })
                    ),
                    rule.actions.length > 0
                        ? h(Text, { style: { color: "#b5bac1", marginTop: 8 } }, "Actions run each time this rule replaces a match. To keep the matched text unchanged, use $& as the replacement.")
                        : null,
                    ...rule.actions.map((action, actionIndex) => renderRuleAction(index, rule.id, action, actionIndex)),
                    button("Add action", () => updateRuleAtIndex(index, current => ({
                        ...current,
                        actions: [...current.actions, createRuleAction(ruleActionFields[0])]
                    })), { key: `rule-add-action-${group.id}-${index}` })
                    ])
                ))
            );
        })
    );

    const editorRows = allowedEditors.map(editor => h(
        View,
        {
            key: `editor-${editor}`,
            style: {
                marginTop: 8,
                padding: 8,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: "#3f4147"
            }
        },
        h(Text, { style: { color: "#f2f3f5", marginBottom: 6 } }, editor),
        button(`Remove ${editor}`, () => Promise.resolve()
            .then(() => removeAllowedEditor(ownerProfileId, editor))
            .then(() => {
                setAllowedEditors(prev => prev.filter(value => value !== editor));
                setStatus(`Removed editor ${editor}`);
                return refresh();
            })
            .catch(err => setStatus(String(err))), { danger: true })
    ));

    const requestRows = pendingRequests.map(requesterId => h(
        View,
        {
            key: `request-${requesterId}`,
            style: {
                marginTop: 8,
                padding: 8,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: "#3f4147"
            }
        },
        h(Text, { style: { color: "#f2f3f5" } }, requesterId),
        button(`Approve ${requesterId}`, () => approveAccessRequest(currentRelayUrl(), ownerProfileId, requesterId).then(refresh)),
        button(`Deny ${requesterId}`, () => denyAccessRequest(currentRelayUrl(), ownerProfileId, requesterId).then(refresh), { danger: true })
    ));

    let selectedPetType = petTypeOptions[0];
    for (let i = 0; i < petTypeOptions.length; i++) {
        if (petTypeOptions[i].value === editableConfig.config.pet_type) {
            selectedPetType = petTypeOptions[i];
            break;
        }
    }

    return h(
        ScrollView,
        {
            style: { maxHeight: maxPanelHeight, width: "100%", flexShrink: 1 },
            keyboardShouldPersistTaps: "handled",
            contentContainerStyle: {
                backgroundColor: "#313338",
                borderRadius: 12,
                padding: 12,
                paddingBottom: 20
            }
        },
        h(Text, { style: { color: "#f2f3f5", fontSize: 16, fontWeight: "700" } }, "key-intercept control center"),
        h(Text, { style: { color: "#b5bac1", marginTop: 4 } }, isOwnProfile ? "Your profile configuration" : `Viewing profile ${profileUserId}`),
        h(Text, { style: { color: "#b5bac1", marginTop: 4 } }, "Open this panel from any user profile to view or edit that user's config."),

        isOwnProfile ? section("relay-url", "Relay", h(
            View,
            null,
            h(Text, { style: { color: "#f2f3f5", marginTop: 6 } }, "Relay URL"),
            h(TextInput, {
                value: relayUrl,
                onChangeText: setRelayUrl,
                autoCapitalize: "none",
                autoCorrect: false,
                style: inputStyle
            }),
            button("Save Relay URL", saveRelayUrl)
        )) : null,

        isOwnProfile ? section("safeword", "Safeword", h(
            View,
            null,
            h(Text, { style: { color: "#b5bac1", marginTop: 6 } }, "Sending just the safeword as a message sends it unchanged and turns everything off for the time below, or until you turn it back on. Only you can change these."),
            h(Text, { style: { color: "#f2f3f5", marginTop: 6 } }, "Safeword"),
            h(TextInput, {
                value: editableConfig.config.safeword,
                placeholder: "none",
                autoCapitalize: "none",
                autoCorrect: false,
                onChangeText: safeword => setEditableConfig(prev => ({ ...prev, config: { ...prev.config, safeword } })),
                style: inputStyle
            }),
            h(Text, { style: { color: "#f2f3f5", marginTop: 6 } }, "Turned off for (e.g. 30m, 1h, 1d)"),
            h(TextInput, {
                value: editableConfig.config.safeword_duration,
                autoCapitalize: "none",
                autoCorrect: false,
                onChangeText: safeword_duration => setEditableConfig(prev => ({ ...prev, config: { ...prev.config, safeword_duration } })),
                style: inputStyle
            }),
            parseDuration(editableConfig.config.safeword_duration) === null
                ? h(Text, { style: { color: "#f23f43", marginTop: 4 } }, "Not a duration: 1h is used.")
                : null,
            isSafewordPaused(editableConfig.config)
                ? h(View, null,
                    h(Text, { style: { color: "#f0b232", marginTop: 4, fontWeight: "600" } }, `Turned off by the safeword: ${formatTimeoutStatus(editableConfig.config.safeword_end, nowMs)} left`),
                    button("Turn Back On", () => {
                        setEditableConfig(prev => ({ ...prev, config: { ...prev.config, safeword_stopped: new Date(Math.max(Date.now(), Date.parse(prev.config.safeword_started) || 0)).toISOString() } }));
                    }, { key: "safeword-stop" }))
                : null
        )) : null,

        isOwnProfile ? section("config-source", "Config Source", h(
            View,
            null,
            h(Text, { style: { color: "#b5bac1", marginTop: 6 } }, `Current source: ${resolvedProfileSource}`),
            availableProfileSources.length > 1
                ? h(Text, { style: { color: "#b5bac1", marginTop: 4 } }, `Available sources: ${availableProfileSources.join(", ")}`)
                : null
        )) : null,
        
        (!isOwnProfile && canViewRemote) ? section("Sub Contol", "Sub Control", h(
            View,
            null,
            h(View, { style: { marginTop: 6, flexDirection: "row", flexWrap: "wrap" } },
                button(editableConfig.config.blocked_by_dom ? "Sub Control Blocked" : "Sub Control Allowed", () => {
                    setEditableConfig(prev => ({
                        ...prev,
                        config: {
                            ...prev.config,
                            blocked_by_dom: !prev.config.blocked_by_dom
                        }
                    }));
                }, { active: editableConfig.config.blocked_by_dom, noTopMargin: true, key: "blocked_by_dom-toggle" }),
                // Locks the plugin on in their Vencord (desktop); only an allowed editor can unlock it.
                button(editableConfig.config.plugin_locked ? "Plugin Locked On" : "Plugin Unlocked", () => {
                    setEditableConfig(prev => ({
                        ...prev,
                        config: {
                            ...prev.config,
                            plugin_locked: !prev.config.plugin_locked
                        }
                    }));
                }, { active: editableConfig.config.plugin_locked, noTopMargin: true, key: "plugin_locked-toggle" })
            )
        )) : null,

        !isOwnProfile && !canViewRemote ? section("access-request", "Access", h(
            View,
            null,
            h(Text, { style: { color: "#f2f3f5", marginTop: 6 } }, "You do not currently have permission to view this profile config."),
            button("Request Access", () => {
                const identityError = getIdentityValidationError(ownerProfileId, profileUserId, false);
                if (identityError) {
                    setStatus(identityError);
                    return Promise.resolve();
                }
                return requestRemoteAccess(currentRelayUrl(), ownerProfileId, profileUserId).then(() => {
                    setStatus(`Access request sent to ${profileUserId}. Ask them to open Key Intercept and approve the request.`);
                }, err => setStatus(formatConfigAccessError(err, profileUserId)));
            })
        )) : null,

        isOwnProfile ? section("raw-json-apply", "Raw JSON Apply", h(
            View,
            null,
            h(Text, { style: { color: "#b5bac1", marginTop: 6 } }, "Paste a JSON object to apply supported fields to your own config."),
            button(isRawJsonEditorOpen ? "Hide Raw JSON Input" : "Open Raw JSON Input", () => setIsRawJsonEditorOpen(open => !open)),
            isRawJsonEditorOpen ? h(
                View,
                null,
                h(TextInput, {
                    value: rawJsonInput,
                    onChangeText: setRawJsonInput,
                    multiline: true,
                    textAlignVertical: "top",
                    autoCapitalize: "none",
                    autoCorrect: false,
                    style: {
                        ...inputStyle,
                        minHeight: 140
                    }
                }),
                button("Apply Raw JSON", applyRawJsonInput),
                h(Text, { style: { color: "#b5bac1", marginTop: 6 } }, "Only known fields are merged. Unsupported or invalid fields are rejected.")
            ) : null
        )) : null,

        (isOwnProfile && !blocked_by_dom) || (!isOwnProfile && canViewRemote) ? section("gag", "Gag", renderTimeoutControls("gag_end", "Gag timeout")) : null,

        (isOwnProfile && !blocked_by_dom) || (!isOwnProfile && canViewRemote) ? section("pet", "Pet", h(
            View,
            null,
            renderTimeoutControls("pet_end", "Pet timeout"),
            h(Text, { style: { color: "#f2f3f5", marginTop: 6 } }, "Pet type"),
            button(
                `Type: ${selectedPetType.label} (${selectedPetType.value}) ${isPetTypeDropdownOpen ? "▲" : "▼"}`,
                () => setIsPetTypeDropdownOpen(open => !open),
                { key: "pet-type-toggle" }
            ),
            isPetTypeDropdownOpen ? h(
                View,
                { style: { marginTop: 4 } },
                ...petTypeOptions.map(option => button(
                    `${option.value}. ${option.label}`,
                    () => {
                        setEditableConfig(prev => ({
                            ...prev,
                            config: {
                                ...prev.config,
                                pet_type: option.value
                            }
                        }));
                        setIsPetTypeDropdownOpen(false);
                    },
                    {
                        key: `pet-type-${option.value}`,
                        active: editableConfig.config.pet_type === option.value,
                        noTopMargin: true
                    }
                ))
            ) : null,
            h(Text, { style: { color: "#f2f3f5", marginTop: 6 } }, `Pet amount (${Math.round(editableConfig.config.pet_amount * 100)}%)`),
            h(TextInput, {
                value: String(Math.round(editableConfig.config.pet_amount * 100)),
                onChangeText: value => {
                    const nextValue = parseNumericInput(value, Math.round(editableConfig.config.pet_amount * 100), { min: 0, max: 100 });
                    setEditableConfig(prev => ({
                        ...prev,
                        config: {
                            ...prev.config,
                            pet_amount: nextValue / 100
                        }
                    }));
                },
                keyboardType: "numeric",
                style: inputStyle
            })
        )) : null,

        (isOwnProfile && !blocked_by_dom) || (!isOwnProfile && canViewRemote) ? section("bimbo", "Bimbo", h(
            View,
            null,
            renderTimeoutControls("bimbo_end", "Bimbo timeout"),
            h(Text, { style: { color: "#f2f3f5", marginTop: 6 } }, "Bimbo word length"),
            h(TextInput, {
                value: String(editableConfig.config.bimbo_word_length),
                onChangeText: value => {
                    const nextValue = parseNumericInput(value, editableConfig.config.bimbo_word_length, { min: 1 });
                    setEditableConfig(prev => ({
                        ...prev,
                        config: {
                            ...prev.config,
                            bimbo_word_length: nextValue
                        }
                    }));
                },
                keyboardType: "numeric",
                style: inputStyle
            })
        )) : null,

        (isOwnProfile && !blocked_by_dom) || (!isOwnProfile && canViewRemote) ? section("horny", "Horny", renderTimeoutControls("horny_end", "Horny timeout")) : null,

        (isOwnProfile && !blocked_by_dom) || (!isOwnProfile && canViewRemote) ? section("drone", "Drone", h(
            View,
            null,
            renderTimeoutControls("drone_end", "Drone timeout"),
            ...[
                ["Drone term", "drone_term"],
                ["Speech header", "speech_header"],
                ["Speech footer", "speech_footer"],
                ["Action header", "action_header"],
                ["Action footer", "action_footer"],
                ["Whisper header", "whisper_header"],
                ["Whisper footer", "whisper_footer"],
                ["Loud header", "loud_header"],
                ["Loud footer", "loud_footer"]
            ].map(([label, key]) => h(
                View,
                { key: `drone-${key}` },
                h(Text, { style: { color: "#f2f3f5", marginTop: 6 } }, label),
                h(TextInput, {
                    value: editableConfig.drone_config[key],
                    onChangeText: value => {
                        setEditableConfig(prev => ({
                            ...prev,
                            drone_config: {
                                ...prev.drone_config,
                                [key]: value
                            }
                        }));
                    },
                    autoCapitalize: "none",
                    autoCorrect: false,
                    style: inputStyle
                })
            ))
        )) : null,

        (isOwnProfile && !blocked_by_dom) || (!isOwnProfile && canViewRemote) ? section("uwu", "UWU", renderTimeoutControls("uwu_end", "UWU timeout")) : null,

        (isOwnProfile && !blocked_by_dom) || (!isOwnProfile && canViewRemote) ? section("censored", "Censored", h(
            View,
            null,
            renderTimeoutControls("censored_end", "Censored timeout"),
            h(Text, { style: { color: "#f2f3f5", marginTop: 6 } }, "Censored replacement"),
            h(TextInput, {
                value: editableConfig.config.censored_replacement,
                onChangeText: value => {
                    setEditableConfig(prev => ({
                        ...prev,
                        config: {
                            ...prev.config,
                            censored_replacement: value
                        }
                    }));
                },
                autoCapitalize: "none",
                autoCorrect: false,
                style: inputStyle
            }),
            h(Text, { style: { color: "#f2f3f5", marginTop: 6 } }, "Censored words (one per line)"),
            h(TextInput, {
                value: censoredWordsText,
                onChangeText: setCensoredWordsText,
                multiline: true,
                textAlignVertical: "top",
                autoCapitalize: "none",
                autoCorrect: false,
                style: {
                    ...inputStyle,
                    minHeight: 110
                }
            })
        )) : null,

        (isOwnProfile || canViewRemote) ? section("scope", "Scope Filter", h(
            View,
            null,
            h(Text, { style: { color: "#f2f3f5", marginTop: 6 } }, `Filter mode: ${editableConfig.filter_mode}`),
            h(View, { style: { marginTop: 6, flexDirection: "row", flexWrap: "wrap" } },
                button("Whitelist", () => setEditableConfig(prev => ({ ...prev, filter_mode: "whitelist" })), { active: editableConfig.filter_mode === "whitelist", noTopMargin: true, key: "scope-whitelist" }),
                button("Blacklist", () => setEditableConfig(prev => ({ ...prev, filter_mode: "blacklist" })), { active: editableConfig.filter_mode === "blacklist", noTopMargin: true, key: "scope-blacklist" })
            ),
            h(Text, { style: { color: "#b5bac1", marginTop: 6 } }, "Use server/DM context menu for quick add/remove. On mobile you can also add a server ID manually."),
            h(TextInput, {
                value: manualScopeId,
                onChangeText: setManualScopeId,
                placeholder: "Server or channel ID",
                keyboardType: "numeric",
                autoCapitalize: "none",
                autoCorrect: false,
                style: inputStyle
            }),
            button("Add ID", addManualScopeId, { key: "scope-add-id" }),
            scopeList.length
                ? scopeList.map((item, index) => h(
                    View,
                    {
                        key: `scope-${index}`,
                        style: {
                            marginTop: 8,
                            borderWidth: 1,
                            borderColor: "#3f4147",
                            borderRadius: 8,
                            padding: 8
                        }
                    },
                    h(Text, { style: { color: "#f2f3f5" } }, item.server_name || item.discord_id || "(empty)"),
                    button("Remove", () => {
                        setEditableConfig(prev => {
                            const nextList = getSharedScopeList(prev).filter((_, listIndex) => listIndex !== index);
                            return { ...prev, whitelist: nextList, blacklist: nextList };
                        });
                    }, { danger: true })
                ))
                : h(Text, { style: { color: "#b5bac1", marginTop: 6 } }, "No scope entries")
        )) : null,

        (isOwnProfile && !blocked_by_dom) || (!isOwnProfile && canViewRemote) ? section("custom-rules", "Custom Rules", h(
            View,
            null,
            h(Text, { style: { color: "#b5bac1", marginTop: 6 } }, `${editableConfig.rules_groups.length} group(s), ${editableConfig.rules.length} rule(s)`),
            h(View, { style: { marginTop: 6, flexDirection: "row", flexWrap: "wrap" } },
                button(isRulesEditorOpen ? "Hide Rules Editor" : "Open Rules Editor", () => setIsRulesEditorOpen(open => !open), { noTopMargin: true, key: "rules-toggle" }),
                button(editableConfig.config.debug ? "Debug On" : "Debug Off", () => {
                    setEditableConfig(prev => ({
                        ...prev,
                        config: {
                            ...prev.config,
                            debug: !prev.config.debug
                        }
                    }));
                }, { active: editableConfig.config.debug, noTopMargin: true, key: "debug-toggle" })
            ),
            h(Text, { style: { color: "#f2f3f5", marginTop: 6 } }, "Debug message ({original} is the message before changes; empty adds nothing)"),
            h(TextInput, {
                value: editableConfig.config.debug_message,
                onChangeText: value => {
                    setEditableConfig(prev => ({
                        ...prev,
                        config: {
                            ...prev.config,
                            debug_message: value
                        }
                    }));
                },
                autoCapitalize: "none",
                autoCorrect: false,
                style: inputStyle
            })
        )) : null,

        (isOwnProfile && !blocked_by_dom) || (!isOwnProfile && canViewRemote) ? rulesEditor : null,

        (isOwnProfile || canViewRemote) ? section("sync-controls", "Sync", h(
            View,
            null,
            h(Text, { style: { color: "#b5bac1", marginTop: 6 } }, "Changes auto-save as you edit."),
            h(View, { style: { flexDirection: "row", flexWrap: "wrap", marginTop: 6 } },
                button("Reload", () => {
                    try {
                        const pending = refresh();
                        if (pending && typeof pending.then === "function") {
                            pending.then(undefined, err => setStatus(formatConfigAccessError(err, profileUserId)));
                        }
                    } catch (err) {
                        setStatus(formatConfigAccessError(err, profileUserId));
                    }
                }, { noTopMargin: true, key: "reload-config" })
            )
        )) : null,

        isOwnProfile ? section("allowed-editors", "Allowed Editors", h(
            View,
            null,
            h(TextInput, {
                value: newEditorId,
                onChangeText: setNewEditorId,
                placeholder: "Discord ID",
                placeholderTextColor: "#80848e",
                keyboardType: "numeric",
                style: inputStyle
            }),
            button("Add Editor", () => {
                const editorId = newEditorId.trim();
                return Promise.resolve()
                    .then(() => addAllowedEditor(ownerProfileId, editorId))
                    .then(() => {
                        setAllowedEditors(prev => {
                            if (prev.includes(editorId)) return prev;
                            return [...prev, editorId].sort();
                        });
                        setNewEditorId("");
                        setStatus(`Added editor ${editorId}`);
                        return refresh();
                    })
                    .catch(err => setStatus(String(err)));
            }),
            ...editorRows
        )) : null,

        isOwnProfile ? section("pending-requests", "Pending Requests", requestRows.length
            ? h(View, null, ...requestRows)
            : h(Text, { style: { color: "#b5bac1", marginTop: 6 } }, "No pending requests")) : null,

        h(Text, { style: { color: "#b5bac1", marginTop: 12 } }, status)
    );
}

function ConfigLauncherPanel(props) {
    const { React, ReactNative } = getReactTools();
    if (!React || !ReactNative) return ConfigPanel(props);
    const { View, Text, TextInput, Pressable, Dimensions } = ReactNative;
    if (!View || !Text || !TextInput || !Pressable) return ConfigPanel(props);
    const h = resolveReactHook(React, "createElement");
    const useState = resolveReactHook(React, "useState");
    const useEffect = resolveReactHook(React, "useEffect");
    const useRef = resolveReactHook(React, "useRef");
    if (!h || !useState || !useEffect || !useRef) return ConfigPanel(props);

    const activeUserId = resolveSessionUserId(props);
    let targetUserInputState;
    try {
        targetUserInputState = useState(validateDiscordId(activeUserId) ? activeUserId : "");
    } catch {
        return ConfigPanel(props);
    }
    const [targetUserInput, setTargetUserInput] = targetUserInputState;
    const [selectedUserId, setSelectedUserId] = useState(validateDiscordId(activeUserId) ? activeUserId : "");
    const [launcherStatus, setLauncherStatus] = useState("");
    const [launcherSource, setLauncherSource] = useState("settings:self");
    const [launcherRevision, setLauncherRevision] = useState(0);
    const lastConsumedLaunchRef = useRef("");
    const windowHeight = Number(Dimensions?.get?.("window")?.height);
    const launcherPanelHeight = Number.isFinite(windowHeight)
        ? Math.max(260, Math.floor(windowHeight - 260))
        : 560;

    useEffect(() => {
        if (!validateDiscordId(activeUserId)) return;
        setTargetUserInput(prev => (validateDiscordId(prev) ? prev : activeUserId));
        setSelectedUserId(prev => (validateDiscordId(prev) ? prev : activeUserId));
    }, [activeUserId]);

    useEffect(() => {
        const pending = consumePendingProfileEditorLaunch();
        if (!pending) return;
        const launchKey = `${pending.source}:${pending.targetUserId}`;
        lastConsumedLaunchRef.current = launchKey;
        setSelectedUserId(pending.targetUserId);
        setLauncherSource(pending.source);
        setLauncherRevision(revision => revision + 1);
        setLauncherStatus(`Opened target ${pending.targetUserId} from ${pending.source}`);
        console.log(`${LOG_PREFIX} launcher consumed pending request`, pending);
    }, []);

    const launchForUser = (targetUserId, source) => {
        if (!validateDiscordId(targetUserId)) {
            setLauncherStatus("Enter a numeric Discord ID");
            return;
        }
        const launchKey = `${source}:${targetUserId}`;
        lastConsumedLaunchRef.current = launchKey;
        setSelectedUserId(targetUserId);
        setLauncherSource(source);
        setLauncherRevision(revision => revision + 1);
        setLauncherStatus(`Opened target ${targetUserId}`);
        console.log(`${LOG_PREFIX} launcher invoked`, { source, targetUserId });
    };

    const inputStyle = {
        color: "#f2f3f5",
        borderWidth: 1,
        borderColor: "#3f4147",
        borderRadius: 8,
        paddingHorizontal: 10,
        paddingVertical: 8,
        marginTop: 6
    };

    const button = (label, onPress, options = {}) => h(
        Pressable,
        {
            key: options.key ?? label,
            onPress,
            style: {
                paddingVertical: 10,
                paddingHorizontal: 12,
                borderRadius: 8,
                backgroundColor: options.active ? "#3ba55d" : "#5865f2",
                marginTop: options.noTopMargin ? 0 : 6,
                marginRight: 6
            }
        },
        h(Text, { style: { color: "#ffffff", fontWeight: "600" } }, label)
    );

    return h(
        View,
        null,
        h(
            View,
            {
                style: {
                    marginBottom: 12,
                    padding: 12,
                    borderRadius: 12,
                    borderWidth: 1,
                    borderColor: "#3f4147",
                    backgroundColor: "#2b2d31"
                }
            },
            h(Text, { style: { color: "#f2f3f5", fontSize: 16, fontWeight: "700" } }, "Profile Config Editor"),
            h(Text, { style: { color: "#b5bac1", marginTop: 4 } }, "Use this launcher if profile badges do not appear."),
            h(View, { style: { marginTop: 8, flexDirection: "row", flexWrap: "wrap" } },
                button("Open my profile config", () => launchForUser(activeUserId, "settings:self"), { key: "open-self", noTopMargin: true }),
                button("Open by Discord ID", () => launchForUser(targetUserInput.trim(), "settings:manual"), { key: "open-target", noTopMargin: true })
            ),
            h(TextInput, {
                value: targetUserInput,
                onChangeText: setTargetUserInput,
                placeholder: "Discord ID",
                placeholderTextColor: "#80848e",
                keyboardType: "numeric",
                style: inputStyle
            }),
            launcherStatus ? h(Text, { style: { color: "#b5bac1", marginTop: 6 } }, launcherStatus) : null
        ),
        h(ConfigPanel, {
            ...props,
            forcedProfileUserId: selectedUserId,
            launcherSource,
            launcherSelfUserId: activeUserId,
            entrypoint: `settings-launcher:${launcherRevision}`,
            maxPanelHeight: launcherPanelHeight,
            isOpen: true
        })
    );
}

function appendContextMenuOpenConfigItem(children, props, sourceLabel) {
    if (!Array.isArray(children)) return;
    const Menu = findByProps?.("MenuItem", "MenuGroup");
    const { React } = getReactTools();
    const h = resolveReactHook(React, "createElement");
    if (!Menu?.MenuItem || !Menu?.MenuGroup || !h) return;

    const targetUserId = getContextTargetUserId(props);
    if (!validateDiscordId(targetUserId)) return;

    const menuId = `key-intercept-open-config-${sourceLabel}`;
    console.log(`${LOG_PREFIX} context entrypoint rendered`, { source: sourceLabel, targetUserId });
    children.push(h(
        Menu.MenuGroup,
        { key: menuId },
        h(Menu.MenuItem, {
            id: menuId,
            label: "Open Key Intercept Config Popup",
            action: () => {
                console.log(`${LOG_PREFIX} context entrypoint invoked`, { source: sourceLabel, targetUserId });
                if (openProfileEditorPopup(targetUserId, `context:${sourceLabel}`)) return;
                requestProfileEditorLaunch(targetUserId, `context:${sourceLabel}:fallback`);
            }
        })
    ));
}

function registerProfileActionFallback() {
    const registerCandidates = [
        globalThis?.vendetta?.ui?.profile?.registerAction,
        globalThis?.vendetta?.ui?.profileActions?.register,
        globalThis?.vendetta?.profile?.registerAction
    ];
    for (let i = 0; i < registerCandidates.length; i++) {
        const register = registerCandidates[i];
        if (typeof register !== "function") continue;
        try {
            const unpatch = register({
                id: "key-intercept-open-profile-config",
                label: "Open Key Intercept Config",
                onPress: props => {
                    const targetUserId = getContextTargetUserId(props) ?? currentUser().id;
                    console.log(`${LOG_PREFIX} profile action fallback invoked`, { targetUserId, propsKeys: Object.keys(props ?? {}).slice(0, 8) });
                    requestProfileEditorLaunch(targetUserId, "profile-action");
                }
            });
            if (typeof unpatch === "function") {
                registeredProfileActionFallback = unpatch;
            } else {
                registeredProfileActionFallback = null;
            }
            console.log(`${LOG_PREFIX} profile action fallback registered`, { strategy: i + 1 });
            return true;
        } catch (err) {
            console.log(`${LOG_PREFIX} profile action fallback registration failed`, err);
        }
    }
    console.log(`${LOG_PREFIX} profile action fallback unavailable`);
    return false;
}

const profileConfigBadge = {
    id: "key-intercept-controls",
    key: "key-intercept-controls",
    description: "key-intercept controls",
    component: props => {
        console.log(`${LOG_PREFIX} badge entrypoint invoked`, { propsKeys: Object.keys(props ?? {}).slice(0, 8) });
        const { React } = getReactTools();
        const h = resolveReactHook(React, "createElement");
        if (!h) return null;
        return h(ConfigPanel, { ...props, entrypoint: "profile-badge" });
    }
};

// Kettu can load the plugin twice (seen on a phone: two copies, each patching sendMessage, changing
// the message again and saving its own copy of the config). Only the newest copy stays active.
const ACTIVE_COPY_KEY = "__keyInterceptKettuActiveCopy";
const pluginCopy = {};

const plugin = {
    onLoad: () => {
        try {
            globalThis[ACTIVE_COPY_KEY]?.unload?.();
        } catch (err) {
            console.log(`${LOG_PREFIX} stopping the previous copy failed`, err);
        }
        globalThis[ACTIVE_COPY_KEY] = { copy: pluginCopy, unload: () => plugin.onUnload() };
        findByProps = globalThis?.vendetta?.metro?.findByProps ?? null;
        ReactRef = globalThis?.vendetta?.metro?.common?.React ?? null;
        ReactNativeRef = globalThis?.vendetta?.metro?.common?.ReactNative ?? null;
        if (!findByProps) {
            throw new Error("Vendetta modules unavailable");
        }
        return bootstrapConfig().then(() => {
            // A newer copy took over while this one was starting.
            if (globalThis[ACTIVE_COPY_KEY]?.copy !== pluginCopy) return;
            startBackgroundMobileSyncWatcher();
            patchSendMessage();
            const profileActionRegistered = registerProfileActionFallback();
            console.log(`${LOG_PREFIX} entrypoints registered`, {
                settingsLauncher: true,
                badge: true,
                badgeList: true,
                contextMenus: true,
                profileActionFallback: profileActionRegistered
            });
        });
    },
    onUnload: () => {
        if (globalThis[ACTIVE_COPY_KEY]?.copy === pluginCopy) globalThis[ACTIVE_COPY_KEY] = null;
        if (unpatchSendMessage) {
            unpatchSendMessage();
            unpatchSendMessage = null;
        }
        if (registeredProfileActionFallback) {
            try {
                registeredProfileActionFallback();
            } catch (err) {
                console.log(`${LOG_PREFIX} failed to unregister profile action fallback`, err);
            }
            registeredProfileActionFallback = null;
        }
        stopBackgroundMobileSyncWatcher();
    },
    settings: props => {
        const { React } = getReactTools();
        const h = resolveReactHook(React, "createElement");
        if (!h) return null;
        console.log(`${LOG_PREFIX} settings entrypoint invoked`, { propsKeys: Object.keys(props ?? {}).slice(0, 8) });
        return h(ConfigLauncherPanel, props);
    },
    contextMenus: {
        "user-context": (children, props) => {
            appendContextMenuOpenConfigItem(children, props, "user-context");
        }
    },
    userProfileBadge: profileConfigBadge,
    userProfileBadges: [profileConfigBadge],
    profileActions: [{
        id: "key-intercept-open-profile-config",
        label: "Open Key Intercept Config",
        onPress: props => {
            const targetUserId = getContextTargetUserId(props) ?? currentUser().id;
            console.log(`${LOG_PREFIX} profile actions entrypoint invoked`, { targetUserId, propsKeys: Object.keys(props ?? {}).slice(0, 8) });
            requestProfileEditorLaunch(targetUserId, "profile-actions");
        }
    }]
};

export const onLoad = plugin.onLoad;
export const onUnload = plugin.onUnload;
export default plugin;
