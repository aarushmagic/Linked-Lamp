/**
 * Linked Lamp — Web Interface Script
 * 
 * Connects to the MQTT broker via WebSockets and manages:
 *   - Sending color signals to the partner lamp
 *   - Managing preset signals (add/edit/delete)
 *   - Configuring daytime/nighttime settings
 *   - Syncing default color with ESP32
 *   - Timezone selection
 *   - OTA update trigger
 * 
 * License: GNU GPLv3
 */

// ==========================================================================
// Configuration
// ==========================================================================
let mqtt_server = "";
let mqtt_user = "";
let mqtt_pass = "";
let mqtt_delimiter = "/";

let mqttClient = null;
let myDeviceId = "A";
let partnerDeviceId = "B";
let partnerName = "Partner";

let isMqttConnected = false;
let myLampOnline = null;       // null = unknown (no status msg received yet)
let partnerLampOnline = null;  // null = unknown
let mySupLampOnline = null;    // Supplementary lamp status (null = no supplementary)
let partnerSupLampOnline = null;
let hasMySupLamp = false;      // Whether supplementary status topic exists
let hasPartnerSupLamp = false;

// Gesture read receipt delivery state
let partnerLastTapTimestamp = 0;   // Last known tap timestamp from partner lamp
let pendingReadReceipt = false;    // Whether we're waiting for a delivery confirmation
let readReceiptTimeout = null;     // Timeout ID for read receipt fallback
let signalStatusTimer = null;      // Timer for resetting subtitle text

// ==========================================================================
// MQTT Topic Builder
// ==========================================================================
const OWNERS = ["A", "B", "C", "D", "E"];
const validOwner = id => typeof id === "string" && /^[A-E]$/i.test(id);

function buildAccountTopic(delim, user, id, suffix, modern = true) {
    if (delim === "_") return user + "/f/ll_" + id + "_" + suffix.replaceAll("/", "_");
    return (modern ? user + "/" : "") + "linkedlamp/" + id + "/" + suffix;
}

function sharedTopic(state, name, modern = true) {
    if (state.delim === "_") return state.mqttUser + "/f/ll_" + name;
    return (modern ? state.mqttUser + "/" : "") + "linkedlamp/" + name;
}

function currentAccount() {
    return Object.values(backgroundMqttClients).find(state => state.client === mqttClient);
}

function modernLamp(state, id) {
    return state?.lamps[id]?.modern ?? state?.lamps[id[0]]?.modern ??
        (id[0] > "B" || state?.modernSettings.has(id[0]) || (Boolean(state?.modern) && !state.members[id[0]]));
}

function lampTopic(state, id, suffix, physicalId = id) {
    return buildAccountTopic(state.delim, state.mqttUser, id, suffix, modernLamp(state, physicalId));
}

function getTopic(id, suffix, physicalId = id) {
    const state = currentAccount();
    return state ? lampTopic(state, id, suffix, physicalId) :
        buildAccountTopic(mqtt_delimiter, mqtt_user, id, suffix, parseSemVer(mySettings.fwVersion).major >= 2);
}

// Primary and secondary normally share a control topic. During an upgrade
// route once to each generation still in use by this owner.
function ownerTopics(state, suffix) {
    if (!state) return [getTopic(myDeviceId, suffix)];
    const id = state.myDeviceId;
    const topics = new Set([lampTopic(state, id, suffix)]);
    if (state.lamps[id + "2"]) topics.add(lampTopic(state, id, suffix, id + "2"));
    return [...topics];
}

function groupOwners(state) {
    // Offline lamps keep a retained status. A cleared status removes a lamp
    // even if the owner kept a settings or presets document for later use.
    const ids = new Set([state.myDeviceId]);
    const present = Object.keys(state.lamps);
    for (const id of present.length ? present : Object.keys(state.members)) ids.add(id[0]);
    if (ids.size === 1) ids.add(state.partnerDeviceId);
    return OWNERS.filter(id => ids.has(id));
}

function isGroup(state) {
    return state && groupOwners(state).length > 2;
}

function ownerName(state, id) {
    const name = state.members[id]?.ownerName;
    if (typeof name === "string" && name.trim()) return name;
    if (!isGroup(state) && id === state.partnerDeviceId) return state.partnerName || "Partner";
    return "Lamp " + id;
}

function groupLamps(state) {
    const mine = state.myDeviceId;
    return [mine, ...groupOwners(state).filter(id => id !== mine)].flatMap(id => {
        const name = id === mine ? "My" : ownerName(state, id) + "'s";
        return [id, id + "2"].filter(key => key === id || state.lamps[key]).map(key => ({
            id: key === id ? "primary" : "secondary",
            key, mine: id === mine, online: state.lamps[key]?.online === true,
            name: name + (key === id ? " Lamp" : " Second Lamp")
        }));
    });
}

function connectionProblem(state) {
    if (!Object.keys(state.lamps).length) {
        if (!myLampOnline || !partnerLampOnline) return "Both lamps need to be online.";
        return isLampInNightMode(mySettings) || isLampInNightMode(getPartnerSettings()) ? "Night Mode is active." : "";
    }
    const offline = groupOwners(state).find(id => !state.lamps[id]?.online);
    if (offline) return (offline === state.myDeviceId ? "Your" : ownerName(state, offline) + "'s") + " lamp is offline.";
    const sleeping = groupOwners(state).find(id => isLampInNightMode(
        id === state.myDeviceId ? state.mySettings : state.members[id]));
    return sleeping ? (sleeping === state.myDeviceId ? "Your" : ownerName(state, sleeping) + "'s") +
        " lamp is in Night Mode." : "";
}

// ==========================================================================
// State
// ==========================================================================
function uiIcon(name) {
    return `<svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><use href="#i-${name}"/></svg>`;
}

function signalLabel() {
    if (isGroup(currentAccount())) return "Tap to signal everyone";
    return partnerName && partnerName !== "Partner" ? "Tap to signal " + partnerName : "Tap to send a signal";
}

function getDefaultMySettings() {
    return {
        defaultColor: "#FF0000",
        dayTimeMin: 5,
        dayBright: 255,
        ambientMode: false,
        ambientColor: "#0000FF",
        nightMode: false,
        nightStart: "22:00",
        nightEnd: "08:00",
        nightTimeMin: 5,
        nightBright: 76,
        timezone: "EST5EDT",
        lastTapTimestamp: 0
    };
}

function getDefaultPresets() {
    return [
        { id: "default_love", name: "I Love You", color: "#FF0000" },
        { id: "default_miss", name: "I Miss You", color: "#00FF00" }
    ];
}

function loadAccountSettings(uid) {
    const defaults = getDefaultMySettings();
    if (!uid) return defaults;
    try {
        const saved = localStorage.getItem("ll_settings_" + uid);
        if (saved) {
            const settings = Object.assign(defaults, JSON.parse(saved));
            if (!validTimestamp(settings.lastTapTimestamp)) settings.lastTapTimestamp = 0;
            return settings;
        }
    } catch (e) { }
    return defaults;
}

function loadAccountPresets(uid) {
    if (uid) {
        try {
            const saved = localStorage.getItem("ll_presets_" + uid);
            if (saved) {
                const parsed = JSON.parse(saved);
                if (Array.isArray(parsed)) return parsed;
            }
        } catch (e) { }
    }
    return getDefaultPresets();
}

function loadAccountPartnerSettings(uid, partnerDevIdFallback) {
    try {
        const saved = (uid && localStorage.getItem("ll_partner_settings_" + uid))
            || (partnerDevIdFallback && localStorage.getItem("ll_partner_settings_" + partnerDevIdFallback));
        if (saved) return JSON.parse(saved);
    } catch (e) { }
    return null;
}

let mySettings = getDefaultMySettings();

// Cached partner settings & Bonfire state
let cachedPartnerSettings = null;

let bonfireState = {
    active: false,
    lastLogEpoch: 0,
    isFlaring: false,
    flareStartTime: 0
};
let bonfireCountdownInterval = null;

// Co-Pomodoro state (Synchronized Focus/Break Timer)
let pomodoroState = {
    active: false,
    startEpoch: 0,
    totalMin: 60,
    workMin: 25,
    breakMin: 5
};
let pomodoroCountdownInterval = null;
let pomodoroCanvasAnimId = null;

let activeBreath = null;

function getPartnerPageTitle() {
    if (activeBreath) return "Co-Breathe";
    if (bonfireState.active) return "Virtual Bonfire";
    if (pomodoroState.active) return "Co-Pomodoro";
    return "Linked Lamp";
}

// Timezone POSIX/Abbreviation to IANA mapping table for exact browser evaluation
const tzToIanaMap = {
    "Pacific/Midway": "Pacific/Midway",
    "HST": "Pacific/Honolulu",
    "America/Anchorage": "America/Anchorage",
    "PST8PDT": "America/Los_Angeles",
    "MST7MDT": "America/Denver",
    "America/Phoenix": "America/Phoenix",
    "CST6CDT": "America/Chicago",
    "EST5EDT": "America/New_York",
    "America/Bogota": "America/Bogota",
    "AST4ADT": "America/Halifax",
    "America/Caracas": "America/Caracas",
    "America/Argentina/Buenos_Aires": "America/Argentina/Buenos_Aires",
    "America/St_Johns": "America/St_Johns",
    "America/Sao_Paulo": "America/Sao_Paulo",
    "Atlantic/Azores": "Atlantic/Azores",
    "GMT0BST": "Europe/London",
    "Europe/Lisbon": "Europe/Lisbon",
    "CET-1CEST": "Europe/Paris",
    "Africa/Johannesburg": "Africa/Johannesburg",
    "EET-2EEST": "Europe/Athens",
    "Asia/Jerusalem": "Asia/Jerusalem",
    "Europe/Moscow": "Europe/Moscow",
    "Asia/Dubai": "Asia/Dubai",
    "Asia/Kabul": "Asia/Kabul",
    "Asia/Karachi": "Asia/Karachi",
    "IST-5:30": "Asia/Kolkata",
    "Asia/Kathmandu": "Asia/Kathmandu",
    "Asia/Dhaka": "Asia/Dhaka",
    "Asia/Yangon": "Asia/Yangon",
    "Asia/Bangkok": "Asia/Bangkok",
    "CST-8": "Asia/Shanghai",
    "Asia/Singapore": "Asia/Singapore",
    "Asia/Tokyo": "Asia/Tokyo",
    "Australia/Adelaide": "Australia/Adelaide",
    "AEST-10AEDT": "Australia/Sydney",
    "Australia/Brisbane": "Australia/Brisbane",
    "Pacific/Noumea": "Pacific/Noumea",
    "Pacific/Auckland": "Pacific/Auckland"
};

let presets = [
    { id: "default_love", name: "I Love You", color: "#FF0000" },
    { id: "default_miss", name: "I Miss You", color: "#00FF00" }
];

let editingPresetId = null;
let editingPresetSnapshot = null;

// Color picker instances (using iro.js)
let mainColorPicker = null;
let presetColorPicker = null;
let cycleColorPicker = null;
let ambientColorPicker = null;

// Cycle preset editing state
let currentPresetMode = 'single'; // 'single' or 'cycle'
let cycleColorEntries = [];       // [{hex, hold, trans}, ...]
let selectedCycleIndex = 0;       // Which entry's color is being edited

// ==========================================================================
// UID Encoding / Decoding (Base64url)
// ==========================================================================
/**
 * Encodes connection parameters into a single URL-safe Base64 string (UID).
 * Format: JSON → UTF-8 → Base64 → URL-safe (+ → -, / → _, strip trailing =)
 * Note: Name is no longer encoded in UIDs — names come from the lamp's MQTT settings topic.
 */
function encodeUID(server, user, pass, deviceId, delimiter) {
    const obj = { s: server, u: user, p: pass, id: deviceId };
    const activeDelim = delimiter || mqtt_delimiter;
    if (activeDelim && activeDelim !== "/") {
        obj.d = activeDelim;
    }
    const json = JSON.stringify(obj);
    // btoa only handles Latin1, so percent-encode unicode first
    const b64 = btoa(unescape(encodeURIComponent(json)));
    return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Decodes a UID string back into connection parameters.
 * Returns { s, u, p, id, name? } or null on failure.
 */
function decodeUID(uid) {
    try {
        // Restore standard Base64 from URL-safe variant
        let b64 = uid.replace(/-/g, '+').replace(/_/g, '/');
        // Pad to multiple of 4
        while (b64.length % 4) b64 += '=';
        const json = decodeURIComponent(escape(atob(b64)));
        const obj = JSON.parse(json);
        if (obj.s && obj.u && obj.p && validOwner(obj.id) && !/[+#]/.test(obj.u) && (!obj.d || ["/", "_"].includes(obj.d))) return obj;
        return null;
    } catch (e) {
        console.error("Failed to decode UID:", e);
        return null;
    }
}

// ==========================================================================
// Initialization
// ==========================================================================
window.addEventListener("load", () => {
    document.querySelectorAll(".time-block, .am-pm-btn, .tp-part").forEach(control => {
        control.tabIndex = 0;
        control.setAttribute("role", "button");
        control.addEventListener("keydown", event => {
            if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                control.click();
            }
        });
    });
    document.addEventListener("keydown", event => {
        if (event.key === "Escape") closeStatusPopup();
    });

    // Detect beta tester query param (?beta=true or ?beta=1)
    const urlParams = new URLSearchParams(window.location.search);
    if (urlParams.get("beta") === "true" || urlParams.get("beta") === "1") {
        localStorage.setItem("ll_beta_tester", "true");
    } else if (urlParams.get("beta") === "false" || urlParams.get("beta") === "0") {
        localStorage.setItem("ll_beta_tester", "false");
    }

    if (!loadCredentials()) {
        checkPWAInstallPrompt();
        const initToggle = document.getElementById("betaTesterInitToggle");
        if (initToggle) initToggle.checked = (localStorage.getItem("ll_beta_tester") === "true");
        document.getElementById("missingCredentialsModal").style.display = "flex"; // Use flex to center the content using modal's built in styling
        return;
    }

    initColorPickers();
    initSliders(); // Now only handles brightness
    initDurationPickers();
    initDial();
    initAmbientToggle();
    initNightToggle();
    initTimezone();
    renderPresets();
    renderConnections();
    setDashboardSignalsMode('signals');
    updateFirmwareUI();

    // Keep existing groups reachable in the browser as well as the installed app.
    initAccountSwitcherButton();

    // Determine the default landing page based on number of accounts & default landing preference (PWA only)
    const accounts = loadAccounts() || [];
    if (accounts.length > 1) {
        const defaultLandingUid = localStorage.getItem("ll_default_landing_uid");
        if (defaultLandingUid) {
            const defaultIdx = accounts.findIndex(a => a.uid === defaultLandingUid);
            if (defaultIdx >= 0) {
                const activeUid = localStorage.getItem("ll_uid");
                if (activeUid !== defaultLandingUid) {
                    switchToAccount(defaultIdx);
                } else {
                    connectMQTT();
                }
                switchTab('partner');
            } else {
                connectMQTT();
                switchTab('groups');
            }
        } else {
            connectMQTT();
            switchTab('groups');
        }
    } else {
        connectMQTT();
        switchTab('partner');
    }

    // Update page title
    document.getElementById("pageTitle").innerText = getPartnerPageTitle();
    document.getElementById("signalSubtitle").innerText = signalLabel();
    window.LampCalibration?.offerPending();
    if (!document.getElementById("calOffer").open) checkPWAInstallPrompt();
});

// Ensure clean socket closing on page unload lifecycle events
window.addEventListener("beforeunload", () => {
    window.LampCalibration?.leave();
    Object.values(backgroundMqttClients).forEach(state => {
        try {
            if (state && state.client) state.client.end(true);
        } catch (e) { }
    });
    if (mqttClient) {
        try { mqttClient.end(true); } catch (e) { }
    }
});

// ==========================================================================
// Load credentials from URL state or localStorage fallback
// ==========================================================================
function loadCredentials() {
    // Try query params first (?key=val), then fall back to hash params (#key=val)
    let params = new URLSearchParams(window.location.search);
    if (!params.has("uid") && !(params.has("s") && params.has("u") && params.has("p") && params.has("id"))) {
        // Try hash params (e.g. #uid=xxx or #s=broker&u=user&p=pass&id=A)
        const hash = window.location.hash;
        if (hash && hash.length > 1) {
            params = new URLSearchParams(hash.substring(1));
        }
    }

    let foundFromUrl = false;

    // --- NEW: Check for single `uid` param first ---
    if (params.has("uid")) {
        const decoded = decodeUID(params.get("uid"));
        if (decoded) {
            mqtt_server = decoded.s;
            mqtt_user = decoded.u;
            mqtt_pass = decoded.p;
            myDeviceId = decoded.id.toUpperCase();
            partnerDeviceId = myDeviceId === "A" ? "B" : "A";
            mqtt_delimiter = decoded.d || "/";

            const urlName = params.get("name") || params.get("partner");
            if (urlName) decoded.name = urlName;

            if (decoded.name) {
                partnerName = decoded.name;
                localStorage.setItem("ll_name", partnerName);
            }

            localStorage.setItem("ll_s", mqtt_server);
            localStorage.setItem("ll_u", mqtt_user);
            localStorage.setItem("ll_p", mqtt_pass);
            localStorage.setItem("ll_id", myDeviceId);
            localStorage.setItem("ll_delim", mqtt_delimiter);
            // Store the UID itself for account management
            localStorage.setItem("ll_uid", params.get("uid"));

            foundFromUrl = true;
        }
    }

    // --- LEGACY: Check for individual s/u/p/id params ---
    if (!foundFromUrl && params.has("s") && params.has("u") && params.has("p") && validOwner(params.get("id")) && !/[+#]/.test(params.get("u"))) {
        mqtt_server = params.get("s");
        mqtt_user = params.get("u");
        mqtt_pass = params.get("p");
        myDeviceId = params.get("id").toUpperCase();
        partnerDeviceId = myDeviceId === "A" ? "B" : "A";

        // Partner name from URL (accept both "name" and "partner")
        const nameVal = params.get("name") || params.get("partner");
        if (nameVal) {
            partnerName = decodeURIComponent(nameVal);
            localStorage.setItem("ll_name", partnerName);
        }

        localStorage.setItem("ll_s", mqtt_server);
        localStorage.setItem("ll_u", mqtt_user);
        localStorage.setItem("ll_p", mqtt_pass);
        localStorage.setItem("ll_id", myDeviceId);
        // Generate and store UID from legacy params for future use (name no longer encoded)
        localStorage.setItem("ll_uid", encodeUID(mqtt_server, mqtt_user, mqtt_pass, myDeviceId));

        foundFromUrl = true;
    }

    if (foundFromUrl) {
        window.LampCalibration?.onAdd(localStorage.getItem("ll_uid"));
        // Sanitize window location parameters
        history.replaceState(null, null, window.location.pathname);

        // PWA installation profile migration handler
        migrateCurrentToAccounts();
    } else {
        mqtt_server = localStorage.getItem("ll_s");
        mqtt_user = localStorage.getItem("ll_u");
        mqtt_pass = localStorage.getItem("ll_p");
        mqtt_delimiter = localStorage.getItem("ll_delim") || "/";
        const id = localStorage.getItem("ll_id");
        if (id && !validOwner(id)) return false;
        if (id) {
            myDeviceId = id.toUpperCase();
            partnerDeviceId = myDeviceId === "A" ? "B" : "A";
        }
        const savedName = localStorage.getItem("ll_name");
        if (savedName) partnerName = accountPartner({ name: savedName });
    }

    // Generate missing UID for legacy clients
    if (mqtt_server && mqtt_user && mqtt_pass && !localStorage.getItem("ll_uid")) {
        const uid = encodeUID(mqtt_server, mqtt_user, mqtt_pass, myDeviceId, mqtt_delimiter);
        localStorage.setItem("ll_uid", uid);
    }

    // Run migration to copy legacy settings/presets to the UID-based keys
    migrateCurrentToAccounts();

    // Load saved settings & presets
    const activeUid = localStorage.getItem("ll_uid");
    mySettings = loadAccountSettings(activeUid);
    presets = loadAccountPresets(activeUid);
    Appearance.setLamp(activeUid);

    return !!(mqtt_server && mqtt_user && mqtt_pass);
}

// ==========================================================================
// Connect via UID Input (replaces old manual link paste)
// ==========================================================================
function connectWithUID() {
    const inputEl = document.getElementById("uidInput");
    const errorEl = document.getElementById("uidInputError");
    const raw = inputEl.value.trim();

    if (!raw) {
        errorEl.style.display = "block";
        errorEl.innerText = "Please enter your Unique ID.";
        return;
    }

    // Try decoding as a UID first
    let decoded = decodeUID(raw);

    // If that fails, try to parse as a full URL (backwards compat)
    if (!decoded) {
        try {
            const url = new URL(raw);
            let searchParams = new URLSearchParams(url.search);
            if (!searchParams.has("uid") && !searchParams.has("s")) {
                searchParams = new URLSearchParams(url.hash.substring(1));
            }
            if (searchParams.has("uid")) {
                decoded = decodeUID(searchParams.get("uid"));
            } else if (searchParams.has("s") && searchParams.has("u") && searchParams.has("p") && searchParams.has("id")) {
                decoded = {
                    s: searchParams.get("s"),
                    u: searchParams.get("u"),
                    p: searchParams.get("p"),
                    id: searchParams.get("id"),
                    name: searchParams.get("name") || searchParams.get("partner") || null
                };
            }
        } catch (e) {
            // Not a URL, that's fine — UID decode already failed
        }
    }

    if (!decoded || !validOwner(decoded.id) || /[+#]/.test(decoded.u)) {
        errorEl.style.display = "block";
        errorEl.innerText = "Invalid ID. Please check and try again.";
        return;
    }

    // Save credentials to localStorage
    localStorage.setItem("ll_s", decoded.s);
    localStorage.setItem("ll_u", decoded.u);
    localStorage.setItem("ll_p", decoded.p);
    localStorage.setItem("ll_id", decoded.id.toUpperCase());
    localStorage.setItem("ll_delim", decoded.d || "/");
    if (decoded.name) localStorage.setItem("ll_name", decoded.name);

    // Generate and store UID
    const uid = encodeUID(decoded.s, decoded.u, decoded.p, decoded.id, decoded.d || "/");
    localStorage.setItem("ll_uid", uid);

    // Save Beta Tester Program choice for this lamp
    const initToggle = document.getElementById("betaTesterInitToggle");
    const isBeta = initToggle ? initToggle.checked : false;
    localStorage.setItem("ll_beta_tester", isBeta ? "true" : "false");
    localStorage.setItem("ll_beta_tester_" + uid, isBeta ? "true" : "false");

    // Migrate to accounts
    window.LampCalibration?.onAdd(uid);
    migrateCurrentToAccounts();

    // Reload the page to pick up the new credentials
    window.location.reload();
}

// ==========================================================================
// MQTT Connection (Unified Per-Account Pool)
// ==========================================================================
function isActiveAccountUid(uid) {
    return Boolean(uid) && uid === localStorage.getItem("ll_uid");
}

function getActiveAccountUid() {
    const activeUid = localStorage.getItem("ll_uid");
    if (activeUid) return activeUid;
    if (mqtt_server && mqtt_user && mqtt_pass) {
        const uid = encodeUID(mqtt_server, mqtt_user, mqtt_pass, myDeviceId, mqtt_delimiter);
        localStorage.setItem("ll_uid", uid);
        return uid;
    }
    return null;
}

function setSelfPublishingForState(state, isPublishing) {
    if (!state) return;
    if (state.selfPublishResetTimer) {
        clearTimeout(state.selfPublishResetTimer);
        state.selfPublishResetTimer = null;
    }
    state.isSelfPublishingUi = isPublishing;
}

window._setSelfPublishing = (val) => {
    const activeUid = localStorage.getItem("ll_uid");
    if (activeUid && backgroundMqttClients[activeUid]) {
        setSelfPublishingForState(backgroundMqttClients[activeUid], Boolean(val));
    }
};

function cleanupAccountMqttClient(uid) {
    const state = backgroundMqttClients[uid];
    if (!state) return;

    clearTimeout(state.connectionTimer);
    clearTimeout(state.promptTimer);
    clearTimeout(state.receipt?.timer);
    clearTimeout(state.discovering);
    state.presetSync?.stopReaders?.();
    clearTimeout(state.presetSync?.timer);
    clearTimeout(state.presetSync?.probeTimer);
    clearTimeout(state.presetSync?.importTimer);
    if (state.readReceiptTimeout) {
        clearTimeout(state.readReceiptTimeout);
        state.readReceiptTimeout = null;
    }
    if (state.sentStatusTimeout) {
        clearTimeout(state.sentStatusTimeout);
        state.sentStatusTimeout = null;
    }
    if (state.selfPublishResetTimer) {
        clearTimeout(state.selfPublishResetTimer);
        state.selfPublishResetTimer = null;
    }
    if (state.client) {
        try {
            if (typeof state.client.removeAllListeners === "function") {
                state.client.removeAllListeners();
            }
            state.client.end(true);
        } catch (e) { }
        if (mqttClient === state.client) {
            mqttClient = null;
        }
    }
    delete backgroundMqttClients[uid];
}

// Discover lamps from retained status. A new status takes precedence over
// stale status/settings left behind by the same lamp before its update.
function receiveStatus(state, id, msg, modern) {
    const previous = state.lamps[id];
    if (!modern && previous?.modern && (msg || state.delim === "/")) return;
    if (!msg) {
        delete state.lamps[id];
        if (previous) {
            clearTimeout(state.discovering);
            state.discovering = null;
        }
    } else {
        if (!/^(ONLINE|OFFLINE)(:|$)/.test(msg)) return;
        const [status, hw, version] = msg.split(":");
        const migration = msg.endsWith(":m");
        if (modern && (migration || msg.endsWith(":u"))) state.importPair = true;
        state.lamps[id] = {
            online: status === "ONLINE", modern, migration,
            version: status === "ONLINE" ? version : modern ? hw : null
        };
        if (modern) state.modern = true;
        if (id === state.myDeviceId && status === "ONLINE" && hw) {
            state.hwType = hw;
            localStorage.setItem("ll_hwtype_" + state.uid, hw);
            if (isActiveAccountUid(state.uid)) localStorage.setItem("ll_hwtype_" + id, hw);
        }
    }
    if (modern) {
        schedulePairImport(state);
        watchLegacySecondary(state);
    }
    restoreScopedSession(state);
    const mine = state.myDeviceId, other = state.partnerDeviceId;
    state.myLampOnline = state.lamps[mine]?.online ?? null;
    state.mySupLampOnline = state.lamps[mine + "2"]?.online ?? null;
    state.hasMySupLamp = !!state.lamps[mine + "2"];
    state.partnerLampOnline = state.lamps[other]?.online ?? null;
    state.partnerSupLampOnline = state.lamps[other + "2"]?.online ?? null;
    state.hasPartnerSupLamp = !!state.lamps[other + "2"];
    updateGroupTileStatusUI(state.uid);
    if (isActiveAccountUid(state.uid)) {
        myLampOnline = state.myLampOnline;
        mySupLampOnline = state.mySupLampOnline;
        hasMySupLamp = state.hasMySupLamp;
        partnerLampOnline = state.partnerLampOnline;
        partnerSupLampOnline = state.partnerSupLampOnline;
        hasPartnerSupLamp = state.hasPartnerSupLamp;
        updateStatusUI();
        updateFirmwareUI();
        scheduleUpdatePrompt(state);
    }
    refreshGroupName(state);
}

function accountTitle(account, suffix = "Group") {
    return account.customName || defaultAccountTitle(account, suffix);
}

function defaultAccountTitle(account, suffix) {
    const name = account.name || "Partner";
    if (account.multi || name.startsWith("Lamps · ")) return name.replace(/^Lamps · /, "");
    return suffix === "Lamp" && /lamp/i.test(name) ? name : name + "'s " + suffix;
}

function accountPartner(account) {
    if (account?.multi || account?.name?.startsWith("Lamps · ")) return "everyone";
    return account?.name || "Partner";
}

function refreshGroupName(state) {
    const group = isGroup(state);
    // A reconnect replays one status at a time. Keep the previous automatic
    // label until discovery finishes, including when only our own lamp is back.
    if (state.discovering && !group && (state.multi || state.partnerName === "everyone")) return;
    const peers = groupOwners(state).filter(id => id !== state.myDeviceId);
    const names = peers.map(id => ownerName(state, id));
    const name = group ? names.slice(0, -1).join(", ") + " & " + names.at(-1) :
        state.members[peers[0]]?.ownerName || (state.partnerName === "everyone" ? "Partner" : state.partnerName);
    const recipient = group ? "everyone" : name;
    if (typeof name !== "string" || !name || (state.defaultName === name && state.partnerName === recipient && state.multi === group)) {
        if (isActiveAccountUid(state.uid)) updateLastReceived(state);
        return;
    }
    state.defaultName = name;
    state.multi = group;
    state.partnerName = recipient;
    updateGroupTileName(state.uid, name, group);
    if (!isActiveAccountUid(state.uid)) return;
    partnerName = recipient;
    localStorage.setItem("ll_name", recipient);
    const sub = document.getElementById("signalSubtitle");
    if (sub && !isSubtitleBusy()) sub.innerText = signalLabel();
    if (bonfireState.active) updateBonfireTimerUI();
    if (pomodoroState.active) updatePomodoroTimerUI();
    updateLastReceived(state);
}

function receiveSettings(state, owner, incoming, modern, retained) {
    if (!incoming || typeof incoming !== "object" || Array.isArray(incoming)) return;
    const { uid, myDeviceId: me } = state;
    const active = isActiveAccountUid(uid);
    const last = modern || !validTimestamp(Number(incoming.lastTapTimestamp)) ? 0 : Number(incoming.lastTapTimestamp);
    if (owner === me && last) rememberTap(state, state.partnerDeviceId, last);
    if (!modern && state.modernSettings.has(owner)) {
        if (!retained && last > (state.legacyTimes[owner] || 0)) acknowledgeDelivery(state, owner, null);
        state.legacyTimes[owner] = last;
        return;
    }
    if (modern) {
        state.modernSettings.add(owner);
        state.modern = true;
        restoreScopedSession(state);
    }
    state.members[owner] = incoming;
    if (owner === me) {
        if (state.isSelfPublishingUi && incoming.fwVersion === state.fwVersion) return;
        const previous = state.mySettings;
        const settings = { ...previous, ...incoming, lastTapTimestamp: Math.max(previous.lastTapTimestamp || 0, last) };
        state.mySettings = settings;
        state.fwVersion = incoming.fwVersion || null;
        if (!state.fwVersion) delete settings.fwVersion;
        const serialized = JSON.stringify(settings);
        for (const key of active ? [uid, me] : [uid]) {
            localStorage.setItem("ll_settings_" + key, serialized);
            if (state.fwVersion) localStorage.setItem("ll_fw_version_" + key, state.fwVersion);
            else localStorage.removeItem("ll_fw_version_" + key);
        }
        updateGroupTileDetails(uid, settings);
        if (active) {
            mySettings = { ...settings };
            if (JSON.stringify(previous) !== serialized) applySettingsToUI();
            else updateFirmwareUI();
            scheduleUpdatePrompt(state);
        }
    } else if (owner === state.partnerDeviceId) {
        if (!modern && !retained && last > state.partnerLastTapTimestamp) {
            acknowledgeDelivery(state, owner, null);
        }
        state.partnerLastTapTimestamp = last;
        state.partnerSettings = incoming;
        localStorage.setItem("ll_partner_settings_" + uid, JSON.stringify(incoming));
        if (active) cachedPartnerSettings = incoming;
    }
    refreshGroupName(state);
}

// Copy the signed-in owner's list once, after both namespaces have replayed
// retained snapshots. A native v2 document always wins. Never delete old data.
function schedulePairImport(state) {
    const sync = state.presetSync;
    if (!sync?.oldTopics || !state.modern || state.delim !== "/" || sync.importTimer || state.myDeviceId > "B") return;
    sync.importTimer = setTimeout(() => {
        sync.importTimer = null;
        if (state.presetSync !== sync || !state.client.connected) return;
        const copy = state.importPair && (sync.oldList || sync.oldShared) && !sync.scoped.has(state.myDeviceId);
        if (copy &&
            sync.scopedReady && !state.pendingPreset && !presetMigrationPending(state)) {
            publishPresets(state, state.presets);
        }
        if (Object.entries(state.lamps).some(([id, l]) => id.length === 1 && (!l.modern || l.migration))) return;
        if (!state.modernSettings.has(state.myDeviceId) && !state.lamps[state.myDeviceId]?.modern) return;
        if (copy) return;
        if (!sync.scopedReady || !state.lamps.A?.modern || !state.lamps.B?.modern) return;
        localStorage.setItem("ll_scoped_" + state.uid, "1");
        if (sync.oldTopics) {
            state.client.unsubscribe(sync.oldTopics);
            sync.oldTopics = null;
            watchLegacySecondary(state);
        }
    }, 1500);
}

// Only upgraded pairs have a former namespace. An unplugged v1 second
// lamp may return after both primaries have completed their migration.
function watchLegacySecondary(state) {
    const sync = state.presetSync;
    if (!sync || sync.oldTopics || !state.importPair || state.delim !== "/" || state.myDeviceId > "B") return;
    const id = state.myDeviceId + "2";
    const topic = "linkedlamp/" + id + "/status";
    if (state.lamps[id]?.modern) {
        if (sync.watchingSecondary) state.client.unsubscribe(topic);
        sync.watchingSecondary = false;
    } else if (!sync.watchingSecondary) {
        sync.watchingSecondary = true;
        state.client.subscribe(topic);
    }
}

// Some older feed accounts grant individual names only. Preserve all existing
// controls on the original connection. A read-only client covers the missing
// receipts and discovery, with more topics only for owners we actually see.
function watchIndividualFeeds(state, sync, owners) {
    const readers = [];
    const requested = new Set();
    const live = () => state.presetSync === sync && state.client.connected;
    let warned = false;
    function warn() {
        if (!warned && live() && isActiveAccountUid(state.uid)) {
            warned = true;
            showToast("Some lamp feeds are unavailable. Allow " + state.mqttUser + "/f/+ to see the whole group.", "error");
        }
    }
    function listen(reader, topics) {
        reader.client.subscribe(topics, { qos: 1 }, (err, grants) => {
            if (err || !grants?.length || grants.some(g => g.qos >= 128)) warn();
        });
    }
    function watch(id, keys) {
        const topics = keys.map(key => buildAccountTopic("_", state.mqttUser, id, key))
            .filter(topic => !requested.has(topic));
        if (!topics.length || !live()) return;
        for (const topic of topics) requested.add(topic);
        let reader = readers.at(-1);
        if (!reader || reader.topics.length + topics.length > 10) {
            const client = state.openReader(readers.length);
            reader = { client, topics: [] };
            readers.push(reader);
            client.on("error", warn);
            client.on("connect", () => { if (live()) listen(reader, reader.topics); });
            client.on("message", (topic, message, packet) => {
                if (live() && requested.has(topic)) receiveAccountMessage(state, topic, message.toString(), !!packet?.retain);
            });
            client.on("close", warn);
        }
        reader.topics.push(...topics);
        if (reader.client.connected) listen(reader, topics);
    }
    sync.stopReaders = () => {
        sync.watchOwner = null;
        for (const { client } of readers.splice(0)) {
            client.removeAllListeners();
            client.end(true);
        }
    };
    for (const id of owners) {
        watch(id, ["time"]);
        watch(id + "2", ["time"]);
    }
    for (const id of OWNERS.filter(id => !owners.includes(id))) {
        watch(id, ["status"]);
        watch(id + "2", ["status"]);
    }
    sync.watchOwner = id => {
        if (owners.includes(id)) return;
        watch(id, ["settings", "presets", "time"]);
        watch(id + "2", ["time"]);
    };
}

function subscribeAccount(state) {
    const { client, delim, mqttUser: user, uid } = state;
    state.scopedSession = null;
    state.sessionSource = null;
    const sync = state.presetSync = {
        ready: false, combined: localStorage.getItem("ll_preset_format_" + uid) === "2",
        legacy: new Map(), scoped: new Set()
    };
    function ready(err, grants) {
        if (state.presetSync !== sync) return;
        const ok = !err && grants?.length && grants.every(g => g.qos < 128);
        if (ok) {
            sync.ready = true;
            schedulePresetMigration(state);
        }
    }
    // Subscribe to the new tree first. All physical status, time and owner
    // documents have exactly two levels, independent of group size.
    if (delim === "/") {
        function probeScoped() {
            sync.probing = true;
            client.subscribe([user + "/linkedlamp/+/+", sharedTopic(state, "connections")], { qos: 1 }, (err, grants) => {
                if (state.presetSync !== sync) return;
                sync.probing = !grants?.length;
                sync.scopedReady = !err && grants?.length === 2 && grants.every(g => g.qos < 128);
                ready(err, grants);
            });
        }
        if (!state.legacyOnly) probeScoped();
        else {
            // A Wi-Fi interruption can look like an ACL disconnect. If the
            // legacy fallback finds no lamps, retry discovery once in place.
            sync.probeTimer = setTimeout(() => {
                if (state.presetSync !== sync || !client.connected ||
                    Object.keys(state.lamps).length || Object.keys(state.members).length) return;
                state.legacyOnly = false;
                probeScoped();
            }, 3000);
        }
        if (state.myDeviceId > "B" || localStorage.getItem("ll_scoped_" + uid) === "1") return;
        sync.oldTopics = ["linkedlamp/+/status", "linkedlamp/+/settings", "linkedlamp/connections",
            "linkedlamp/A/presets", "linkedlamp/B/presets"];
        client.subscribe("linkedlamp/+/status");
        client.subscribe("linkedlamp/+/settings");
        client.subscribe(sharedTopic(state, "connections", false), { qos: 1 });
        client.subscribe(["A", "B"].map(id => buildAccountTopic(delim, user, id, "presets", false)), { qos: 1 }, ready);
        return;
    }

    // Existing underscore pairs may have permission for individual feeds
    // only. A cached version is not evidence of a wildcard grant.
    const owners = state.myDeviceId > "B" ? [state.myDeviceId, "A"] : ["A", "B"];
    const feeds = [sharedTopic(state, "connections")];
    for (const id of owners) {
        for (const suffix of ["status", "settings", "presets"]) feeds.push(buildAccountTopic(delim, user, id, suffix));
        feeds.push(buildAccountTopic(delim, user, id + "2", "status"));
    }
    function individual() {
        sync.individual = true;
        client.subscribe(feeds, { qos: 1 }, ready);
    }
    sync.tryFeedFilter = () => {
        if (sync.triedFilter) return;
        if (sync.reading) {
            sync.filterPending = true;
            return;
        }
        sync.filterPending = false;
        sync.triedFilter = true;
        client.subscribe(user + "/f/+", { qos: 1 }, (err, grants) => {
            if (state.presetSync !== sync) return;
            if (err || !grants?.length || grants[0].qos >= 128) {
                if (!sync.individual) individual();
                watchIndividualFeeds(state, sync, owners);
                return;
            }
            if (sync.individual) client.unsubscribe(feeds);
            ready(err, grants);
        });
    };
    if (state.modern) sync.tryFeedFilter();
    else individual();
}

function restoreScopedSession(state) {
    const scoped = sharedTopic(state, "connections");
    if (!state.scopedSession || state.sessionSource === scoped || sessionTopic(state) !== scoped) return;
    state.sessionSource = scoped;
    applyConnection(state, state.scopedSession);
}

function receiveAccountMessage(state, topic, msg, retained) {
    const sync = state.presetSync;
    if (topic === sync?.reading) return sync.receiveLegacy(msg);
    const scopedConnection = state.delim === "/" && topic === sharedTopic(state, "connections");
    const snapshot = /^(?:BONFIRE:|POMO:|BREATHE:|OFF$|OFF:NIGHT$)/.test(msg);
    if (scopedConnection && snapshot) {
        // Old statuses can temporarily switch routing during retained replay.
        // Keep the latest scoped snapshot, including a subsequent live OFF.
        state.scopedSession = msg;
    }
    if (topic === sessionTopic(state)) {
        if (msg.startsWith("BCLK!:")) CoBreathe.receiveClock(state, msg);
        else if (snapshot) {
            state.sessionSource = topic;
            if (!retained && !scopedConnection) state.scopedSession = null;
            applyConnection(state, msg);
        }
        return;
    }
    const feeds = state.delim === "_";
    const root = sharedTopic(state, "");
    const scoped = topic.startsWith(root);
    if (!scoped && (feeds || !topic.startsWith("linkedlamp/") || state.myDeviceId > "B")) return;
    const tail = topic.slice(scoped ? root.length : "linkedlamp/".length);
    const match = (feeds ? /^([A-E]2?)_(status|settings|time|presets)$/ :
        /^([A-E]2?)\/(status|settings|time|presets)$/).exec(tail);
    if (!match) return;
    const [, id, type] = match;
    if (!scoped) {
        if (id[0] > "B") return;
        const fullyUpdated = state.lamps.A?.modern && state.lamps.B?.modern &&
            !Object.values(state.lamps).some(lamp => lamp.migration);
        const returning = state.importPair && id === state.myDeviceId + "2" && type === "status";
        const mixedReceipt = type === "settings" && state.receipt?.legacy.has(id);
        if (fullyUpdated && !returning && !mixedReceipt && (type !== "presets" || !state.importPair)) return;
    }
    if (type === "status") {
        const modern = feeds ? /^(?:ONLINE:[^:]+|OFFLINE):(?:[2-9]|[1-9]\d+)\./.test(msg) : scoped;
        if (feeds && modern) sync?.tryFeedFilter();
        receiveStatus(state, id, msg, modern);
        if (msg && state.lamps[id]) sync?.watchOwner?.(id[0]);
    } else if (type === "time" && scoped) {
        receiveTime(state, id, msg, retained);
    } else if (id.length === 1 && msg) {
        let data;
        try { data = JSON.parse(msg); } catch { return; }
        if (type === "settings") {
            if (feeds && parseSemVer(data?.fwVersion).major >= 2) sync?.tryFeedFilter();
            receiveSettings(state, id, data, feeds ? parseSemVer(data?.fwVersion).major >= 2 : scoped, retained);
        } else if (type === "presets" && sync) {
            if (!scoped && sync.scoped.has(id)) return;
            if (scoped) sync.scoped.add(id);
            else {
                const snapshot = PresetSharing.unpack(data);
                if (snapshot && id === state.myDeviceId) sync.oldList = true;
                if (snapshot?.shared.length) sync.oldShared = true;
            }
            receivePresets(state, id, data);
            schedulePairImport(state);
        }
    }
}

function ensureAccountMqttClient(uid, credsOverride = null) {
    if (!uid) return null;
    if (backgroundMqttClients[uid]) {
        return backgroundMqttClients[uid];
    }

    let decoded = decodeUID(uid);
    if (!decoded && credsOverride && credsOverride.s && credsOverride.u && credsOverride.p) {
        decoded = credsOverride;
    }
    if (!decoded || !validOwner(decoded.id) || /[+#]/.test(decoded.u)) return null;

    let clean_server = decoded.s;
    let active_port = 8084; // Default WSS port (EMQX, HiveMQ)
    if (decoded.s.includes(":")) {
        const parts = decoded.s.split(":");
        clean_server = parts[0];
        active_port = parseInt(parts[1]) || active_port;
    }

    const brokerUrl = `wss://${clean_server}:${active_port}/mqtt`;
    const devId = decoded.id.toUpperCase();
    const pDevId = devId === "A" ? "B" : "A";
    const delim = decoded.d || "/";
    const clientId = "Web-" + devId + "-" + Math.random().toString(16).substring(2, 8);

    const options = {
        clientId,
        username: decoded.u,
        password: decoded.p,
        reconnectPeriod: 5000,
        queueQoSZero: false,
        resubscribe: false, // The connect handler subscribes on every connection.
        clean: true
    };
    const client = mqtt.connect(brokerUrl, options);

    const initialSettings = loadAccountSettings(uid);
    const initialPresets = loadAccountPresets(uid);
    const initialPartnerSettings = loadAccountPartnerSettings(uid, null);
    const account = loadAccounts()?.find(entry => entry.uid === uid);

    const state = {
        uid,
        client,
        openReader: index => mqtt.connect(brokerUrl, {
            ...options, clientId: clientId + "-r" + index, reconnectPeriod: 30000
        }),
        myDeviceId: devId,
        partnerDeviceId: pDevId,
        delim,
        mqttUser: decoded.u,
        lamps: {},
        members: {},
        modern: devId > "B" || localStorage.getItem("ll_scoped_" + uid) === "1" || parseSemVer(initialSettings.fwVersion).major >= 2,
        modernSettings: new Set(),
        history: {},
        legacyTimes: {},
        receipt: null,
        partnerName: decoded.name || (account?.multi ? "everyone" : isActiveAccountUid(uid) ? partnerName : null),
        multi: !!account?.multi,
        myLampOnline: null,
        partnerLampOnline: null,
        mySupLampOnline: null,
        partnerSupLampOnline: null,
        hasMySupLamp: false,
        hasPartnerSupLamp: false,
        hwType: localStorage.getItem("ll_hwtype_" + uid) || (isActiveAccountUid(uid) ? localStorage.getItem("ll_hwtype_" + devId) : null),
        fwVersion: initialSettings.fwVersion || localStorage.getItem("ll_fw_version_" + uid) || null,
        mySettings: initialSettings,
        presets: initialPresets,
        personalPresets: initialPresets,
        sharedPresets: loadSharedPresets(uid),
        presetSync: null,
        partnerSettings: initialPartnerSettings,
        partnerLastTapTimestamp: initialPartnerSettings ? (initialPartnerSettings.lastTapTimestamp || 0) : 0,
        pendingReadReceipt: false,
        readReceiptTimeout: null,
        sentStatusTimeout: null,
        bonfireActive: false,
        lastBonfireLogEpoch: 0,
        breath: null,
        breathOffset: 0,
        breathCheckedAt: 0,
        pomoActive: false,
        pomoStartEpoch: 0,
        pomoTotalMin: 60,
        pomoWorkMin: 25,
        pomoBreakMin: 5,
        isSelfPublishingUi: false,
        selfPublishResetTimer: null
    };

    backgroundMqttClients[uid] = state;

    client.on("connect", () => {
        if (backgroundMqttClients[uid] !== state) return;
        state.lamps = {};
        state.presetSync?.stopReaders?.();
        state.members = {};
        state.modernSettings.clear();
        clearTimeout(state.discovering);
        if (state.multi || state.partnerName === "everyone") {
            state.discovering = setTimeout(() => {
                state.discovering = null;
                if (backgroundMqttClients[uid] === state && client.connected &&
                    Object.keys(state.lamps).length) refreshGroupName(state);
            }, 1800);
        }
        subscribeAccount(state);
        updateGroupTileStatusUI(uid);

        if (isActiveAccountUid(uid)) {
            isMqttConnected = true;
            updateStatusUI();
            applySettingsToUI();
        }
    });

    client.on("message", (topic, message, packet) => {
        if (backgroundMqttClients[uid] !== state) return;
        receiveAccountMessage(state, topic, message.toString(), !!packet?.retain);
    });

    client.on("error", err => console.error("MQTT Error:", err));
    client.on("offline", () => {
        if (backgroundMqttClients[uid] !== state) return;
        for (const lamp of Object.values(state.lamps)) lamp.online = null;
        state.myLampOnline = null;
        state.partnerLampOnline = null;
        state.mySupLampOnline = null;
        state.partnerSupLampOnline = null;
        updateGroupTileStatusUI(uid);
        if (isActiveAccountUid(uid)) {
            isMqttConnected = false;
            myLampOnline = null;
            partnerLampOnline = null;
            mySupLampOnline = null;
            partnerSupLampOnline = null;
            updateStatusUI();
        }
    });
    client.on("close", () => {
        if (backgroundMqttClients[uid] !== state) return;
        // Certain legacy-only ACLs close the socket instead of returning a
        // denied SUBACK. Keep the old dashboard usable until the next reload.
        if (delim === "/" && devId <= "B" && !state.modern && state.presetSync?.probing) state.legacyOnly = true;
        clearTimeout(state.discovering);
        state.presetSync?.stopReaders?.();
        clearTimeout(state.presetSync?.timer);
        clearTimeout(state.presetSync?.probeTimer);
        clearTimeout(state.presetSync?.importTimer);
        state.scopedSession = null;
        state.presetSync = null;
        updateGroupTileStatusUI(uid);
        if (isActiveAccountUid(uid)) {
            isMqttConnected = Boolean(state.client && state.client.connected);
            updateStatusUI();
        }
    });

    return state;
}

function syncActiveGlobalsFromAccountState(state, uid) {
    if (!state) return;

    mqttClient = state.client || null;
    isMqttConnected = Boolean(state.client && state.client.connected);
    myLampOnline = state.myLampOnline;
    partnerLampOnline = state.partnerLampOnline;
    mySupLampOnline = state.mySupLampOnline;
    partnerSupLampOnline = state.partnerSupLampOnline;
    hasMySupLamp = state.hasMySupLamp;
    hasPartnerSupLamp = state.hasPartnerSupLamp;
    partnerLastTapTimestamp = state.partnerLastTapTimestamp || 0;

    if (state.mySettings) {
        mySettings = { ...state.mySettings };
        localStorage.setItem("ll_settings_" + myDeviceId, JSON.stringify(mySettings));
    }
    if (Array.isArray(state.presets)) {
        presets = state.presets.slice();
        localStorage.setItem("ll_presets_" + myDeviceId, JSON.stringify(presets));
    }

    cachedPartnerSettings = state.partnerSettings || loadAccountPartnerSettings(uid, null);
    if (cachedPartnerSettings) {
        localStorage.setItem("ll_partner_settings_" + partnerDeviceId, JSON.stringify(cachedPartnerSettings));
    } else {
        localStorage.removeItem("ll_partner_settings_" + partnerDeviceId);
    }

    if (state.fwVersion) {
        localStorage.setItem("ll_fw_version_" + myDeviceId, state.fwVersion);
    } else {
        localStorage.removeItem("ll_fw_version_" + myDeviceId);
    }

    if (state.hwType) {
        localStorage.setItem("ll_hwtype_" + myDeviceId, state.hwType);
    } else {
        localStorage.removeItem("ll_hwtype_" + myDeviceId);
    }

    if (state.partnerName) {
        partnerName = state.partnerName;
        localStorage.setItem("ll_name", partnerName);
    }
}

function connectMQTT() {
    const activeUid = getActiveAccountUid();
    if (!activeUid) return;

    const state = ensureAccountMqttClient(activeUid, {
        s: mqtt_server,
        u: mqtt_user,
        p: mqtt_pass,
        id: myDeviceId,
        d: mqtt_delimiter,
        name: partnerName
    });
    if (!state) return;

    syncActiveGlobalsFromAccountState(state, activeUid);
    scheduleUpdatePrompt(state);
    updateStatusUI();
}

// Helper: supplementary status topic (ll_A2_status / ll_B2_status)
function getSupTopic(deviceId) {
    return getTopic(deviceId + "2", "status");
}

function renderStatus(state, dot, text) {
    const lamps = groupLamps(state);
    const offline = lamps.filter(lamp => !lamp.online);
    const pair = lamps.length === 2;
    if (!state.client.connected || !Object.values(state.lamps).some(lamp => lamp.online !== null)) {
        dot.className = "dot connecting";
        text.innerText = "Connecting";
    } else if (!offline.length) {
        dot.className = "dot online";
        text.innerText = pair ? "Both online" : "All online";
    } else if (offline.length === lamps.length) {
        dot.className = "dot offline";
        text.innerText = pair ? "Lamps offline" : "All offline";
    } else if (pair) {
        dot.className = "dot partial";
        text.innerText = offline[0].mine ? "Your lamp offline" : ownerName(state, offline[0].key) + " offline";
    } else {
        dot.className = offline.some(lamp => lamp.mine) ? "dot mine-offline" : "dot partial";
        text.innerText = offline.length === 1 ? "One offline" : offline.length + " offline";
    }
}

function updateStatusUI() {
    const state = currentAccount();
    updateLampOffButton();
    if (!state) return;
    renderStatus(state, document.getElementById("connectionDot"), document.getElementById("connectionText"));
    // Live update popup if it's open
    const popup = document.getElementById("statusPopup");
    if (popup && popup.style.display === "block") {
        updateStatusPopupContent();
    }
}

// Show or hide detailed status popup
function toggleStatusPopup(e) {
    const popup = document.getElementById("statusPopup");

    // If it's already open and the click was on the indicator (not inside the popup itself), close it
    if (popup.style.display === "block" && !popup.contains(e.target)) {
        popup.style.display = "none";
        document.getElementById("statusButton").setAttribute("aria-expanded", "false");
        document.removeEventListener("click", closeStatusPopup);
        return;
    }

    updateStatusPopupContent();
    popup.style.display = "block";
    document.getElementById("statusButton").setAttribute("aria-expanded", "true");

    // Close on click outside
    document.removeEventListener("click", closeStatusPopup);
    setTimeout(() => {
        document.addEventListener("click", closeStatusPopup);
    }, 10);
}

function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function updateStatusPopupContent() {
    const popup = document.getElementById("statusPopup");
    if (!popup || !currentAccount()) return;

    const lamps = groupLamps(currentAccount());
    let html = '<div class="status-popup-content">';
    html += '<h3>Lamp status</h3>';
    lamps.forEach(l => {
        const dotClass = l.online ? 'status-dot-green' : 'status-dot-red';
        const safeName = escapeHtml(l.name);
        const safeNameAttr = safeName.replace(/'/g, "\\'");
        let rowHtml = `<div class="status-lamp-row"`;

        if (!l.online && l.mine) {
            rowHtml += ` onclick="promptRemoveLamp('${l.id}', '${safeNameAttr}')" style="cursor: pointer;" title="Click to remove offline lamp"`;
        }

        rowHtml += `><span class="status-lamp-dot ${dotClass}"></span><span class="status-lamp-name">${safeName}</span>`;

        if (l.online && l.mine) {
            rowHtml += `<button type="button" class="status-touch-btn" onclick="promptToggleTouch('${l.id}', '${safeNameAttr}', event)" aria-label="Toggle touch sensor on ${safeName}" title="Toggle touch sensor"><svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><use href="#i-tap"/></svg></button>`;
        }

        rowHtml += `</div>`;
        html += rowHtml;
    });
    html += '</div>';

    popup.innerHTML = html;
}

function toggleLampTouch(lampId, lampName) {
    const client = mqttClient;
    const isSecondary = lampId === "secondary";
    const name = lampName || (isSecondary ? "My Second Lamp" : "My Lamp");
    if (!client?.connected) {
        showToast("Not connected to the lamp network.", "error");
        return;
    }
    if (isSecondary ? !mySupLampOnline : myLampOnline !== true) {
        showToast(`${name} is offline.`, "error");
        return;
    }

    // Per-lamp TOUCH commands on this owner's
    // color_trigger topic avoids touching the retained connections topic.
    const target = myDeviceId + (isSecondary ? "2" : "");
    client.publish(getTopic(myDeviceId, "color_trigger", target), "TOUCH:" + target, { retain: false, qos: 0 }, err => {
        if (client !== mqttClient) return;
        if (err) showToast("Couldn’t send the touch toggle request.", "error");
        else showToast(`Touch sensor toggle sent to ${name}.`);
    });
}

window.promptToggleTouch = function (lampId, lampName, event) {
    event?.stopPropagation();
    if (confirm(`Toggle the touch sensor on ${lampName}?`)) {
        toggleLampTouch(lampId, lampName);
    }
};

window.promptRemoveLamp = function (lampId, lampName) {
    if (confirm(`Do you wish to remove ${lampName} from your group?`)) {
        let topic = "";
        if (lampId === 'primary') {
            topic = getTopic(myDeviceId, "status");
        } else if (lampId === 'secondary') {
            topic = getSupTopic(myDeviceId);
        }

        if (topic && mqttClient && mqttClient.connected) {
            const account = currentAccount();
            if (lampId === "secondary" && account?.delim === "/" && account.importPair &&
                account.lamps[myDeviceId + "2"]?.modern) {
                // Clear the old retained will first. Removing the scoped status
                // starts watching for a returning 1.x lamp immediately.
                mqttClient.publish("linkedlamp/" + myDeviceId + "2/status", "", { retain: true, qos: 1 });
            }
            mqttClient.publish(topic, "", { retain: true, qos: 1 }, (err) => {
                if (err) console.error("Failed to clear lamp status:", err);
                else console.log(`Cleared status topic: ${topic}`);
            });
        }
    }
};

function closeStatusPopup(e) {
    const popup = document.getElementById("statusPopup");
    const indicator = document.getElementById("statusIndicator");
    if (popup && !indicator.contains(e?.target)) {
        popup.style.display = "none";
        document.getElementById("statusButton").setAttribute("aria-expanded", "false");
        document.removeEventListener("click", closeStatusPopup);
    }
}

// ==========================================================================
// Publishing
// ==========================================================================
let lampOffTimer;

function updateLampOffButton(sent = false) {
    const button = document.getElementById("btnLampOff");
    if (!button) return;
    const label = button.querySelector("span");
    const action = hasMySupLamp ? "Turn off my lamps" : "Turn off my lamp";
    const text = sent ? "Request sent" : action;
    clearTimeout(lampOffTimer);
    button.classList.toggle("sent", sent);
    button.querySelector("use").setAttribute("href", sent ? "#i-check" : "#i-power");
    button.setAttribute("aria-label", text);
    button.title = sent ? "Request sent" : action + " — stop the current signal and resume ambient lighting if enabled";
    if (label && label.textContent !== text) label.textContent = text;
    if (sent) lampOffTimer = setTimeout(updateLampOffButton, 1600);
}

function turnOffMyLamps() {
    const client = mqttClient;
    if (!client?.connected) {
        showToast("Not connected to the lamp network.", "error");
        return;
    }
    if (myLampOnline === false && !mySupLampOnline) {
        showToast(hasMySupLamp ? "Your lamps are offline." : "Your lamp is offline.", "error");
        return;
    }

    // A non-retained OFF command on this owner's color_trigger topic dismisses
    // the active signal without touching lastTapTimestamp or retained sessions.
    for (const topic of ownerTopics(currentAccount(), "color_trigger")) {
        client.publish(topic, "OFF:" + myDeviceId, { retain: false, qos: 0 }, err => {
            if (client !== mqttClient) return;
            if (err) showToast("Couldn’t send the off request.", "error");
            else updateLampOffButton(true);
        });
    }
}

function sendSignal(hexColorOrPreset) {
    // Pause ordinary signals during timed sessions.
    if (activeBreath || pomodoroState.active) {
        showToast(activeBreath ? "Signals are paused while you breathe." : "Signals are paused while Co-Pomodoro is running.");
        return;
    }

    // During Bonfire a signal adds a log.
    if (bonfireState.active) {
        handleAddLogFromUI();
        return;
    }

    if (!mqttClient || !mqttClient.connected) {
        alert("Not connected to your lamp network.");
        return;
    }
    sendAccountSignal(currentAccount(), hexColorOrPreset);
}

// A receipt is tied to one live signal and one account. Capture all known
// recipients (including offline second lamps) before publishing. Continue
// collecting for five seconds even after the first successful delivery.
function sendAccountSignal(state, signal) {
    if (!state?.client.connected) return;
    const payload = signal?.type === "cycle"
        ? "CC:" + signal.colors.map(c => [c.hex.replace("#", ""), c.hold, c.trans].join(",")).join(";")
        : typeof signal === "string" ? signal : signal.color;
    const recipients = groupLamps(state).filter(lamp => !lamp.mine);
    const legacyLamps = recipients.filter(l => !modernLamp(state, l.key)).map(l => l.key);
    const legacy = new Set(legacyLamps.map(key => key[0]));
    const token = (crypto.getRandomValues(new Uint32Array(1))[0] || 1).toString(16).padStart(8, "0");
    const uid = state.uid;
    clearTimeout(state.receipt?.timer);
    const receipt = state.receipt = {
        token, legacy, legacyLamps, waiting: new Set(recipients.map(l => l.key)), delivered: false,
        deadline: Date.now() + 5000, group: isGroup(state)
    };
    if (isActiveAccountUid(uid)) startReadReceiptTracking();
    startGroupReadReceiptTracking(uid);
    receipt.timer = setTimeout(() => {
        if (state.receipt === receipt) state.receipt = null;
    }, 5000);
    if (state.modern) {
        state.client.publish(sharedTopic(state, "colors"), state.myDeviceId + ":" + token + ":" + payload,
            { qos: 0, retain: false });
    }
    for (const id of legacy) {
        state.client.publish(buildAccountTopic(state.delim, state.mqttUser, id, "color_trigger", false),
            payload, { qos: 0, retain: false });
    }
}

function acknowledgeDelivery(state, lamp, token) {
    const receipt = state.receipt;
    if (!receipt || Date.now() > receipt.deadline) return;
    if (token === null ? !receipt.legacy.has(lamp) : receipt.token !== token) return;
    if (token === null) {
        // A legacy settings receipt identifies an owner. Attribute it to a
        // physical lamp only if exactly one of that owner's lamps was legacy.
        const candidates = receipt.legacyLamps.filter(id => id[0] === lamp);
        if (candidates.length === 1) lamp = candidates[0];
    }
    if (!receipt.waiting.has(lamp)) return;
    receipt.waiting.delete(lamp);
    const all = !receipt.waiting.size;
    if (!receipt.delivered || all) {
        const text = all && receipt.group ? "Delivered to all" : "Signal delivered";
        const duration = !all && receipt.group ? Math.max(4000, receipt.deadline - Date.now()) : 4000;
        if (isActiveAccountUid(state.uid)) confirmReadReceipt(text, duration);
        confirmGroupReadReceipt(state.uid, text, duration);
    }
    receipt.delivered = true;
    if (all) {
        clearTimeout(receipt.timer);
        state.receipt = null;
    }
}

function validTimestamp(seconds) {
    return Number.isSafeInteger(seconds) && seconds >= 1000000000 && seconds <= 4294967295;
}

function receiveTime(state, lamp, payload, retained) {
    const fields = payload.split(":");
    if (fields.length !== 7 || !OWNERS.includes(fields[0]) || fields[0] === lamp[0] ||
        !/^[0-9a-f]{8}$/i.test(fields[1]) ||
        fields.slice(2).some(v => !/^(0|[1-9]\d{0,9})$/.test(v) || Number(v) > 4294967295)) return;
    if (lamp[0] === state.myDeviceId) {
        OWNERS.forEach((sender, index) => rememberTap(state, sender, Number(fields[2 + index])));
    } else if (!retained && fields[0] === state.myDeviceId) {
        acknowledgeDelivery(state, lamp, fields[1]);
    }
}

function rememberTap(state, sender, seconds) {
    if (sender === state.myDeviceId || !validTimestamp(seconds) || seconds <= (state.history[sender] || 0)) return;
    state.history[sender] = seconds;
    const settings = state.mySettings;
    settings.lastTapTimestamp = Math.max(settings.lastTapTimestamp || 0, seconds);
    localStorage.setItem("ll_settings_" + state.uid, JSON.stringify(settings));
    updateGroupTileDetails(state.uid, settings);
    if (!isActiveAccountUid(state.uid)) return;
    mySettings.lastTapTimestamp = settings.lastTapTimestamp;
    updateLastReceived(state);
}

function updateLastReceived(state) {
    const label = document.getElementById("lastTapDisplay");
    if (!label) return;
    const timestamp = mySettings.lastTapTimestamp;
    label.innerText = timestamp ? "Last received " + new Date(timestamp * 1000).toLocaleString(undefined, {
        month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit"
    }) : "No signals received yet";
    const button = document.getElementById("tapHistoryButton");
    if (!button) return;
    button.disabled = !isGroup(state);
    button.title = isGroup(state) ? "View by person" : timestamp ? new Date(timestamp * 1000).toLocaleString() : "";
    if (document.getElementById("tapHistory")?.open) showTapHistory();
}

function showTapHistory() {
    const state = currentAccount();
    if (!isGroup(state)) return;
    const list = document.getElementById("tapHistoryList");
    list.replaceChildren();
    for (const id of groupOwners(state)) {
        if (id === state.myDeviceId) continue;
        const row = document.createElement("div");
        const name = document.createElement("dt");
        const time = document.createElement("dd");
        name.textContent = ownerName(state, id);
        time.textContent = state.history[id] ? formatLastTapDate(state.history[id]) : "None yet";
        row.append(name, time);
        list.append(row);
    }
    const dialog = document.getElementById("tapHistory");
    if (!dialog.open) dialog.showModal();
}

function isSubtitleBusy() {
    const sub = document.getElementById("signalSubtitle");
    if (!sub) return false;
    return pendingReadReceipt ||
        Boolean(signalStatusTimer) ||
        Boolean(readReceiptTimeout) ||
        sub.classList.contains("receipt-pending") ||
        sub.classList.contains("receipt-confirmed");
}

function showSignalStatus() {
    const sub = document.getElementById("signalSubtitle");

    // Clear any existing timers
    if (signalStatusTimer) {
        clearTimeout(signalStatusTimer);
        signalStatusTimer = null;
    }
    if (readReceiptTimeout) {
        clearTimeout(readReceiptTimeout);
        readReceiptTimeout = null;
    }

    if (sub) {
        sub.innerText = "Sending...";
        sub.classList.remove("receipt-confirmed");
        sub.classList.add("receipt-pending");
    }
}

function startReadReceiptTracking() {
    pendingReadReceipt = true;
    showSignalStatus();

    // Timeout: if no confirmation within 5 seconds, reset to default text
    if (readReceiptTimeout) clearTimeout(readReceiptTimeout);
    readReceiptTimeout = setTimeout(() => {
        readReceiptTimeout = null;
        if (pendingReadReceipt) {
            pendingReadReceipt = false;
            resetSignalSubtitle();
        }
    }, 5000);
}

function confirmReadReceipt(text, duration = 4000) {
    pendingReadReceipt = false;
    if (readReceiptTimeout) {
        clearTimeout(readReceiptTimeout);
        readReceiptTimeout = null;
    }

    const sub = document.getElementById("signalSubtitle");
    if (sub) {
        sub.innerText = text;
        sub.classList.remove("receipt-pending");
        sub.classList.add("receipt-confirmed");
    }

    if (signalStatusTimer) clearTimeout(signalStatusTimer);
    signalStatusTimer = setTimeout(() => {
        signalStatusTimer = null;
        resetSignalSubtitle();
    }, duration);

}

function resetSignalSubtitle() {
    if (signalStatusTimer) {
        clearTimeout(signalStatusTimer);
        signalStatusTimer = null;
    }
    if (readReceiptTimeout) {
        clearTimeout(readReceiptTimeout);
        readReceiptTimeout = null;
    }
    pendingReadReceipt = false;

    const sub = document.getElementById("signalSubtitle");
    if (sub) {
        sub.classList.remove("receipt-pending", "receipt-confirmed");
        sub.innerText = signalLabel();
    }
}

function publishSettings() {
    const activeUid = localStorage.getItem("ll_uid");
    const payload = JSON.stringify(mySettings);
    if (activeUid) localStorage.setItem("ll_settings_" + activeUid, payload);
    localStorage.setItem("ll_settings_" + myDeviceId, payload);

    const activeState = activeUid ? backgroundMqttClients[activeUid] : null;
    if (activeState) {
        activeState.mySettings = { ...mySettings };
        updateGroupTileDetails(activeUid, activeState.mySettings);
    }

    if (!mqttClient || !mqttClient.connected) return;

    setSelfPublishingForState(activeState, true);

    for (const topic of ownerTopics(activeState, "settings")) {
        const updated = { ...mySettings };
        if (topic.startsWith(mqtt_user + "/linkedlamp/") ||
            (mqtt_delimiter === "_" && activeState && modernLamp(activeState, myDeviceId))) {
            delete updated.lastTapTimestamp;
            if (parseSemVer(updated.fwVersion).major < 2) delete updated.fwVersion;
        } else if (parseSemVer(updated.fwVersion).major >= 2) {
            delete updated.fwVersion;
        }
        mqttClient.publish(topic, JSON.stringify(updated), { retain: true, qos: 1 }, err => {
            if (err) console.error("Failed to publish settings:", err);
        });
    }

    // Clear the flag shortly after publishing so we can receive external updates again
    if (activeState) {
        activeState.selfPublishResetTimer = setTimeout(() => {
            activeState.selfPublishResetTimer = null;
            activeState.isSelfPublishingUi = false;
        }, 1000);
    }
}

function loadSharedPresets(uid) {
    const latest = new Map();
    try {
        const records = JSON.parse(localStorage.getItem("ll_shared_presets_" + uid));
        if (Array.isArray(records)) PresetSharing.merge(latest, records);
    } catch (e) {
        console.warn("Could not load shared presets", e);
    }
    return latest;
}

function applyAccountPresets(state, list) {
    // Always reconcile against our own order, regardless of arrival order.
    state.personalPresets = list;
    const next = PresetSharing.apply(list, state.sharedPresets, state.myDeviceId);
    const payload = JSON.stringify(next);
    state.presets = next;
    localStorage.setItem("ll_presets_" + state.uid, payload);
    updateGroupTilePresets(state.uid, next);
    if (isActiveAccountUid(state.uid)) {
        localStorage.setItem("ll_presets_" + state.myDeviceId, payload);
        if (JSON.stringify(presets) !== payload) {
            presets = next.slice();
            renderPresets();
        }
    }
}

function cacheSharedPresets(state) {
    localStorage.setItem("ll_shared_presets_" + state.uid, JSON.stringify([...state.sharedPresets.values()]));
}

function markPresetsMigrated(state) {
    const sync = state.presetSync;
    if (!sync || sync.combined) return;
    sync.combined = true;
    clearTimeout(sync.timer);
    if (sync.reading) state.client.unsubscribe(sync.reading);
    sync.reading = null;
    sync.receiveLegacy = null;
    if (sync.filterPending) sync.tryFeedFilter();
    localStorage.setItem("ll_preset_format_" + state.uid, "2");
}

function receivePresets(state, owner, data) {
    const snapshot = PresetSharing.unpack(data);
    const sync = state.presetSync;
    if (!snapshot || !sync) return;
    if (snapshot.legacy) {
        sync.legacy.set(owner, snapshot.list.filter(item => item.shared));
        schedulePresetMigration(state);
    } else {
        if (PresetSharing.merge(state.sharedPresets, snapshot.shared)) cacheSharedPresets(state);
        markPresetsMigrated(state);
    }
    // An old personal list can arrive after the other side has upgraded.
    // Recover missing entries without overriding any recorded deletions.
    if (sync.combined && PresetSharing.recoverLegacy(state.sharedPresets, sync.legacy)) cacheSharedPresets(state);
    applyAccountPresets(state, owner === state.myDeviceId ? snapshot.list : state.personalPresets);
}

function presetMigrationPending(state) {
    const sync = state.presetSync;
    return sync && !sync.combined && (sync.reading || sync.timer);
}

// The first upgraded client imports both authors' revisions, including deletes.
// A combined document already carries that history. Never write the old feeds.
function schedulePresetMigration(state) {
    const sync = state.presetSync;
    if (!sync.ready || sync.combined || sync.reading || sync.timer) return;
    if (!state.sharedPresets.size && ![...sync.legacy.values()].some(list => list.length)) return;

    const authors = ["A", "B"];
    const client = state.client;
    function readNext() {
        if (state.presetSync !== sync || !client.connected) return;
        clearTimeout(sync.timer);
        sync.timer = null;
        if (sync.reading) {
            client.unsubscribe(sync.reading);
            sync.reading = null;
            sync.receiveLegacy = null;
        }
        if (sync.combined) return;
        const author = authors.shift();
        if (!author) {
            if (sync.filterPending) sync.tryFeedFilter();
            PresetSharing.recoverLegacy(state.sharedPresets, sync.legacy);
            cacheSharedPresets(state);
            applyAccountPresets(state, state.personalPresets);
            publishPresets(state, state.presets);
            return;
        }
        // Read one temporary topic at a time for brokers with tight limits.
        const topic = buildAccountTopic(state.delim, state.mqttUser, author, "shared_presets", false);
        sync.reading = topic;
        sync.receiveLegacy = msg => {
            try {
                const records = JSON.parse(msg);
                if (Array.isArray(records)) {
                    PresetSharing.merge(state.sharedPresets, records.filter(r => r?.by === author));
                }
            } catch (e) {
                console.warn("Invalid legacy preset data", e);
            }
            readNext();
        };
        client.subscribe(topic, { qos: 1 }, (err, granted) => {
            if (state.presetSync !== sync || sync.reading !== topic) return;
            if (err || granted?.[0]?.qos === 128) readNext();
            // MQTT has no notification for an empty retained topic.
            else sync.timer = setTimeout(readNext, 1500);
        });
    }
    // Let both regular retained snapshots arrive before trying legacy feeds.
    sync.timer = setTimeout(readNext, 500);
}

// An edit and its new position are committed in the same retained publish.
function publishPresets(state, list, change = null) {
    if (!change) applyAccountPresets(state, list);
    if (!state.client.connected) return;
    const snapshot = PresetSharing.pack(list, state.sharedPresets, change);
    const topic = buildAccountTopic(state.delim, state.mqttUser, state.myDeviceId, "presets", state.modern);
    state.client.publish(topic, JSON.stringify(snapshot), { retain: true, qos: 1 }, err => {
        if (backgroundMqttClients[state.uid] !== state) return;
        const active = isActiveAccountUid(state.uid);
        if (change) {
            state.pendingPreset = false;
            if (active) setPresetSaving(false);
        }
        if (err) {
            if (active) showToast("Could not sync your signal list.", "error");
            return;
        }
        markPresetsMigrated(state);
        if (!change) return;
        if (PresetSharing.merge(state.sharedPresets, [change])) cacheSharedPresets(state);
        const latest = state.sharedPresets.get(change.id);
        if (latest?.revision !== change.revision || latest.by !== change.by) {
            if (active) showToast("This signal changed on another device. Please reopen it.", "error");
            return;
        }
        applyAccountPresets(state, list);
        if (active) closePresetModal();
    });
}

function applySettingsToUI() {
    // Brightness slider interface mappings
    const map = [
        ["dayBrightness", "dayBright", "%", true],
        ["nightBrightness", "nightBright", "%", true]
    ];
    map.forEach(m => {
        const slider = document.getElementById(m[0]);
        const label = document.getElementById(m[0] + "Val");
        if (slider && label) {
            slider.value = mySettings[m[1]];
            label.innerText = formatSliderVal(mySettings[m[1]], m[2], m[3]);
            slider.dispatchEvent(new Event("input"));
        }
    });

    // Durations
    const dd = document.getElementById("dayDurationDisplay");
    if (dd) dd.innerText = mySettings.dayTimeMin + " min";
    const nd = document.getElementById("nightDurationDisplay");
    if (nd) nd.innerText = mySettings.nightTimeMin + " min";

    // Color Pickers
    if (mainColorPicker) mainColorPicker.color.hexString = mySettings.defaultColor;
    document.getElementById("colorPreview").style.borderLeft = `8px solid ${mySettings.defaultColor}`;
    document.getElementById("colorPreview").style.backgroundColor = mySettings.defaultColor;
    updateMainButton(mySettings.defaultColor);

    // Night Toggle
    const nightToggle = document.getElementById("nightModeToggle");
    const nightSection = document.getElementById("nightSettings");
    if (nightToggle && nightSection) {
        nightToggle.checked = mySettings.nightMode;
        nightSection.classList.toggle("hidden", !mySettings.nightMode);
    }

    // Ambient Toggle & mode pill
    const ambToggle = document.getElementById("ambientModeToggle");
    if (ambToggle) {
        ambToggle.checked = mySettings.ambientMode;
    }
    updateAmbientPill();

    // Bonfire Toggle
    const bonfireToggle = document.getElementById("bonfireToggle");
    if (bonfireToggle) {
        bonfireToggle.checked = bonfireState.active;
    }

    updateLastReceived(currentAccount());

    updateTimeDisplay("nightStartDisplay", mySettings.nightStart || "22:00");
    updateTimeDisplay("nightEndDisplay", mySettings.nightEnd || "08:00");

    // Timezone
    const sel = document.getElementById("timezoneSelect");
    if (sel) sel.value = mySettings.timezone;

    // Firmware Version & Beta Program UI
    updateFirmwareUI();
    updateSkySaveState();
}

function handleBetaTesterToggle(isChecked) {
    localStorage.setItem("ll_beta_tester", isChecked ? "true" : "false");
    const activeUid = localStorage.getItem("ll_uid");
    if (activeUid) {
        localStorage.setItem("ll_beta_tester_" + activeUid, isChecked ? "true" : "false");
    }
    const initToggle = document.getElementById("betaTesterInitToggle");
    if (initToggle) initToggle.checked = isChecked;
    updateFirmwareUI();
}

function parseSemVer(v) {
    if (!v) return { major: 0, minor: 0, patch: 0, isBeta: false, beta: null };
    const clean = String(v).trim().replace(/^v/i, "");
    const [base, betaPart] = clean.split("-");
    const parts = (base || "").split(".").map(Number);
    let betaNum = null;
    if (betaPart && betaPart.startsWith("beta.")) {
        betaNum = parseInt(betaPart.replace("beta.", ""), 10) || 0;
    }
    return {
        major: parts[0] || 0,
        minor: parts[1] || 0,
        patch: parts[2] || 0,
        isBeta: betaPart !== undefined,
        beta: betaNum
    };
}

function compareVersions(v1, v2) {
    const a = parseSemVer(v1);
    const b = parseSemVer(v2);

    if (a.major !== b.major) return a.major > b.major ? 1 : -1;
    if (a.minor !== b.minor) return a.minor > b.minor ? 1 : -1;
    if (a.patch !== b.patch) return a.patch > b.patch ? 1 : -1;

    // Same base (M.m.p): Stable > Beta
    if (!a.isBeta && b.isBeta) return 1;  // 1.2.4 > 1.2.4-beta.5
    if (a.isBeta && !b.isBeta) return -1; // 1.2.4-beta.5 < 1.2.4
    if (a.isBeta && b.isBeta) {
        if (a.beta !== b.beta) return a.beta > b.beta ? 1 : -1;
    }
    return 0;
}

function firmwareChannel(uid) {
    const versions = window.LINKED_LAMP_VERSIONS || { stable: "2.0.0", beta: null };
    const preference = uid ? localStorage.getItem("ll_beta_tester_" + uid) : null;
    const isBetaTester = (preference ?? localStorage.getItem("ll_beta_tester")) === "true";
    const targetVersion = isBetaTester && versions.beta && compareVersions(versions.beta, versions.stable) > 0
        ? versions.beta : versions.stable;
    return { isBetaTester, targetVersion };
}

function openGroupSetup() {
    const state = currentAccount();
    if (!state) return;
    const select = document.getElementById("groupMember");
    select.replaceChildren();
    for (const id of OWNERS) {
        if (id === state.myDeviceId) continue;
        const name = state.members[id]?.ownerName;
        select.add(new Option(id + (name ? " · " + name : ""), id));
    }
    select.value = OWNERS.find(id => id !== state.myDeviceId && !state.lamps[id] && !state.members[id]) || select.value;
    document.getElementById("groupSetup").showModal();
}

async function copyMemberLink() {
    const id = document.getElementById("groupMember").value;
    if (!validOwner(id) || id === myDeviceId) return;
    const uid = encodeUID(mqtt_server, mqtt_user, mqtt_pass, id, mqtt_delimiter);
    const link = new URL(window.location.pathname, window.location.origin);
    link.hash = "uid=" + uid;
    try {
        await navigator.clipboard.writeText(link.href);
        document.getElementById("groupSetup").close();
        showToast("Copied the dashboard link for lamp " + id + ".");
    } catch {
        window.prompt("Copy this private dashboard link", link.href);
    }
}

function needsUpgrade(state) {
    const own = Object.entries(state.lamps).filter(([id]) => id[0] === state.myDeviceId);
    if (own.length) return own.some(([, lamp]) => !lamp.modern);
    return !!state.members[state.myDeviceId] && !state.modernSettings.has(state.myDeviceId);
}

function outdatedLamps(state, target) {
    return Object.entries(state.lamps).filter(([id, lamp]) =>
        id[0] === state.myDeviceId && (!lamp.modern || (lamp.version && compareVersions(target, lamp.version) > 0)));
}

function scheduleUpdatePrompt(state) {
    const dialog = document.getElementById("upgradePrompt");
    if (!dialog || !isActiveAccountUid(state.uid)) return;
    const { targetVersion } = firmwareChannel(state.uid);
    const pending = () => needsUpgrade(state) || outdatedLamps(state, targetVersion).length > 0;
    if (!pending()) {
        clearTimeout(state.promptTimer);
        state.promptTimer = null;
        if (dialog.open) dialog.close();
        return;
    }
    if (state.prompted || state.promptTimer) return;
    state.promptTimer = setTimeout(() => {
        state.promptTimer = null;
        if (!isActiveAccountUid(state.uid) || !pending() || !state.client.connected) return;
        const name = document.getElementById("upgradeGroup");
        if (name) {
            name.textContent = state.displayName || accountTitle({ name: state.partnerName });
            document.getElementById("upgradeVersion").textContent = "v" + targetVersion;
            document.getElementById("upgradeAccess").hidden = state.delim !== "/" || !needsUpgrade(state);
        }
        state.prompted = true;
        dialog.showModal();
    }, 1200);
}

function updateFirmwareUI() {
    const { isBetaTester, targetVersion } = firmwareChannel(localStorage.getItem("ll_uid"));
    const initToggle = document.getElementById("betaTesterInitToggle");
    if (initToggle) initToggle.checked = isBetaTester;

    // Check if the lamp has reported a firmware version.
    // If no firmware version is reported by the lamp (e.g. running older unversioned firmware),
    // it is NOT up to date and must show the update button!
    const account = currentAccount();
    const reportedFw = account?.lamps[myDeviceId]?.version || mySettings.fwVersion || localStorage.getItem("ll_fw_version_" + myDeviceId);
    const updateAvailable = (account && (needsUpgrade(account) || outdatedLamps(account, targetVersion).length)) ||
        !reportedFw || compareVersions(targetVersion, reportedFw) > 0;

    const updateCard = document.getElementById("firmwareUpdateCard");
    const updateBtn = document.getElementById("btnCheckUpdate");
    const fwFooterText = document.getElementById("fwVersionFooterText");

    if (updateAvailable) {
        if (updateCard) updateCard.style.display = "block";
        if (updateBtn) {
            updateBtn.innerHTML = `<svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><use href="#i-system_update"/></svg> Update to v${targetVersion}${targetVersion.includes("beta") ? " (Beta)" : ""}`;
            updateBtn.onclick = () => triggerUpdate(targetVersion);
        }
        if (fwFooterText) fwFooterText.style.display = "none";
    } else {
        // Fully updated: Hide update button!
        if (updateCard) updateCard.style.display = "none";
        // Show light small text at the bottom of settings page
        if (fwFooterText) {
            fwFooterText.style.display = "block";
            fwFooterText.textContent = `Firmware v${reportedFw} (Up to date)`;
        }
    }
}

function triggerUpdate(targetVersion = firmwareChannel(getActiveAccountUid()).targetVersion) {
    const state = currentAccount();
    let targets = ownerTopics(state, "color_trigger");
    if (state) {
        const old = outdatedLamps(state, targetVersion);
        if (old.length && old.every(([, lamp]) => !lamp.online)) {
            alert("Bring the lamp that needs an update online first, then try again.");
            return;
        }
        if (state.delim === "/" && needsUpgrade(state) && (state.legacyOnly || state.presetSync?.scopedReady === false)) {
            alert("Allow access to " + state.mqttUser + "/linkedlamp/# and reload the dashboard before upgrading.");
            return;
        }
        if (old.length) {
            targets = [...new Set(old.filter(([, lamp]) => lamp.online)
                .map(([id]) => lampTopic(state, state.myDeviceId, "color_trigger", id)))];
        }
    }
    const versionLabel = targetVersion ? ` to v${targetVersion}` : "";
    if (!confirm(`Push a firmware update${versionLabel} to your lamp? It will restart briefly.`)) return;
    if (mqttClient && mqttClient.connected) {
        // Enforce HTTPS and authorized domain for OTA endpoint
        let otaUrl = "https://www.linkedlamp.com/";
        try {
            if (window.location.protocol === "https:" && (window.location.hostname.includes("linkedlamp.com") || window.location.hostname.includes("github.io"))) {
                otaUrl = new URL("../", window.location.href).href;
            }
        } catch (e) { }

        // Existing firmware appends flash/firmware[-neo].bin to this base.
        // Let each lamp choose its own hardware image, including mixed pairs.
        if (targetVersion && targetVersion.includes("beta")) {
            otaUrl += (otaUrl.includes("?") ? "&" : "?") + "beta=1";
        }

        for (const topic of targets) mqttClient.publish(topic, "OTA:" + otaUrl, { retain: false, qos: 0 });
        alert("Update sent. Keep your lamps powered on for up to 5 minutes while they restart.");

        // Stay connected while each lamp restarts and announces its new status.
        document.getElementById("upgradePrompt")?.close();
    } else {
        alert("Not connected to your lamp network.");
    }
}

// ==========================================================================
// Tab Navigation
// ==========================================================================
function goToAppHome() {
    // Without credentials the connection screen is already home.
    if (!mqtt_server || !mqtt_user || !mqtt_pass) return;

    closeStatusPopup();
    document.getElementById("missingCredentialsModal").style.display = "none";
    isGroupsEditMode = false;
    document.getElementById("inlineAddGroupSection").style.display = "none";

    // A starred group controls startup only. Home never switches accounts.
    switchTab(loadAccounts()?.length > 1 ? "groups" : "partner");
}

function switchTab(tabId) {
    // Reset scroll position of the content area to the top instantly (bypassing smooth scroll conflicts)
    const contentArea = document.querySelector(".content-area");
    if (contentArea) {
        const prevBehavior = contentArea.style.scrollBehavior;
        contentArea.style.scrollBehavior = "auto";
        contentArea.scrollTop = 0;
        contentArea.offsetHeight; // Force layout reflow
        contentArea.style.scrollBehavior = prevBehavior;
    }

    document.querySelectorAll(".view").forEach(v => v.classList.remove("active"));
    document.getElementById("view-" + tabId).classList.add("active");

    const bottomNav = document.querySelector(".bottom-nav");
    const appHeader = document.querySelector(".app-header");

    if (tabId === "groups") {
        if (bottomNav) bottomNav.style.display = "none";
        if (appHeader) appHeader.style.display = "none";
        renderGroupsPage();
    } else {
        if (bottomNav) bottomNav.style.display = "flex";
        if (appHeader) appHeader.style.display = "flex";
        document.getElementById("navSend").classList.toggle("active", tabId === "partner");
        document.getElementById("navSettings").classList.toggle("active", tabId === "settings");
        bottomNav.querySelectorAll(".nav-item").forEach(button => {
            if (button.classList.contains("active")) button.setAttribute("aria-current", "page");
            else button.removeAttribute("aria-current");
        });
        document.getElementById("pageTitle").innerText = tabId === "partner" ? getPartnerPageTitle() : "Lamp Settings";
        if (tabId === "partner") {
            setDashboardSignalsMode('signals');
        }
        if (tabId === "settings") {
            updateFirmwareUI();
        }
    }
}

// ==========================================================================
// Color Pickers
// ==========================================================================
function initColorPickers() {
    // Main default-color picker (settings tab)
    mainColorPicker = new iro.ColorPicker("#colorPickerContainer", {
        width: 200,
        color: mySettings.defaultColor,
        borderWidth: 1,
        borderColor: "#fff",
        layout: [
            { component: iro.ui.Wheel, options: {} },
            { component: iro.ui.Slider, options: { sliderType: "value" } }
        ]
    });

    mainColorPicker.on("color:change", (color) => {
        const hex = color.hexString;
        console.log("Color selected:", hex);
        document.getElementById("colorPreview").style.borderLeft = `8px solid ${hex}`;
        document.getElementById("colorPreview").style.backgroundColor = hex;
        updateMainButton(hex);
        mySettings.defaultColor = hex;
    });

    // Debounce MQTT publish while user drags
    let publishTimer;
    mainColorPicker.on("input:end", () => {
        clearTimeout(publishTimer);
        publishTimer = setTimeout(publishSettings, 400);
    });

    // Preset color picker (modal — single color mode)
    presetColorPicker = new iro.ColorPicker("#presetColorPickerContainer", {
        width: 220,
        color: "#ffffff",
        borderWidth: 1,
        borderColor: "#ccc",
        layout: [{ component: iro.ui.Wheel, options: {} }]
    });

    // Ambient color picker is lazily initialized inside selectAmbientMode() / openAmbientSettingsModal()

    // Set initial preview
    document.getElementById("colorPreview").style.borderLeft = `8px solid ${mySettings.defaultColor}`;
    document.getElementById("colorPreview").style.backgroundColor = mySettings.defaultColor;
    updateMainButton(mySettings.defaultColor);

    // Bind main send button
    document.getElementById("btnMainSignal").onclick = () => {
        sendSignal(mySettings.defaultColor);
        if (!matchMedia("(prefers-reduced-motion: reduce)").matches) document.querySelector("#btnMainSignal .lamp").animate(
            [{ transform: "scale(.96)" }, { transform: "scale(1)" }], { duration: 240, easing: "ease-out" }
        );
    };
}

// ==========================================================================
// Cycle Color Picker (lazy-init for cycle mode)
// ==========================================================================
function ensureCycleColorPicker() {
    if (cycleColorPicker) return;
    cycleColorPicker = new iro.ColorPicker("#cycleColorPickerContainer", {
        width: 200,
        color: "#ffffff",
        borderWidth: 1,
        borderColor: "#ccc",
        layout: [{ component: iro.ui.Wheel, options: {} }]
    });

    cycleColorPicker.on("color:change", (color) => {
        if (selectedCycleIndex >= 0 && selectedCycleIndex < cycleColorEntries.length) {
            cycleColorEntries[selectedCycleIndex].hex = color.hexString;
            // Update just the dot and hex label for the selected entry
            const entry = document.querySelectorAll('.color-entry')[selectedCycleIndex];
            if (entry) {
                const dot = entry.querySelector('.color-entry-dot');
                const hexLabel = entry.querySelector('.color-entry-hex');
                if (dot) dot.style.backgroundColor = color.hexString;
                if (hexLabel) hexLabel.innerText = color.hexString;
            }
        }
    });
}

function updateMainButton(hex) {
    document.getElementById("btnMainSignal").style.setProperty("--lamp-color", hex);
    document.querySelector("#lampShapeField .lamp").style.color = hex;
}

// ==========================================================================
// Settings Sliders & Durations
// ==========================================================================
function initSliders() {
    bindSlider("dayBrightness", "dayBright", "%", true);
    bindSlider("nightBrightness", "nightBright", "%", true);
}

function initDurationPickers() {
    // Init display values
    document.getElementById("dayDurationDisplay").innerText = mySettings.dayTimeMin + " min";
    document.getElementById("nightDurationDisplay").innerText = mySettings.nightTimeMin + " min";

    document.getElementById("btnDayDuration").onclick = () => openTimePicker("dayDuration");
    document.getElementById("btnNightDuration").onclick = () => openTimePicker("nightDuration");
}

function bindSlider(sliderId, settingKey, suffix, isPercent) {
    const slider = document.getElementById(sliderId);
    const label = document.getElementById(sliderId + "Val");
    if (!slider || !label) return;

    slider.value = mySettings[settingKey];
    label.innerText = formatSliderVal(mySettings[settingKey], suffix, isPercent);

    const updateSliderBg = () => {
        const min = Number(slider.min) || 0;
        const max = Number(slider.max) || 100;
        const val = Number(slider.value);
        const percent = ((val - min) / (max - min)) * 100;
        slider.style.background = `linear-gradient(to right, var(--accent) ${percent}%, var(--track) ${percent}%)`;
    };

    updateSliderBg();

    slider.oninput = () => {
        label.innerText = formatSliderVal(parseInt(slider.value), suffix, isPercent);
        updateSliderBg();
    };
    slider.onchange = () => {
        mySettings[settingKey] = parseInt(slider.value);
        publishSettings();
    };
}

function formatSliderVal(val, suffix, isPercent) {
    return isPercent ? Math.round((val / 255) * 100) + suffix : val + suffix;
}

// ==========================================================================
// Ambient Lighting Modes & Modal
// ==========================================================================
const AMBIENT_MODES = {
    SOLID: {
        label: "Solid Color",
        icon: "palette",
        desc: "A constant glow in a color of your choice."
    },
    FIRE: {
        label: "Fireplace",
        icon: "local_fire_department",
        desc: "Warm, flickering campfire glow."
    },
    BREATH: {
        label: "Breathe",
        icon: "air",
        desc: "A soft lavender glow that slowly rises and falls."
    },
    LAVA: {
        label: "Lava Lamp",
        icon: "bubble_chart",
        desc: "Drifts between coral and amber over about a minute."
    },
    RAIN: {
        label: "Rain",
        icon: "water_drop",
        desc: "Dim slate blue with an occasional soft flicker."
    },
    AURORA: {
        label: "Aurora",
        icon: "waves",
        desc: "Slowly shifts through greens, teals, and violets."
    },
    SKY: {
        label: "Living Sky",
        icon: "wb_twilight",
        desc: "Follow the clear sky over a place you choose, from sunrise to deep blue night."
    }
};

let selectedAmbientModeCode = "SOLID";
let skyDraft = null;
let skyEditor = null;

function getAmbientModeCode(val) {
    if (!val) return "SOLID";
    const v = String(val).trim().toUpperCase();
    return Object.hasOwn(AMBIENT_MODES, v) ? v : "SOLID";
}

function updateAmbientPill() {
    const pill = document.getElementById("btnAmbientModePill");
    const icon = document.getElementById("ambientPillIcon");

    if (!pill) return;

    if (!mySettings.ambientMode) {
        pill.style.display = "none";
        return;
    }

    pill.style.display = "inline-flex";
    const modeCode = getAmbientModeCode(mySettings.ambientColor);
    const modeInfo = AMBIENT_MODES[modeCode] || AMBIENT_MODES.SOLID;

    pill.title = modeInfo.label;

    if (modeCode === "SOLID") {
        const hex = mySettings.ambientColor && mySettings.ambientColor.startsWith("#")
            ? mySettings.ambientColor
            : "#FFAA00";
        pill.classList.remove("mode-animated");
        pill.classList.add("mode-solid");
        pill.style.backgroundColor = hex;
        if (icon) {
            icon.style.display = "none";
            icon.textContent = "";
        }
    } else {
        pill.classList.remove("mode-solid");
        pill.classList.add("mode-animated");
        pill.style.backgroundColor = "";
        if (icon) {
            icon.style.display = "inline-block";
            icon.innerHTML = uiIcon(modeInfo.icon);
        }
    }
}

function initAmbientToggle() {
    const toggle = document.getElementById("ambientModeToggle");
    if (!toggle) return;

    toggle.checked = mySettings.ambientMode;
    updateAmbientPill();

    toggle.onchange = () => {
        mySettings.ambientMode = toggle.checked;
        updateAmbientPill();
        publishSettings();
    };
}

function updateSkySaveState() {
    if (!skyEditor) return;
    document.getElementById("saveAmbient").disabled = !skyDraft;
}

async function selectAmbientMode(code) {
    selectedAmbientModeCode = code;
    skyEditor?.abort();
    skyEditor = null;
    LampScenes.stopAmbient();
    const canvas = document.getElementById("ambientCanvas");
    const save = document.getElementById("saveAmbient");
    canvas.hidden = code === "SKY";
    save.disabled = code === "SKY";
    document.getElementById("skySettings").hidden = code !== "SKY";

    // Update active tile in grid
    const tiles = document.querySelectorAll(".ambient-mode-tile");
    tiles.forEach(tile => {
        const isCurrent = tile.id.toLowerCase().includes(code.toLowerCase()) || 
                          (code === "SOLID" && tile.id === "ambientTileSolid");
        tile.classList.toggle("active", isCurrent);
        tile.setAttribute("aria-pressed", String(isCurrent));
    });

    const pickerContainer = document.getElementById("ambientColorPickerContainer");
    const descContainer = document.getElementById("ambientModeDescContainer");
    const descText = document.getElementById("ambientModeDesc");

    if (code === "SOLID") {
        if (descContainer) descContainer.style.display = "none";
        if (pickerContainer) pickerContainer.style.display = "flex";

        // Retrieve last saved solid color or fallback
        const lastSolid = localStorage.getItem("ll_ambient_solid_" + myDeviceId) ||
                          (mySettings.ambientColor && mySettings.ambientColor.startsWith("#") ? mySettings.ambientColor : "#FFAA00");

        if (!ambientColorPicker) {
            ambientColorPicker = new iro.ColorPicker("#ambientIroWheelMount", {
                width: 220,
                color: lastSolid,
                borderWidth: 1,
                borderColor: "#fff",
                layout: [
                    { component: iro.ui.Wheel, options: {} },
                    { component: iro.ui.Slider, options: { sliderType: "value" } }
                ]
            });
        } else {
            ambientColorPicker.color.hexString = lastSolid;
        }
    } else {
        if (pickerContainer) pickerContainer.style.display = "none";
        if (descContainer) descContainer.style.display = "flex";
        if (descText && AMBIENT_MODES[code]) {
            descText.textContent = AMBIENT_MODES[code].desc;
        }

        if (code !== "SKY") {
            LampScenes.startAmbient(code);
            return;
        }

        const input = document.getElementById("skyLocation");
        const status = document.getElementById("skyStatus");
        const saved = skyDraft;
        input.value = saved?.skyLocation || "";
        status.textContent = "Loading city search…";
        skyDraft = null;
        const controller = skyEditor = new AbortController();
        updateSkySaveState();
        try {
            const sky = await import("./living-sky.js?v=2");
            if (controller.signal.aborted) return;
            sky.openPicker(saved, controller.signal, place => {
                skyDraft = place;
                updateSkySaveState();
                canvas.hidden = !place;
                if (place) LampScenes.startAmbient("SKY", () => sky.skyAt(Date.now(), place));
                else LampScenes.stopAmbient();
            });
        } catch (error) {
            if (!controller.signal.aborted) status.textContent = location.protocol === "file:"
                ? "Open the dashboard over HTTP or HTTPS to load city search."
                : "Couldn’t load Living Sky. Refresh the dashboard to retry.";
        }
    }
}

function openAmbientSettingsModal() {
    const { skyLocation, skyLatitude, skyLongitude } = mySettings;
    skyDraft = skyLocation ? { skyLocation, skyLatitude, skyLongitude } : null;
    const modal = document.getElementById("ambientSettingsModal");
    if (modal) modal.style.display = "block";

    const currentCode = getAmbientModeCode(mySettings.ambientColor);
    selectAmbientMode(currentCode);
}

function closeAmbientSettingsModal() {
    skyEditor?.abort();
    skyEditor = null;
    skyDraft = null;
    LampScenes.stopAmbient();

    const modal = document.getElementById("ambientSettingsModal");
    if (modal) modal.style.display = "none";
}

function saveAmbientSettings() {
    if (document.getElementById("saveAmbient").disabled) return;
    if (selectedAmbientModeCode === "SKY") Object.assign(mySettings, skyDraft);
    if (selectedAmbientModeCode === "SOLID") {
        const chosenHex = ambientColorPicker ? ambientColorPicker.color.hexString.toUpperCase() : "#FFAA00";
        mySettings.ambientColor = chosenHex;
        localStorage.setItem("ll_ambient_solid_" + myDeviceId, chosenHex);
    } else {
        mySettings.ambientColor = selectedAmbientModeCode;
    }

    updateAmbientPill();
    publishSettings();
    closeAmbientSettingsModal();
}

// ==========================================================================
// Night Mode Toggle
// ==========================================================================
function initNightToggle() {
    const toggle = document.getElementById("nightModeToggle");
    const section = document.getElementById("nightSettings");

    toggle.checked = mySettings.nightMode;
    if (mySettings.nightMode) section.classList.remove("hidden");

    toggle.onchange = () => {
        mySettings.nightMode = toggle.checked;
        section.classList.toggle("hidden", !toggle.checked);
        publishSettings();
    };

    // Time picker updates
    updateTimeDisplay("nightStartDisplay", mySettings.nightStart || "22:00");
    updateTimeDisplay("nightEndDisplay", mySettings.nightEnd || "08:00");

    document.getElementById("btnStartTime").onclick = () => openTimePicker("start");
    document.getElementById("btnEndTime").onclick = () => openTimePicker("end");
}

function updateTimeDisplay(elementId, time24) {
    const el = document.getElementById(elementId);
    if (!el) return;
    const parts = time24.split(":");
    let h = parseInt(parts[0]);
    const m = parts[1];
    const ampm = h >= 12 ? "PM" : "AM";
    if (h === 0) h = 12;
    if (h > 12) h -= 12;
    el.innerText = `${h}:${m} ${ampm}`;
}

// ==========================================================================
// Time & Duration Picker Modal Logic
// ==========================================================================
let editingTimeTarget = null; // 'start', 'end', 'dayDuration', 'nightDuration'
let currentPickerMode = 'hour'; // 'hour', 'minute', or 'duration'
let tpTempHour24 = 0;
let tpTempMinute = 0;
let tpTempDuration = 5;

function openTimePicker(target) {
    editingTimeTarget = target;

    const isDuration = (target === 'dayDuration' || target === 'nightDuration');
    currentPickerMode = isDuration ? 'duration' : 'hour';

    document.getElementById("timeDisplayGroup").style.display = isDuration ? "none" : "flex";
    document.getElementById("durationDisplayGroup").style.display = isDuration ? "flex" : "none";

    document.getElementById("clockContainer").style.display = isDuration ? "none" : "flex";
    document.getElementById("dialContainer").style.display = isDuration ? "block" : "none";

    if (isDuration) {
        tpTempDuration = target === 'dayDuration' ? mySettings.dayTimeMin : mySettings.nightTimeMin;
        document.getElementById("timePickerTitle").innerText = "Signal duration";
        updateTpHeader();
        renderDial();
    } else {
        // Parse current setting
        const currentVal = target === 'start' ? (mySettings.nightStart || "22:00") : (mySettings.nightEnd || "08:00");
        const parts = currentVal.split(":");
        tpTempHour24 = parseInt(parts[0]);
        tpTempMinute = parseInt(parts[1]);
        document.getElementById("timePickerTitle").innerText = target === 'start' ? "Starts at" : "Ends at";
        updateTpHeader();
        renderClockFace();
    }

    document.getElementById("timePickerModal").style.display = "block";

    // Bind AM/PM toggles
    document.getElementById("tpAM").onclick = () => { if (tpTempHour24 >= 12) { tpTempHour24 -= 12; updateTpHeader(); } };
    document.getElementById("tpPM").onclick = () => { if (tpTempHour24 < 12) { tpTempHour24 += 12; updateTpHeader(); } };

    // Bind Hour/Min toggles
    document.getElementById("tpHour").onclick = () => { currentPickerMode = 'hour'; renderClockFace(); };
    document.getElementById("tpMinute").onclick = () => { currentPickerMode = 'minute'; renderClockFace(); };

    updateTpHeader();
    renderClockFace();
}

function closeTimePickerModal() {
    document.getElementById("timePickerModal").style.display = "none";
}

function saveTimePickerModal() {
    if (editingTimeTarget === 'dayDuration' || editingTimeTarget === 'nightDuration') {
        if (editingTimeTarget === 'dayDuration') {
            mySettings.dayTimeMin = tpTempDuration;
            document.getElementById("dayDurationDisplay").innerText = tpTempDuration + " min";
        } else {
            mySettings.nightTimeMin = tpTempDuration;
            document.getElementById("nightDurationDisplay").innerText = tpTempDuration + " min";
        }
    } else {
        const hStr = tpTempHour24.toString().padStart(2, '0');
        const mStr = tpTempMinute.toString().padStart(2, '0');
        const time24 = `${hStr}:${mStr}`;

        if (editingTimeTarget === 'start') {
            mySettings.nightStart = time24;
            updateTimeDisplay("nightStartDisplay", time24);
        } else {
            mySettings.nightEnd = time24;
            updateTimeDisplay("nightEndDisplay", time24);
        }
    }
    publishSettings();
    closeTimePickerModal();
}

function updateTpHeader() {
    if (currentPickerMode === 'duration') {
        document.getElementById("tpDurationVal").innerText = tpTempDuration;
        return;
    }

    let h = tpTempHour24 % 12;
    if (h === 0) h = 12;

    document.getElementById("tpHour").innerText = h;
    document.getElementById("tpMinute").innerText = tpTempMinute.toString().padStart(2, '0');

    document.getElementById("tpAM").className = tpTempHour24 < 12 ? "am-pm-btn active" : "am-pm-btn";
    document.getElementById("tpPM").className = tpTempHour24 >= 12 ? "am-pm-btn active" : "am-pm-btn";

    document.getElementById("tpHour").className = currentPickerMode === 'hour' ? "tp-part active" : "tp-part";
    document.getElementById("tpMinute").className = currentPickerMode === 'minute' ? "tp-part active" : "tp-part";
}

function renderClockFace() {
    updateTpHeader();
    const face = document.getElementById("clockFace");
    const hand = document.getElementById("clockHand");

    // Clear existing numbers
    const numbers = face.querySelectorAll('.clock-number');
    numbers.forEach(n => n.remove());

    const radius = 95; // px from center
    const center = 120; // 240px width / 2

    let activeVal;
    if (currentPickerMode === 'duration') activeVal = tpTempDuration;
    else if (currentPickerMode === 'hour') activeVal = (tpTempHour24 % 12 || 12);
    else activeVal = tpTempMinute;

    // We draw numbers arranged in a circle
    let numCount = 12;
    if (currentPickerMode === 'duration') {
        // Durations 1-30 are mapped around the clock
        numCount = 30;
    }

    for (let i = 1; i <= numCount; i++) {
        let numVal;
        if (currentPickerMode === 'duration') {
            numVal = i;
        } else if (currentPickerMode === 'hour') {
            numVal = i;
        } else {
            numVal = (i === 12 ? 0 : i * 5); // minutes jump 5
            if (i > 12) continue; // For minutes we only draw 12 main markers to prevent clutter
        }

        const deg = i * (360 / numCount);
        const rad = (deg - 90) * (Math.PI / 180);
        const x = center + radius * Math.cos(rad);
        const y = center + radius * Math.sin(rad);

        const el = document.createElement('div');
        el.className = 'clock-number';

        // Make duration numbers smaller to fit 30 of them
        if (currentPickerMode === 'duration') {
            el.style.width = '24px';
            el.style.height = '24px';
            el.style.fontSize = '12px';
            el.style.lineHeight = '24px';
        }

        if (numVal === activeVal) el.classList.add('active');

        el.innerText = (currentPickerMode === 'minute') ? numVal.toString().padStart(2, '0') : numVal;
        el.style.left = `${x}px`;
        el.style.top = `${y}px`;

        el.onclick = () => {
            if (currentPickerMode === 'duration') {
                tpTempDuration = numVal;
                renderClockFace();
            } else if (currentPickerMode === 'hour') {
                let isPM = tpTempHour24 >= 12;
                tpTempHour24 = (numVal === 12 ? 0 : numVal) + (isPM ? 12 : 0);
                // Auto switch to minutes
                currentPickerMode = 'minute';
                renderClockFace();
            } else {
                tpTempMinute = numVal;
                renderClockFace();
            }
        };

        face.appendChild(el);
    }

    // Align clock hand rotations to selected timeline segments
    let handDeg;
    if (currentPickerMode === 'duration') {
        handDeg = activeVal * (360 / 30);
    } else {
        handDeg = activeVal * (currentPickerMode === 'hour' ? 30 : 6);
    }
    hand.style.transform = `translateX(-50%) rotate(${handDeg}deg)`;
}

// ==========================================================================
// Rotary Dial Logic (Duration Picker)
// ==========================================================================
let isDialDragging = false;

function initDial() {
    const dialSvg = document.getElementById("durationDial");
    if (!dialSvg) return;

    dialSvg.addEventListener("mousedown", startDialDrag);
    dialSvg.addEventListener("touchstart", startDialDrag, { passive: false });

    document.addEventListener("mousemove", doDialDrag);
    document.addEventListener("touchmove", doDialDrag, { passive: false });

    document.addEventListener("mouseup", stopDialDrag);
    document.addEventListener("touchend", stopDialDrag);
}

function startDialDrag(e) {
    if (currentPickerMode !== 'duration') return;
    isDialDragging = true;
    updateDialFromEvent(e);
}

function doDialDrag(e) {
    if (!isDialDragging) return;
    e.preventDefault(); // prevent scrolling
    updateDialFromEvent(e);
}

function stopDialDrag() {
    isDialDragging = false;
}

function updateDialFromEvent(e) {
    const dialSvg = document.getElementById("durationDial");
    const rect = dialSvg.getBoundingClientRect();

    // Get mouse/touch relative to SVG center (which is 100, 100 in viewbox but we need screen px)
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;

    const clientX = e.touches ? e.touches[0].clientX : e.clientX;
    const clientY = e.touches ? e.touches[0].clientY : e.clientY;

    let dx = clientX - centerX;
    let dy = clientY - centerY;

    // Calculate angle in radians
    let angleRad = Math.atan2(dy, dx);

    // Convert to degrees (0 to 360, where 0 is 3 o'clock natively)
    let angleDeg = angleRad * (180 / Math.PI);

    // Because we rotated the SVG by -90deg in CSS, visually top is 0deg.
    // The visual top corresponds to dx=0, dy=-radius relative to screen.
    // Let's map it so Top = 0deg, Right = 90deg, Bottom = 180deg, Left = 270deg.
    angleDeg += 90;
    if (angleDeg < 0) angleDeg += 360;

    // Map angular rotation degrees to minute increments
    // Let's cap at 360 -> 30, and 0 -> 1.
    // 360 degrees / 30 minutes = 12 degrees per minute.
    let minutes = Math.round(angleDeg / 12);
    if (minutes < 1) minutes = 1;
    if (minutes > 30) minutes = 30;

    tpTempDuration = minutes;
    document.getElementById("tpDurationVal").innerText = tpTempDuration;
    renderDial();
}

function renderDial() {
    const minVal = 1;
    const maxVal = 30;
    const radius = 80;
    const center = 100;

    // Scale current progress value as a fraction
    let fraction = tpTempDuration / maxVal;

    // Compute visual arc boundaries
    const circumference = 2 * Math.PI * radius;
    // Modulate circle stroke offsets to represent filled arc
    const dashVal = fraction * circumference;

    const progressArc = document.getElementById("dialProgress");
    if (progressArc) {
        // We use a clean circle path instead of arc logic for stroke-dasharray
        progressArc.setAttribute("d", `M 100, 20 A 80,80 0 1,1 99.9,20`);
        progressArc.style.strokeDasharray = `${dashVal} ${circumference}`;
        progressArc.style.stroke = "var(--accent)"; // fallback
    }

    // Align circular dial progress handle position
    // Angle: 0 fraction = 0deg (top), 1.0 fraction = 360deg
    const angleDeg = fraction * 360;
    const angleRad = (angleDeg - 90) * (Math.PI / 180); // -90 because 0deg is naturally 3 o'clock in trig

    const knobX = center + radius * Math.cos(angleRad);
    const knobY = center + radius * Math.sin(angleRad);

    const knob = document.getElementById("dialKnob");
    if (knob) {
        knob.setAttribute("cx", knobX);
        knob.setAttribute("cy", knobY);
    }
}

// ==========================================================================
// Timezone Selector
// ==========================================================================
function initTimezone() {
    const sel = document.getElementById("timezoneSelect");
    if (!sel) return;

    // Detect and map user local timezone on first startup
    if (!mySettings.timezone) {
        const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
        // Map standard IANA timezone keys to POSIX equivalents
        const ianaMap = {
            "America/New_York": "EST5EDT",
            "America/Chicago": "CST6CDT",
            "America/Denver": "MST7MDT",
            "America/Los_Angeles": "PST8PDT",
            "America/Anchorage": "AKST9AKDT",
            "Pacific/Honolulu": "HST",
            "Europe/London": "GMT0BST",
            "Europe/Berlin": "CET-1CEST",
            "Europe/Bucharest": "EET-2EEST",
            "Asia/Kolkata": "IST-5:30",
            "Asia/Shanghai": "CST-8",
            "Asia/Tokyo": "JST-9",
            "Australia/Sydney": "AEST-10AEDT",
        };
        mySettings.timezone = ianaMap[tz] || "EST5EDT";
    }

    sel.value = mySettings.timezone;

    sel.onchange = () => {
        mySettings.timezone = sel.value;
        publishSettings();
    };
}

// ==========================================================================
// Dashboard View Toggle & Connections Management
// ==========================================================================
const HARDCODED_CONNECTIONS = [
    {
        id: "bonfire",
        name: "Virtual Bonfire",
        color: "#ff5722",
        icon: "local_fire_department",
        action: () => triggerBonfireConnection()
    },
    {
        id: "pomodoro",
        name: "Co-Pomodoro",
        color: "var(--focus)",
        icon: "timer",
        action: () => triggerPomodoroConnection()
    },
    {
        id: "breathe",
        name: "Co-Breathe",
        color: "var(--breathe)",
        icon: "air",
        action: () => CoBreathe.open()
    }
];

function setDashboardSignalsMode(mode) {
    const connections = mode === "connections";
    const link = document.getElementById("signalView");
    link.value = connections ? "signals" : "connections";
    link.querySelector("span").textContent = connections ? "Quick signals" : "Connections";
    document.getElementById("signalHeading").textContent = connections ? "Connections" : "Quick signals";
    document.getElementById("presetsGrid").hidden = connections;
    document.getElementById("connectionsGrid").hidden = !connections;
}

function renderConnections() {
    const grid = document.getElementById("connectionsGrid");
    if (!grid) return;
    grid.innerHTML = "";

    HARDCODED_CONNECTIONS.forEach(conn => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "preset-btn connection-btn";
        btn.style.setProperty("--preset-color", conn.color);
        btn.dataset.id = conn.id;

        const nameSpan = document.createElement("span");
        nameSpan.className = "preset-name";
        nameSpan.innerText = conn.name;
        btn.appendChild(nameSpan);

        if (conn.icon) {
            const iconSpan = document.createElement("span");
            iconSpan.className = "connection-icon";
            iconSpan.innerHTML = uiIcon(conn.icon);
            btn.appendChild(iconSpan);
        }

        btn.onclick = () => {
            if (typeof conn.action === 'function') {
                conn.action();
            }
        };

        grid.appendChild(btn);
    });
}

// ==========================================================================
// Preset Management
// ==========================================================================
function renderPresets() {
    const grid = document.getElementById("presetsGrid");
    grid.innerHTML = "";

    let touchTimer = null;
    let isTouchDragging = false;

    // Use the tile under the pointer so moves within a row and across rows
    // behave the same for touch and mouse. Keep New signal at the end.
    function movePreset(tile, { clientX, clientY }) {
        const target = [...grid.children].find(item => {
            const box = item.getBoundingClientRect();
            return clientX >= box.left && clientX <= box.right && clientY >= box.top && clientY <= box.bottom;
        });
        if (!target || target === tile) return;
        const movingForward = tile.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING;
        const after = movingForward && !target.classList.contains("add-new");
        grid.insertBefore(tile, after ? target.nextElementSibling : target);
    }

    grid.ondragover = event => {
        const tile = grid.querySelector(".dragging");
        if (!tile) return;
        event.preventDefault();
        movePreset(tile, event);
    };
    grid.ondrop = event => {
        const tile = grid.querySelector(".dragging");
        if (!tile) return;
        event.preventDefault();
        movePreset(tile, event);
        tile.classList.remove("dragging");
        saveNewPresetsOrder();
    };

    presets.forEach(p => {
        const btn = document.createElement("div");
        btn.className = "preset-btn";
        btn.draggable = true;
        btn.dataset.id = p.id;

        const isCycle = p.type === "cycle" && p.colors?.length;
        const send = document.createElement("button");
        send.className = "preset-send";
        const swatch = document.createElement("span");
        swatch.className = "preset-swatch";
        if (isCycle) {
            const colors = p.colors.map(c => c.hex);
            swatch.style.backgroundImage = "linear-gradient(125deg," + colors.join(",") + ")";
        } else {
            swatch.style.backgroundColor = p.color;
        }

        const label = document.createElement("span");
        label.className = "preset-name";
        label.textContent = p.name;
        if (p.shared || isCycle) {
            const detail = document.createElement("small");
            if (p.shared) detail.textContent = "Shared";
            if (isCycle) {
                detail.insertAdjacentHTML("beforeend", uiIcon("autorenew"));
                detail.append(p.colors.length + (p.shared ? "" : " colors"));
                detail.title = p.colors.length + " colors";
                send.setAttribute("aria-label", p.name + (p.shared ? ", shared" : "") + ", " + detail.title);
            }
            label.appendChild(detail);
        }
        send.append(swatch, label);
        send.onclick = () => {
            if (!isTouchDragging) sendSignal(isCycle ? p : p.color);
        };
        const edit = document.createElement("button");
        edit.className = "icon-btn preset-edit-icon";
        edit.setAttribute("aria-label", "Edit " + p.name);
        edit.innerHTML = uiIcon("edit");
        edit.onclick = () => {
            if (!isTouchDragging) openPresetModal(p.id);
        };
        btn.append(send, edit);

        // Desktop Drag and Drop reordering
        btn.addEventListener("dragstart", (e) => {
            e.dataTransfer.setData("text/plain", p.id);
            btn.classList.add("dragging");
        });

        btn.addEventListener("dragend", () => {
            // A cancelled drag should restore the saved order.
            if (btn.classList.contains("dragging")) renderPresets();
        });

        // Mobile Touch long press to drag reordering
        let touchStartX = 0;
        let touchStartY = 0;

        btn.addEventListener("contextmenu", (e) => e.preventDefault());

        btn.addEventListener("touchstart", (e) => {
            const touch = e.touches[0];
            touchStartX = touch.clientX;
            touchStartY = touch.clientY;
            touchTimer = setTimeout(() => {
                isTouchDragging = true;
                window.getSelection?.()?.removeAllRanges?.();
                btn.classList.add("dragging");
                if (navigator.vibrate) navigator.vibrate(50);
            }, 300); // 300ms hold to drag
        }, { passive: true });

        btn.addEventListener("touchmove", (e) => {
            const touch = e.touches[0];
            if (!isTouchDragging) {
                if (Math.hypot(touch.clientX - touchStartX, touch.clientY - touchStartY) > 8) {
                    clearTimeout(touchTimer);
                }
                return;
            }
            e.preventDefault(); // Prevent scrolling
            movePreset(btn, touch);
        }, { passive: false });

        btn.addEventListener("touchcancel", () => {
            clearTimeout(touchTimer);
            if (isTouchDragging) {
                isTouchDragging = false;
                renderPresets();
            }
        });

        btn.addEventListener("touchend", () => {
            clearTimeout(touchTimer);
            if (isTouchDragging) {
                btn.classList.remove("dragging");
                // Reset dragging state after a tiny delay so the click event doesn't fire
                setTimeout(() => { isTouchDragging = false; }, 50);
                saveNewPresetsOrder();
            }
        });

        grid.appendChild(btn);
    });

    // "Add new" button
    const addBtn = document.createElement("button");
    addBtn.className = "preset-btn add-new";
    addBtn.onclick = () => openPresetModal();
    addBtn.innerHTML = uiIcon("add") + "New signal";
    grid.appendChild(addBtn);
}

function openPresetModal(presetId = null) {
    if (backgroundMqttClients[getActiveAccountUid()]?.pendingPreset) {
        showToast("Your last change is still syncing.");
        return;
    }
    editingPresetId = presetId;
    const original = presets.find(item => item.id === presetId);
    editingPresetSnapshot = JSON.stringify(original);
    document.getElementById("presetShared").checked = !!original?.shared;
    document.getElementById("presetShareTitle").textContent =
        "Share with " + (partnerName && partnerName !== "Partner" ? partnerName : "your partner");
    updatePresetShareHint();
    setPresetSaving(false);
    const modal = document.getElementById("presetModal");
    const title = document.getElementById("presetModalTitle");
    const nameInp = document.getElementById("presetName");
    const delBtn = document.getElementById("btnDeletePreset");

    cycleColorEntries = [
        { hex: original?.color || "#FF0000", hold: 30, trans: 10 },
        { hex: "#0000FF", hold: 30, trans: 10 }
    ];
    selectedCycleIndex = 0;
    if (presetId) {
        const p = original;
        if (!p) return;
        title.innerText = "Edit signal";
        nameInp.value = p.name;
        delBtn.classList.remove("hidden");
        delBtn.textContent = p.shared ? (isGroup(currentAccount()) ? "Delete for everyone" : "Delete for both") : "Delete signal";

        if (p.type === 'cycle' && p.colors && p.colors.length > 0) {
            cycleColorEntries = p.colors.map(c => ({ ...c }));
            setPresetMode('cycle');
        } else {
            presetColorPicker.color.hexString = p.color;
            setPresetMode('single');
        }
    } else {
        title.innerText = "New signal";
        nameInp.value = "";
        presetColorPicker.color.hexString = mySettings.defaultColor || "#ffffff";
        delBtn.classList.add("hidden");
        setPresetMode('single');
    }
    modal.style.display = "block";
    modal.querySelector(".modal-body").scrollTop = 0;
}

function updatePresetShareHint() {
    const enabled = document.getElementById("presetShared").checked;
    const shared = presets.find(p => p.id === editingPresetId)?.shared;
    if (isGroup(currentAccount())) {
        document.getElementById("presetShareHint").textContent = enabled
            ? "Everyone can edit or delete it. Each person chooses its position."
            : shared ? "Saving removes this signal from everyone else’s list."
                     : "Only on your list. Turn on to share with everyone.";
        return;
    }
    document.getElementById("presetShareHint").textContent = enabled
        ? "Both of you can edit or delete it. Each of you chooses its position."
        : shared ? "Saving keeps this signal only on your list and removes it from theirs."
                 : "Only on your list. Turn on to add it to both lists.";
}

function setPresetSaving(saving) {
    document.getElementById("btnSavePreset").disabled = saving;
    document.getElementById("btnDeletePreset").disabled = saving;
    document.getElementById("btnSavePreset").textContent = saving ? "Saving..." : "Save signal";
}

function closePresetModal() {
    document.getElementById("presetModal").style.display = "none";
    currentPresetMode = 'single';
}

function savePreset() {
    const name = document.getElementById("presetName").value.trim();
    if (!name) { alert("Please enter a name."); return; }

    const shared = document.getElementById("presetShared").checked;
    // Both lamps have default_love and default_miss. Give a shared default
    // its own ID so the partner's private default is left intact.
    const id = !editingPresetId || (shared && editingPresetId.startsWith("default_"))
        ? PresetSharing.newId() : editingPresetId;
    const item = { id, name, color: presetColorPicker.color.hexString };
    if (shared) item.shared = true;
    if (currentPresetMode === "cycle") {
        syncCycleDurationsFromUI();
        if (cycleColorEntries.length < 2) {
            alert("A color cycle needs at least 2 colors.");
            return;
        }
        item.type = "cycle";
        item.colors = cycleColorEntries.map(c => ({ ...c }));
        item.color = item.colors[0].hex;
    }
    commitPreset(item);
}

function deleteCurrentPreset() {
    const current = presets.find(p => p.id === editingPresetId);
    const prompt = current?.shared ? (isGroup(currentAccount()) ? "Delete this shared signal for everyone?" : "Delete this shared signal for both of you?") : "Delete this signal preset?";
    if (confirm(prompt)) commitPreset(null);
}

function commitPreset(item) {
    const state = backgroundMqttClients[getActiveAccountUid()];
    const index = presets.findIndex(p => p.id === editingPresetId);
    const original = presets[index];
    if (!state || state.pendingPreset || presetMigrationPending(state)) {
        showToast("Please wait for the signal list to sync.", "error");
        return;
    }
    if (editingPresetId && (!original || JSON.stringify(original) !== editingPresetSnapshot)) {
        showToast("This signal changed. Reopen it to see the latest version.", "error");
        return;
    }

    const next = presets.slice();
    if (!item) next.splice(index, 1);
    else if (!original || (item.shared && !original.shared)) {
        if (original) next.splice(index, 1);
        next.push(item);
    } else next[index] = item;

    if (!original?.shared && !item?.shared) {
        publishPresets(state, next);
        closePresetModal();
        return;
    }

    if (!state.client.connected || !state.presetSync?.ready) {
        showToast("Shared signals need a connection to the group. Try again when connected.", "error");
        return;
    }

    const id = item?.id || original.id;
    const change = PresetSharing.change(state.sharedPresets, state.myDeviceId, id, item?.shared ? item : null);
    if (item?.shared) item.sharedSince = original?.sharedSince ?? change.revision;
    state.pendingPreset = true;
    setPresetSaving(true);
    publishPresets(state, next, change);
}

// ==========================================================================
// Preset Mode Toggle (Single / Cycle)
// ==========================================================================
function setPresetMode(mode) {
    currentPresetMode = mode;

    const btnSingle = document.getElementById("btnModeSingle");
    const btnCycle = document.getElementById("btnModeCycle");
    const singleSection = document.getElementById("singleColorSection");
    const cycleSection = document.getElementById("cycleColorsSection");

    btnSingle.setAttribute("aria-pressed", String(mode !== "cycle"));
    btnCycle.setAttribute("aria-pressed", String(mode === "cycle"));
    if (mode === 'cycle') {
        btnSingle.classList.remove('active');
        btnCycle.classList.add('active');
        singleSection.style.display = 'none';
        cycleSection.classList.add('visible');

        ensureCycleColorPicker();
        renderCycleColorEntries();
        selectCycleEntry(selectedCycleIndex);
    } else {
        btnSingle.classList.add('active');
        btnCycle.classList.remove('active');
        singleSection.style.display = 'block';
        cycleSection.classList.remove('visible');
    }
}

// ==========================================================================
// Cycle Color Entry Management
// ==========================================================================
let touchDragColorEl = null;

function renderCycleColorEntries() {
    const list = document.getElementById("colorEntryList");
    list.innerHTML = "";

    cycleColorEntries.forEach((entry, idx) => {
        const el = document.createElement("div");
        el.className = "color-entry" + (idx === selectedCycleIndex ? " selected" : "");
        el.dataset.idx = idx;
        el.draggable = true;

        el.onclick = (e) => {
            // Don't select when clicking remove, inputs, or drag handle
            if (e.target.closest('.color-entry-remove') || e.target.closest('.color-entry-drag-handle') || e.target.tagName === 'INPUT') return;
            selectCycleEntry(idx);
        };

        el.innerHTML = `
            <div class="color-entry-header">
                <div class="color-entry-drag-handle" style="cursor: grab; display: flex; align-items: center; color: var(--text-dim); margin-right: 4px; padding: 8px 4px; touch-action: none; -webkit-user-select: none; user-select: none; -webkit-touch-callout: none;">
                    <svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><use href="#i-drag_indicator"/></svg>
                </div>
                <div class="color-entry-dot" style="background-color: ${entry.hex}"></div>
                <span class="color-entry-label">Color ${idx + 1}</span>
                <span class="color-entry-hex">${entry.hex}</span>
                ${cycleColorEntries.length > 1 ? `
                    <button class="color-entry-remove" aria-label="Remove color ${idx + 1}" onclick="event.stopPropagation(); removeCycleEntry(${idx})">
                        <svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><use href="#i-close"/></svg>
                    </button>
                ` : ''}
            </div>
            <div class="color-entry-durations">
                <div class="duration-field">
                    <label>Hold</label>
                    <div class="duration-input-wrap">
                        <input type="number" min="0.1" max="60" step="0.1"
                            value="${(entry.hold / 10).toFixed(1)}"
                            data-idx="${idx}" data-field="hold"
                            onchange="updateCycleDuration(this)">
                        <span class="unit">sec</span>
                    </div>
                </div>
                <div class="duration-field">
                    <label>Transition</label>
                    <div class="duration-input-wrap">
                        <input type="number" min="0" max="60" step="0.1"
                            value="${(entry.trans / 10).toFixed(1)}"
                            data-idx="${idx}" data-field="trans"
                            onchange="updateCycleDuration(this)">
                        <span class="unit">sec</span>
                    </div>
                </div>
            </div>
        `;

        // Desktop Drag and Drop listeners
        el.addEventListener("dragstart", (e) => {
            if (e.target.closest('.color-entry-remove') || e.target.tagName === 'INPUT') {
                e.preventDefault();
                return;
            }
            e.dataTransfer.setData("text/plain", idx);
            el.classList.add("dragging");
        });

        el.addEventListener("dragend", () => {
            el.classList.remove("dragging");
            saveNewCycleColorsOrder();
        });

        el.addEventListener("dragover", (e) => {
            e.preventDefault();
            const draggingEl = list.querySelector(".color-entry.dragging");
            if (!draggingEl) return;

            const siblings = [...list.querySelectorAll(".color-entry:not(.dragging)")];
            let nextSibling = siblings.find(sibling => {
                const box = sibling.getBoundingClientRect();
                const offset = e.clientY - box.top - box.height / 2;
                return offset < 0;
            });

            list.insertBefore(draggingEl, nextSibling);
        });

        el.addEventListener("drop", (e) => {
            e.preventDefault();
        });

        // Mobile touch drag handle binding
        const handle = el.querySelector(".color-entry-drag-handle");
        if (handle) {
            handle.addEventListener("contextmenu", (e) => e.preventDefault());
            handle.addEventListener("touchstart", (e) => {
                e.preventDefault();
                window.getSelection?.()?.removeAllRanges?.();
                touchDragColorEl = el;
                el.classList.add("dragging");
            }, { passive: false });
        }

        list.appendChild(el);
    });

    // Mobile touch move/end listeners on parent list
    if (!list.dataset.touchBound) {
        list.dataset.touchBound = "true";

        list.addEventListener("touchmove", (e) => {
            if (!touchDragColorEl) return;
            const touch = e.touches[0];
            const entries = [...list.querySelectorAll(".color-entry:not(.dragging)")];

            let nextSibling = entries.find(sibling => {
                const box = sibling.getBoundingClientRect();
                return touch.clientY < box.top + box.height / 2;
            });

            list.insertBefore(touchDragColorEl, nextSibling);
            e.preventDefault(); // prevent scrolling
        }, { passive: false });

        list.addEventListener("touchend", () => {
            if (!touchDragColorEl) return;
            touchDragColorEl.classList.remove("dragging");
            touchDragColorEl = null;
            saveNewCycleColorsOrder();
        });

        list.addEventListener("touchcancel", () => {
            if (!touchDragColorEl) return;
            touchDragColorEl.classList.remove("dragging");
            touchDragColorEl = null;
        });
    }

    // Update Add button visibility
    const addBtn = document.getElementById("btnAddColor");
    if (addBtn) {
        addBtn.style.display = cycleColorEntries.length >= 50 ? 'none' : 'flex';
    }
}

function saveNewCycleColorsOrder() {
    // Sync UI inputs before reordering
    syncCycleDurationsFromUI();

    const list = document.getElementById("colorEntryList");
    const entries = [...list.querySelectorAll(".color-entry")];

    const newOrder = entries.map(el => {
        const idx = parseInt(el.dataset.idx);
        return cycleColorEntries[idx];
    });

    cycleColorEntries = newOrder;

    const newSelectedIndex = entries.findIndex(el => el.classList.contains("selected"));
    selectedCycleIndex = newSelectedIndex >= 0 ? newSelectedIndex : 0;

    renderCycleColorEntries();
    selectCycleEntry(selectedCycleIndex);
}

function selectCycleEntry(idx) {
    if (idx < 0 || idx >= cycleColorEntries.length) return;
    selectedCycleIndex = idx;

    // Update visual selection
    document.querySelectorAll('.color-entry').forEach((el, i) => {
        el.classList.toggle('selected', i === idx);
    });

    // Sync the color picker to the selected entry's color
    if (cycleColorPicker) {
        cycleColorPicker.color.hexString = cycleColorEntries[idx].hex;
    }
}

function addCycleColorEntry() {
    if (cycleColorEntries.length >= 50) return;

    // New color defaults: pick a slightly different hue from the last entry
    const lastColor = cycleColorEntries.length > 0
        ? cycleColorEntries[cycleColorEntries.length - 1].hex
        : "#ffffff";
    cycleColorEntries.push({ hex: lastColor, hold: 30, trans: 10 });

    renderCycleColorEntries();
    selectCycleEntry(cycleColorEntries.length - 1);

    // Scroll the new entry into view
    const list = document.getElementById("colorEntryList");
    list.scrollTop = list.scrollHeight;
}

function removeCycleEntry(idx) {
    if (cycleColorEntries.length <= 1) return;
    cycleColorEntries.splice(idx, 1);

    // Adjust selection
    if (selectedCycleIndex >= cycleColorEntries.length) {
        selectedCycleIndex = cycleColorEntries.length - 1;
    }

    renderCycleColorEntries();
    selectCycleEntry(selectedCycleIndex);
}

function updateCycleDuration(inputEl) {
    const idx = parseInt(inputEl.dataset.idx);
    const field = inputEl.dataset.field; // 'hold' or 'trans'
    let val = parseFloat(inputEl.value);

    // Clamp
    if (isNaN(val) || val < 0) val = 0;
    if (field === 'hold' && val < 0.1) val = 0.1;
    if (val > 60) val = 60;

    // Store as tenths of seconds
    cycleColorEntries[idx][field] = Math.round(val * 10);
    inputEl.value = val.toFixed(1);
}

function syncCycleDurationsFromUI() {
    // Read all duration inputs from the DOM into cycleColorEntries
    const inputs = document.querySelectorAll('.color-entry-durations input');
    inputs.forEach(inp => {
        const idx = parseInt(inp.dataset.idx);
        const field = inp.dataset.field;
        if (idx >= 0 && idx < cycleColorEntries.length && field) {
            let val = parseFloat(inp.value);
            if (isNaN(val) || val < 0) val = 0;
            if (field === 'hold' && val < 0.1) val = 0.1;
            if (val > 60) val = 60;
            cycleColorEntries[idx][field] = Math.round(val * 10);
        }
    });
}

// ==========================================================================
// PWA Install Prompt (Mobile Browser Only)
// ==========================================================================
let deferredInstallPrompt = null; // Captured beforeinstallprompt event

// Capture the beforeinstallprompt event (Android Chrome, Edge, etc.)
window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
});

function checkPWAInstallPrompt() {
    const isPWA = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone;
    if (isPWA) return; // Already running as PWA

    // Only show on phones (not tablets/desktops)
    const isMobile = /Android|iPhone|iPod/i.test(navigator.userAgent) && window.innerWidth < 768;
    if (!isMobile) return;

    // Check if user previously dismissed
    if (localStorage.getItem("ll_skip_pwa_prompt") === "true") return;

    // Show the overlay
    const overlay = document.getElementById("pwaInstallOverlay");
    if (!overlay) return;

    // Detect OS/browser for contextual instructions
    const isIOS = /iPhone|iPod/.test(navigator.userAgent);
    const isSafari = isIOS && /Safari/i.test(navigator.userAgent) && !/CriOS|FxiOS|OPiOS/i.test(navigator.userAgent);
    const isAndroid = /Android/i.test(navigator.userAgent);
    const isChrome = /Chrome/i.test(navigator.userAgent) && !/Edge|OPR|Samsung/i.test(navigator.userAgent);
    const isSamsung = /SamsungBrowser/i.test(navigator.userAgent);
    const isFirefox = /Firefox|FxiOS/i.test(navigator.userAgent);

    const instructionsEl = document.getElementById("pwaInstallInstructions");
    let steps = "";

    if (isIOS && isSafari) {
        steps = `
            <div class="pwa-step"><span class="pwa-step-num">1</span><span>Tap the <strong>Share</strong> button <svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><use href="#i-ios_share"/></svg> at the bottom of your screen</span></div>
            <div class="pwa-step"><span class="pwa-step-num">2</span><span>Scroll down and tap <strong>"Add to Home Screen"</strong></span></div>
            <div class="pwa-step"><span class="pwa-step-num">3</span><span>Tap <strong>"Add"</strong> in the top right</span></div>
        `;
    } else if (isIOS && !isSafari) {
        steps = `
            <div class="pwa-step"><span class="pwa-step-num">1</span><span>Open this page in <strong>Safari</strong> for the best experience</span></div>
            <div class="pwa-step"><span class="pwa-step-num">2</span><span>Tap the <strong>Share</strong> button <svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><use href="#i-ios_share"/></svg></span></div>
            <div class="pwa-step"><span class="pwa-step-num">3</span><span>Tap <strong>"Add to Home Screen"</strong></span></div>
        `;
    } else if (isAndroid && isChrome) {
        steps = `
            <div class="pwa-step"><span class="pwa-step-num">1</span><span>Tap the <strong>⋮ menu</strong> in the top right corner</span></div>
            <div class="pwa-step"><span class="pwa-step-num">2</span><span>Tap <strong>"Add to Home screen"</strong> or <strong>"Install app"</strong></span></div>
            <div class="pwa-step"><span class="pwa-step-num">3</span><span>Tap <strong>"Install"</strong> to confirm</span></div>
        `;
    } else if (isAndroid && isSamsung) {
        steps = `
            <div class="pwa-step"><span class="pwa-step-num">1</span><span>Tap the <strong>☰ menu</strong> at the bottom right</span></div>
            <div class="pwa-step"><span class="pwa-step-num">2</span><span>Tap <strong>"Add page to"</strong> → <strong>"Home screen"</strong></span></div>
            <div class="pwa-step"><span class="pwa-step-num">3</span><span>Tap <strong>"Add"</strong> to confirm</span></div>
        `;
    } else if (isAndroid && isFirefox) {
        steps = `
            <div class="pwa-step"><span class="pwa-step-num">1</span><span>Tap the <strong>⋮ menu</strong> in the top right</span></div>
            <div class="pwa-step"><span class="pwa-step-num">2</span><span>Tap <strong>"Install"</strong></span></div>
            <div class="pwa-step"><span class="pwa-step-num">3</span><span>Confirm the installation</span></div>
        `;
    } else {
        steps = `
            <div class="pwa-step"><span class="pwa-step-num">1</span><span>Open your browser's <strong>menu</strong></span></div>
            <div class="pwa-step"><span class="pwa-step-num">2</span><span>Look for <strong>"Add to Home Screen"</strong> or <strong>"Install"</strong></span></div>
            <div class="pwa-step"><span class="pwa-step-num">3</span><span>Confirm to add the app</span></div>
        `;
    }

    instructionsEl.innerHTML = steps;

    // Show/hide native install button for browsers that support beforeinstallprompt
    const nativeBtn = document.getElementById("pwaInstallNativeBtn");
    if (deferredInstallPrompt && nativeBtn) {
        nativeBtn.style.display = "flex";
    }

    overlay.style.display = "flex";
}

function triggerNativePWAInstall() {
    if (deferredInstallPrompt) {
        deferredInstallPrompt.prompt();
        deferredInstallPrompt.userChoice.then((result) => {
            if (result.outcome === 'accepted') {
                dismissPWAPrompt();
            }
            deferredInstallPrompt = null;
        });
    }
}

function dismissPWAPrompt() {
    localStorage.setItem("ll_skip_pwa_prompt", "true");
    const overlay = document.getElementById("pwaInstallOverlay");
    if (overlay) overlay.style.display = "none";
}

// ==========================================================================
// Multi-Account Switcher (PWA Only)
// ==========================================================================
function isPWA() {
    return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone;
}

function loadAccounts() {
    try {
        const raw = localStorage.getItem("ll_accounts");
        if (raw) return JSON.parse(raw);
    } catch (e) { /* ignore */ }
    return null;
}

function saveAccounts(accounts) {
    localStorage.setItem("ll_accounts", JSON.stringify(accounts));
}

/**
 * On first use with the new system, convert the existing single-account
 * localStorage entries into the accounts array.
 */
function migrateCurrentToAccounts() {
    const accounts = loadAccounts();
    const currentUID = localStorage.getItem("ll_uid");
    if (!currentUID) return;

    if (accounts) {
        // Check if this UID already exists
        const exists = accounts.some(a => a.uid === currentUID);
        if (!exists) {
            // New UID from URL — add as new account and set active
            accounts.forEach(a => a.active = false);
            const name = localStorage.getItem("ll_name") || "Partner";
            accounts.push({ uid: currentUID, name: name, active: true });
            saveAccounts(accounts);
        }
        return;
    }

    // No accounts array yet — create one from current credentials
    const name = localStorage.getItem("ll_name") || "Partner";
    saveAccounts([{ uid: currentUID, name: name, active: true }]);

    // Migrate legacy settings & presets to the new UID key
    const myId = localStorage.getItem("ll_id") || "A";
    const legacySettings = localStorage.getItem("ll_settings_" + myId);
    if (legacySettings && !localStorage.getItem("ll_settings_" + currentUID)) {
        localStorage.setItem("ll_settings_" + currentUID, legacySettings);
    }
    const legacyPresets = localStorage.getItem("ll_presets_" + myId);
    if (legacyPresets && !localStorage.getItem("ll_presets_" + currentUID)) {
        localStorage.setItem("ll_presets_" + currentUID, legacyPresets);
    }
}

function initAccountSwitcherButton() {
    const btn = document.getElementById("btnSwitchAccounts");
    const card = document.getElementById("accountSwitcherCard");
    if (!btn || !card) return;

    if (isPWA() || (loadAccounts() || []).length > 1) {
        btn.style.display = "flex";
        card.style.display = "block";
        // Also ensure current account is in the accounts list
        migrateCurrentToAccounts();
    } else {
        btn.style.display = "none";
        card.style.display = "none";
    }
}

function openAccountSwitcher() {
    const modal = document.getElementById("accountSwitcherModal");
    if (!modal) return;

    renderAccountList();
    modal.style.display = "flex";
}

function closeAccountSwitcher() {
    const modal = document.getElementById("accountSwitcherModal");
    if (modal) modal.style.display = "none";

    // Hide the add-account input if it was open
    const addSection = document.getElementById("addAccountSection");
    if (addSection) addSection.style.display = "none";
}

function renderAccountList() {
    const list = document.getElementById("accountList");
    if (!list) return;

    const accounts = loadAccounts() || [];
    list.innerHTML = "";

    accounts.forEach((acct, idx) => {
        const item = document.createElement("div");
        item.className = "account-item" + (acct.active ? " active" : "");
        item.onclick = () => { if (!acct.active) switchToAccount(idx); };

        const info = document.createElement("div");
        info.className = "account-info";

        const name = document.createElement("span");
        name.className = "account-name";
        name.innerText = accountTitle(acct);

        const badge = document.createElement("span");
        badge.className = "account-badge";
        badge.innerText = acct.active ? "Active" : "";

        info.appendChild(name);
        info.appendChild(badge);

        const actions = document.createElement("div");
        actions.className = "account-actions";

        if (accounts.length > 1) {
            const delBtn = document.createElement("button");
            delBtn.className = "account-delete-btn";
            delBtn.setAttribute("aria-label", "Remove account");
            delBtn.innerHTML = '<svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><use href="#i-delete_outline"/></svg>';
            delBtn.onclick = (e) => { e.stopPropagation(); deleteAccount(idx); };
            actions.appendChild(delBtn);
        }

        item.appendChild(info);
        item.appendChild(actions);
        list.appendChild(item);
    });
}

function switchToAccount(index) {
    const accounts = loadAccounts();
    if (!accounts || index < 0 || index >= accounts.length) return;

    const target = accounts[index];
    const decoded = decodeUID(target.uid);
    if (!decoded) {
        alert("This account's data appears to be corrupted. Please re-add it.");
        return;
    }

    // Mark new account as active
    accounts.forEach(a => a.active = false);
    accounts[index].active = true;
    saveAccounts(accounts);

    // Update localStorage credentials
    localStorage.setItem("ll_s", decoded.s);
    localStorage.setItem("ll_u", decoded.u);
    localStorage.setItem("ll_p", decoded.p);
    const deviceId = decoded.id.toUpperCase();
    localStorage.setItem("ll_id", deviceId);

    if (decoded.name) {
        localStorage.setItem("ll_name", decoded.name);
    } else {
        localStorage.setItem("ll_name", accountPartner(target));
    }
    localStorage.setItem("ll_uid", target.uid);
    localStorage.setItem("ll_delim", decoded.d || "/");

    // Update in-memory state
    mqtt_server = decoded.s;
    mqtt_user = decoded.u;
    mqtt_pass = decoded.p;
    myDeviceId = deviceId;
    partnerDeviceId = myDeviceId === "A" ? "B" : "A";
    partnerName = decoded.name || accountPartner(target);
    mqtt_delimiter = decoded.d || "/";

    // Load settings & presets for the new account
    mySettings = loadAccountSettings(target.uid);
    presets = loadAccountPresets(target.uid);
    Appearance.setLamp(target.uid);

    // Cancel any in-progress bonfire overlays and reset active connection UIs before attaching new account
    CoBreathe.close();
    CoBreathe.deactivate();
    cancelBonfireOverlays();
    deactivateBonfire(false);
    closePomodoroSetupModal();
    deactivatePomodoro(false);

    // Reset cached partner settings & read-receipt timestamp for the new account
    partnerLastTapTimestamp = 0;
    cachedPartnerSettings = loadAccountPartnerSettings(target.uid, null);

    document.getElementById("tapHistory")?.close();
    document.getElementById("upgradePrompt")?.close();
    // Reuse existing pooled MQTT connection (or connect once if not yet pooled)
    connectMQTT();

    // Restore the shared session for the selected account.
    const activeState = backgroundMqttClients[target.uid];
    if (activeState?.breath) {
        if (activeState.breath.end > CoBreathe.now(activeState)) CoBreathe.activate(activeState);
        else activeState.breath = null;
    } else if (activeState && activeState.bonfireActive && activeState.lastBonfireLogEpoch > 0) {
        if (Date.now() - activeState.lastBonfireLogEpoch < 60 * 60 * 1000) {
            activateBonfire(activeState.lastBonfireLogEpoch, Date.now() - activeState.lastBonfireLogEpoch < 15000, false);
        } else {
            activeState.bonfireActive = false;
            activeState.lastBonfireLogEpoch = 0;
        }
    } else if (activeState && activeState.pomoActive && activeState.pomoStartEpoch > 0) {
        const totalMs = (activeState.pomoTotalMin || 60) * 60 * 1000;
        if (Date.now() - activeState.pomoStartEpoch < totalMs + 5000) {
            activatePomodoro(
                activeState.pomoStartEpoch,
                activeState.pomoTotalMin,
                activeState.pomoWorkMin,
                activeState.pomoBreakMin,
                false
            );
        } else {
            activeState.pomoActive = false;
            activeState.pomoStartEpoch = 0;
        }
    }

    applySettingsToUI();
    renderPresets();
    renderConnections();
    setDashboardSignalsMode('signals');

    // Update page title
    const isSettingsActive = document.getElementById("view-settings")?.classList.contains("active");
    document.getElementById("pageTitle").innerText = isSettingsActive ? "Lamp Settings" : getPartnerPageTitle();
    resetSignalSubtitle();

    closeAccountSwitcher();
    renderAccountList();
    renderGroupsPage();
}

function showAddAccountInput() {
    const section = document.getElementById("addAccountSection");
    if (section) {
        section.style.display = "block";
        document.getElementById("newAccountUidInput").value = "";
        document.getElementById("newAccountError").style.display = "none";
        document.getElementById("newAccountUidInput").focus();
    }
}

function addNewAccount() {
    const input = document.getElementById("newAccountUidInput");
    const errorEl = document.getElementById("newAccountError");
    const raw = input.value.trim();

    if (!raw) {
        errorEl.style.display = "block";
        errorEl.innerText = "Please enter a Unique ID.";
        return;
    }

    let decoded = decodeUID(raw);

    // Also try parsing as a full URL
    if (!decoded) {
        try {
            const url = new URL(raw);
            let searchParams = new URLSearchParams(url.search);
            if (!searchParams.has("uid") && !searchParams.has("s")) {
                searchParams = new URLSearchParams(url.hash.substring(1));
            }
            if (searchParams.has("uid")) {
                decoded = decodeUID(searchParams.get("uid"));
                const urlName = searchParams.get("name") || searchParams.get("partner");
                if (decoded && urlName) decoded.name = urlName;
            } else if (searchParams.has("s") && searchParams.has("u") && searchParams.has("p") && searchParams.has("id")) {
                decoded = {
                    s: searchParams.get("s"), u: searchParams.get("u"),
                    p: searchParams.get("p"), id: searchParams.get("id"),
                    name: searchParams.get("name") || searchParams.get("partner") || null
                };
            }
        } catch (e) { /* not a URL */ }
    }

    if (!decoded || !validOwner(decoded.id) || /[+#]/.test(decoded.u)) {
        errorEl.style.display = "block";
        errorEl.innerText = "Invalid ID. Please check and try again.";
        return;
    }

    const uid = encodeUID(decoded.s, decoded.u, decoded.p, decoded.id, decoded.d || "/");
    const accounts = loadAccounts() || [];

    // Check for duplicates
    if (accounts.some(a => a.uid === uid)) {
        errorEl.style.display = "block";
        errorEl.innerText = "This account is already added.";
        return;
    }

    const name = decoded.name || "Partner";
    accounts.push({ uid: uid, name: name, active: false });
    saveAccounts(accounts);

    // Save beta opt-in for this new account
    const betaToggle = document.getElementById("newAccountBetaToggle");
    if (betaToggle) {
        localStorage.setItem("ll_beta_tester_" + uid, betaToggle.checked ? "true" : "false");
        betaToggle.checked = false;
    }

    // Hide input, re-render list
    document.getElementById("addAccountSection").style.display = "none";
    renderAccountList();
    window.LampCalibration?.offer(uid);
}

function deleteAccount(index) {
    const accounts = loadAccounts();
    if (!accounts || accounts.length <= 1) return;

    const target = accounts[index];
    if (!confirm(`Remove ${accountTitle(target)}?`)) return;

    const wasActive = target.active;
    if (target && target.uid) {
        localStorage.removeItem("ll_beta_tester_" + target.uid);
        Appearance.forgetLamp(target.uid);
        cleanupAccountMqttClient(target.uid);
    }
    accounts.splice(index, 1);

    // If deleted the active account, switch to the first remaining
    if (wasActive && accounts.length > 0) {
        accounts[0].active = true;
        saveAccounts(accounts);
        switchToAccount(0);
        return;
    }

    saveAccounts(accounts);
    renderAccountList();
}

// ==========================================================================
// QR Scanner for PWA Login
// ==========================================================================
let html5QrCode = null;
let qrTargetAction = 'login'; // 'login' or 'addAccount'
let cameraDevices = [];
let currentCameraIndex = 0;

function openQRScanner(actionType = 'login') {
    qrTargetAction = actionType;
    document.getElementById("qrScannerModal").style.display = "flex";

    if (!html5QrCode) {
        html5QrCode = new Html5Qrcode("qr-reader");
    }

    // Automatically query available cameras
    Html5Qrcode.getCameras().then(devices => {
        cameraDevices = devices || [];
        const switchBtn = document.getElementById("switchCameraBtn");
        if (cameraDevices.length > 1) {
            if (switchBtn) switchBtn.style.display = "inline-flex";
            // Default to back/rear camera index
            const backIdx = cameraDevices.findIndex(device =>
                device.label.toLowerCase().includes("back") ||
                device.label.toLowerCase().includes("environment") ||
                device.label.toLowerCase().includes("rear")
            );
            currentCameraIndex = backIdx >= 0 ? backIdx : 0;
        } else {
            if (switchBtn) switchBtn.style.display = "none";
        }
        startCamera();
    }).catch(err => {
        console.warn("Error listing cameras, falling back to facingMode:", err);
        startCameraWithFacingMode();
    });
}

function startCamera() {
    if (cameraDevices.length === 0) {
        startCameraWithFacingMode();
        return;
    }
    const deviceId = cameraDevices[currentCameraIndex].id;
    html5QrCode.start(
        deviceId,
        { fps: 10, qrbox: { width: 250, height: 250 }, aspectRatio: 1.0 },
        onScanSuccess,
        onScanFailure
    ).then(() => {
        setupZoomSlider();
    }).catch(err => {
        console.warn("Failed to start camera by ID, falling back to facingMode:", err);
        startCameraWithFacingMode();
    });
}

function startCameraWithFacingMode() {
    html5QrCode.start(
        { facingMode: "environment" },
        { fps: 10, qrbox: { width: 250, height: 250 }, aspectRatio: 1.0 },
        onScanSuccess,
        onScanFailure
    ).then(() => {
        setupZoomSlider();
    }).catch(err => {
        console.error("Error starting QR scanner:", err);
        alert("Could not start camera. Please ensure permissions are granted.");
        closeQRScanner();
    });
}

function switchCamera() {
    if (cameraDevices.length <= 1) return;
    if (html5QrCode && html5QrCode.isScanning) {
        html5QrCode.stop().then(() => {
            currentCameraIndex = (currentCameraIndex + 1) % cameraDevices.length;
            startCamera();
        }).catch(err => {
            console.error("Error stopping camera for switch:", err);
        });
    }
}

function setupZoomSlider() {
    const slider = document.getElementById("zoomSlider");
    const container = document.getElementById("zoomContainer");
    if (!slider || !container) return;

    // Reset transform constraints on any running video element
    const video = document.querySelector("#qr-reader video");
    if (video) {
        video.style.transform = "";
        video.style.transition = "transform 0.15s ease-out";
    }

    let nativeZoomSupported = false;
    let capabilities = null;
    try {
        capabilities = html5QrCode.getRunningTrackCapabilities();
        if (capabilities && capabilities.zoom) {
            nativeZoomSupported = true;
        }
    } catch (e) {
        console.warn("Failed to get track capabilities:", e);
    }

    container.style.display = "flex";

    if (nativeZoomSupported && capabilities.zoom) {
        slider.min = capabilities.zoom.min;
        slider.max = capabilities.zoom.max;
        slider.step = capabilities.zoom.step || 0.1;
        slider.value = capabilities.zoom.min || 1;

        slider.oninput = (e) => {
            const zoomVal = parseFloat(e.target.value);
            html5QrCode.applyVideoConstraints({
                advanced: [{ zoom: zoomVal }]
            }).catch(err => console.error("Error applying native zoom:", err));
        };
    } else {
        // CSS Digital Zoom fallback (e.g. for iOS Safari)
        slider.min = 1;
        slider.max = 3.5;
        slider.step = 0.1;
        slider.value = 1;

        slider.oninput = (e) => {
            const zoomVal = parseFloat(e.target.value);
            const videoElement = document.querySelector("#qr-reader video");
            if (videoElement) {
                videoElement.style.transform = `scale(${zoomVal})`;
                videoElement.style.transformOrigin = "center";
            }
        };
    }
}

function closeQRScanner() {
    if (html5QrCode && html5QrCode.isScanning) {
        html5QrCode.stop().then(() => {
            html5QrCode.clear();
        }).catch(error => {
            console.error("Failed to stop html5QrCode. ", error);
        });
    }
    document.getElementById("qrScannerModal").style.display = "none";
    document.getElementById("zoomContainer").style.display = "none";
    const switchBtn = document.getElementById("switchCameraBtn");
    if (switchBtn) switchBtn.style.display = "none";
}

function onScanSuccess(decodedText, decodedResult) {
    try {
        const url = new URL(decodedText);
        // Only accept linkedlamp.com/my/ links
        if (url.hostname.includes("linkedlamp.com") && url.pathname.includes("/my")) {
            let searchParams = new URLSearchParams(url.search);
            // Handle hash based routing fallback
            if (!searchParams.has("uid") && url.hash.includes("uid=")) {
                searchParams = new URLSearchParams(url.hash.substring(1));
            }

            if (searchParams.has("uid")) {
                const uid = searchParams.get("uid");

                if (qrTargetAction === 'login') {
                    document.getElementById("uidInput").value = uid;
                    closeQRScanner();
                    connectWithUID();
                } else if (qrTargetAction === 'addAccount') {
                    document.getElementById("newAccountUidInput").value = uid;
                    closeQRScanner();
                    addNewAccount();
                } else if (qrTargetAction === 'inlineAddAccount') {
                    document.getElementById("inlineNewAccountUidInput").value = uid;
                    closeQRScanner();
                    addInlineNewAccount();
                }
            }
        }
    } catch (e) {
        // Not a valid URL, ignore it and keep scanning silently
    }
}

function onScanFailure(error) {
    // html5-qrcode calls this on every frame that doesn't have a code.
    // We ignore it to let the scanner keep looking.
}

// ==========================================================================
// My Groups Page Management
// ==========================================================================
let isGroupsEditMode = false;
let backgroundMqttClients = {}; // uid -> state object

function formatTime12h(time24) {
    if (!time24) return "";
    const parts = time24.split(":");
    if (parts.length < 2) return time24;
    let h = parseInt(parts[0]);
    const m = parts[1];
    const ampm = h >= 12 ? "PM" : "AM";
    if (h === 0) h = 12;
    if (h > 12) h -= 12;
    return `${h}:${m} ${ampm}`;
}

function formatLastTapDate(timestamp) {
    if (!timestamp || timestamp <= 0) return "None yet";
    const date = new Date(timestamp * 1000);
    const testDate = new Date(2026, 11, 31);
    const formattedTest = testDate.toLocaleDateString();
    const monthFirst = formattedTest.indexOf("12") < formattedTest.indexOf("31");

    const m = String(date.getMonth() + 1);
    const d = String(date.getDate());

    let h = date.getHours();
    const min = String(date.getMinutes()).padStart(2, '0');
    const ampm = h >= 12 ? 'PM' : 'AM';
    h = h % 12;
    h = h ? h : 12;

    const timeStr = `${h}:${min} ${ampm}`;
    const dateStr = monthFirst ? `${m}/${d}` : `${d}/${m}`;

    return `${dateStr}, ${timeStr}`;
}

function renderGroupsPage() {
    const list = document.getElementById("groupsList");
    if (!list) return;

    const accounts = loadAccounts() || [];
    list.innerHTML = "";

    // If no accounts exist, make sure active one is initialized
    if (accounts.length === 0) {
        migrateCurrentToAccounts();
    }

    const updatedAccounts = loadAccounts() || [];

    // Edit button / Add icon logic
    const editBtn = document.getElementById("btnGroupsEdit");
    const editIcon = document.getElementById("groupsEditIcon");
    const addContainer = document.getElementById("groupsAddContainer");

    if (updatedAccounts.length <= 1) {
        // If only 1 account, show add icon instead of edit
        if (editIcon) editIcon.innerHTML = uiIcon("add");
        if (editBtn) editBtn.setAttribute("aria-label", "Add group");
        if (editBtn) editBtn.onclick = () => {
            isGroupsEditMode = false; // Turn off edit mode
            showInlineAddGroup();
        };
        if (addContainer) addContainer.style.display = "none";
    } else {
        if (editIcon) {
            editIcon.innerHTML = uiIcon(isGroupsEditMode ? "check" : "edit");
            editBtn.setAttribute("aria-label", isGroupsEditMode ? "Done editing" : "Edit groups");
        }
        if (editBtn) editBtn.onclick = () => toggleGroupsEdit();
        if (addContainer) {
            addContainer.style.display = isGroupsEditMode ? "block" : "none";
        }
    }

    updatedAccounts.forEach((acct, idx) => {
        // Load cached settings
        const settings = loadAccountSettings(acct.uid);

        const card = document.createElement("div");
        card.className = isGroupsEditMode ? "group-card editing" : "group-card";
        card.dataset.uid = acct.uid;
        card.dataset.index = idx;

        const decoded = decodeUID(acct.uid);
        const displayName = accountTitle({ ...acct, name: acct.name || decoded?.name }, "Lamp");

        // Load presets for this group, take top 2
        const acctPresets = loadAccountPresets(acct.uid);
        const topPresets = acctPresets.slice(0, 2);

        const defaultLandingUid = localStorage.getItem("ll_default_landing_uid");
        const isDefault = acct.uid === defaultLandingUid;

        const bgState = backgroundMqttClients[acct.uid];
        const isCurrentActive = acct.uid === localStorage.getItem("ll_uid");
        const bgHasBonfire = Boolean(
            bgState && bgState.bonfireActive &&
            (!bgState.lastBonfireLogEpoch || (Date.now() - bgState.lastBonfireLogEpoch < 60 * 60 * 1000))
        );
        const hasBonfire = (isCurrentActive && bonfireState.active) || bgHasBonfire;

        const bgHasPomo = Boolean(
            bgState && bgState.pomoActive &&
            bgState.pomoStartEpoch > 0 &&
            (Date.now() - bgState.pomoStartEpoch < ((bgState.pomoTotalMin || 60) * 60 * 1000 + 5000))
        );
        const hasPomo = !hasBonfire && ((isCurrentActive && pomodoroState.active) || bgHasPomo);

        let circleHtml = '';
        let presetsHtml = '';

        if (hasBonfire) {
            circleHtml = `
                <button class="group-bonfire-circle" onclick="if(!isGroupsEditMode) handleGroupBonfireTap('${acct.uid}')" title="Virtual Bonfire Active (Tap to add log)">
                    <svg class="icon flame-icon" aria-hidden="true" viewBox="0 0 24 24"><use href="#i-local_fire_department"/></svg>
                </button>
            `;
            presetsHtml = `
                <div class="group-presets-row">
                    <button class="group-preset-btn group-bonfire-log-btn" onclick="handleGroupAddLog('${acct.uid}', event)">
                        <svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><use href="#i-local_fire_department"/></svg>
                        <span>Add log</span>
                    </button>
                    <button class="group-preset-btn group-bonfire-extinguish-btn" onclick="handleGroupExtinguish('${acct.uid}', event)">
                        <svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><use href="#i-water_drop"/></svg>
                        <span>Put out fire</span>
                    </button>
                </div>
            `;
        } else if (bgState?.breath) {
            circleHtml = `<button class="group-pomo-circle breathe" onclick="if(!isGroupsEditMode) openGroupSession('${acct.uid}', event)" title="Co-Breathe">${uiIcon("air")}</button>`;
            presetsHtml = `
                <div class="group-presets-row">
                    <button class="group-preset-btn group-pomo-view-btn breathe" onclick="openGroupSession('${acct.uid}', event)">
                        ${uiIcon("air")}<span>${CoBreathe.groupLabel(bgState)}</span>
                    </button>
                    <button class="group-preset-btn group-pomo-stop-btn" onclick="CoBreathe.stop('${acct.uid}', event)">
                        ${uiIcon("stop_circle")}<span>End session</span>
                    </button>
                </div>`;
        } else if (hasPomo) {
            const pSrc = (isCurrentActive && pomodoroState.active) ? pomodoroState : {
                startEpoch: bgState.pomoStartEpoch,
                totalMin: bgState.pomoTotalMin,
                workMin: bgState.pomoWorkMin,
                breakMin: bgState.pomoBreakMin
            };
            const pMetrics = computePomodoroMetrics(pSrc.startEpoch, pSrc.totalMin, pSrc.workMin, pSrc.breakMin);
            const isBreak = !pMetrics.isWork && !pMetrics.isComplete;
            const phaseLabel = pMetrics.isComplete ? "Done" : (isBreak ? "Break" : "Focus");
            circleHtml = `
                <button class="group-pomo-circle${isBreak ? ' break-phase' : ''}" onclick="if(!isGroupsEditMode) openGroupSession('${acct.uid}', event)" title="Co-Pomodoro Active">
                    <svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><use href="#i-${isBreak ? 'coffee' : 'timer'}"/></svg>
                </button>
            `;
            presetsHtml = `
                <div class="group-presets-row">
                    <button class="group-preset-btn group-pomo-view-btn${isBreak ? ' break-phase' : ''}" onclick="openGroupSession('${acct.uid}', event)">
                        <svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><use href="#i-${isBreak ? 'coffee' : 'timer'}"/></svg>
                        <span>${phaseLabel} · ${formatMinSec(pMetrics.phaseRemainingMs)}</span>
                    </button>
                    <button class="group-preset-btn group-pomo-stop-btn" onclick="handleGroupStopPomodoro('${acct.uid}', event)">
                        <svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><use href="#i-stop_circle"/></svg>
                        <span>End session</span>
                    </button>
                </div>
            `;
        } else {
            circleHtml = `
                <button class="group-color-circle" style="color: ${settings.defaultColor}" onclick="if(!isGroupsEditMode) handleGroupTileTap('${acct.uid}')" aria-label="Send to ${escapeHtml(displayName)}" title="Send signal">
                    <svg class="lamp" viewBox="0 0 200 226" aria-hidden="true"><use href="${Appearance.lampHref(acct.uid)}"/></svg>
                </button>
            `;
            presetsHtml = `
                <div class="group-presets-row">
                    ${topPresets.map(p => `
                        <button class="group-preset-btn" style="--preset-color: ${presetSwatchBackground(p)};" onclick="handleGroupPresetTap('${acct.uid}', ${escapeHtml(JSON.stringify(p))}, event)">
                            <span>${escapeHtml(p.name)}</span>
                        </button>
                    `).join('')}
                </div>
            `;
        }

        card.innerHTML = `
            <div class="group-card-top">
                <div class="group-drag-handle" style="display: ${isGroupsEditMode ? 'flex' : 'none'};">
                    <svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><use href="#i-drag_indicator"/></svg>
                </div>
                ${circleHtml}
                <div class="group-details" style="flex: 1; min-width: 0;">
                    <h3 class="group-title">${escapeHtml(displayName)}</h3>
                    <div class="group-settings-row">
                        <span class="group-setting-item" title="Day Brightness & Duration">
                            <svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><use href="#i-wb_sunny"/></svg>
                            <span>${Math.round((settings.dayBright / 255) * 100)}% (${settings.dayTimeMin}m)</span>
                        </span>
                        ${settings.ambientMode ? `
                        <span class="group-setting-item active" style="color: var(--accent);" title="Ambient Mode On">
                            <svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><use href="#i-wb_twilight"/></svg>
                            <span>On</span>
                        </span>
                        ` : ''}
                        ${settings.nightMode ? `
                        <span class="group-setting-item" title="Night Mode Timings">
                            <svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><use href="#i-nights_stay"/></svg>
                            <span>${formatTime12h(settings.nightStart)} - ${formatTime12h(settings.nightEnd)}</span>
                        </span>
                        ` : ''}
                    </div>
                    <div class="group-last-tap" id="lastTap-${acct.uid}" style="margin-top: 4px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; width: 100%;">
                        Last tap: ${formatLastTapDate(settings.lastTapTimestamp)}
                    </div>
                </div>
                <div class="group-actions" style="display: flex; flex-direction: column; align-items: flex-end; justify-content: space-between; align-self: stretch;">
                    <div class="group-status" id="status-${acct.uid}">
                        <span class="dot connecting"></span>
                        <span class="status-text" style="display: none !important;">Connecting</span>
                    </div>
                    <button class="icon-btn group-page-btn" onclick="navigateToGroup('${acct.uid}')" ${isGroupsEditMode ? 'hidden ' : ''}style="margin-top: auto;" title="View Group Details">
                        <svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><use href="#i-description"/></svg>
                    </button>
                    ${isGroupsEditMode ? `
                    <div style="display: flex; gap: 12px; margin-top: auto; align-items: center;">
                        <button class="icon-btn" onclick="toggleDefaultGroup('${acct.uid}', event)" style="color: ${isDefault ? 'var(--accent)' : 'var(--text-dim)'}" title="${isDefault ? 'Default Landing Group' : 'Make Default Landing'}">
                            ${uiIcon(isDefault ? "star" : "star_border")}
                        </button>
                        <button class="icon-btn group-delete-btn" onclick="deleteGroup('${acct.uid}')" style="color: var(--danger);" title="Delete Group">
                            <svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><use href="#i-delete"/></svg>
                        </button>
                    </div>
                    ` : ''}
                </div>
            </div>
            ${presetsHtml}
        `;

        list.appendChild(card);
    });

    // Initialize/sync background MQTT clients
    initBackgroundMqtt();

    // Make reorder dragging work
    if (isGroupsEditMode) {
        makeGroupCardsDraggable();
        makeGroupCardsTouchDraggable();
    }
}

function toggleGroupsEdit() {
    isGroupsEditMode = !isGroupsEditMode;

    // Hide inline add group input if exiting edit mode
    if (!isGroupsEditMode) {
        const addSection = document.getElementById("inlineAddGroupSection");
        if (addSection) addSection.style.display = "none";
    }

    renderGroupsPage();
}

function showInlineAddGroup() {
    const section = document.getElementById("inlineAddGroupSection");
    if (section) {
        section.style.display = section.style.display === "block" ? "none" : "block";
        document.getElementById("inlineNewAccountUidInput").value = "";
        document.getElementById("inlineNewAccountError").style.display = "none";
        document.getElementById("inlineNewAccountUidInput").focus();
    }
}

function addInlineNewAccount() {
    const input = document.getElementById("inlineNewAccountUidInput");
    const errorEl = document.getElementById("inlineNewAccountError");
    const raw = input.value.trim();

    if (!raw) {
        errorEl.style.display = "block";
        errorEl.innerText = "Please enter a Unique ID.";
        return;
    }

    let decoded = decodeUID(raw);

    if (!decoded) {
        try {
            const url = new URL(raw);
            let searchParams = new URLSearchParams(url.search);
            if (!searchParams.has("uid") && !searchParams.has("s")) {
                searchParams = new URLSearchParams(url.hash.substring(1));
            }
            if (searchParams.has("uid")) {
                decoded = decodeUID(searchParams.get("uid"));
                const urlName = searchParams.get("name") || searchParams.get("partner");
                if (decoded && urlName) decoded.name = urlName;
            } else if (searchParams.has("s") && searchParams.has("u") && searchParams.has("p") && searchParams.has("id")) {
                decoded = {
                    s: searchParams.get("s"), u: searchParams.get("u"),
                    p: searchParams.get("p"), id: searchParams.get("id"),
                    name: searchParams.get("name") || searchParams.get("partner") || null
                };
            }
        } catch (e) { }
    }

    if (!decoded || !validOwner(decoded.id) || /[+#]/.test(decoded.u)) {
        errorEl.style.display = "block";
        errorEl.innerText = "Invalid ID. Please check and try again.";
        return;
    }

    const uid = encodeUID(decoded.s, decoded.u, decoded.p, decoded.id, decoded.d || "/");
    const accounts = loadAccounts() || [];

    if (accounts.some(a => a.uid === uid)) {
        errorEl.style.display = "block";
        errorEl.innerText = "This account is already added.";
        return;
    }

    const name = decoded.name || "Partner";
    accounts.push({ uid: uid, name: name, active: false });
    saveAccounts(accounts);

    // Save beta opt-in for this new account
    const betaToggle = document.getElementById("inlineNewAccountBetaToggle");
    if (betaToggle) {
        localStorage.setItem("ll_beta_tester_" + uid, betaToggle.checked ? "true" : "false");
        betaToggle.checked = false;
    }

    // Hide input, re-render list
    document.getElementById("inlineAddGroupSection").style.display = "none";
    renderGroupsPage();
    window.LampCalibration?.offer(uid);
}

function deleteGroup(uid) {
    if (localStorage.getItem("ll_default_landing_uid") === uid) {
        localStorage.removeItem("ll_default_landing_uid");
    }

    const accounts = loadAccounts() || [];
    const idx = accounts.findIndex(a => a.uid === uid);
    if (idx < 0) return;

    const target = accounts[idx];
    if (!confirm(`Remove ${accountTitle(target)}?`)) return;

    const wasActive = target.active;

    // Disconnect and clean up background client
    cleanupAccountMqttClient(uid);

    localStorage.removeItem("ll_beta_tester_" + uid);
    Appearance.forgetLamp(uid);
    accounts.splice(idx, 1);
    saveAccounts(accounts);

    if (accounts.length === 0) {
        // Clear all active credentials since no groups are left
        localStorage.removeItem("ll_s");
        localStorage.removeItem("ll_u");
        localStorage.removeItem("ll_p");
        localStorage.removeItem("ll_name");
        localStorage.removeItem("ll_id");
        localStorage.removeItem("ll_uid");
        localStorage.removeItem("ll_delim");
        localStorage.removeItem("ll_beta_tester");

        // Disconnect main MQTT client
        if (mqttClient) {
            mqttClient.end(true);
            mqttClient = null;
        }
        isMqttConnected = false;
    } else if (wasActive) {
        accounts[0].active = true;
        saveAccounts(accounts);

        // Update root localStorage to accounts[0] before reloading
        const nextActive = accounts[0];
        const decoded = decodeUID(nextActive.uid);
        if (decoded) {
            localStorage.setItem("ll_s", decoded.s);
            localStorage.setItem("ll_u", decoded.u);
            localStorage.setItem("ll_p", decoded.p);
            const deviceId = decoded.id.toUpperCase();
            localStorage.setItem("ll_id", deviceId);
            localStorage.setItem("ll_name", decoded.name || accountPartner(nextActive));
            localStorage.setItem("ll_uid", nextActive.uid);
            localStorage.setItem("ll_delim", decoded.d || "/");
        }
    }

    // Automatically refresh the page
    window.location.reload();
}

function navigateToGroup(uid) {
    const accounts = loadAccounts() || [];
    const idx = accounts.findIndex(a => a.uid === uid);
    if (idx >= 0) {
        switchToAccount(idx);
        switchTab('partner');
    }
}

// Background MQTT Manager (reuses unified per-account connection pool)
function initBackgroundMqtt() {
    const accounts = loadAccounts() || [];
    accounts.forEach(acct => {
        ensureAccountMqttClient(acct.uid);
        updateGroupTileStatusUI(acct.uid);
    });
}

function updateGroupTileStatusUI(uid) {
    const state = backgroundMqttClients[uid];
    const statusEl = document.querySelector(`#status-${uid}`);
    if (!state || !statusEl) return;

    const dot = statusEl.querySelector(".dot");
    const text = statusEl.querySelector(".status-text");
    if (!dot || !text) return;

    renderStatus(state, dot, text);
}

function updateGroupTileDetails(uid, settings) {
    const card = document.querySelector(`.group-card[data-uid="${uid}"]`);
    if (!card) return;

    const circle = card.querySelector(".group-color-circle");
    if (circle && settings.defaultColor) {
        circle.style.color = settings.defaultColor;
    }

    const settingsRow = card.querySelector(".group-settings-row");
    if (settingsRow) {
        let html = "";
        if (settings.dayBright !== undefined) {
            html += `
                <span class="group-setting-item" title="Day Brightness & Duration">
                    <svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><use href="#i-wb_sunny"/></svg>
                    <span>${Math.round((settings.dayBright / 255) * 100)}% (${settings.dayTimeMin || 5}m)</span>
                </span>
            `;
        }
        if (settings.ambientMode) {
            html += `
                <span class="group-setting-item active" style="color: var(--accent);" title="Ambient Mode On">
                    <svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><use href="#i-wb_twilight"/></svg>
                    <span>On</span>
                </span>
            `;
        }
        if (settings.nightMode) {
            html += `
                <span class="group-setting-item" title="Night Mode Timings">
                    <svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><use href="#i-nights_stay"/></svg>
                    <span>${formatTime12h(settings.nightStart)} - ${formatTime12h(settings.nightEnd)}</span>
                </span>
            `;
        }
        settingsRow.innerHTML = html;
    }

    const label = card.querySelector(`#lastTap-${uid}`);
    if (label && !label.classList.contains("sending") && !label.classList.contains("sent")) {
        label.innerText = "Last tap: " + formatLastTapDate(settings.lastTapTimestamp);
    }
}

function handleGroupTileTap(uid) {
    const state = backgroundMqttClients[uid];
    if (!state || !state.client || !state.client.connected) {
        alert("Not connected to this group's network.");
        return;
    }

    if (state.breath || state.pomoActive) {
        showToast(state.breath ? "Signals are paused while you breathe." : "Signals are paused while Co-Pomodoro is running.");
        return;
    }

    // Intercept if bonfire is active for this group: tapping the tile adds a log!
    if (state.bonfireActive) {
        handleGroupAddLog(uid);
        return;
    }

    sendAccountSignal(state, state.mySettings.defaultColor);
}

function startGroupReadReceiptTracking(uid) {
    const state = backgroundMqttClients[uid];
    if (!state) return;

    state.pendingReadReceipt = true;

    if (state.sentStatusTimeout) {
        clearTimeout(state.sentStatusTimeout);
        state.sentStatusTimeout = null;
    }
    if (state.readReceiptTimeout) {
        clearTimeout(state.readReceiptTimeout);
        state.readReceiptTimeout = null;
    }

    const label = document.querySelector(`#lastTap-${uid}`);
    if (label) {
        label.innerText = "Sending...";
        label.className = "group-last-tap sending";
    }

    state.readReceiptTimeout = setTimeout(() => {
        state.readReceiptTimeout = null;
        if (state.pendingReadReceipt) {
            state.pendingReadReceipt = false;
            resetGroupLastTapLabel(uid);
        }
    }, 5000);
}

function confirmGroupReadReceipt(uid, text, duration = 4000) {
    const state = backgroundMqttClients[uid];
    if (!state) return;

    state.pendingReadReceipt = false;
    if (state.readReceiptTimeout) {
        clearTimeout(state.readReceiptTimeout);
        state.readReceiptTimeout = null;
    }
    if (state.sentStatusTimeout) {
        clearTimeout(state.sentStatusTimeout);
        state.sentStatusTimeout = null;
    }

    const label = document.querySelector(`#lastTap-${uid}`);
    if (label) {
        label.innerText = text;
        label.className = "group-last-tap sent";
    }

    state.sentStatusTimeout = setTimeout(() => {
        state.sentStatusTimeout = null;
        resetGroupLastTapLabel(uid);
    }, duration);
}

function resetGroupLastTapLabel(uid) {
    const state = backgroundMqttClients[uid];
    if (state) {
        if (state.sentStatusTimeout) {
            clearTimeout(state.sentStatusTimeout);
            state.sentStatusTimeout = null;
        }
        if (state.readReceiptTimeout) {
            clearTimeout(state.readReceiptTimeout);
            state.readReceiptTimeout = null;
        }
        state.pendingReadReceipt = false;
    }

    const label = document.querySelector(`#lastTap-${uid}`);
    if (!label) return;

    label.className = "group-last-tap";

    let lastTapVal = "None yet";
    try {
        const saved = localStorage.getItem("ll_settings_" + uid);
        if (saved) {
            const settings = JSON.parse(saved);
            lastTapVal = formatLastTapDate(settings.lastTapTimestamp);
        }
    } catch (e) { }
    label.innerText = "Last tap: " + lastTapVal;
}

// Drag and drop reordering
function makeGroupCardsDraggable() {
    const list = document.getElementById("groupsList");
    const cards = list.querySelectorAll(".group-card");

    cards.forEach(card => {
        card.draggable = isGroupsEditMode;

        card.addEventListener("dragstart", (e) => {
            if (!isGroupsEditMode) {
                e.preventDefault();
                return;
            }
            e.dataTransfer.setData("text/plain", card.dataset.uid);
            card.classList.add("dragging");
        });

        card.addEventListener("dragend", () => {
            card.classList.remove("dragging");
        });

        card.addEventListener("dragover", (e) => {
            e.preventDefault();
            const draggingCard = list.querySelector(".dragging");
            if (!draggingCard) return;

            const siblings = [...list.querySelectorAll(".group-card:not(.dragging)")];

            let nextSibling = siblings.find(sibling => {
                const box = sibling.getBoundingClientRect();
                const offset = e.clientY - box.top - box.height / 2;
                return offset < 0;
            });

            list.insertBefore(draggingCard, nextSibling);
        });

        card.addEventListener("drop", (e) => {
            e.preventDefault();
            saveNewGroupsOrder();
        });
    });
}

// Mobile touch reordering
let touchDragEl = null;

function makeGroupCardsTouchDraggable() {
    const list = document.getElementById("groupsList");
    if (!list || list.dataset.touchBound) return;
    list.dataset.touchBound = "true";

    list.addEventListener("contextmenu", (e) => {
        if (isGroupsEditMode) e.preventDefault();
    });

    list.addEventListener("touchstart", (e) => {
        if (!isGroupsEditMode) return;
        const card = e.target.closest(".group-card");
        if (!card) return;
        // Only reorder if dragging the drag handle
        if (!e.target.closest(".group-drag-handle")) return;

        e.preventDefault();
        window.getSelection?.()?.removeAllRanges?.();
        touchDragEl = card;
        card.classList.add("dragging");
    }, { passive: false });

    list.addEventListener("touchmove", (e) => {
        if (!isGroupsEditMode || !touchDragEl) return;

        const touch = e.touches[0];
        const cards = [...list.querySelectorAll(".group-card:not(.dragging)")];

        let nextSibling = cards.find(sibling => {
            const box = sibling.getBoundingClientRect();
            return touch.clientY < box.top + box.height / 2;
        });

        list.insertBefore(touchDragEl, nextSibling);

        // Prevent scrolling while reordering
        e.preventDefault();
    }, { passive: false });

    list.addEventListener("touchend", () => {
        if (!touchDragEl) return;
        touchDragEl.classList.remove("dragging");
        touchDragEl = null;
        saveNewGroupsOrder();
    });

    list.addEventListener("touchcancel", () => {
        if (!touchDragEl) return;
        touchDragEl.classList.remove("dragging");
        touchDragEl = null;
    });
}

function saveNewGroupsOrder() {
    const list = document.getElementById("groupsList");
    const cards = [...list.querySelectorAll(".group-card")];
    const accounts = loadAccounts() || [];

    const newOrder = cards.map(card => {
        const uid = card.dataset.uid;
        return accounts.find(a => a.uid === uid);
    }).filter(Boolean);

    saveAccounts(newOrder);
    console.log("Groups reordered and saved:", newOrder);
}

function onScanFailure(error) {
    // html5-qrcode calls this on every frame that doesn't have a code.
    // We ignore it to let the scanner keep looking.
}

function handleGroupPresetTap(uid, preset, event) {
    if (event) event.stopPropagation();

    const state = backgroundMqttClients[uid];
    if (!state || !state.client || !state.client.connected) {
        alert("Not connected to this group's network.");
        return;
    }

    if (state.breath || state.pomoActive) {
        showToast(state.breath ? "Signals are paused while you breathe." : "Signals are paused while Co-Pomodoro is running.");
        return;
    }

    // Intercept if bonfire is active for this group: any preset tap adds a log!
    if (state.bonfireActive) {
        handleGroupAddLog(uid, event);
        return;
    }

    sendAccountSignal(state, preset);
}

function presetSwatchBackground(p) {
    if (p.type === "cycle" && p.colors && p.colors.length > 0) {
        const colors = p.colors.map(c => c.hex);
        return colors.length > 1 ? `linear-gradient(125deg,${colors.join(",")})` : colors[0];
    }
    return p.color;
}

function updateGroupTilePresets(uid, presetsList) {
    const bgState = backgroundMqttClients[uid];
    const isCurrentActive = uid === localStorage.getItem("ll_uid");
    if (bgState?.breath || (isCurrentActive && (bonfireState.active || pomodoroState.active)) || (bgState && (bgState.bonfireActive || bgState.pomoActive))) {
        return;
    }

    const card = document.querySelector(`.group-card[data-uid="${uid}"]`);
    if (!card) return;

    const container = card.querySelector(".group-presets-row");
    if (!container) return;

    const topPresets = (presetsList || []).slice(0, 2);
    if (topPresets.length === 0) {
        container.innerHTML = "";
        return;
    }

    container.innerHTML = topPresets.map(p => `
        <button class="group-preset-btn" style="--preset-color: ${presetSwatchBackground(p)};" onclick="handleGroupPresetTap('${uid}', ${escapeHtml(JSON.stringify(p))}, event)">
            <span>${escapeHtml(p.name)}</span>
        </button>
    `).join('');
}

function saveNewPresetsOrder() {
    const grid = document.getElementById("presetsGrid");
    const buttons = [...grid.querySelectorAll(".preset-btn")];

    const newOrder = buttons.map(btn => {
        const id = btn.dataset.id;
        return presets.find(p => p.id === id);
    }).filter(Boolean);

    const state = backgroundMqttClients[getActiveAccountUid()];
    if (!state || state.pendingPreset || presetMigrationPending(state)) {
        renderPresets();
        return;
    }
    if (newOrder.length === presets.length) publishPresets(state, newOrder);
}

function updateGroupTileName(uid, name, multi) {
    const accounts = loadAccounts() || [];
    const account = accounts.find(a => a.uid === uid);
    if (account && (account.name !== name || !!account.multi !== multi)) {
        account.name = name;
        account.multi = multi;
        saveAccounts(accounts);
    }
    renderAccountName(account || { uid, name, multi });
}

// Keep the local nickname alongside the account. Removing the account
// removes its nickname, and broker updates only replace the automatic name.
function renameGroup(uid, value) {
    const accounts = loadAccounts() || [];
    const account = accounts.find(entry => entry.uid === uid);
    if (!account) return;
    const customName = value.trim();
    if (customName) account.customName = customName;
    else delete account.customName;
    saveAccounts(accounts);
    renderAccountName(account);
}

function renderAccountName(account) {
    const { uid } = account;
    const state = backgroundMqttClients[uid];
    const display = accountTitle(account, "Lamp");
    if (state) state.displayName = accountTitle(account);
    const card = document.querySelector(`.group-card[data-uid="${uid}"]`);
    const title = card?.querySelector(".group-title");
    if (title) title.innerText = display;
    card?.querySelector(".group-color-circle")?.setAttribute("aria-label", "Send to " + display);
}

window.toggleDefaultGroup = function (uid, event) {
    if (event) event.stopPropagation();

    const currentDefault = localStorage.getItem("ll_default_landing_uid");
    if (currentDefault === uid) {
        localStorage.removeItem("ll_default_landing_uid");
        console.log("Unset default landing group.");
    } else {
        localStorage.setItem("ll_default_landing_uid", uid);
        console.log("Set default landing group to:", uid);
    }

    renderGroupsPage();
};

// Each group owns one retained snapshot. Millisecond timestamps distinguish
// rapid log additions and keep all displays on the same session phase.
function sessionTopic(state) {
    const legacy = Object.entries(state.lamps).some(([id, lamp]) => id.length === 1 && !lamp.modern);
    return connectionsTopic(state.delim, state.mqttUser, state.modern && !legacy);
}

function connectionsTopic(delim, user, modern = false) {
    return sharedTopic({ delim, mqttUser: user }, "connections", modern);
}

function parseConnection(message, now = Date.now()) {
    if (message.startsWith("BREATHE:")) return CoBreathe.parse(message, now);
    if (message === "OFF" || message === "OFF:NIGHT") return { mode: "idle" };
    const fire = /^BONFIRE:([1-9]\d{12})$/.exec(message);
    if (fire) {
        const epoch = Number(fire[1]);
        return now - epoch < 3600000 ? { mode: "fire", epoch } : { mode: "idle" };
    }
    const pomo = /^POMO:([1-9]\d{12}):(\d{1,3}):(\d{1,3}):(\d{1,3})$/.exec(message);
    if (!pomo) return null;
    const [epoch, total, work, rest] = pomo.slice(1).map(Number);
    if (!total || total > 480 || !work || work > 240 || rest > 120) return null;
    if (now - epoch >= total * 60000 + 5000) return { mode: "idle" };
    return { mode: "pomo", epoch, total, work, rest };
}

function publishConnection(uid, payload) {
    const state = backgroundMqttClients[uid];
    if (!state?.client?.connected) {
        showToast("Not connected to the lamp network.", "error");
        return false;
    }
    state.client.publish(sessionTopic(state), payload, { retain: true, qos: 1 });
    applyConnection(state, payload);
    return true;
}

function applyConnection(state, payload) {
    const session = parseConnection(payload, payload.startsWith("BREATHE:") ? CoBreathe.now(state) : Date.now());
    if (!session) return;
    const { mode, epoch, total, work, rest } = session;
    const sameBreath = mode === "breathe" && state.breath?.payload === payload;
    if (!sameBreath) state.breath = mode === "breathe" ? session : null;
    state.bonfireActive = mode === "fire";
    state.lastBonfireLogEpoch = state.bonfireActive ? epoch : 0;
    state.pomoActive = mode === "pomo";
    state.pomoStartEpoch = state.pomoActive ? epoch : 0;
    if (state.pomoActive) {
        state.pomoTotalMin = total;
        state.pomoWorkMin = work;
        state.pomoBreakMin = rest;
    }

    // Apply local actions and broker deliveries through the same path. Echoes
    // and repeated retained packets must not restart the animation or timer.
    if (isActiveAccountUid(state.uid)) {
        if (isIgnitingBonfire && mode !== "idle") cancelBonfireOverlays();
        if (activeBreath && activeBreath !== state.breath) {
            CoBreathe.deactivate();
            if (payload === "OFF:NIGHT") showToast("Co-Breathe ended for Night Mode.");
        }
        if (mode !== "idle" && document.getElementById("breathSetup")?.open) CoBreathe.close();
        if (state.breath) {
            if (bonfireState.active) deactivateBonfire(false);
            if (pomodoroState.active) deactivatePomodoro(false);
            closePomodoroSetupModal();
            if (activeBreath !== state.breath) CoBreathe.activate(state);
        } else if (state.bonfireActive) {
            if (!bonfireState.active) {
                activateBonfire(epoch, Date.now() - epoch < 15000, false);
            } else if (bonfireState.lastLogEpoch !== epoch) {
                bonfireState.lastLogEpoch = epoch;
                bonfireState.flareStartTime = epoch;
                bonfireState.isFlaring = Date.now() - epoch < 15000;
                updateBonfireTimerUI();
            }
        } else if (state.pomoActive) {
            if (!pomodoroState.active || pomodoroState.startEpoch !== epoch ||
                pomodoroState.totalMin !== total || pomodoroState.workMin !== work || pomodoroState.breakMin !== rest) {
                closePomodoroSetupModal();
                activatePomodoro(epoch, total, work, rest, false);
            }
        } else {
            if (bonfireState.active) deactivateBonfire(false);
            if (pomodoroState.active) {
                deactivatePomodoro(false);
                if (payload === "OFF:NIGHT") showToast("Co-Pomodoro ended for Night Mode.");
            }
        }
    }
    if (state.breath) CoBreathe.sync(state);
    if (document.getElementById("view-groups")?.classList.contains("active")) renderGroupsPage();
    scheduleGroupTimer(state);
}

// Background accounts have no foreground countdown. Expire them locally
// without overwriting a newer retained session on the broker.
function scheduleGroupTimer(state) {
    clearTimeout(state.connectionTimer);
    if (state.breath) {
        const left = state.breath.end - CoBreathe.now(state);
        if (left <= 0) {
            applyConnection(state, "OFF");
            return;
        }
        if (document.getElementById("view-groups")?.classList.contains("active")) {
            const label = document.querySelector(`.group-card[data-uid="${state.uid}"] .group-pomo-view-btn.breathe span`);
            if (label) label.textContent = CoBreathe.groupLabel(state);
        }
        // Every phase ends on a whole second relative to the session end.
        state.connectionTimer = setTimeout(() => scheduleGroupTimer(state), (left - 1) % 1000 + 1);
        return;
    }
    if (!state.pomoActive && !state.bonfireActive) return;
    const end = state.pomoActive
        ? state.pomoStartEpoch + state.pomoTotalMin * 60000 + 5000
        : state.lastBonfireLogEpoch + 3600000;
    const remaining = end - Date.now();
    if (remaining <= 0) {
        if (!isActiveAccountUid(state.uid)) applyConnection(state, "OFF");
        return;
    }
    if (state.pomoActive && document.getElementById("view-groups")?.classList.contains("active")) {
        const button = document.querySelector(`.group-card[data-uid="${state.uid}"] .group-pomo-view-btn`);
        if (button) {
            const m = computePomodoroMetrics(state.pomoStartEpoch, state.pomoTotalMin, state.pomoWorkMin, state.pomoBreakMin);
            const phase = m.isComplete ? "Done" : m.isWork ? "Focus" : "Break";
            if (button.classList.contains("break-phase") !== (phase === "Break")) renderGroupsPage();
            else button.querySelector("span").textContent = phase + " · " + formatMinSec(m.phaseRemainingMs);
        }
    }
    state.connectionTimer = setTimeout(() => scheduleGroupTimer(state), state.pomoActive ? Math.min(remaining, 1000) : remaining);
}

// =============================================================================
// Virtual Bonfire (Co-Presence Glow) Implementation
// =============================================================================

function getPartnerSettings() {
    if (cachedPartnerSettings) return cachedPartnerSettings;
    try {
        const activeUid = localStorage.getItem("ll_uid");
        const saved = (activeUid && localStorage.getItem("ll_partner_settings_" + activeUid))
            || localStorage.getItem("ll_partner_settings_" + partnerDeviceId);
        if (saved) {
            cachedPartnerSettings = JSON.parse(saved);
            return cachedPartnerSettings;
        }
    } catch (e) { }
    return null;
}

/**
 * Checks whether a given lamp's settings currently put it in night mode.
 * Evaluates nightMode toggle, start/end times, and timezone.
 */
function isLampInNightMode(settings) {
    if (!settings || !settings.nightMode) return false;

    let tz = settings.timezone || "EST5EDT";
    const mappedTz = tzToIanaMap[tz] || tz;

    let nowMinutes;
    try {
        const formatter = new Intl.DateTimeFormat("en-US", {
            timeZone: mappedTz,
            hour: "numeric",
            minute: "numeric",
            hour12: false
        });
        const parts = formatter.formatToParts(new Date());
        let h = 0, m = 0;
        for (const p of parts) {
            if (p.type === "hour") h = parseInt(p.value, 10);
            if (p.type === "minute") m = parseInt(p.value, 10);
        }
        if (h === 24) h = 0;
        nowMinutes = h * 60 + m;
    } catch (e) {
        const d = new Date();
        nowMinutes = d.getHours() * 60 + d.getMinutes();
    }

    const startParts = (settings.nightStart || "22:00").split(":");
    const endParts = (settings.nightEnd || "08:00").split(":");
    const startMinutes = parseInt(startParts[0], 10) * 60 + parseInt(startParts[1], 10);
    const endMinutes = parseInt(endParts[0], 10) * 60 + parseInt(endParts[1], 10);

    if (startMinutes <= endMinutes) {
        return (nowMinutes >= startMinutes && nowMinutes < endMinutes);
    } else {
        return (nowMinutes >= startMinutes || nowMinutes < endMinutes);
    }
}

let isIgnitingBonfire = false;

function cancelBonfireOverlays() {
    LampScenes.cancelTransition();
    isIgnitingBonfire = false;
}

/**
 * Triggers the Virtual Bonfire action from the Connections view.
 */
function triggerBonfireConnection() {
    if (bonfireState.active) {
        setBonfireModeUI(true);
        return;
    }
    startBonfireIgnition();
}

/**
 * Runs pre-flight checks and starts ignition sequence for Virtual Bonfire.
 */
function startBonfireIgnition() {
    if (isIgnitingBonfire) return;

    if (!mqttClient || !mqttClient.connected) {
        showToast("Cannot light bonfire: MQTT is not connected.", "error");
        return;
    }

    const problem = connectionProblem(currentAccount());
    if (problem) return showToast("Cannot light bonfire. " + problem, "error");

    isIgnitingBonfire = true;
    const ignitionUid = localStorage.getItem("ll_uid");
    LampScenes.transition("ignite", () => {
        isIgnitingBonfire = false;
        if (localStorage.getItem("ll_uid") !== ignitionUid) return;
        if (!publishConnection(ignitionUid, "BONFIRE:" + Date.now())) return;
        switchTab("partner");
    });
}

/**
 * Handler for legacy/programmatic bonfire toggle calls.
 */
function handleBonfireToggle(checkbox) {
    if (!checkbox) return;
    if (checkbox.checked) {
        checkbox.checked = false;
        startBonfireIgnition();
    } else {
        checkbox.checked = true;
        handleExtinguishFromUI();
    }
}

function handleLightBonfireClick() {
    triggerBonfireConnection();
}

/**
 * Activates Bonfire mode locally, transitioning the Send tab into the Bonfire tab.
 */
function activateBonfire(logEpochMs, isFlare = true, refreshGroups = true) {
    if (pomodoroState.active) {
        deactivatePomodoro(false);
    }
    bonfireState.active = true;
    bonfireState.lastLogEpoch = logEpochMs || Date.now();
    bonfireState.isFlaring = isFlare;
    bonfireState.flareStartTime = isFlare ? bonfireState.lastLogEpoch : 0;

    const toggle = document.getElementById("bonfireToggle");
    if (toggle) toggle.checked = true;

    setBonfireModeUI(true, refreshGroups);
    startBonfireCountdown();
    if (bonfireState.active) LampScenes.startBonfire(bonfireStrength, () => bonfireState.flareStartTime);
}

/**
 * Deactivates Bonfire mode locally, restoring the Send tab.
 */
function deactivateBonfire(refreshGroups = true) {
    bonfireState.active = false;
    bonfireState.isFlaring = false;
    bonfireState.lastLogEpoch = 0;

    const toggle = document.getElementById("bonfireToggle");
    if (toggle) toggle.checked = false;

    stopBonfireCountdown();
    LampScenes.stopBonfire();
    setBonfireModeUI(false, refreshGroups);
    setDashboardSignalsMode('signals');
}

/**
 * Switches the primary Partner View between Send mode and Bonfire mode.
 */
function setBonfireModeUI(isActive, refreshGroups = true) {
    const sendContainer = document.getElementById("partnerSendContainer");
    const bonfireContainer = document.getElementById("partnerBonfireContainer");
    const pomoContainer = document.getElementById("partnerPomodoroContainer");
    const navSend = document.getElementById("navSend");
    const pageTitle = document.getElementById("pageTitle");

    if (isActive) {
        if (sendContainer) sendContainer.style.display = "none";
        if (pomoContainer) pomoContainer.style.display = "none";
        if (bonfireContainer) bonfireContainer.style.display = "flex";

        if (navSend) {
            navSend.classList.remove("pomodoro-active", "break-phase");
            navSend.classList.add("bonfire-active");
            const icon = navSend.querySelector("use");
            const label = navSend.querySelector("span");
            if (icon) icon.setAttribute("href", "#i-local_fire_department");
            if (label) label.innerText = "Bonfire";
        }
        if (pageTitle && document.getElementById("view-partner").classList.contains("active")) {
            pageTitle.innerText = "Virtual Bonfire";
        }
    } else {
        if (bonfireContainer) bonfireContainer.style.display = "none";
        if (!pomodoroState.active) {
            if (sendContainer) sendContainer.style.display = "";

            if (navSend) {
                navSend.classList.remove("bonfire-active");
                const icon = navSend.querySelector("use");
                const label = navSend.querySelector("span");
                if (icon) icon.setAttribute("href", "#i-send");
                if (label) label.innerText = "Send";
            }
            if (pageTitle && document.getElementById("view-partner").classList.contains("active")) {
                pageTitle.innerText = "Linked Lamp";
            }
        }
    }

    // Refresh groups page in case it's currently rendered
    if (refreshGroups && document.getElementById("view-groups") && document.getElementById("view-groups").classList.contains("active")) {
        renderGroupsPage();
    }
}

/**
 * Countdown timer loop (updates every second).
 */
function startBonfireCountdown() {
    stopBonfireCountdown();
    updateBonfireTimerUI();
    bonfireCountdownInterval = setInterval(updateBonfireTimerUI, 1000);
}

function stopBonfireCountdown() {
    if (bonfireCountdownInterval) {
        clearInterval(bonfireCountdownInterval);
        bonfireCountdownInterval = null;
    }
}

function updateBonfireTimerUI() {
    if (!bonfireState.active || bonfireState.lastLogEpoch === 0) return;

    const now = Date.now();
    const elapsedMs = now - bonfireState.lastLogEpoch;
    if (now - bonfireState.flareStartTime >= 15000) bonfireState.isFlaring = false;
    const elapsedMinutes = elapsedMs / 60000.0;
    const totalDurationMs = 60 * 60 * 1000;
    const remainingMs = Math.max(0, totalDurationMs - elapsedMs);

    // Check timeout: 60 minutes with no log added
    if (remainingMs <= 0) {
        const activeUid = localStorage.getItem("ll_uid");
        const activeState = activeUid ? backgroundMqttClients[activeUid] : null;
        if (activeState) {
            activeState.bonfireActive = false;
            activeState.lastBonfireLogEpoch = 0;
        }
        deactivateBonfire();
        return;
    }

    // Format remaining time MM:SS
    const totalSec = Math.floor(remainingMs / 1000);
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    const timeStr = `${m}:${s < 10 ? '0' : ''}${s}`;

    const timerEl = document.getElementById("bonfireTimerText");
    if (timerEl) timerEl.innerText = `Fire dies in ${timeStr}`;

    // Stage text
    const stageBadge = document.getElementById("bonfireStageBadge");
    if (stageBadge) {
        if (bonfireState.isFlaring) {
            stageBadge.innerText = "Flaring strong";
            stageBadge.style.color = "var(--flare)";
        } else if (elapsedMinutes <= 30) {
            stageBadge.innerText = "Roaring strong";
            stageBadge.style.color = "var(--accent)";
        } else {
            const dyingFraction = (elapsedMinutes - 30.0) / 30.0;
            const remainingPerceived = Math.max(0, Math.round((1.0 - dyingFraction) * 75));
            stageBadge.innerText = `Dying down (${remainingPerceived}%)`;
            stageBadge.style.color = "var(--text-dim)";
        }
    }

    // Subheading with partner name
    const subheading = document.getElementById("bonfireSubheading");
    if (subheading) {
        subheading.innerText = `Sharing a fire with ${partnerName || 'your partner'}.`;
    }
}

// The lamp flares for 15 seconds, holds at 75%, then fades over the last half hour.
function bonfireStrength() {
    const now = Date.now();
    if (bonfireState.isFlaring) {
        const progress = Math.max(0, Math.min(1, (now - bonfireState.flareStartTime) / 15000));
        return 1 - progress * 0.25;
    }
    const minutes = (now - bonfireState.lastLogEpoch) / 60000;
    return 0.75 * Math.max(0, Math.min(1, (60 - minutes) / 30));
}

/**
 * Action: User clicks "Add Log" in Bonfire tab.
 * Does NOT update lastTapTimestamp. Spikes fire to 100% flare.
 */
function handleAddLogFromUI() {
    handleGroupAddLog(localStorage.getItem("ll_uid"));
}

function handleExtinguishFromUI() {
    handleGroupExtinguish(localStorage.getItem("ll_uid"));
}

function handleGroupBonfireTap(uid) {
    handleGroupAddLog(uid);
}

function handleGroupAddLog(uid, event) {
    event?.stopPropagation();
    if (!backgroundMqttClients[uid]?.bonfireActive) return;
    if (publishConnection(uid, "BONFIRE:" + Date.now())) {
        showToast("Added a log to the fire.");
    }
}

function handleGroupExtinguish(uid, event) {
    event?.stopPropagation();
    const state = backgroundMqttClients[uid];
    if (!state?.bonfireActive) return;
    LampScenes.transition("quench", () => {
        // A partner may have switched to Pomodoro during the pour.
        if (state.bonfireActive) publishConnection(uid, "OFF");
    }, isActiveAccountUid(uid) ? bonfireStrength() : 0.75);
}

/**
 * Toast Notification Utility
 */
function showToast(message, type = "info") {
    let toast = document.getElementById("appToast");
    if (!toast) {
        toast = document.createElement("div");
        toast.id = "appToast";
        toast.setAttribute("role", "status");
        document.body.appendChild(toast);
    }

    toast.classList.toggle("error", type === "error");
    toast.innerText = message;
    toast.style.opacity = "1";
    toast.style.transform = "translateX(-50%) translateY(0)";

    if (window._toastTimer) clearTimeout(window._toastTimer);
    window._toastTimer = setTimeout(() => {
        toast.style.opacity = "0";
        toast.style.transform = "translateX(-50%) translateY(20px)";
    }, 3200);
}

// ==========================================================================
// Co-Pomodoro (Synchronized Focus/Break Timer) Implementation
// ==========================================================================

function formatMinSec(ms) {
    const totalSec = Math.max(0, Math.ceil(ms / 1000));
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    if (h > 0) {
        return `${h}:${m < 10 ? '0' : ''}${m}:${s < 10 ? '0' : ''}${s}`;
    }
    return `${m}:${s < 10 ? '0' : ''}${s}`;
}

function buildPomodoroSegments(totalMin, workMin, breakMin) {
    const segments = [];
    let cursor = 0;
    let round = 1;
    while (cursor < totalMin && workMin > 0) {
        const wDur = Math.min(workMin, totalMin - cursor);
        if (wDur > 0) {
            segments.push({ type: "work", startMin: cursor, durationMin: wDur, round });
            cursor += wDur;
        }
        if (cursor < totalMin && breakMin > 0) {
            const bDur = Math.min(breakMin, totalMin - cursor);
            if (bDur > 0) {
                segments.push({ type: "break", startMin: cursor, durationMin: bDur, round });
                cursor += bDur;
            }
        }
        round++;
    }
    return segments;
}

function computePomodoroMetrics(startEpoch, totalMin, workMin, breakMin, nowMs = Date.now()) {
    const totalMs = totalMin * 60 * 1000;
    const workMs = workMin * 60 * 1000;
    const breakMs = breakMin * 60 * 1000;
    const cycleMs = workMs + breakMs;
    const elapsedMs = Math.max(0, nowMs - startEpoch);
    const isComplete = elapsedMs >= totalMs;
    const isFullyDone = elapsedMs >= totalMs + 5000;

    const segments = buildPomodoroSegments(totalMin, workMin, breakMin);
    const totalWorkRounds = segments.filter(s => s.type === "work").length || 1;

    if (isComplete) {
        return {
            elapsedMs: totalMs,
            totalMs,
            totalRemainingMs: 0,
            isWork: false,
            isComplete: true,
            isFullyDone,
            completeProgress: Math.min(1, (elapsedMs - totalMs) / 5000),
            phaseElapsedMs: 0,
            phaseDurationMs: 1,
            phaseRemainingMs: 0,
            phaseProgress: 1,
            currentRound: totalWorkRounds,
            totalWorkRounds,
            segments
        };
    }

    const cycleIndex = cycleMs > 0 ? Math.floor(elapsedMs / cycleMs) : 0;
    const posInCycleMs = cycleMs > 0 ? (elapsedMs % cycleMs) : 0;
    const isWork = posInCycleMs < workMs || breakMs === 0;
    const phaseElapsedMs = isWork ? posInCycleMs : (posInCycleMs - workMs);
    const rawPhaseDurMs = isWork ? workMs : breakMs;
    const totalRemainingMs = Math.max(0, totalMs - elapsedMs);
    const phaseRemainingMs = Math.min(Math.max(0, rawPhaseDurMs - phaseElapsedMs), totalRemainingMs);
    const effectivePhaseDurMs = Math.max(1000, phaseElapsedMs + phaseRemainingMs);
    const phaseProgress = Math.min(1, Math.max(0, phaseElapsedMs / effectivePhaseDurMs));

    return {
        elapsedMs,
        totalMs,
        totalRemainingMs,
        isWork,
        isComplete: false,
        isFullyDone: false,
        completeProgress: 0,
        phaseElapsedMs,
        phaseDurationMs: effectivePhaseDurMs,
        phaseRemainingMs,
        phaseProgress,
        currentRound: Math.min(totalWorkRounds, cycleIndex + 1),
        totalWorkRounds,
        segments
    };
}

/**
 * Triggers Co-Pomodoro from the Connections grid: opens the setup modal or switches to active view.
 */
function triggerPomodoroConnection() {
    if (pomodoroState.active) {
        setPomodoroModeUI(true);
        return;
    }
    openPomodoroSetupModal();
}

function loadSavedPomodoroPrefs() {
    try {
        const raw = localStorage.getItem("ll_pomo_prefs");
        if (raw) {
            const p = JSON.parse(raw);
            return {
                totalMin: Math.min(240, Math.max(10, parseInt(p.totalMin, 10) || 60)),
                workMin: Math.min(90, Math.max(5, parseInt(p.workMin, 10) || 25)),
                breakMin: Math.min(30, Math.max(1, parseInt(p.breakMin, 10) || 5))
            };
        }
    } catch (e) { }
    return { totalMin: 60, workMin: 25, breakMin: 5 };
}

function openPomodoroSetupModal() {
    const modal = document.getElementById("pomodoroSetupModal");
    if (!modal) return;

    const prefs = loadSavedPomodoroPrefs();
    const totalSlider = document.getElementById("pomoTotalSlider");
    const workSlider = document.getElementById("pomoWorkSlider");
    const breakSlider = document.getElementById("pomoBreakSlider");

    if (totalSlider) totalSlider.value = prefs.totalMin;
    if (workSlider) workSlider.value = Math.min(prefs.workMin, prefs.totalMin);
    if (breakSlider) breakSlider.value = prefs.breakMin;

    updatePomodoroSetupUI();
    modal.style.display = "flex";
    modal.onclick = (e) => {
        if (e.target === modal) closePomodoroSetupModal();
    };
}

function closePomodoroSetupModal() {
    const modal = document.getElementById("pomodoroSetupModal");
    if (modal) {
        modal.style.display = "none";
        modal.onclick = null;
    }
}

function applyPomodoroPreset(totalMin, workMin, breakMin) {
    const totalSlider = document.getElementById("pomoTotalSlider");
    const workSlider = document.getElementById("pomoWorkSlider");
    const breakSlider = document.getElementById("pomoBreakSlider");
    if (totalSlider) totalSlider.value = totalMin;
    if (workSlider) workSlider.value = workMin;
    if (breakSlider) breakSlider.value = breakMin;
    updatePomodoroSetupUI();
}

function stepPomodoroValue(field, delta) {
    const map = {
        total: { id: "pomoTotalSlider", min: 10, max: 240 },
        work: { id: "pomoWorkSlider", min: 5, max: 90 },
        break: { id: "pomoBreakSlider", min: 1, max: 30 }
    };
    const cfg = map[field];
    if (!cfg) return;
    const slider = document.getElementById(cfg.id);
    if (!slider) return;
    const next = Math.min(cfg.max, Math.max(cfg.min, parseInt(slider.value, 10) + delta));
    slider.value = next;
    onPomodoroSliderInput();
}

function onPomodoroSliderInput() {
    const totalSlider = document.getElementById("pomoTotalSlider");
    const workSlider = document.getElementById("pomoWorkSlider");
    if (!totalSlider || !workSlider) return;

    let totalMin = parseInt(totalSlider.value, 10);
    let workMin = parseInt(workSlider.value, 10);
    if (workMin > totalMin) {
        workMin = totalMin;
        workSlider.value = workMin;
    }
    updatePomodoroSetupUI();
}

function updatePomodoroSetupUI() {
    const totalMin = parseInt(document.getElementById("pomoTotalSlider")?.value || "60", 10);
    const workMin = parseInt(document.getElementById("pomoWorkSlider")?.value || "25", 10);
    const breakMin = parseInt(document.getElementById("pomoBreakSlider")?.value || "5", 10);

    const totalValEl = document.getElementById("pomoTotalVal");
    const workValEl = document.getElementById("pomoWorkVal");
    const breakValEl = document.getElementById("pomoBreakVal");

    if (totalValEl) totalValEl.innerText = totalMin >= 60 && totalMin % 60 === 0 ? `${totalMin / 60} hr${totalMin > 60 ? 's' : ''}` : `${totalMin} min`;
    if (workValEl) workValEl.innerText = `${workMin} min`;
    if (breakValEl) breakValEl.innerText = `${breakMin} min`;

    // Highlight matching preset chip
    document.querySelectorAll(".pomo-chip").forEach(chip => {
        const match =
            parseInt(chip.dataset.total, 10) === totalMin &&
            parseInt(chip.dataset.work, 10) === workMin &&
            parseInt(chip.dataset.break, 10) === breakMin;
        chip.classList.toggle("active", match);
    });

    // Build preview timeline & summary text
    const segments = buildPomodoroSegments(totalMin, workMin, breakMin);
    const workCount = segments.filter(s => s.type === "work").length;
    const breakCount = segments.filter(s => s.type === "break").length;

    const endDate = new Date(Date.now() + totalMin * 60 * 1000);
    const endTimeStr = endDate.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

    const summaryEl = document.getElementById("pomoSummaryText");
    if (summaryEl) {
        const breakPart = breakCount > 0 ? ` · ${breakCount} break${breakCount === 1 ? '' : 's'}` : "";
        summaryEl.innerText = `${workCount} focus round${workCount === 1 ? '' : 's'}${breakPart} · Ends at ${endTimeStr}`;
    }

    const previewEl = document.getElementById("pomoPreviewTimeline");
    if (previewEl) {
        previewEl.style.setProperty("--segments", segments.length);
        previewEl.innerHTML = segments
            .map(s => `<div class="pomo-seg ${s.type}" style="flex:${s.durationMin};"></div>`)
            .join("");
    }
}

/**
 * Validates pre-flight conditions (matching Bonfire) and starts Co-Pomodoro on both lamps.
 */
function confirmStartPomodoro() {
    if (!mqttClient || !mqttClient.connected) {
        showToast("Cannot start Co-Pomodoro: MQTT is not connected.", "error");
        return;
    }

    const problem = connectionProblem(currentAccount());
    if (problem) return showToast("Cannot start Co-Pomodoro. " + problem, "error");

    const totalMin = Math.min(240, Math.max(10, parseInt(document.getElementById("pomoTotalSlider")?.value || "60", 10)));
    const workMin = Math.min(totalMin, Math.max(5, parseInt(document.getElementById("pomoWorkSlider")?.value || "25", 10)));
    const breakMin = Math.min(30, Math.max(1, parseInt(document.getElementById("pomoBreakSlider")?.value || "5", 10)));

    try {
        localStorage.setItem("ll_pomo_prefs", JSON.stringify({ totalMin, workMin, breakMin }));
    } catch (e) { }

    const payload = `POMO:${Date.now()}:${totalMin}:${workMin}:${breakMin}`;
    if (!publishConnection(localStorage.getItem("ll_uid"), payload)) return;
    switchTab("partner");
    showToast(`Co-Pomodoro started (${workMin}m focus / ${breakMin}m break).`);
}

function activatePomodoro(startEpochMs, totalMin, workMin, breakMin, refreshGroups = true) {
    if (bonfireState.active) {
        deactivateBonfire(false);
    }

    pomodoroState.active = true;
    pomodoroState.startEpoch = startEpochMs || Date.now();
    pomodoroState.totalMin = totalMin || 60;
    pomodoroState.workMin = workMin || 25;
    pomodoroState.breakMin = breakMin != null ? breakMin : 5;

    setPomodoroModeUI(true, refreshGroups);
    startPomodoroCountdown();
    startPomodoroCanvas();
}

function deactivatePomodoro(refreshGroups = true) {
    pomodoroState.active = false;
    pomodoroState.startEpoch = 0;

    stopPomodoroCountdown();
    stopPomodoroCanvas();
    setPomodoroModeUI(false, refreshGroups);
    if (!bonfireState.active) {
        setDashboardSignalsMode('signals');
    }
}

function setPomodoroModeUI(isActive, refreshGroups = true) {
    const sendContainer = document.getElementById("partnerSendContainer");
    const bonfireContainer = document.getElementById("partnerBonfireContainer");
    const pomoContainer = document.getElementById("partnerPomodoroContainer");
    const navSend = document.getElementById("navSend");
    const pageTitle = document.getElementById("pageTitle");

    if (isActive) {
        if (sendContainer) sendContainer.style.display = "none";
        if (bonfireContainer) bonfireContainer.style.display = "none";
        if (pomoContainer) pomoContainer.style.display = "flex";

        if (navSend) {
            navSend.classList.remove("bonfire-active");
            navSend.classList.add("pomodoro-active");
            const icon = navSend.querySelector("use");
            const label = navSend.querySelector("span");
            if (icon) icon.setAttribute("href", "#i-timer");
            if (label) label.innerText = "Pomodoro";
        }
        if (pageTitle && document.getElementById("view-partner")?.classList.contains("active")) {
            pageTitle.innerText = "Co-Pomodoro";
        }
    } else {
        if (pomoContainer) pomoContainer.style.display = "none";
        if (!bonfireState.active) {
            if (sendContainer) sendContainer.style.display = "";

            if (navSend) {
                navSend.classList.remove("pomodoro-active", "break-phase");
                const icon = navSend.querySelector("use");
                const label = navSend.querySelector("span");
                if (icon) icon.setAttribute("href", "#i-send");
                if (label) label.innerText = "Send";
            }
            if (pageTitle && document.getElementById("view-partner")?.classList.contains("active")) {
                pageTitle.innerText = "Linked Lamp";
            }
        }
    }

    if (refreshGroups && document.getElementById("view-groups")?.classList.contains("active")) {
        renderGroupsPage();
    }
}

function startPomodoroCountdown() {
    stopPomodoroCountdown();
    updatePomodoroTimerUI();
    pomodoroCountdownInterval = setInterval(updatePomodoroTimerUI, 1000);
}

function stopPomodoroCountdown() {
    if (pomodoroCountdownInterval) {
        clearInterval(pomodoroCountdownInterval);
        pomodoroCountdownInterval = null;
    }
}

function updatePomodoroTimerUI() {
    if (!pomodoroState.active || pomodoroState.startEpoch === 0) return;

    const m = computePomodoroMetrics(
        pomodoroState.startEpoch,
        pomodoroState.totalMin,
        pomodoroState.workMin,
        pomodoroState.breakMin
    );

    if (m.isFullyDone) {
        const activeUid = localStorage.getItem("ll_uid");
        const activeState = activeUid ? backgroundMqttClients[activeUid] : null;
        if (activeState) {
            activeState.pomoActive = false;
            activeState.pomoStartEpoch = 0;
        }
        deactivatePomodoro();
        showToast("Co-Pomodoro session complete!");
        return;
    }

    const headingEl = document.getElementById("pomodoroHeading");
    const subheadingEl = document.getElementById("pomodoroSubheading");
    const totalTextEl = document.getElementById("pomodoroTotalText");
    const stageBadgeEl = document.getElementById("pomodoroStageBadge");
    const navSend = document.getElementById("navSend");
    const pName = partnerName || "your partner";
    const isLight = document.documentElement.getAttribute("data-theme") === "light";

    if (m.isComplete) {
        if (headingEl) headingEl.innerText = "Session Complete!";
        if (subheadingEl) subheadingEl.innerText = `Great work focusing with ${pName}.`;
        if (totalTextEl) totalTextEl.innerText = "0:00 left total";
        if (stageBadgeEl) {
            stageBadgeEl.innerText = "All rounds finished";
            stageBadgeEl.style.color = isLight ? "#b45309" : "#fbbf24";
        }
    } else if (m.isWork) {
        if (headingEl) headingEl.innerText = "Focus Time";
        if (subheadingEl) subheadingEl.innerText = `Focusing together with ${pName}.`;
        if (totalTextEl) totalTextEl.innerText = `${formatMinSec(m.totalRemainingMs)} left total`;
        if (stageBadgeEl) {
            stageBadgeEl.innerText = `Round ${m.currentRound} of ${m.totalWorkRounds}`;
            stageBadgeEl.style.color = "var(--focus)";
        }
        if (navSend) navSend.classList.remove("break-phase");
    } else {
        if (headingEl) headingEl.innerText = "Break Time";
        if (subheadingEl) subheadingEl.innerText = `Taking a breather with ${pName}.`;
        if (totalTextEl) totalTextEl.innerText = `${formatMinSec(m.totalRemainingMs)} left total`;
        if (stageBadgeEl) {
            stageBadgeEl.innerText = `Break · Round ${m.currentRound} of ${m.totalWorkRounds}`;
            stageBadgeEl.style.color = "var(--break)";
        }
        if (navSend) navSend.classList.add("break-phase");
    }

    // Update segmented session progress bar
    const timelineEl = document.getElementById("pomodoroTimeline");
    if (timelineEl) {
        timelineEl.style.setProperty("--segments", m.segments.length);
        const elapsedMin = m.elapsedMs / 60000;
        const html = m.segments.map(seg => {
            let fillPct = 0;
            if (elapsedMin >= seg.startMin + seg.durationMin) fillPct = 100;
            else if (elapsedMin > seg.startMin) fillPct = Math.min(100, ((elapsedMin - seg.startMin) / seg.durationMin) * 100);
            return `<div class="pomo-seg ${seg.type}" style="flex:${seg.durationMin};"><div class="pomo-seg-fill" style="width:${fillPct.toFixed(1)}%;"></div></div>`;
        }).join("");
        timelineEl.innerHTML = html;
    }
}

/**
 * Procedural 60fps Canvas Ring & Ambient Particle Animation for Co-Pomodoro.
 * Mirrors the sapphire focus, peach break and golden completion phases.
 */
let pomoMotes = [];

function startPomodoroCanvas() {
    stopPomodoroCanvas();
    const canvas = document.getElementById("pomodoroCanvas");
    if (!canvas) return;

    // Stable orbits so a client joining mid-session sees the same motion.
    for (let i = 0; i < 22; i++) {
        pomoMotes.push({
            angle: i * 2.4,
            radiusOffset: 16 * Math.sin(i * 4.6),
            speed: (0.13 + 0.036 * (i % 7)) * (i % 2 ? 1 : -1),
            size: 1.4 + (i % 5) * 0.5,
            phase: i * 1.76
        });
    }

    // High-DPI crisp rendering
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cssW = 360;
    const cssH = 270;
    if (canvas.width !== cssW * dpr || canvas.height !== cssH * dpr) {
        canvas.width = cssW * dpr;
        canvas.height = cssH * dpr;
    }
    const ctx = canvas.getContext("2d");

    function renderLoop() {
        renderPomodoroCanvasFrame(canvas, ctx, dpr, cssW, cssH);
        pomodoroCanvasAnimId = requestAnimationFrame(renderLoop);
    }
    pomodoroCanvasAnimId = requestAnimationFrame(renderLoop);
}

function stopPomodoroCanvas() {
    if (pomodoroCanvasAnimId) {
        cancelAnimationFrame(pomodoroCanvasAnimId);
        pomodoroCanvasAnimId = null;
    }
    pomoMotes = [];
    const canvas = document.getElementById("pomodoroCanvas");
    if (canvas) {
        const ctx = canvas.getContext("2d");
        if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
}

function renderPomodoroCanvasFrame(canvas, ctx, dpr, w, h) {
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    if (!pomodoroState.active || pomodoroState.startEpoch === 0) {
        ctx.restore();
        return;
    }

    const now = Date.now();
    const tSec = (now % 86400000) / 1000;
    const m = computePomodoroMetrics(
        pomodoroState.startEpoch,
        pomodoroState.totalMin,
        pomodoroState.workMin,
        pomodoroState.breakMin,
        now
    );

    const isLight = document.documentElement.getAttribute("data-theme") === "light";
    const cx = w / 2;
    const cy = h / 2;
    const radius = 96;

    // Color palette matching the physical lamps
    let primaryHex, secondaryHex, glowRgba, pillLabel;
    if (m.isComplete) {
        primaryHex = isLight ? "#d97706" : "#fbbf24";
        secondaryHex = isLight ? "#b45309" : "#ffe58c";
        glowRgba = "251, 191, 36";
        pillLabel = "COMPLETE";
    } else if (m.isWork) {
        const headsUpMs = m.phaseDurationMs >= 120000 ? 60000 : m.phaseDurationMs / 4;
        const nearBreak = m.phaseRemainingMs <= headsUpMs && m.totalRemainingMs > m.phaseRemainingMs;
        primaryHex = isLight ? "#3059bd" : "#80a5ff";
        secondaryHex = nearBreak ? (isLight ? "#7052d1" : "#b6a0ff") : (isLight ? "#3b82f6" : "#60a5fa");
        glowRgba = nearBreak ? "144, 128, 255" : "88, 134, 255";
        pillLabel = "FOCUS";
    } else {
        primaryHex = isLight ? "#b14923" : "#ffa177";
        secondaryHex = isLight ? "#d16342" : "#ffcb99";
        glowRgba = "255, 137, 89";
        pillLabel = "BREAK";
    }

    // Breathing rhythm synchronized with the ESP32 lamps
    const breath = m.isWork
        ? 0.5 + 0.5 * Math.sin(tSec * (2 * Math.PI / 10.0))
        : 0.5 - 0.5 * Math.cos(tSec * (2 * Math.PI / 6.0));

    // Soft ambient radial glow behind the dial
    const auraR = radius + 30 + breath * 14;
    const auraGrad = ctx.createRadialGradient(cx, cy, radius * 0.35, cx, cy, auraR);
    auraGrad.addColorStop(0, `rgba(${glowRgba}, ${(isLight ? 0.14 : 0.24) + breath * 0.08})`);
    auraGrad.addColorStop(0.65, `rgba(${glowRgba}, ${(isLight ? 0.05 : 0.10)})`);
    auraGrad.addColorStop(1, `rgba(${glowRgba}, 0)`);
    ctx.fillStyle = auraGrad;
    ctx.beginPath();
    ctx.arc(cx, cy, auraR, 0, Math.PI * 2);
    ctx.fill();

    // Expanding calm ripples during Break (or celebration shimmer on Complete)
    if (!m.isWork || m.isComplete) {
        const rippleCount = 2;
        for (let i = 0; i < rippleCount; i++) {
            const rp = ((tSec / 6.0) + i / rippleCount) % 1;
            const rr = radius + rp * 32;
            const rAlpha = (1 - rp) * (isLight ? 0.22 : 0.28);
            ctx.strokeStyle = `rgba(${glowRgba}, ${rAlpha})`;
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.arc(cx, cy, rr, 0, Math.PI * 2);
            ctx.stroke();
        }
    }

    // Subtle floating orbital motes
    pomoMotes.forEach(mote => {
        const angle = mote.angle + mote.speed * m.elapsedMs / 1000;
        const r = radius + mote.radiusOffset + Math.sin(tSec * 1.4 + mote.phase) * 5;
        const mx = cx + Math.cos(angle) * r;
        const my = cy + Math.sin(angle) * r;
        const alpha = (0.22 + 0.45 * (0.5 + 0.5 * Math.sin(tSec * 2.0 + mote.phase))) * (isLight ? 0.75 : 1);
        ctx.fillStyle = `rgba(${glowRgba}, ${alpha})`;
        ctx.beginPath();
        ctx.arc(mx, my, mote.size, 0, Math.PI * 2);
        ctx.fill();
    });

    // Outer subtle tick ring (12 minimal hour/dial markers)
    ctx.save();
    ctx.strokeStyle = isLight ? "rgba(36, 37, 36, 0.10)" : "rgba(246, 243, 236, 0.10)";
    ctx.lineWidth = 1.5;
    for (let i = 0; i < 24; i++) {
        const a = (i / 24) * Math.PI * 2 - Math.PI / 2;
        const inner = i % 6 === 0 ? radius - 14 : radius - 10;
        const outer = radius - 6;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(a) * inner, cy + Math.sin(a) * inner);
        ctx.lineTo(cx + Math.cos(a) * outer, cy + Math.sin(a) * outer);
        ctx.stroke();
    }
    ctx.restore();

    // Base track circle
    ctx.strokeStyle = isLight ? "rgba(36, 37, 36, 0.09)" : "rgba(255, 255, 255, 0.09)";
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.stroke();

    // Active progress arc (fills smoothly over current work/break phase)
    const startAngle = -Math.PI / 2;
    const progressFrac = m.isComplete ? 1 : Math.max(0.008, m.phaseProgress);
    const endAngle = startAngle + progressFrac * Math.PI * 2;

    const arcGrad = ctx.createLinearGradient(cx - radius, cy - radius, cx + radius, cy + radius);
    arcGrad.addColorStop(0, primaryHex);
    arcGrad.addColorStop(1, secondaryHex);

    ctx.save();
    ctx.strokeStyle = arcGrad;
    ctx.lineWidth = 10;
    ctx.lineCap = "round";
    ctx.shadowColor = `rgba(${glowRgba}, ${isLight ? 0.35 : 0.65})`;
    ctx.shadowBlur = 14;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, startAngle, endAngle);
    ctx.stroke();
    ctx.restore();

    // Luminous tip bead at the leading edge of the progress arc
    if (!m.isComplete) {
        const tipX = cx + Math.cos(endAngle) * radius;
        const tipY = cy + Math.sin(endAngle) * radius;
        ctx.save();
        ctx.fillStyle = "#ffffff";
        ctx.shadowColor = `rgba(${glowRgba}, 0.95)`;
        ctx.shadowBlur = 12;
        ctx.beginPath();
        ctx.arc(tipX, tipY, 5.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
    }

    // Center Phase Pill + Large Countdown Text
    const textColor = isLight ? "#242524" : "#f6f3ec";
    const dimColor = isLight ? "#686862" : "#b5b3ad";

    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    // Phase badge label
    ctx.font = '700 11px "DM Sans", -apple-system, sans-serif';
    ctx.fillStyle = primaryHex;
    ctx.fillText(pillLabel, cx, cy - 30);

    // Main countdown
    const timerText = m.isComplete ? "Done!" : formatMinSec(m.phaseRemainingMs);
    ctx.font = '700 38px "Outfit", "DM Sans", -apple-system, sans-serif';
    ctx.fillStyle = textColor;
    ctx.fillText(timerText, cx, cy + 4);

    // Subtle sub-label inside ring
    let subLabel = "";
    if (m.isComplete) {
        subLabel = "Well done";
    } else if (m.isWork) {
        const hasBreakAfter = m.totalRemainingMs > m.phaseRemainingMs && pomodoroState.breakMin > 0;
        subLabel = hasBreakAfter ? `${pomodoroState.breakMin}m break next` : "Final stretch";
    } else {
        subLabel = m.totalRemainingMs > m.phaseRemainingMs ? `${pomodoroState.workMin}m focus next` : "Final break";
    }
    ctx.font = '500 12px "DM Sans", -apple-system, sans-serif';
    ctx.fillStyle = dimColor;
    ctx.fillText(subLabel, cx, cy + 36);

    ctx.restore();
}

/**
 * Action: User clicks "End session" in Co-Pomodoro view.
 */
function handleStopPomodoroFromUI() {
    handleGroupStopPomodoro(localStorage.getItem("ll_uid"));
}

/**
 * Groups Page Co-Pomodoro Actions & Synchronization
 */
function openGroupSession(uid, event) {
    event?.stopPropagation();
    const accounts = loadAccounts() || [];
    const idx = accounts.findIndex(a => a.uid === uid);
    if (idx >= 0) {
        if (uid !== localStorage.getItem("ll_uid")) {
            switchToAccount(idx);
        }
        switchTab("partner");
    }
}

function handleGroupStopPomodoro(uid, event) {
    event?.stopPropagation();
    if (backgroundMqttClients[uid]?.pomoActive && publishConnection(uid, "OFF")) {
        showToast("Co-Pomodoro session ended.");
    }
}
