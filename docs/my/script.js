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
function buildAccountTopic(delim, user, deviceId, suffix) {
    if (delim === "_" && user) {
        const cleanSuffix = suffix.replace(/\//g, "_");
        return `${user}/f/ll_${deviceId}_${cleanSuffix}`;
    }
    return `linkedlamp/${deviceId}/${suffix}`;
}

function buildAccountSupTopic(delim, user, deviceId) {
    if (delim === "_" && user) {
        return `${user}/f/ll_${deviceId}2_status`;
    }
    return `linkedlamp/${deviceId}2/status`;
}

function getTopic(deviceId, suffix) {
    return buildAccountTopic(mqtt_delimiter, mqtt_user, deviceId, suffix);
}

// ==========================================================================
// State
// ==========================================================================
function uiIcon(name) {
    return `<svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><use href="#i-${name}"/></svg>`;
}

function signalLabel() {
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
        if (saved) return Object.assign(defaults, JSON.parse(saved));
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
let bonfireCanvasAnimId = null;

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

function getPartnerPageTitle() {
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
        if (obj.s && obj.u && obj.p && obj.id) return obj;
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

    // Check if we should prompt for PWA install (mobile only, browser only)
    checkPWAInstallPrompt();

    if (!loadCredentials()) {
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
});

// Ensure clean socket closing on page unload lifecycle events
window.addEventListener("beforeunload", () => {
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
            myDeviceId = decoded.id.toUpperCase() === "B" ? "B" : "A";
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
    if (!foundFromUrl && params.has("s") && params.has("u") && params.has("p") && params.has("id")) {
        mqtt_server = params.get("s");
        mqtt_user = params.get("u");
        mqtt_pass = params.get("p");
        myDeviceId = params.get("id").toUpperCase() === "B" ? "B" : "A";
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
        if (id) {
            myDeviceId = id;
            partnerDeviceId = myDeviceId === "A" ? "B" : "A";
        }
        const savedName = localStorage.getItem("ll_name");
        if (savedName) partnerName = savedName;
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

    if (!decoded) {
        errorEl.style.display = "block";
        errorEl.innerText = "Invalid ID. Please check and try again.";
        return;
    }

    // Save credentials to localStorage
    localStorage.setItem("ll_s", decoded.s);
    localStorage.setItem("ll_u", decoded.u);
    localStorage.setItem("ll_p", decoded.p);
    localStorage.setItem("ll_id", decoded.id.toUpperCase() === "B" ? "B" : "A");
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

function ensureAccountMqttClient(uid, credsOverride = null) {
    if (!uid) return null;
    if (backgroundMqttClients[uid]) {
        return backgroundMqttClients[uid];
    }

    let decoded = decodeUID(uid);
    if (!decoded && credsOverride && credsOverride.s && credsOverride.u && credsOverride.p) {
        decoded = credsOverride;
    }
    if (!decoded) return null;

    let clean_server = decoded.s;
    let active_port = 8084; // Default WSS port (EMQX, HiveMQ)
    if (decoded.s.includes(":")) {
        const parts = decoded.s.split(":");
        clean_server = parts[0];
        active_port = parseInt(parts[1]) || active_port;
    }

    const brokerUrl = `wss://${clean_server}:${active_port}/mqtt`;
    const devId = (decoded.id || "A").toUpperCase() === "B" ? "B" : "A";
    const pDevId = devId === "A" ? "B" : "A";
    const delim = decoded.d || "/";
    const clientId = "Web-" + devId + "-" + Math.random().toString(16).substring(2, 8);

    const client = mqtt.connect(brokerUrl, {
        clientId,
        username: decoded.u,
        password: decoded.p,
        reconnectPeriod: 5000,
        resubscribe: false, // The connect handler subscribes on every connection.
        clean: true
    });

    const initialSettings = loadAccountSettings(uid);
    const initialPresets = loadAccountPresets(uid);
    const initialPartnerSettings = loadAccountPartnerSettings(uid, isActiveAccountUid(uid) ? pDevId : null);

    const state = {
        uid,
        client,
        myDeviceId: devId,
        partnerDeviceId: pDevId,
        delim,
        mqttUser: decoded.u,
        partnerName: decoded.name || (isActiveAccountUid(uid) ? partnerName : null),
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
        sharedReady: false,
        partnerSettings: initialPartnerSettings,
        partnerLastTapTimestamp: initialPartnerSettings ? (initialPartnerSettings.lastTapTimestamp || 0) : 0,
        pendingReadReceipt: false,
        readReceiptTimeout: null,
        sentStatusTimeout: null,
        bonfireActive: false,
        lastBonfireLogEpoch: 0,
        pomoActive: false,
        pomoStartEpoch: 0,
        pomoTotalMin: 60,
        pomoWorkMin: 25,
        pomoBreakMin: 5,
        isSelfPublishingUi: false,
        selfPublishResetTimer: null
    };

    backgroundMqttClients[uid] = state;

    const topicFor = (targetDevId, suffix) => buildAccountTopic(delim, decoded.u, targetDevId, suffix);
    const supTopicFor = (targetDevId) => buildAccountSupTopic(delim, decoded.u, targetDevId);

    client.on("connect", () => {
        if (backgroundMqttClients[uid] !== state) return;
        console.log("MQTT Connected!", uid);

        // Primary status topics
        client.subscribe(topicFor(devId, "status"));
        client.subscribe(topicFor(pDevId, "status"));
        // Supplementary status topics (ll_A2_status, ll_B2_status)
        client.subscribe(supTopicFor(devId));
        client.subscribe(supTopicFor(pDevId));
        // Settings & presets
        client.subscribe(topicFor(devId, "settings"));
        client.subscribe(topicFor(devId, "presets"));
        state.sharedReady = false;
        const sharedTopics = [devId, pDevId].map(id => topicFor(id, "shared_presets"));
        client.subscribe(sharedTopics, { qos: 1 }, (err, granted) => {
            state.sharedReady = !err && granted?.length === 2 && granted.every(g => g.qos < 128);
            if (!state.sharedReady) console.warn("Shared preset subscriptions unavailable", err);
        });
        client.subscribe(topicFor(pDevId, "settings"));
        // Bonfire State Topics
        client.subscribe(topicFor(devId, "bonfire"));
        client.subscribe(topicFor(pDevId, "bonfire"));
        // Co-Pomodoro State Topics
        client.subscribe(topicFor(devId, "pomodoro"));
        client.subscribe(topicFor(pDevId, "pomodoro"));

        updateGroupTileStatusUI(uid);

        if (isActiveAccountUid(uid)) {
            isMqttConnected = true;
            updateStatusUI();
            applySettingsToUI();
        }
    });

    client.on("message", (topic, message) => {
        if (backgroundMqttClients[uid] !== state) return;
        const msg = message.toString();
        const isActive = isActiveAccountUid(uid);

        if (topic === topicFor(devId, "status")) {
            if (msg.startsWith("ONLINE")) {
                state.myLampOnline = true;
                const parts = msg.split(":");
                if (parts.length > 1) {
                    state.hwType = parts[1];
                    localStorage.setItem("ll_hwtype_" + uid, parts[1]);
                    if (isActive) {
                        localStorage.setItem("ll_hwtype_" + devId, parts[1]);
                    }
                }
            } else {
                state.myLampOnline = false;
            }
            updateGroupTileStatusUI(uid);
            if (isActive) {
                myLampOnline = state.myLampOnline;
                updateStatusUI();
            }

        } else if (topic === topicFor(pDevId, "status")) {
            state.partnerLampOnline = msg.startsWith("ONLINE");
            updateGroupTileStatusUI(uid);
            if (isActive) {
                partnerLampOnline = state.partnerLampOnline;
                updateStatusUI();
            }

        } else if (topic === topicFor(devId, "settings")) {
            if (state.isSelfPublishingUi) return; // Ignore our own publishes

            try {
                const incomingSettings = JSON.parse(msg);
                let changed = false;

                // Merge incoming settings (e.g. from another phone, or from long-pressing the lamp)
                for (let key in incomingSettings) {
                    if (state.mySettings[key] !== incomingSettings[key]) {
                        state.mySettings[key] = incomingSettings[key];
                        changed = true;
                    }
                }

                if (incomingSettings.fwVersion) {
                    state.fwVersion = incomingSettings.fwVersion;
                    localStorage.setItem("ll_fw_version_" + uid, incomingSettings.fwVersion);
                } else {
                    delete state.mySettings.fwVersion;
                    state.fwVersion = null;
                    localStorage.removeItem("ll_fw_version_" + uid);
                }

                const serialized = JSON.stringify(state.mySettings);
                localStorage.setItem("ll_settings_" + uid, serialized);
                updateGroupTileDetails(uid, state.mySettings);

                if (isActive) {
                    mySettings = { ...state.mySettings };
                    localStorage.setItem("ll_settings_" + devId, serialized);
                    if (state.fwVersion) {
                        localStorage.setItem("ll_fw_version_" + devId, state.fwVersion);
                    } else {
                        localStorage.removeItem("ll_fw_version_" + devId);
                    }
                    if (changed) {
                        console.log("Applied remote settings from MQTT:", mySettings);
                        applySettingsToUI();
                    } else {
                        updateFirmwareUI();
                    }
                }
            } catch (e) {
                console.error("Failed to parse incoming settings payload:", e);
            }

        } else if (topic === topicFor(devId, "presets") ||
                   topic === topicFor(devId, "shared_presets") ||
                   topic === topicFor(pDevId, "shared_presets")) {
            try {
                const items = JSON.parse(msg);
                if (!Array.isArray(items)) return;
                if (topic === topicFor(devId, "presets")) {
                    applyAccountPresets(state, items);
                } else {
                    const author = topic === topicFor(devId, "shared_presets") ? devId : pDevId;
                    receiveSharedPresets(state, items.filter(item => item?.by === author));
                }
            } catch (e) {
                console.error("Failed to apply presets:", e);
            }

        } else if (topic === topicFor(pDevId, "settings")) {
            // Read receipt: watch partner lamp's lastTapTimestamp for changes
            // Also extract partner's ownerName from their lamp's settings topic
            try {
                const partnerSettings = JSON.parse(msg);
                state.partnerSettings = partnerSettings;
                localStorage.setItem("ll_partner_settings_" + uid, msg);

                const prevTimestamp = state.partnerLastTapTimestamp || 0;
                const newTimestamp = partnerSettings.lastTapTimestamp || 0;

                if (state.pendingReadReceipt && newTimestamp > prevTimestamp) {
                    confirmGroupReadReceipt(uid);
                }

                if (isActive) {
                    cachedPartnerSettings = partnerSettings;
                    localStorage.setItem("ll_partner_settings_" + pDevId, msg);
                    if (pendingReadReceipt && newTimestamp > partnerLastTapTimestamp) {
                        console.log("Read receipt confirmed! Partner tap timestamp changed:", partnerLastTapTimestamp, "->", newTimestamp);
                        confirmReadReceipt();
                    }
                    partnerLastTapTimestamp = newTimestamp;
                }
                state.partnerLastTapTimestamp = newTimestamp;

                // Auto-discover partner name from their lamp's settings (ownerName field)
                if (partnerSettings.ownerName) {
                    const nameChanged = state.partnerName !== partnerSettings.ownerName;
                    state.partnerName = partnerSettings.ownerName;
                    updateGroupTileName(uid, partnerSettings.ownerName);

                    if (isActive && nameChanged) {
                        console.log("Partner name updated from MQTT settings:", partnerName);
                        updateStatusUI();
                        if (bonfireState.active) {
                            updateBonfireTimerUI();
                        }
                        if (pomodoroState.active) {
                            updatePomodoroTimerUI();
                        }
                    }
                }
            } catch (e) {
                console.error("Failed to parse partner settings:", e);
            }

        } else if (topic === supTopicFor(devId)) {
            if (msg.length === 0) {
                // Empty retained message = supplementary doesn't exist
                state.hasMySupLamp = false;
                state.mySupLampOnline = null;
            } else if (msg.startsWith("ONLINE")) {
                state.hasMySupLamp = true;
                state.mySupLampOnline = true;
            } else {
                state.hasMySupLamp = true;
                state.mySupLampOnline = false;
            }
            updateGroupTileStatusUI(uid);
            if (isActive) {
                hasMySupLamp = state.hasMySupLamp;
                mySupLampOnline = state.mySupLampOnline;
                updateStatusUI();
            }

        } else if (topic === supTopicFor(pDevId)) {
            if (msg.length === 0) {
                state.hasPartnerSupLamp = false;
                state.partnerSupLampOnline = null;
            } else if (msg.startsWith("ONLINE")) {
                state.hasPartnerSupLamp = true;
                state.partnerSupLampOnline = true;
            } else {
                state.hasPartnerSupLamp = true;
                state.partnerSupLampOnline = false;
            }
            updateGroupTileStatusUI(uid);
            if (isActive) {
                hasPartnerSupLamp = state.hasPartnerSupLamp;
                partnerSupLampOnline = state.partnerSupLampOnline;
                updateStatusUI();
            }

        } else if (topic === topicFor(devId, "bonfire") || topic === topicFor(pDevId, "bonfire")) {
            handleGroupIncomingBonfireMessage(uid, msg);
            if (isActive) {
                handleIncomingBonfireMessage(msg);
            }
        } else if (topic === topicFor(devId, "pomodoro") || topic === topicFor(pDevId, "pomodoro")) {
            handleGroupIncomingPomodoroMessage(uid, msg);
            if (isActive) {
                handleIncomingPomodoroMessage(msg);
            }
        }
    });

    client.on("reconnect", () => console.log("MQTT Reconnecting...", uid));
    client.on("error", (err) => console.error("MQTT Error:", uid, err));
    client.on("offline", () => {
        if (backgroundMqttClients[uid] !== state) return;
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
    updateStatusUI();
}

// Helper: supplementary status topic (ll_A2_status / ll_B2_status)
function getSupTopic(deviceId) {
    return buildAccountSupTopic(mqtt_delimiter, mqtt_user, deviceId);
}

function updateStatusUI() {
    const dot = document.getElementById("connectionDot");
    const text = document.getElementById("connectionText");

    if (!isMqttConnected) {
        dot.className = "dot connecting";
        text.innerText = "Connecting";
        return;
    }

    if (myLampOnline === null && partnerLampOnline === null) {
        dot.className = "dot connecting";
        text.innerText = "Connecting";
        return;
    }

    // Check if any supplementary lamps exist
    const anySupplementary = hasMySupLamp || hasPartnerSupLamp;

    if (!anySupplementary) {
        // Simple mode: no supplementary lamps, show original status
        const myStatus = myLampOnline === null ? false : myLampOnline;
        const partnerStatus = partnerLampOnline === null ? false : partnerLampOnline;

        if (myStatus && partnerStatus) {
            dot.className = "dot online";
            text.innerText = "Both online";
        } else if (myStatus && !partnerStatus) {
            dot.className = "dot partial";
            text.innerText = partnerName + " offline";
        } else if (!myStatus && partnerStatus) {
            dot.className = "dot partial";
            text.innerText = "Your lamp offline";
        } else {
            dot.className = "dot offline";
            text.innerText = "Lamps offline";
        }
    } else {
        // Multi-lamp mode: count total lamps and offline lamps
        const lamps = [];
        lamps.push({ name: "My Lamp", online: myLampOnline === true, mine: true });
        if (hasMySupLamp) lamps.push({ name: "My Lamp 2", online: mySupLampOnline === true, mine: true });
        lamps.push({ name: partnerName + "'s Lamp", online: partnerLampOnline === true, mine: false });
        if (hasPartnerSupLamp) lamps.push({ name: partnerName + "'s Lamp 2", online: partnerSupLampOnline === true, mine: false });

        const totalLamps = lamps.length;
        const offlineLamps = lamps.filter(l => !l.online);
        const offlineCount = offlineLamps.length;
        const anyMineOffline = offlineLamps.some(l => l.mine);

        if (offlineCount === 0) {
            dot.className = "dot online";
            text.innerText = "All online";
        } else if (offlineCount === totalLamps) {
            dot.className = "dot offline";
            text.innerText = "All offline";
        } else if (anyMineOffline) {
            // Orange: at least one of MY lamps is offline
            dot.className = "dot mine-offline";
            text.innerText = offlineCount === 1 ? "One offline" : offlineCount + " offline";
        } else {
            // Yellow: only partner lamps offline
            dot.className = "dot partial";
            text.innerText = offlineCount === 1 ? "One offline" : offlineCount + " offline";
        }
    }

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
    if (!popup) return;

    // Build lamp list
    const lamps = [];
    lamps.push({ id: 'primary', name: "My Lamp", online: myLampOnline === true, mine: true });
    if (hasMySupLamp) lamps.push({ id: 'secondary', name: "My Second Lamp", online: mySupLampOnline === true, mine: true });
    lamps.push({ id: 'partner_primary', name: partnerName + "'s Lamp", online: partnerLampOnline === true, mine: false });
    if (hasPartnerSupLamp) lamps.push({ id: 'partner_secondary', name: partnerName + "'s Second Lamp", online: partnerSupLampOnline === true, mine: false });

    let html = '<div class="status-popup-content">';
    html += '<h3>Lamp status</h3>';
    lamps.forEach(l => {
        const dotClass = l.online ? 'status-dot-green' : 'status-dot-red';
        let rowHtml = `<div class="status-lamp-row"`;

        if (!l.online && l.mine) {
            const safeNameAttr = escapeHtml(l.name).replace(/'/g, "\\'");
            rowHtml += ` onclick="promptRemoveLamp('${l.id}', '${safeNameAttr}')" style="cursor: pointer;" title="Click to remove offline lamp"`;
        }

        rowHtml += `><span class="status-lamp-dot ${dotClass}"></span><span class="status-lamp-name">${escapeHtml(l.name)}</span></div>`;
        html += rowHtml;
    });
    html += '</div>';

    popup.innerHTML = html;
}

window.promptRemoveLamp = function (lampId, lampName) {
    if (confirm(`Do you wish to remove ${lampName} from your group?`)) {
        let topic = "";
        if (lampId === 'primary') {
            topic = getTopic(myDeviceId, "status");
        } else if (lampId === 'secondary') {
            topic = getSupTopic(myDeviceId);
        }

        if (topic && mqttClient && mqttClient.connected) {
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
function sendSignal(hexColorOrPreset) {
    // If Co-Pomodoro is active, block signals so focus isn't interrupted!
    if (pomodoroState.active) {
        showToast("Signals are paused while Co-Pomodoro is running.");
        return;
    }

    // If Bonfire is active, sending any signal counts as adding a log to the fire!
    if (bonfireState.active) {
        handleAddLogFromUI();
        return;
    }

    if (!mqttClient || !mqttClient.connected) {
        alert("Not connected to your lamp network.");
        return;
    }
    const topic = getTopic(partnerDeviceId, "color_trigger");

    // If it's a preset object with cycle colors, encode as CC: payload
    if (typeof hexColorOrPreset === 'object' && hexColorOrPreset.type === 'cycle' && hexColorOrPreset.colors) {
        const parts = hexColorOrPreset.colors.map(c => {
            const hex = c.hex.replace('#', '');
            return `${hex},${c.hold},${c.trans}`;
        });
        const payload = 'CC:' + parts.join(';');
        mqttClient.publish(topic, payload);
        console.log(`Cycle signal sent: ${payload} → ${topic}`);
    } else {
        // Plain single color
        mqttClient.publish(topic, hexColorOrPreset);
        console.log(`Signal sent (but waiting receipt confirmation): ${hexColorOrPreset} → ${topic}`);
    }

    // Start read receipt tracking
    startReadReceiptTracking();

    const activeUid = localStorage.getItem("ll_uid");
    if (activeUid && backgroundMqttClients[activeUid]) {
        startGroupReadReceiptTracking(activeUid);
    }
}

// ==========================================================================
// Read Receipt (Delivery Confirmation)
// ==========================================================================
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

function confirmReadReceipt() {
    pendingReadReceipt = false;
    if (readReceiptTimeout) {
        clearTimeout(readReceiptTimeout);
        readReceiptTimeout = null;
    }

    const sub = document.getElementById("signalSubtitle");
    if (sub) {
        sub.innerText = "Signal delivered";
        sub.classList.remove("receipt-pending");
        sub.classList.add("receipt-confirmed");
    }

    if (signalStatusTimer) clearTimeout(signalStatusTimer);
    // Reset to default after 4 seconds
    signalStatusTimer = setTimeout(() => {
        signalStatusTimer = null;
        resetSignalSubtitle();
    }, 4000);

    const activeUid = localStorage.getItem("ll_uid");
    if (activeUid && backgroundMqttClients[activeUid]) {
        confirmGroupReadReceipt(activeUid);
    }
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

    const topic = getTopic(myDeviceId, "settings");

    setSelfPublishingForState(activeState, true);

    mqttClient.publish(topic, payload, { retain: true, qos: 1 }, (err) => {
        if (err) console.error("Failed to publish settings:", err);
        else console.log("Settings published to MQTT and retained:", payload);
    });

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
    // Reconcile each retained update against the original order. MQTT can
    // deliver the personal list and either shared snapshot in any order.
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

function receiveSharedPresets(state, records) {
    if (!PresetSharing.merge(state.sharedPresets, records)) return;
    localStorage.setItem("ll_shared_presets_" + state.uid, JSON.stringify([...state.sharedPresets.values()]));
    applyAccountPresets(state, state.personalPresets);
}

// Only publish our own ordering. Never write the partner's personal list.
function publishPresets(state, list) {
    applyAccountPresets(state, list);
    if (!state.client.connected) return;
    const topic = buildAccountTopic(state.delim, state.mqttUser, state.myDeviceId, "presets");
    state.client.publish(topic, JSON.stringify(state.presets), { retain: true, qos: 1 }, err => {
        if (err) showToast("Could not sync your signal list.", "error");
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

    // Last Tap display 
    const lastTapEl = document.getElementById("lastTapDisplay");
    if (lastTapEl) {
        if (mySettings.lastTapTimestamp > 0) {
            const tapDate = new Date(mySettings.lastTapTimestamp * 1000);
            lastTapEl.innerText = "Last received " + tapDate.toLocaleString(undefined, {
                month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit"
            });
            lastTapEl.title = tapDate.toLocaleString();
        } else {
            lastTapEl.innerText = "No signals received yet";
            lastTapEl.removeAttribute("title");
        }
    }

    updateTimeDisplay("nightStartDisplay", mySettings.nightStart || "22:00");
    updateTimeDisplay("nightEndDisplay", mySettings.nightEnd || "08:00");

    // Timezone
    const sel = document.getElementById("timezoneSelect");
    if (sel) sel.value = mySettings.timezone;

    // Firmware Version & Beta Program UI
    updateFirmwareUI();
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

function updateFirmwareUI() {
    const versions = window.LINKED_LAMP_VERSIONS || { stable: "1.0.0", beta: null };
    const activeUid = localStorage.getItem("ll_uid");
    const isBetaTester = (activeUid && localStorage.getItem("ll_beta_tester_" + activeUid) !== null)
        ? (localStorage.getItem("ll_beta_tester_" + activeUid) === "true")
        : (localStorage.getItem("ll_beta_tester") === "true");

    const initToggle = document.getElementById("betaTesterInitToggle");
    if (initToggle) initToggle.checked = isBetaTester;

    // Determine target version for this user
    let targetVersion = versions.stable;
    if (isBetaTester && versions.beta && compareVersions(versions.beta, versions.stable) > 0) {
        targetVersion = versions.beta;
    }

    // Check if the lamp has reported a firmware version.
    // If no firmware version is reported by the lamp (e.g. running older unversioned firmware),
    // it is NOT up to date and must show the update button!
    const reportedFw = mySettings.fwVersion || localStorage.getItem("ll_fw_version_" + myDeviceId);
    const updateAvailable = !reportedFw || (compareVersions(targetVersion, reportedFw) > 0);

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

function triggerUpdate(targetVersion) {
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

        if (targetVersion && targetVersion.includes("beta")) {
            otaUrl += (otaUrl.includes("?") ? "&" : "?") + "beta=1";
        }

        mqttClient.publish(getTopic(myDeviceId, "color_trigger"), "OTA:" + otaUrl);
        alert("Update command sent! Your lamp will restart shortly. This could take upto 5 minutes. Please do not restart your device in the meantime even if it goes offline.");

        // Clear all browser caches and force a hard reload to pick up new CSS/JS
        forceHardReload();
    } else {
        alert("Not connected to your lamp network.");
    }
}

function forceHardReload() {
    // Clear Cache API (all cached assets)
    if ('caches' in window) {
        caches.keys().then(names => {
            return Promise.all(names.map(name => caches.delete(name)));
        }).then(() => {
            console.log("All caches cleared.");
            // Hard reload bypassing browser cache
            window.location.reload(true);
        });
    } else {
        // Fallback: reload with cache-busting query param
        const url = new URL(window.location.href);
        url.searchParams.set('_cb', Date.now());
        window.location.replace(url.href);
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
    }
};

let ambientColorBeforeEdit = null;
let selectedAmbientModeCode = "SOLID";

function getAmbientModeCode(val) {
    if (!val) return "SOLID";
    const v = String(val).trim().toUpperCase();
    if (v === "FIRE" || v === "BREATH" || v === "LAVA" || v === "RAIN" || v === "AURORA") {
        return v;
    }
    return "SOLID";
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

// ==========================================================================
// High-Fidelity Borderless Canvas Simulation Engine for Ambient Lighting
// ==========================================================================
class AmbientCanvasRenderer {
    constructor(canvasId) {
        this.canvasId = canvasId;
        this.canvas = document.getElementById(canvasId);
        this.ctx = this.canvas ? this.canvas.getContext("2d") : null;
        this.animId = null;
        this.currentMode = null;
        this.lastTime = 0;
        this.elapsed = 0;

        // Particle systems & states
        this.fireParticles = [];
        this.fireSparks = [];
        this.raindrops = [];
        this.ripples = [];
        this.splashes = [];
        this.lightningTime = 0;
        this.auroraStars = [];
        this.breatheMotes = [];
        this.lavaBlobs = [];

        this.initStaticElements();
    }

    initStaticElements() {
        // Star canopy for Aurora
        this.auroraStars = [];
        for (let i = 0; i < 90; i++) {
            this.auroraStars.push({
                x: Math.random() * 800,
                y: Math.random() * 300,
                r: Math.random() * 1.6 + 0.6,
                phase: Math.random() * Math.PI * 2,
                speed: Math.random() * 2 + 1.2,
                alpha: Math.random() * 0.7 + 0.3
            });
        }

        // Stardust motes for Breathe
        this.breatheMotes = [];
        for (let i = 0; i < 35; i++) {
            this.breatheMotes.push({
                x: 400 + (Math.random() - 0.5) * 440,
                y: 220 + (Math.random() - 0.5) * 320,
                vx: (Math.random() - 0.5) * 0.45,
                vy: (Math.random() - 0.5) * 0.45,
                r: Math.random() * 1.8 + 0.8,
                phase: Math.random() * Math.PI * 2,
                alpha: Math.random() * 0.6 + 0.2
            });
        }

        // Rain setup
        this.initRain();

        // Lava blobs
        this.initLavaBlobs();
    }

    initRain() {
        this.raindrops = [];
        for (let i = 0; i < 150; i++) {
            this.raindrops.push(this.createRaindrop(true));
        }
        this.ripples = [];
        this.splashes = [];
        // Natural thunderstorm pacing: first strike at ~4.5s so user sees it quickly, then 14-22s intervals
        this.nextLightningTime = 4.5 + Math.random() * 2.0;
        this.lightningActive = false;
        this.lightningStartTime = 0;
        this.lightningBolt = null;
    }

    createRaindrop(randomY = false) {
        // Natural 3D depth layer: z from 0.25 (distant) to 1.0 (foreground)
        const z = Math.random() * 0.75 + 0.25;
        const speed = (18 + Math.random() * 14) * z;
        const length = (22 + Math.random() * 26) * z;
        const thickness = (0.8 + Math.random() * 1.4) * z;
        const alpha = (0.2 + Math.random() * 0.7) * z;
        return {
            x: Math.random() * 960 - 80,
            y: randomY ? Math.random() * 460 : -Math.random() * 60 - 20,
            z: z,
            vx: -Math.tan(14 * Math.PI / 180) * speed, // natural 14° wind slant
            vy: speed,
            length: length,
            thickness: thickness,
            alpha: alpha
        };
    }

    createLightningBolt(startX, startY, endX, endY) {
        const segments = [];
        let curX = startX;
        let curY = startY;
        const steps = 14;
        const dy = (endY - startY) / steps;

        for (let i = 0; i < steps; i++) {
            const nextY = curY + dy;
            const deviation = (Math.random() - 0.5) * 48;
            const nextX = curX + deviation + (endX - curX) * 0.12;
            segments.push({ x1: curX, y1: curY, x2: nextX, y2: nextY, isMain: true });

            // Forked branches
            if (Math.random() < 0.38 && i > 2 && i < steps - 2) {
                let branchX = nextX;
                let branchY = nextY;
                const branchSteps = 3 + Math.floor(Math.random() * 4);
                const branchDir = Math.random() < 0.5 ? -1 : 1;
                for (let b = 0; b < branchSteps; b++) {
                    const bNextX = branchX + branchDir * (14 + Math.random() * 20);
                    const bNextY = branchY + (10 + Math.random() * 16);
                    segments.push({ x1: branchX, y1: branchY, x2: bNextX, y2: bNextY, isMain: false });
                    branchX = bNextX;
                    branchY = bNextY;
                }
            }

            curX = nextX;
            curY = nextY;
        }
        return segments;
    }

    initLavaBlobs() {
        // Authentic retro lava lamp: 2-3 persistent droplets with genuine fluid physics & collision merging
        this.lavaBlobs = [
            {
                id: 0,
                curX: 400,
                y: 280,
                r: 24,
                baseR: 24,
                vy: -15, // buoyant rise
                state: "RISING",
                dwellTimer: 0,
                dwellTotal: 3.5,
                driftSpeed: 0.5,
                phase: 0.2,
                wobble: 0,
                active: true,
                mergedInto: -1,
                mergedTimer: 0
            },
            {
                id: 1,
                curX: 400,
                y: 165,
                r: 20,
                baseR: 20,
                vy: 14, // cool sinking
                state: "SINKING",
                dwellTimer: 0,
                dwellTotal: 3.8,
                driftSpeed: 0.65,
                phase: 3.1,
                wobble: 0,
                active: true,
                mergedInto: -1,
                mergedTimer: 0
            },
            {
                id: 2,
                curX: 400,
                y: 350,
                r: 16,
                baseR: 16,
                vy: -12,
                state: "DWELL_BOTTOM",
                dwellTimer: 2.2, // will erupt after 2.2s
                dwellTotal: 3.6,
                driftSpeed: 0.42,
                phase: 1.6,
                wobble: 0,
                active: true,
                mergedInto: -1,
                mergedTimer: 0
            }
        ];
        this.bottomRecoil = 0;
        this.topRecoil = 0;
    }

    start(mode) {
        this.stop();
        if (!this.canvas) {
            this.canvas = document.getElementById(this.canvasId);
            if (this.canvas) this.ctx = this.canvas.getContext("2d");
        }
        if (!this.ctx) return;

        this.currentMode = mode;
        this.lastTime = performance.now();
        this.elapsed = 0;
        this.fireParticles = [];
        this.fireSparks = [];

        if (mode === "RAIN") this.initRain();
        if (mode === "LAVA") this.initLavaBlobs();

        const loop = (now) => {
            const dt = Math.min((now - this.lastTime) / 1000, 0.08);
            this.lastTime = now;
            this.elapsed += dt;

            this.render(dt);
            this.animId = requestAnimationFrame(loop);
        };
        this.animId = requestAnimationFrame(loop);
    }

    stop() {
        if (this.animId) {
            cancelAnimationFrame(this.animId);
            this.animId = null;
        }
        if (this.ctx) {
            this.ctx.clearRect(0, 0, 800, 480);
        }
        this.currentMode = null;
    }

    render(dt) {
        const ctx = this.ctx;
        if (!ctx) return;

        // Completely transparent clear - NO BOX!
        ctx.clearRect(0, 0, 800, 480);

        switch (this.currentMode) {
            case "FIRE":
                this.renderFireplace(ctx, dt);
                break;
            case "BREATH":
                this.renderBreathe(ctx, dt);
                break;
            case "LAVA":
                this.renderLavaLamp(ctx, dt);
                break;
            case "RAIN":
                this.renderRain(ctx, dt);
                break;
            case "AURORA":
                this.renderAurora(ctx, dt);
                break;
        }
    }

    // =========================================================================
    // 1. Realistic Fireplace Simulation
    // =========================================================================
    renderFireplace(ctx, dt) {
        ctx.save();

        // 1. Background Warmth Radials (borderless natural ambient glow)
        const flicker = Math.sin(this.elapsed * 4.5) * 0.04 + Math.sin(this.elapsed * 9.2) * 0.02;
        const ambientAlpha = 0.22 + flicker;
        const ambientGrad = ctx.createRadialGradient(400, 390, 20, 400, 390, 300);
        ambientGrad.addColorStop(0, `rgba(255, 90, 0, ${ambientAlpha})`);
        ambientGrad.addColorStop(0.5, `rgba(255, 45, 0, ${ambientAlpha * 0.5})`);
        ambientGrad.addColorStop(1, "rgba(255, 30, 0, 0)");
        ctx.fillStyle = ambientGrad;
        ctx.beginPath();
        ctx.arc(400, 390, 300, 0, Math.PI * 2);
        ctx.fill();

        // 2. Realistic Charred Firewood Logs & Incandescent Coals
        // Charcoal coals bed
        const coalHeat = 0.75 + 0.25 * Math.sin(this.elapsed * 3.8);
        const coalGrad = ctx.createRadialGradient(400, 410, 10, 400, 410, 140);
        coalGrad.addColorStop(0, `rgba(255, 120, 0, ${coalHeat})`);
        coalGrad.addColorStop(0.4, `rgba(255, 40, 0, ${coalHeat * 0.8})`);
        coalGrad.addColorStop(0.8, "rgba(60, 12, 4, 0.9)");
        coalGrad.addColorStop(1, "rgba(20, 4, 2, 0)");
        ctx.fillStyle = coalGrad;
        ctx.beginPath();
        ctx.ellipse(400, 412, 130, 24, 0, 0, Math.PI * 2);
        ctx.fill();

        // Rear log
        ctx.save();
        ctx.translate(400, 385);
        ctx.rotate(-0.04);
        const rearLogGrad = ctx.createLinearGradient(-100, -12, 100, 12);
        rearLogGrad.addColorStop(0, "#120603");
        rearLogGrad.addColorStop(0.5, "#250d06");
        rearLogGrad.addColorStop(1, "#120603");
        ctx.fillStyle = rearLogGrad;
        ctx.beginPath();
        ctx.roundRect(-95, -12, 190, 24, 8);
        ctx.fill();
        ctx.restore();

        // Front left log
        ctx.save();
        ctx.translate(345, 405);
        ctx.rotate(0.18);
        const leftLogGrad = ctx.createLinearGradient(-60, -14, 60, 14);
        leftLogGrad.addColorStop(0, "#190804");
        leftLogGrad.addColorStop(0.45, "#3b160b");
        leftLogGrad.addColorStop(1, "#150603");
        ctx.fillStyle = leftLogGrad;
        ctx.beginPath();
        ctx.roundRect(-60, -14, 120, 28, 8);
        ctx.fill();
        // Glowing ember fissures on log
        ctx.strokeStyle = `rgba(255, 140, 0, ${0.6 + coalHeat * 0.35})`;
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.moveTo(-35, 0); ctx.lineTo(25, -2);
        ctx.stroke();
        ctx.restore();

        // Front right log
        ctx.save();
        ctx.translate(455, 405);
        ctx.rotate(-0.18);
        const rightLogGrad = ctx.createLinearGradient(-60, -14, 60, 14);
        rightLogGrad.addColorStop(0, "#150603");
        rightLogGrad.addColorStop(0.5, "#35140a");
        rightLogGrad.addColorStop(1, "#190804");
        ctx.fillStyle = rightLogGrad;
        ctx.beginPath();
        ctx.roundRect(-60, -14, 120, 28, 8);
        ctx.fill();
        // Ember crack
        ctx.strokeStyle = `rgba(255, 120, 0, ${0.55 + coalHeat * 0.35})`;
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.moveTo(-20, -2); ctx.lineTo(35, 1);
        ctx.stroke();
        ctx.restore();

        // 3. Thermal Fluid Flame Particles (Buoyant Convection Physics)
        // Spawn new buoyant flame particles
        for (let i = 0; i < 5; i++) {
            this.fireParticles.push({
                x: 400 + (Math.random() - 0.5) * 85,
                y: 400 + (Math.random() - 0.5) * 18,
                vx: (Math.random() - 0.5) * 0.9,
                vy: -Math.random() * 2.8 - 2.4,
                size: Math.random() * 26 + 22,
                maxLife: Math.random() * 0.65 + 0.45,
                life: 0,
                turbulence: Math.random() * 100
            });
        }

        // Draw flames with additive blending for true white-hot luminescence
        ctx.globalCompositeOperation = "screen";
        for (let i = this.fireParticles.length - 1; i >= 0; i--) {
            const p = this.fireParticles[i];
            p.life += dt;
            if (p.life >= p.maxLife) {
                this.fireParticles.splice(i, 1);
                continue;
            }

            p.vy -= 6.5 * dt; // upward thermal acceleration
            p.x += Math.sin(p.turbulence + p.y * 0.035 + this.elapsed * 8) * 1.8 + p.vx;
            p.y += p.vy;

            const t = p.life / p.maxLife; // 0 (birth) to 1 (death)
            const r = p.size * (1 - t * 0.72);
            if (r <= 0.5) continue;

            const fGrad = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r);
            if (t < 0.22) {
                // White-yellow blazing core
                fGrad.addColorStop(0, "rgba(255, 255, 240, 0.95)");
                fGrad.addColorStop(0.35, "rgba(255, 210, 80, 0.85)");
                fGrad.addColorStop(0.7, "rgba(255, 120, 0, 0.5)");
                fGrad.addColorStop(1, "rgba(255, 40, 0, 0)");
            } else if (t < 0.6) {
                // Golden amber flame mantle
                fGrad.addColorStop(0, "rgba(255, 220, 80, 0.88)");
                fGrad.addColorStop(0.4, "rgba(255, 140, 0, 0.75)");
                fGrad.addColorStop(0.8, "rgba(240, 50, 0, 0.4)");
                fGrad.addColorStop(1, "rgba(200, 20, 0, 0)");
            } else {
                // Cooling scarlet crimson tips
                const alpha = (1 - t) / 0.4;
                fGrad.addColorStop(0, `rgba(255, 110, 0, ${alpha * 0.7})`);
                fGrad.addColorStop(0.5, `rgba(220, 30, 0, ${alpha * 0.5})`);
                fGrad.addColorStop(1, "rgba(100, 10, 0, 0)");
            }

            ctx.fillStyle = fGrad;
            ctx.beginPath();
            ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
            ctx.fill();
        }

        // 4. Ascending Sparks & Micro-Embers
        if (Math.random() < 0.35 && this.fireSparks.length < 25) {
            this.fireSparks.push({
                x: 400 + (Math.random() - 0.5) * 80,
                y: 390 + (Math.random() - 0.5) * 15,
                vx: (Math.random() - 0.5) * 1.5,
                vy: -Math.random() * 4.5 - 3.0,
                r: Math.random() * 1.8 + 1.0,
                maxLife: Math.random() * 1.2 + 0.8,
                life: 0,
                swirl: Math.random() * 50
            });
        }

        for (let i = this.fireSparks.length - 1; i >= 0; i--) {
            const spk = this.fireSparks[i];
            spk.life += dt;
            if (spk.life >= spk.maxLife) {
                this.fireSparks.splice(i, 1);
                continue;
            }
            spk.vy -= 1.8 * dt;
            spk.x += Math.sin(spk.swirl + this.elapsed * 7) * 2.2 + spk.vx;
            spk.y += spk.vy;

            const alpha = 1 - spk.life / spk.maxLife;
            ctx.fillStyle = `rgba(255, 235, 180, ${alpha})`;
            ctx.shadowColor = "#ff7700";
            ctx.shadowBlur = 6;
            ctx.beginPath();
            ctx.arc(spk.x, spk.y, spk.r, 0, Math.PI * 2);
            ctx.fill();
            ctx.shadowBlur = 0;
        }

        ctx.restore();
    }

    // =========================================================================
    // 2. Realistic, Bug-Free Breathe Simulation (Lavender Harmonic Pulse)
    // =========================================================================
    renderBreathe(ctx, dt) {
        ctx.save();
        const centerX = 400;
        const centerY = 220;

        // Smooth mathematical sinusoidal respiratory cycle
        const cycle = (Math.sin(this.elapsed * 1.15) + 1) * 0.5;
        const smoothCycle = cycle * cycle * (3 - 2 * cycle); // smoothstep ease-in-out

        // 1. Concentric Harmonic Wavefronts
        for (let i = 0; i < 3; i++) {
            const progress = ((this.elapsed * 0.22 + i * 0.33) % 1);
            const ringR = 55 + progress * 175;
            const ringAlpha = Math.sin(progress * Math.PI) * (0.22 + smoothCycle * 0.32);
            ctx.strokeStyle = `rgba(199, 125, 255, ${ringAlpha})`;
            ctx.lineWidth = 1.6;
            ctx.beginPath();
            ctx.arc(centerX, centerY, ringR, 0, Math.PI * 2);
            ctx.stroke();
        }

        // 2. Volumetric Celestial Corona Glow
        const coronaR = 120 + smoothCycle * 85;
        const coronaGrad = ctx.createRadialGradient(centerX, centerY, 20, centerX, centerY, coronaR);
        coronaGrad.addColorStop(0, `rgba(224, 170, 255, ${0.45 + smoothCycle * 0.35})`);
        coronaGrad.addColorStop(0.35, `rgba(157, 78, 221, ${0.25 + smoothCycle * 0.22})`);
        coronaGrad.addColorStop(0.7, `rgba(90, 24, 154, ${0.08 + smoothCycle * 0.12})`);
        coronaGrad.addColorStop(1, "rgba(36, 0, 70, 0)");
        ctx.fillStyle = coronaGrad;
        ctx.beginPath();
        ctx.arc(centerX, centerY, coronaR, 0, Math.PI * 2);
        ctx.fill();

        // 3. Subsurface Scattering Celestial Core Orb
        const orbR = 46 + smoothCycle * 26;
        const orbGrad = ctx.createRadialGradient(centerX - 16, centerY - 16, 4, centerX, centerY, orbR);
        orbGrad.addColorStop(0, "#FFFFFF");
        orbGrad.addColorStop(0.25, "#F3E8FF");
        orbGrad.addColorStop(0.65, "#C77DFF");
        orbGrad.addColorStop(0.9, "#7B2CBF");
        orbGrad.addColorStop(1, "#3C096C");
        ctx.fillStyle = orbGrad;
        ctx.beginPath();
        ctx.arc(centerX, centerY, orbR, 0, Math.PI * 2);
        ctx.fill();

        // Spherical glass sheen highlight
        ctx.fillStyle = `rgba(255, 255, 255, ${0.45 + (1 - smoothCycle) * 0.3})`;
        ctx.beginPath();
        ctx.ellipse(centerX - 14, centerY - 14, orbR * 0.32, orbR * 0.17, -0.42, 0, Math.PI * 2);
        ctx.fill();

        // 4. Floating Celestial Stardust Motes
        for (const m of this.breatheMotes) {
            m.x += m.vx;
            m.y += m.vy;
            if (m.x < 150) m.x = 650;
            if (m.x > 650) m.x = 150;
            if (m.y < 50) m.y = 390;
            if (m.y > 390) m.y = 50;

            const moteAlpha = (0.25 + 0.55 * Math.sin(m.phase + this.elapsed * 2.2)) * (0.6 + smoothCycle * 0.4);
            ctx.fillStyle = `rgba(224, 170, 255, ${Math.max(0, moteAlpha)})`;
            ctx.beginPath();
            ctx.arc(m.x, m.y, m.r, 0, Math.PI * 2);
            ctx.fill();
        }

        ctx.restore();
    }

    // =========================================================================
    // Helper: Viscous Liquid Surface Tension Bridge (Metaball Neck)
    // =========================================================================
    // Helper: Viscous Liquid Surface Tension Bridge (Metaball Meniscus Neck)
    // =========================================================================
    drawViscousBridge(ctx, x1, y1, r1, x2, y2, r2) {
        const dx = x2 - x1;
        const dy = y2 - y1;
        const dist = Math.hypot(dx, dy);
        const maxDist = (r1 + r2) * 1.55;
        if (dist <= 0 || dist >= maxDist || dist <= Math.abs(r1 - r2) * 0.75) return;

        const angle = Math.atan2(dy, dx);
        const tension = Math.pow(Math.max(0, 1 - dist / maxDist), 1.15);
        const spread = (Math.PI * 0.44) * tension;

        const a1 = angle + spread;
        const a2 = angle - spread;
        const a3 = angle + Math.PI - spread;
        const a4 = angle + Math.PI + spread;

        const p1x = x1 + Math.cos(a1) * r1;
        const p1y = y1 + Math.sin(a1) * r1;
        const p2x = x2 + Math.cos(a3) * r2;
        const p2y = y2 + Math.sin(a3) * r2;
        const p3x = x2 + Math.cos(a4) * r2;
        const p3y = y2 + Math.sin(a4) * r2;
        const p4x = x1 + Math.cos(a2) * r1;
        const p4y = y1 + Math.sin(a2) * r1;

        const midX = (x1 + x2) * 0.5;
        const midY = (y1 + y2) * 0.5;
        const normX = -dy / dist;
        const normY = dx / dist;
        const pinch = dist * 0.26 * (1 - tension * 0.38);

        // Fluid meniscus gradient - seamlessly blends into the molten crimson/orange wax
        const bridgeGrad = ctx.createLinearGradient(x1, y1, x2, y2);
        bridgeGrad.addColorStop(0, "#D01200");
        bridgeGrad.addColorStop(0.35, "#FF5000");
        bridgeGrad.addColorStop(0.65, "#FF5000");
        bridgeGrad.addColorStop(1, "#D01200");

        ctx.fillStyle = bridgeGrad;
        ctx.beginPath();
        ctx.moveTo(p1x, p1y);
        ctx.quadraticCurveTo(midX + normX * pinch, midY + normY * pinch, p2x, p2y);
        ctx.lineTo(p3x, p3y);
        ctx.quadraticCurveTo(midX - normX * pinch, midY - normY * pinch, p4x, p4y);
        ctx.closePath();
        ctx.fill();
    }

    renderDroplet(ctx, blob) {
        if (!blob.active) return;
        const isRising = (blob.state === "RISING" || blob.state === "SEPARATING_BOTTOM");
        const isSinking = (blob.state === "SINKING" || blob.state === "SEPARATING_TOP");

        let stretchY = 1.0;
        let stretchX = 1.0;
        if (blob.state === "SEPARATING_BOTTOM") {
            stretchY = 1.28;
            stretchX = 0.82;
        } else if (blob.state === "SEPARATING_TOP") {
            stretchY = 1.28;
            stretchX = 0.82;
        } else if (isRising) {
            stretchY = 1.12;
            stretchX = 0.92;
        } else if (isSinking) {
            stretchY = 0.92;
            stretchX = 1.08;
        }

        // Viscoelastic wobble relaxation
        if (blob.wobble > 0.01) {
            const wobbleWave = Math.sin(this.elapsed * 12) * blob.wobble * 0.18;
            stretchY += wobbleWave;
            stretchX -= wobbleWave;
        }

        const rx = blob.r * stretchX;
        const ry = blob.r * stretchY;

        // Rich molten wax body gradient (Constant across entire lamp, never shifts color!)
        const waxGrad = ctx.createRadialGradient(
            blob.curX - rx * 0.25, blob.y - ry * 0.28, Math.max(1, rx * 0.08),
            blob.curX, blob.y, Math.max(rx, ry) * 1.05
        );
        waxGrad.addColorStop(0, "#FFBA00");    // molten incandescent golden core
        waxGrad.addColorStop(0.32, "#FF5000"); // fiery lava orange
        waxGrad.addColorStop(0.72, "#D01200"); // rich molten crimson body
        waxGrad.addColorStop(0.94, "#800200"); // deep ruby boundary rim
        waxGrad.addColorStop(1, "#500000");    // soft ambient edge falloff

        ctx.fillStyle = waxGrad;
        ctx.beginPath();
        ctx.ellipse(blob.curX, blob.y, rx, ry, 0, 0, Math.PI * 2);
        ctx.fill();

        // 3D Spherical Specular Glass / Wax Sheen Highlight
        const specGrad = ctx.createRadialGradient(
            blob.curX - rx * 0.32, blob.y - ry * 0.32, 1,
            blob.curX - rx * 0.32, blob.y - ry * 0.32, rx * 0.45
        );
        specGrad.addColorStop(0, "rgba(255, 255, 255, 0.44)");
        specGrad.addColorStop(1, "rgba(255, 255, 255, 0)");
        ctx.fillStyle = specGrad;
        ctx.beginPath();
        ctx.ellipse(blob.curX - rx * 0.32, blob.y - ry * 0.32, rx * 0.36, ry * 0.28, -0.25, 0, Math.PI * 2);
        ctx.fill();
    }

    checkPoolRelease(parentBlob, poolType) {
        // If parent blob absorbed another, release it in this pool with independence
        for (const child of this.lavaBlobs) {
            if (!child.active && child.mergedInto === parentBlob.id) {
                child.active = true;
                child.mergedInto = -1;
                child.r = child.baseR;
                parentBlob.r = parentBlob.baseR;
                if (poolType === "TOP") {
                    child.state = "DWELL_TOP";
                    child.dwellTimer = 2.0;
                    child.y = 100;
                } else {
                    child.state = "DWELL_BOTTOM";
                    child.dwellTimer = 2.0;
                    child.y = 352;
                }
            }
        }
    }

    // =========================================================================
    // 3. Authentic Retro Rocket Lava Lamp (Graceful Separation & Collision Merging)
    // =========================================================================
    renderLavaLamp(ctx, dt) {
        ctx.save();
        const cx = 400;

        // Subtle ambient backglow in the room
        const bgGlow = ctx.createRadialGradient(cx, 240, 10, cx, 240, 220);
        bgGlow.addColorStop(0, "rgba(255, 75, 0, 0.22)");
        bgGlow.addColorStop(0.55, "rgba(255, 35, 0, 0.07)");
        bgGlow.addColorStop(1, "rgba(255, 20, 0, 0)");
        ctx.fillStyle = bgGlow;
        ctx.beginPath();
        ctx.arc(cx, 240, 220, 0, Math.PI * 2);
        ctx.fill();

        // Helper path function for the contoured glass vessel interior
        const traceGlassProfile = () => {
            ctx.beginPath();
            ctx.moveTo(cx - 38, 88);
            ctx.bezierCurveTo(cx - 40, 135, cx - 48, 195, cx - 58, 255);
            ctx.bezierCurveTo(cx - 67, 305, cx - 68, 345, cx - 64, 368);
            ctx.lineTo(cx + 64, 368);
            ctx.bezierCurveTo(cx + 68, 345, cx + 67, 305, cx + 58, 255);
            ctx.bezierCurveTo(cx + 48, 195, cx + 40, 135, cx + 38, 88);
            ctx.closePath();
        };

        // 1. Clip EVERYTHING inside the glass vessel to guarantee zero bleed outside
        ctx.save();
        traceGlassProfile();
        ctx.clip();

        // Liquid Suspension Medium (Deep jewel-tone royal amethyst to warm ruby)
        const liquidGrad = ctx.createLinearGradient(0, 88, 0, 368);
        liquidGrad.addColorStop(0, "#16021c");
        liquidGrad.addColorStop(0.45, "#380528");
        liquidGrad.addColorStop(0.85, "#580830");
        liquidGrad.addColorStop(1, "#300318");
        ctx.fillStyle = liquidGrad;
        ctx.fill();

        // Heating Coil Radiant Bulb Glow at base
        const bulbGlow = ctx.createRadialGradient(cx, 368, 5, cx, 368, 95);
        bulbGlow.addColorStop(0, "rgba(255, 200, 70, 0.95)");
        bulbGlow.addColorStop(0.35, "rgba(255, 110, 10, 0.65)");
        bulbGlow.addColorStop(0.7, "rgba(255, 40, 0, 0.2)");
        bulbGlow.addColorStop(1, "rgba(255, 20, 0, 0)");
        ctx.fillStyle = bulbGlow;
        ctx.fill();

        // Coiled metallic spring loops at bottom of bottle
        ctx.strokeStyle = "rgba(255, 215, 140, 0.75)";
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        for (let s = -48; s <= 48; s += 8) {
            ctx.arc(cx + s, 362 + Math.sin((s + this.elapsed * 2) * 0.4) * 2.2, 3.8, 0, Math.PI * 2);
        }
        ctx.stroke();

        // 2. Physics & Fluid Lifecycle Simulation
        // Decay reservoir recoils
        this.bottomRecoil = Math.max(0, this.bottomRecoil - dt * 2.2);
        this.topRecoil = Math.max(0, this.topRecoil - dt * 2.2);

        // Update each droplet's physics & state machine
        for (const blob of this.lavaBlobs) {
            blob.wobble = Math.max(0, blob.wobble - dt * 1.2);

            // Centered convection drift (strictly within cx ± 5px)
            const maxDrift = (blob.y < 140) ? 3.8 : 5.0;
            blob.curX = cx + Math.sin(blob.phase + this.elapsed * blob.driftSpeed) * maxDrift;

            if (blob.state === "DWELL_BOTTOM") {
                blob.y = 352 + Math.sin(this.elapsed * 1.6 + blob.phase) * 1.5;
                blob.dwellTimer -= dt;
                if (blob.dwellTimer <= 0) {
                    blob.state = "SEPARATING_BOTTOM";
                    blob.vy = -12;
                }
            } else if (blob.state === "SEPARATING_BOTTOM") {
                blob.y += blob.vy * dt;
                // Graceful pinch-off at threshold
                if (blob.y <= 308) {
                    blob.state = "RISING";
                    blob.vy = -16 - Math.random() * 3;
                    blob.wobble = 0.8;
                    this.bottomRecoil = 1.0;
                }
            } else if (blob.state === "RISING") {
                blob.y += blob.vy * dt;
                // Arrival at top pool
                if (blob.y <= 135) {
                    blob.state = "MERGING_TOP";
                    blob.vy = -8;
                }
            } else if (blob.state === "MERGING_TOP") {
                blob.y += blob.vy * dt;
                if (blob.y <= 104) {
                    blob.y = 104;
                    blob.state = "DWELL_TOP";
                    blob.dwellTimer = blob.dwellTotal;
                    this.topRecoil = 1.0;
                    this.checkPoolRelease(blob, "TOP");
                }
            } else if (blob.state === "DWELL_TOP") {
                blob.y = 102 + Math.sin(this.elapsed * 1.4 + blob.phase) * 1.5;
                blob.dwellTimer -= dt;
                if (blob.dwellTimer <= 0) {
                    blob.state = "SEPARATING_TOP";
                    blob.vy = 12;
                }
            } else if (blob.state === "SEPARATING_TOP") {
                blob.y += blob.vy * dt;
                // Graceful pinch-off at threshold
                if (blob.y >= 148) {
                    blob.state = "SINKING";
                    blob.vy = 15 + Math.random() * 3;
                    blob.wobble = 0.8;
                    this.topRecoil = 1.0;
                }
            } else if (blob.state === "SINKING") {
                blob.y += blob.vy * dt;
                // Arrival at bottom pool
                if (blob.y >= 315) {
                    blob.state = "MERGING_BOTTOM";
                    blob.vy = 8;
                }
            } else if (blob.state === "MERGING_BOTTOM") {
                blob.y += blob.vy * dt;
                if (blob.y >= 348) {
                    blob.y = 348;
                    blob.state = "DWELL_BOTTOM";
                    blob.dwellTimer = blob.dwellTotal;
                    this.bottomRecoil = 1.0;
                    this.checkPoolRelease(blob, "BOTTOM");
                }
            }
        }

        // Check for collisions between active free droplets floating in the chamber
        for (let i = 0; i < this.lavaBlobs.length; i++) {
            for (let j = i + 1; j < this.lavaBlobs.length; j++) {
                const b1 = this.lavaBlobs[i];
                const b2 = this.lavaBlobs[j];
                if (!b1.active || !b2.active) continue;
                if ((b1.state !== "RISING" && b1.state !== "SINKING") ||
                    (b2.state !== "RISING" && b2.state !== "SINKING")) continue;

                const dist = Math.hypot(b1.curX - b2.curX, b1.y - b2.y);
                if (dist < (b1.r + b2.r) * 0.95) {
                    // Droplets collide! Merge smaller into larger
                    const parent = (b1.r >= b2.r) ? b1 : b2;
                    const child = (b1.r >= b2.r) ? b2 : b1;

                    child.active = false;
                    child.mergedInto = parent.id;
                    // Combined volume: R = cbrt(r1^3 + r2^3)
                    parent.r = Math.min(30, Math.cbrt(Math.pow(parent.r, 3) + Math.pow(child.r, 3)));
                    parent.wobble = 1.0;
                    parent.mergedTimer = 6.0;
                    // Momentum transfer
                    parent.vy = (parent.vy * 0.6) + (child.vy * 0.4);
                    if (Math.abs(parent.vy) < 6) parent.vy = parent.state === "RISING" ? -12 : 12;
                }
            }
        }

        // If a merged blob stays in column, cleave back into two droplets
        for (const parent of this.lavaBlobs) {
            if (parent.active && parent.r > parent.baseR * 1.1) {
                parent.mergedTimer -= dt;
                if (parent.mergedTimer <= 0 && (parent.state === "RISING" || parent.state === "SINKING")) {
                    for (const child of this.lavaBlobs) {
                        if (!child.active && child.mergedInto === parent.id) {
                            child.active = true;
                            child.mergedInto = -1;
                            child.r = child.baseR;
                            parent.r = parent.baseR;
                            child.curX = parent.curX;
                            child.y = parent.y + (parent.state === "RISING" ? 18 : -18);
                            child.state = parent.state === "RISING" ? "SINKING" : "RISING";
                            child.vy = parent.state === "RISING" ? 14 : -14;
                            parent.wobble = 0.9;
                            child.wobble = 0.9;
                            break;
                        }
                    }
                }
            }
        }

        // 3. Render Top Cooling Wax Pool (Meniscus reservoir with dynamic recoil)
        const topRecoilOffset = Math.sin(this.elapsed * 8) * this.topRecoil * 3.5;
        const topPoolH = 16 + Math.sin(this.elapsed * 1.2) * 2.0 + topRecoilOffset;
        const topWaxGrad = ctx.createLinearGradient(0, 88, 0, 88 + topPoolH);
        topWaxGrad.addColorStop(0, "#600000");
        topWaxGrad.addColorStop(0.3, "#B01000");
        topWaxGrad.addColorStop(0.75, "#FF5000");
        topWaxGrad.addColorStop(1, "#FF9E00");
        ctx.fillStyle = topWaxGrad;
        ctx.beginPath();
        ctx.moveTo(cx - 38, 88);
        ctx.bezierCurveTo(cx - 28, 88 + topPoolH * 1.2, cx + 28, 88 + topPoolH * 1.2, cx + 38, 88);
        ctx.closePath();
        ctx.fill();

        // 4. Render Bottom Heated Molten Reservoir (Molten dome over coil with dynamic recoil)
        const botRecoilOffset = Math.sin(this.elapsed * 8) * this.bottomRecoil * 4.0;
        const baseMoundH = 30 + Math.sin(this.elapsed * 1.4) * 2.5 + botRecoilOffset;
        const baseWaxGrad = ctx.createRadialGradient(
            cx, 368, 6,
            cx, 368 - baseMoundH * 0.4, baseMoundH * 1.4
        );
        baseWaxGrad.addColorStop(0, "#FFC020");   // bright molten gold directly above coil
        baseWaxGrad.addColorStop(0.35, "#FF5000"); // fiery orange
        baseWaxGrad.addColorStop(0.75, "#D01200"); // molten crimson
        baseWaxGrad.addColorStop(1, "#750000");   // deep ruby
        ctx.fillStyle = baseWaxGrad;
        ctx.beginPath();
        ctx.moveTo(cx - 64, 368);
        ctx.bezierCurveTo(cx - 48, 368 - baseMoundH * 1.3, cx + 48, 368 - baseMoundH * 1.3, cx + 64, 368);
        ctx.closePath();
        ctx.fill();

        // 5. Draw Viscous Meniscus Bridges (Metaball Merging and Detaching)
        // A. Viscous neck to bottom pool (graceful separation when rising, smooth merging when sinking)
        for (const blob of this.lavaBlobs) {
            if (blob.active && (blob.state === "SEPARATING_BOTTOM" || blob.state === "MERGING_BOTTOM" || blob.y > 275)) {
                this.drawViscousBridge(ctx, blob.curX, blob.y, blob.r, cx, 368 - baseMoundH * 0.5, 48);
            }
        }

        // B. Viscous neck to top pool (smooth merging on arrival, graceful separation on departure)
        for (const blob of this.lavaBlobs) {
            if (blob.active && (blob.state === "SEPARATING_TOP" || blob.state === "MERGING_TOP" || blob.y < 165)) {
                this.drawViscousBridge(ctx, blob.curX, blob.y, blob.r, cx, 88 + topPoolH * 0.5, 34);
            }
        }

        // C. Viscous neck when droplets pass or are in close proximity in the column
        for (let i = 0; i < this.lavaBlobs.length; i++) {
            for (let j = i + 1; j < this.lavaBlobs.length; j++) {
                const b1 = this.lavaBlobs[i];
                const b2 = this.lavaBlobs[j];
                if (b1.active && b2.active) {
                    this.drawViscousBridge(ctx, b1.curX, b1.y, b1.r, b2.curX, b2.y, b2.r);
                }
            }
        }

        // 6. Render Individual Droplets with constant wax gradient & 3D specular sheen
        for (const blob of this.lavaBlobs) {
            this.renderDroplet(ctx, blob);
        }

        ctx.restore(); // remove clip

        // 3. Glass Highlights & Outer Vessel Reflections
        traceGlassProfile();
        ctx.strokeStyle = "rgba(255, 255, 255, 0.28)";
        ctx.lineWidth = 1.6;
        ctx.stroke();

        // Primary curved specular glass highlight on left flank
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(cx - 34, 105);
        ctx.bezierCurveTo(cx - 36, 160, cx - 44, 240, cx - 56, 335);
        ctx.bezierCurveTo(cx - 58, 350, cx - 57, 360, cx - 52, 365);
        ctx.strokeStyle = "rgba(255, 255, 255, 0.48)";
        ctx.lineWidth = 3.4;
        ctx.lineCap = "round";
        ctx.stroke();

        // Secondary subtle specular highlight on right flank
        ctx.beginPath();
        ctx.moveTo(cx + 34, 115);
        ctx.bezierCurveTo(cx + 36, 170, cx + 46, 250, cx + 58, 345);
        ctx.strokeStyle = "rgba(255, 255, 255, 0.2)";
        ctx.lineWidth = 1.6;
        ctx.lineCap = "round";
        ctx.stroke();
        ctx.restore();

        // 4. Vintage Brushed Aluminum Top Cap & Flared Pedestal Base
        // Top Cap (Classic pointed cone)
        const capGrad = ctx.createLinearGradient(cx - 40, 0, cx + 40, 0);
        capGrad.addColorStop(0, "#282933");
        capGrad.addColorStop(0.28, "#5E6175");
        capGrad.addColorStop(0.5, "#9EA3BD");
        capGrad.addColorStop(0.72, "#4B4D5E");
        capGrad.addColorStop(1, "#21222A");
        ctx.fillStyle = capGrad;
        ctx.beginPath();
        ctx.moveTo(cx - 14, 44);
        ctx.bezierCurveTo(cx - 4, 38, cx + 4, 38, cx + 14, 44);
        ctx.lineTo(cx + 39, 88);
        ctx.lineTo(cx - 39, 88);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = "rgba(255, 255, 255, 0.25)";
        ctx.lineWidth = 1;
        ctx.stroke();

        // Bottom Pedestal Base (Classic trumpet flare)
        const baseGrad = ctx.createLinearGradient(cx - 90, 0, cx + 90, 0);
        baseGrad.addColorStop(0, "#202129");
        baseGrad.addColorStop(0.26, "#525567");
        baseGrad.addColorStop(0.5, "#9297B0");
        baseGrad.addColorStop(0.74, "#424453");
        baseGrad.addColorStop(1, "#181920");
        ctx.fillStyle = baseGrad;
        ctx.beginPath();
        ctx.moveTo(cx - 66, 368);
        ctx.lineTo(cx + 66, 368);
        ctx.bezierCurveTo(cx + 64, 388, cx + 58, 396, cx + 64, 412);
        ctx.bezierCurveTo(cx + 74, 432, cx + 86, 442, cx + 90, 446);
        ctx.lineTo(cx - 90, 446);
        ctx.bezierCurveTo(cx - 86, 442, cx - 74, 432, cx - 64, 412);
        ctx.bezierCurveTo(cx - 58, 396, cx - 64, 388, cx - 66, 368);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = "rgba(255, 255, 255, 0.22)";
        ctx.stroke();

        // Pedestal base ventilation louvers
        ctx.fillStyle = "#0d0e14";
        for (let s = -32; s <= 32; s += 16) {
            ctx.fillRect(cx + s - 5, 420, 10, 3.5);
        }

        // Tabletop ambient glow puddle
        const tableGlow = ctx.createRadialGradient(cx, 448, 10, cx, 448, 140);
        tableGlow.addColorStop(0, "rgba(255, 100, 20, 0.32)");
        tableGlow.addColorStop(0.6, "rgba(255, 60, 0, 0.1)");
        tableGlow.addColorStop(1, "rgba(255, 30, 0, 0)");
        ctx.fillStyle = tableGlow;
        ctx.fillRect(cx - 150, 446, 300, 28);

        ctx.restore();
    }

    // =========================================================================
    // 4. Realistic Thunderstorm Rain Simulation (Branched Lightning & Pacing)
    // =========================================================================
    renderRain(ctx, dt) {
        ctx.save();

        // 1. Thunderstorm Lightning Engine (Authentic 14-22s intervals, multi-pulse physics)
        if (this.elapsed >= this.nextLightningTime && !this.lightningActive) {
            this.lightningActive = true;
            this.lightningStartTime = this.elapsed;
            // Next strike naturally spaced by 14-22 seconds
            this.nextLightningTime = this.elapsed + 14.0 + Math.random() * 8.0;
            const boltStartX = 220 + Math.random() * 360;
            const boltEndX = boltStartX + (Math.random() - 0.5) * 140;
            this.lightningBolt = this.createLightningBolt(boltStartX, 15, boltEndX, 415);
        }

        let flash = 0;
        if (this.lightningActive) {
            const timeSince = this.elapsed - this.lightningStartTime;
            if (timeSince < 0.44) {
                if (timeSince < 0.05) {
                    // Stepped leader (initial ionizing flash)
                    flash = (timeSince / 0.05) * 0.32;
                } else if (timeSince < 0.09) {
                    // Inter-stroke dark pause
                    flash = 0.06;
                } else if (timeSince < 0.21) {
                    // Primary return stroke (instantaneous blinding discharge)
                    const t = (timeSince - 0.09) / 0.12;
                    flash = 0.95 * Math.exp(-t * 2.8);
                } else if (timeSince < 0.28) {
                    // Secondary return stroke (re-strike)
                    const t = (timeSince - 0.21) / 0.07;
                    flash = 0.58 * Math.sin(t * Math.PI);
                } else {
                    // Cloud diffusion & rumble roll-off
                    const t = (timeSince - 0.28) / 0.16;
                    flash = 0.22 * (1 - t) * (1 - t);
                }
            } else {
                this.lightningActive = false;
                this.lightningBolt = null;
            }
        }

        // Draw lightning sky flash, storm clouds, and branched bolt
        if (flash > 0) {
            // Ambient sky illumination
            ctx.fillStyle = `rgba(215, 238, 255, ${flash * 0.36})`;
            ctx.fillRect(0, 0, 800, 480);

            // Backlit thundercloud silhouettes at top
            ctx.save();
            const cloudGrad = ctx.createLinearGradient(0, 0, 0, 110);
            cloudGrad.addColorStop(0, `rgba(180, 210, 240, ${flash * 0.55})`);
            cloudGrad.addColorStop(0.7, `rgba(120, 150, 180, ${flash * 0.3})`);
            cloudGrad.addColorStop(1, "rgba(0, 0, 0, 0)");
            ctx.fillStyle = cloudGrad;
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.lineTo(800, 0);
            ctx.lineTo(800, 50);
            ctx.bezierCurveTo(720, 85, 620, 45, 520, 75);
            ctx.bezierCurveTo(420, 105, 320, 60, 220, 80);
            ctx.bezierCurveTo(120, 100, 50, 65, 0, 75);
            ctx.closePath();
            ctx.fill();
            ctx.restore();

            // Branched forked lightning bolt (during active return strokes)
            if (this.lightningBolt && flash > 0.22) {
                ctx.save();
                // Atmospheric electric cyan glow
                ctx.strokeStyle = `rgba(140, 215, 255, ${flash * 0.45})`;
                ctx.lineWidth = 14;
                ctx.lineCap = "round";
                ctx.lineJoin = "bevel";
                ctx.beginPath();
                for (const seg of this.lightningBolt) {
                    ctx.moveTo(seg.x1, seg.y1);
                    ctx.lineTo(seg.x2, seg.y2);
                }
                ctx.stroke();

                // Luminous ionization channel
                ctx.strokeStyle = `rgba(210, 245, 255, ${flash * 0.85})`;
                ctx.lineWidth = 4.5;
                ctx.stroke();

                // Blinding white filament core
                ctx.strokeStyle = `rgba(255, 255, 255, ${flash})`;
                ctx.lineWidth = 1.8;
                ctx.stroke();
                ctx.restore();
            }
        }

        // 2. Natural Randomized Raindrops
        for (const drop of this.raindrops) {
            drop.x += drop.vx * dt * 60;
            drop.y += drop.vy * dt * 60;

            // When raindrop hits the ground/water horizon
            if (drop.y >= 430) {
                // Impact water ripple
                if (this.ripples.length < 35 && Math.random() < 0.6) {
                    this.ripples.push({
                        x: drop.x,
                        y: 430 + (1 - drop.z) * 20,
                        r: 2,
                        maxR: (16 + Math.random() * 16) * drop.z,
                        alpha: 0.75 * drop.z
                    });
                }

                // Upward micro-splashes
                if (this.splashes.length < 50 && drop.z > 0.5) {
                    for (let s = 0; s < 2; s++) {
                        this.splashes.push({
                            x: drop.x,
                            y: 430,
                            vx: (Math.random() - 0.5) * 2.8,
                            vy: -Math.random() * 3.2 - 1.2,
                            r: Math.random() * 1.2 + 0.6,
                            life: 0.25,
                            alpha: drop.alpha
                        });
                    }
                }

                // Reset drop to top with randomized position
                drop.x = Math.random() * 960 - 80;
                drop.y = -Math.random() * 50 - 10;
            }

            // Draw raindrop motion streak
            const tailX = drop.x - drop.vx * (drop.length / drop.vy);
            const tailY = drop.y - drop.length;

            const streakGrad = ctx.createLinearGradient(tailX, tailY, drop.x, drop.y);
            const boost = flash > 0 ? 0.35 : 0;
            streakGrad.addColorStop(0, "rgba(200, 230, 255, 0)");
            streakGrad.addColorStop(0.7, `rgba(215, 238, 255, ${(drop.alpha + boost) * 0.45})`);
            streakGrad.addColorStop(1, `rgba(255, 255, 255, ${Math.min(1, drop.alpha + boost)})`);

            ctx.strokeStyle = streakGrad;
            ctx.lineWidth = drop.thickness;
            ctx.lineCap = "round";
            ctx.beginPath();
            ctx.moveTo(tailX, tailY);
            ctx.lineTo(drop.x, drop.y);
            ctx.stroke();
        }

        // 3. Ground Water Horizon Sheen
        const horizonGrad = ctx.createLinearGradient(0, 425, 0, 480);
        horizonGrad.addColorStop(0, flash > 0 ? `rgba(180, 220, 250, ${0.4 + flash * 0.4})` : "rgba(36, 52, 66, 0.4)");
        horizonGrad.addColorStop(1, "rgba(16, 24, 32, 0.7)");
        ctx.fillStyle = horizonGrad;
        ctx.fillRect(0, 425, 800, 55);

        ctx.strokeStyle = flash > 0 ? "rgba(230, 245, 255, 0.8)" : "rgba(186, 230, 253, 0.35)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(0, 426);
        ctx.lineTo(800, 426);
        ctx.stroke();

        // 4. Expanding Water Surface Ripples
        for (let i = this.ripples.length - 1; i >= 0; i--) {
            const rip = this.ripples[i];
            rip.r += 32 * dt;
            rip.alpha -= 1.6 * dt;

            if (rip.alpha <= 0 || rip.r >= rip.maxR) {
                this.ripples.splice(i, 1);
                continue;
            }

            const ripAlpha = Math.max(0, rip.alpha);
            ctx.strokeStyle = `rgba(186, 230, 253, ${flash > 0 ? Math.min(1, ripAlpha * 1.6) : ripAlpha})`;
            ctx.lineWidth = 1.2;
            ctx.beginPath();
            ctx.ellipse(rip.x, rip.y, rip.r, rip.r * 0.32, 0, 0, Math.PI * 2);
            ctx.stroke();
        }

        // 5. Upward Bouncing Micro-Splashes
        for (let i = this.splashes.length - 1; i >= 0; i--) {
            const sp = this.splashes[i];
            sp.x += sp.vx * dt * 60;
            sp.y += sp.vy * dt * 60;
            sp.vy += 14 * dt;
            sp.life -= dt;

            if (sp.life <= 0 || sp.y > 440) {
                this.splashes.splice(i, 1);
                continue;
            }

            ctx.fillStyle = `rgba(224, 242, 254, ${sp.alpha * (sp.life / 0.25)})`;
            ctx.beginPath();
            ctx.arc(sp.x, sp.y, sp.r, 0, Math.PI * 2);
            ctx.fill();
        }

        ctx.restore();
    }

    // =========================================================================
    // 5. Realistic Aurora Borealis Simulation (Silky Undulating Curtains & Fjord)
    // =========================================================================
    renderAurora(ctx, dt) {
        ctx.save();

        // 1. Arctic Night Starry Canopy & Cosmic Dust
        const dustGrad = ctx.createLinearGradient(0, 0, 800, 240);
        dustGrad.addColorStop(0, "rgba(40, 20, 70, 0.15)");
        dustGrad.addColorStop(0.5, "rgba(10, 50, 70, 0.18)");
        dustGrad.addColorStop(1, "rgba(30, 15, 60, 0.1)");
        ctx.fillStyle = dustGrad;
        ctx.fillRect(0, 0, 800, 260);

        for (const s of this.auroraStars) {
            const twinkle = 0.4 + 0.6 * Math.sin(s.phase + this.elapsed * s.speed);
            ctx.fillStyle = `rgba(255, 255, 255, ${s.alpha * twinkle})`;
            ctx.beginPath();
            ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
            ctx.fill();
        }

        // 2. Continuous Silky Northern Lights Curtains (Additive Screen Blending)
        ctx.globalCompositeOperation = "screen";

        // Curtain 1: Vibrant Emerald Green (Atomic oxygen 557.7nm emission)
        this.drawContinuousAuroraCurtain(ctx, {
            baseY: 205,
            height: 135,
            k1: 0.006,
            k2: 0.014,
            k3: 0.003,
            s1: 0.55,
            s2: -0.35,
            s3: 0.2,
            a1: 38,
            a2: 18,
            a3: 24,
            alpha: 0.8,
            colorR: 0,
            colorG: 255,
            colorB: 136
        });

        // Curtain 2: Electric Cyan-Teal Mid-Layer
        this.drawContinuousAuroraCurtain(ctx, {
            baseY: 185,
            height: 120,
            k1: 0.008,
            k2: 0.017,
            k3: 0.004,
            s1: -0.45,
            s2: 0.38,
            s3: -0.25,
            a1: 32,
            a2: 16,
            a3: 20,
            alpha: 0.7,
            colorR: 0,
            colorG: 235,
            colorB: 255
        });

        // Curtain 3: Royal Violet & Magenta High-Altitude Corona
        this.drawContinuousAuroraCurtain(ctx, {
            baseY: 165,
            height: 110,
            k1: 0.005,
            k2: 0.011,
            k3: 0.002,
            s1: 0.3,
            s2: -0.25,
            s3: 0.15,
            a1: 44,
            a2: 20,
            a3: 28,
            alpha: 0.6,
            colorR: 168,
            colorG: 70,
            colorB: 255
        });

        ctx.globalCompositeOperation = "source-over";

        // 3. Arctic Mountain Horizon Silhouette
        ctx.fillStyle = "#06070d";
        ctx.beginPath();
        ctx.moveTo(0, 480);
        ctx.lineTo(0, 418);
        ctx.lineTo(55, 392);
        ctx.lineTo(125, 412);
        ctx.lineTo(205, 382);
        ctx.lineTo(285, 408);
        ctx.lineTo(385, 376);
        ctx.lineTo(475, 410);
        ctx.lineTo(575, 372);
        ctx.lineTo(665, 402);
        ctx.lineTo(735, 382);
        ctx.lineTo(800, 412);
        ctx.lineTo(800, 480);
        ctx.closePath();
        ctx.fill();

        // Craggy mountain snow ridges catching soft auroral glow
        ctx.strokeStyle = "rgba(0, 255, 136, 0.15)";
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(180, 405);
        ctx.lineTo(205, 382);
        ctx.lineTo(225, 400);
        ctx.moveTo(360, 402);
        ctx.lineTo(385, 376);
        ctx.lineTo(410, 398);
        ctx.moveTo(550, 396);
        ctx.lineTo(575, 372);
        ctx.lineTo(600, 395);
        ctx.stroke();

        // 4. Calm Fjord Water Reflection with Undulating Ripples
        const waterGlow = ctx.createLinearGradient(0, 420, 0, 480);
        waterGlow.addColorStop(0, "rgba(0, 255, 136, 0.24)");
        waterGlow.addColorStop(0.4, "rgba(0, 229, 255, 0.18)");
        waterGlow.addColorStop(0.8, "rgba(124, 77, 255, 0.12)");
        waterGlow.addColorStop(1, "rgba(4, 6, 12, 0.85)");
        ctx.fillStyle = waterGlow;
        ctx.fillRect(0, 420, 800, 60);

        // Water horizontal ripple shimmer
        ctx.lineWidth = 1;
        for (let wy = 426; wy < 475; wy += 5) {
            const waveOffset = Math.sin(wy * 0.28 + this.elapsed * 2.5) * 8;
            const ripAlpha = (0.15 + 0.12 * Math.sin(wy * 0.4 + this.elapsed * 3)) * (1 - (wy - 420) / 60);
            ctx.strokeStyle = `rgba(180, 255, 230, ${Math.max(0, ripAlpha)})`;
            ctx.beginPath();
            ctx.moveTo(50 + waveOffset, wy);
            ctx.lineTo(750 + waveOffset, wy);
            ctx.stroke();
        }

        ctx.restore();
    }

    drawContinuousAuroraCurtain(ctx, opt) {
        const step = 3;
        for (let x = -20; x <= 820; x += step) {
            const waveY = opt.baseY + 
                Math.sin(x * opt.k1 + this.elapsed * opt.s1) * opt.a1 +
                Math.sin(x * opt.k2 + this.elapsed * opt.s2) * opt.a2 +
                Math.cos(x * opt.k3 + this.elapsed * opt.s3) * opt.a3;

            // Optical line-of-sight fold amplification
            const slope = (Math.sin((x + 6) * opt.k1 + this.elapsed * opt.s1) * opt.a1 - 
                           Math.sin((x - 6) * opt.k1 + this.elapsed * opt.s1) * opt.a1) / 12;
            const foldFactor = 1.0 + 1.35 * Math.min(1.2, slope * slope * 2.8);

            // Shimmering vertical ray striations
            const ray = 0.68 + 0.32 * Math.sin(x * 0.075 + this.elapsed * 1.8) * Math.cos(x * 0.035 - this.elapsed * 0.85);
            const colAlpha = opt.alpha * foldFactor * ray;
            const curtainH = opt.height * (0.82 + 0.18 * Math.sin(x * 0.025 + this.elapsed * 0.65));

            const rayGrad = ctx.createLinearGradient(x, waveY + 8, x, waveY - curtainH);
            rayGrad.addColorStop(0, `rgba(${opt.colorR}, ${opt.colorG}, ${opt.colorB}, 0)`);
            rayGrad.addColorStop(0.12, `rgba(${opt.colorR}, ${opt.colorG}, ${opt.colorB}, ${Math.min(1, colAlpha * 0.95)})`);
            rayGrad.addColorStop(0.48, `rgba(${opt.colorR}, ${opt.colorG}, ${opt.colorB}, ${colAlpha * 0.55})`);
            rayGrad.addColorStop(0.82, `rgba(180, 100, 255, ${colAlpha * 0.35})`);
            rayGrad.addColorStop(1, "rgba(160, 60, 255, 0)");

            ctx.fillStyle = rayGrad;
            // 4.2px width with 3px step ensures continuous, silky smooth curtain coverage without any bar lines
            ctx.fillRect(x, waveY - curtainH, 4.2, curtainH + 8);
        }
    }
}

let ambientCanvasEngine = null;

function getAmbientCanvasEngine() {
    if (!ambientCanvasEngine) {
        ambientCanvasEngine = new AmbientCanvasRenderer("ambientCanvas");
    }
    return ambientCanvasEngine;
}

let lavaSvgAnimId = null;
let lavaSvgStartTime = 0;

function startLavaSvgAnimation() {
    stopLavaSvgAnimation();
    const svg = document.getElementById("ambientLavaSvg");
    if (!svg) return;
    svg.style.display = "block";

    // Replicate Luke Smetham's TimelineMax lava lamp logic with yoyo, repeatDelay, timeScale(2), and seek(120)
    // 5 blobs moving along y: 260 with organic random durations
    const blobConfigs = [
        { id: "blob0", duration: 16.0, delay: 1.2, offset: 5.0 },
        { id: "blob1", duration: 22.0, delay: 1.8, offset: 16.0 },
        { id: "blob2", duration: 30.0, delay: 1.0, offset: 27.5 },
        { id: "blob3", duration: 19.0, delay: 1.5, offset: 10.0 },
        { id: "blob4", duration: 34.0, delay: 1.0, offset: 21.0 }
    ];

    const elements = blobConfigs.map(c => ({
        el: document.getElementById(c.id),
        duration: c.duration,
        delay: c.delay,
        offset: c.offset,
        period: 2 * (c.duration + c.delay),
        range: 260
    }));

    lavaSvgStartTime = performance.now();

    const loop = (now) => {
        // Luke Smetham's timeScale(2) for realistic molten tempo
        const speed = 1.85;
        const elapsed = ((now - lavaSvgStartTime) / 1000) * speed + 120;

        // Smooth sinusoidal easing for organic wax buoyancy acceleration and deceleration
        const ease = (p) => 0.5 - 0.5 * Math.cos(p * Math.PI);

        for (const b of elements) {
            if (!b.el) continue;
            const t = (elapsed + b.offset) % b.period;
            let y = 0;

            if (t < b.duration) {
                // Smoothly floating down and detaching from top
                y = b.range * ease(t / b.duration);
            } else if (t < b.duration + b.delay) {
                // Dwell and merge at warm base pool
                y = b.range;
            } else if (t < 2 * b.duration + b.delay) {
                // Smoothly rising up toward the cool cap (yoyo)
                const prog = (t - (b.duration + b.delay)) / b.duration;
                y = b.range * (1 - ease(prog));
            } else {
                // Dwell and cool at top cap
                y = 0;
            }

            b.el.setAttribute("transform", `translate(0, ${y.toFixed(2)})`);
        }

        lavaSvgAnimId = requestAnimationFrame(loop);
    };

    lavaSvgAnimId = requestAnimationFrame(loop);
}

function stopLavaSvgAnimation() {
    if (lavaSvgAnimId) {
        cancelAnimationFrame(lavaSvgAnimId);
        lavaSvgAnimId = null;
    }
    const svg = document.getElementById("ambientLavaSvg");
    if (svg) svg.style.display = "none";
}

function selectAmbientMode(code) {
    selectedAmbientModeCode = code;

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
    const canvas = document.getElementById("ambientCanvas");
    const engine = getAmbientCanvasEngine();

    if (code === "SOLID") {
        if (engine) engine.stop();
        stopLavaSvgAnimation();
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

        if (code === "LAVA") {
            if (engine) engine.stop();
            if (canvas) canvas.style.display = "none";
            startLavaSvgAnimation();
        } else {
            stopLavaSvgAnimation();
            if (canvas) canvas.style.display = "block";
            if (engine) engine.start(code);
        }
    }
}

function openAmbientSettingsModal() {
    ambientColorBeforeEdit = mySettings.ambientColor;
    const modal = document.getElementById("ambientSettingsModal");
    if (modal) modal.style.display = "block";

    const currentCode = getAmbientModeCode(mySettings.ambientColor);
    selectAmbientMode(currentCode);
}

function closeAmbientSettingsModal() {
    if (ambientColorBeforeEdit !== null) {
        mySettings.ambientColor = ambientColorBeforeEdit;
    }
    const engine = getAmbientCanvasEngine();
    if (engine) engine.stop();
    stopLavaSvgAnimation();

    const modal = document.getElementById("ambientSettingsModal");
    if (modal) modal.style.display = "none";
}

function saveAmbientSettings() {
    if (selectedAmbientModeCode === "SOLID") {
        const chosenHex = ambientColorPicker ? ambientColorPicker.color.hexString.toUpperCase() : "#FFAA00";
        mySettings.ambientColor = chosenHex;
        localStorage.setItem("ll_ambient_solid_" + myDeviceId, chosenHex);
    } else {
        mySettings.ambientColor = selectedAmbientModeCode;
    }

    ambientColorBeforeEdit = null;
    updateAmbientPill();
    publishSettings();

    const engine = getAmbientCanvasEngine();
    if (engine) engine.stop();
    stopLavaSvgAnimation();

    const modal = document.getElementById("ambientSettingsModal");
    if (modal) modal.style.display = "none";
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
        color: "#38bdf8",
        icon: "timer",
        action: () => triggerPomodoroConnection()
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
        delBtn.textContent = p.shared ? "Delete for both" : "Delete signal";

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
    const prompt = current?.shared ? "Delete this shared signal for both of you?" : "Delete this signal preset?";
    if (confirm(prompt)) commitPreset(null);
}

function commitPreset(item) {
    const state = backgroundMqttClients[getActiveAccountUid()];
    const index = presets.findIndex(p => p.id === editingPresetId);
    const original = presets[index];
    if (!state || state.pendingPreset) {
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

    if (!state.client.connected || !state.sharedReady) {
        showToast("Shared signals need a connection to both MQTT preset topics. Try again when connected.", "error");
        return;
    }

    const id = item?.id || original.id;
    const change = PresetSharing.change(state.sharedPresets, state.myDeviceId, id, item?.shared ? item : null);
    if (item?.shared) item.sharedSince = original?.sharedSince ?? change.revision;
    const snapshot = new Map(state.sharedPresets);
    snapshot.set(id, change);
    const outgoing = [...snapshot.values()].filter(r => r.by === state.myDeviceId);
    const topic = buildAccountTopic(state.delim, state.mqttUser, state.myDeviceId, "shared_presets");
    state.pendingPreset = true;
    setPresetSaving(true);
    state.client.publish(topic, JSON.stringify(outgoing), { retain: true, qos: 1 }, err => {
        state.pendingPreset = false;
        if (backgroundMqttClients[state.uid] !== state) return;
        const active = isActiveAccountUid(state.uid);
        if (active) setPresetSaving(false);
        if (err) {
            if (active) showToast("Could not sync this shared signal. Please try again.", "error");
            return;
        }
        receiveSharedPresets(state, [change]);
        const latest = state.sharedPresets.get(id);
        if (latest?.revision !== change.revision || latest.by !== change.by) {
            if (active) showToast("This signal changed on another device. Please reopen it.", "error");
            return;
        }
        publishPresets(state, next);
        if (active) closePresetModal();
    });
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
        name.innerText = acct.name + "'s Group";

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
    const deviceId = decoded.id.toUpperCase() === "B" ? "B" : "A";
    localStorage.setItem("ll_id", deviceId);

    if (decoded.name) {
        localStorage.setItem("ll_name", decoded.name);
    } else {
        localStorage.setItem("ll_name", target.name || "Partner");
    }
    localStorage.setItem("ll_uid", target.uid);
    localStorage.setItem("ll_delim", decoded.d || "/");

    // Update in-memory state
    mqtt_server = decoded.s;
    mqtt_user = decoded.u;
    mqtt_pass = decoded.p;
    myDeviceId = deviceId;
    partnerDeviceId = myDeviceId === "A" ? "B" : "A";
    partnerName = decoded.name || "Partner";
    mqtt_delimiter = decoded.d || "/";

    // Load settings & presets for the new account
    mySettings = loadAccountSettings(target.uid);
    presets = loadAccountPresets(target.uid);

    // Cancel any in-progress bonfire overlays and reset active connection UIs before attaching new account
    cancelBonfireOverlays();
    deactivateBonfire(false);
    closePomodoroSetupModal();
    deactivatePomodoro(false);

    // Reset cached partner settings & read-receipt timestamp for the new account
    partnerLastTapTimestamp = 0;
    cachedPartnerSettings = loadAccountPartnerSettings(target.uid, null);

    // Reuse existing pooled MQTT connection (or connect once if not yet pooled)
    connectMQTT();

    // Restore active bonfire or Co-Pomodoro if the target account already has one running in the pool
    const activeState = backgroundMqttClients[target.uid];
    if (activeState && activeState.bonfireActive && activeState.lastBonfireLogEpoch > 0) {
        if (Date.now() - activeState.lastBonfireLogEpoch < 60 * 60 * 1000) {
            activateBonfire(activeState.lastBonfireLogEpoch, false, false);
        } else {
            activeState.bonfireActive = false;
            activeState.lastBonfireLogEpoch = 0;
            if (activeState.client && activeState.client.connected) {
                activeState.client.publish(getTopic(myDeviceId, "bonfire"), "OFF", { retain: true, qos: 1 });
            }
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
            if (activeState.client && activeState.client.connected) {
                activeState.client.publish(getTopic(myDeviceId, "pomodoro"), "OFF", { retain: true, qos: 1 });
            }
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

    if (!decoded) {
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
}

function deleteAccount(index) {
    const accounts = loadAccounts();
    if (!accounts || accounts.length <= 1) return;

    const target = accounts[index];
    if (!confirm(`Remove ${target.name}'s Group?`)) return;

    const wasActive = target.active;
    if (target && target.uid) {
        localStorage.removeItem("ll_beta_tester_" + target.uid);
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
        let partnerNameVal = acct.name;
        if (acct.active) {
            partnerNameVal = localStorage.getItem("ll_name") || acct.name;
        }
        if (!partnerNameVal) {
            partnerNameVal = decoded ? decoded.name || "Partner" : "Partner";
        }

        let displayName = partnerNameVal;
        if (!displayName.toLowerCase().includes("lamp")) {
            displayName = `${displayName}'s Lamp`;
        }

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
                <button class="group-pomo-circle${isBreak ? ' break-phase' : ''}" onclick="if(!isGroupsEditMode) handleGroupPomodoroTap('${acct.uid}')" title="Co-Pomodoro Active">
                    <svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><use href="#i-${isBreak ? 'coffee' : 'timer'}"/></svg>
                </button>
            `;
            presetsHtml = `
                <div class="group-presets-row">
                    <button class="group-preset-btn group-pomo-view-btn${isBreak ? ' break-phase' : ''}" onclick="handleGroupPomodoroOpen('${acct.uid}', event)">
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
                <button class="group-color-circle" style="color: ${settings.defaultColor}" onclick="if(!isGroupsEditMode) handleGroupTileTap('${acct.uid}')" aria-label="Send to ${escapeHtml(partnerNameVal)}" title="Send signal">
                    <svg class="lamp" viewBox="0 0 200 226" aria-hidden="true"><use href="#lamp"/></svg>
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
                    <button class="icon-btn group-page-btn" onclick="navigateToGroup('${acct.uid}')" style="display: ${isGroupsEditMode ? 'none' : 'flex'}; margin-top: auto;" title="View Group Details">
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

    if (!decoded) {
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
}

function deleteGroup(uid) {
    if (localStorage.getItem("ll_default_landing_uid") === uid) {
        localStorage.removeItem("ll_default_landing_uid");
    }

    const accounts = loadAccounts() || [];
    const idx = accounts.findIndex(a => a.uid === uid);
    if (idx < 0) return;

    const target = accounts[idx];
    if (!confirm(`Remove ${target.name}'s Group?`)) return;

    const wasActive = target.active;

    // Disconnect and clean up background client
    cleanupAccountMqttClient(uid);

    localStorage.removeItem("ll_beta_tester_" + uid);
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
            const deviceId = decoded.id.toUpperCase() === "B" ? "B" : "A";
            localStorage.setItem("ll_id", deviceId);
            localStorage.setItem("ll_name", decoded.name || nextActive.name || "Partner");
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

    // If MQTT client is not connected, show connecting state (grey dot)
    if (!state.client || !state.client.connected) {
        dot.className = "dot connecting";
        text.innerText = "Connecting";
        return;
    }

    if (state.myLampOnline === null && state.partnerLampOnline === null) {
        dot.className = "dot connecting";
        text.innerText = "Connecting";
        return;
    }

    const anySupplementary = state.hasMySupLamp || state.hasPartnerSupLamp;

    if (!anySupplementary) {
        const myStatus = state.myLampOnline === null ? false : state.myLampOnline;
        const partnerStatus = state.partnerLampOnline === null ? false : state.partnerLampOnline;

        const decoded = decodeUID(uid);
        const pName = decoded ? decoded.name || "Partner" : "Partner";

        if (myStatus && partnerStatus) {
            dot.className = "dot online";
            text.innerText = "Both online";
        } else if (myStatus && !partnerStatus) {
            dot.className = "dot partial";
            text.innerText = pName + " offline";
        } else if (!myStatus && partnerStatus) {
            dot.className = "dot partial";
            text.innerText = "Your lamp offline";
        } else {
            dot.className = "dot offline";
            text.innerText = "Lamps offline";
        }
    } else {
        const lamps = [];
        lamps.push({ name: "My Lamp", online: state.myLampOnline === true, mine: true });
        if (state.hasMySupLamp) lamps.push({ name: "My Lamp 2", online: state.mySupLampOnline === true, mine: true });
        lamps.push({ name: "Partner's Lamp", online: state.partnerLampOnline === true, mine: false });
        if (state.hasPartnerSupLamp) lamps.push({ name: "Partner's Lamp 2", online: state.partnerSupLampOnline === true, mine: false });

        const totalLamps = lamps.length;
        const offlineLamps = lamps.filter(l => !l.online);
        const offlineCount = offlineLamps.length;
        const anyMineOffline = offlineLamps.some(l => l.mine);

        if (offlineCount === 0) {
            dot.className = "dot online";
            text.innerText = "All online";
        } else if (offlineCount === totalLamps) {
            dot.className = "dot offline";
            text.innerText = "All offline";
        } else if (anyMineOffline) {
            dot.className = "dot mine-offline";
            text.innerText = offlineCount === 1 ? "One offline" : offlineCount + " offline";
        } else {
            dot.className = "dot partial";
            text.innerText = offlineCount === 1 ? "One offline" : offlineCount + " offline";
        }
    }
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

    // Intercept if Co-Pomodoro is active for this group: signals are paused!
    if (state.pomoActive) {
        showToast("Signals are paused while Co-Pomodoro is running.");
        return;
    }

    // Intercept if bonfire is active for this group: tapping the tile adds a log!
    if (state.bonfireActive) {
        handleGroupAddLog(uid);
        return;
    }

    const decoded = decodeUID(uid);
    if (!decoded) return;

    const myDevId = decoded.id.toUpperCase() === "B" ? "B" : "A";
    const partnerDevId = myDevId === "A" ? "B" : "A";
    const delim = decoded.d || "/";
    const topic = buildAccountTopic(delim, decoded.u, partnerDevId, "color_trigger");

    const settings = loadAccountSettings(uid);

    // Send the MQTT tap
    state.client.publish(topic, settings.defaultColor);
    console.log(`Background signal sent: ${settings.defaultColor} to ${topic}`);

    startGroupReadReceiptTracking(uid);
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

function confirmGroupReadReceipt(uid) {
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
        label.innerText = "Signal delivered";
        label.className = "group-last-tap sent";
    }

    state.sentStatusTimeout = setTimeout(() => {
        state.sentStatusTimeout = null;
        resetGroupLastTapLabel(uid);
    }, 4000);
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

    // Intercept if Co-Pomodoro is active for this group: signals are paused!
    if (state.pomoActive) {
        showToast("Signals are paused while Co-Pomodoro is running.");
        return;
    }

    // Intercept if bonfire is active for this group: any preset tap adds a log!
    if (state.bonfireActive) {
        handleGroupAddLog(uid, event);
        return;
    }

    const decoded = decodeUID(uid);
    if (!decoded) return;

    const myDevId = decoded.id.toUpperCase() === "B" ? "B" : "A";
    const partnerDevId = myDevId === "A" ? "B" : "A";
    const delim = decoded.d || "/";
    const topic = buildAccountTopic(delim, decoded.u, partnerDevId, "color_trigger");

    let payload = "";
    if (preset.type === 'cycle' && preset.colors) {
        const parts = preset.colors.map(c => {
            const hex = c.hex.replace('#', '');
            return `${hex},${c.hold},${c.trans}`;
        });
        payload = 'CC:' + parts.join(';');
    } else {
        payload = preset.color;
    }

    // Send preset payload
    state.client.publish(topic, payload);
    console.log(`Background preset signal sent: ${payload} to ${topic}`);

    startGroupReadReceiptTracking(uid);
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
    if ((isCurrentActive && (bonfireState.active || pomodoroState.active)) || (bgState && (bgState.bonfireActive || bgState.pomoActive))) {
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
    if (state && newOrder.length === presets.length) publishPresets(state, newOrder);
}

function updateGroupTileName(uid, name) {
    const accounts = loadAccounts() || [];
    const idx = accounts.findIndex(a => a.uid === uid);
    if (idx >= 0 && accounts[idx].name !== name) {
        accounts[idx].name = name;
        saveAccounts(accounts);
    }

    const card = document.querySelector(`.group-card[data-uid="${uid}"]`);
    if (!card) return;

    let displayName = name;
    if (!displayName.toLowerCase().includes("lamp")) {
        displayName = `${displayName}'s Lamp`;
    }

    const title = card.querySelector(".group-title");
    if (title) title.innerText = displayName;

    // If this is the currently active account, keep ll_name root key updated
    const activeUid = localStorage.getItem("ll_uid");
    if (uid === activeUid) {
        localStorage.setItem("ll_name", name);
        partnerName = name;
        const sub = document.getElementById("signalSubtitle");
        if (sub && !isSubtitleBusy()) {
            sub.innerText = signalLabel();
        }
    }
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
let zippoOverlayTimers = [];
let waterOverlayTimers = [];

function cancelBonfireOverlays() {
    zippoOverlayTimers.forEach(id => clearTimeout(id));
    zippoOverlayTimers = [];
    waterOverlayTimers.forEach(id => clearTimeout(id));
    waterOverlayTimers = [];

    if (waterAnimFrameId) {
        cancelAnimationFrame(waterAnimFrameId);
        waterAnimFrameId = null;
    }

    isIgnitingBonfire = false;

    const lighterOverlay = document.getElementById("bonfireLighterOverlay");
    if (lighterOverlay) {
        lighterOverlay.style.display = "none";
        lighterOverlay.style.opacity = "1";
        lighterOverlay.style.transition = "";
    }
    const waterOverlay = document.getElementById("bonfireWaterOverlay");
    if (waterOverlay) {
        waterOverlay.style.display = "none";
        waterOverlay.style.opacity = "1";
        waterOverlay.style.transition = "";
    }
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

    // Pre-flight check 1: Both lamps must be online
    if (myLampOnline !== true) {
        showToast("Cannot light bonfire: Your lamp is currently offline.", "error");
        return;
    }
    if (partnerLampOnline !== true) {
        const pName = partnerName || "Partner";
        showToast(`Cannot light bonfire: ${pName}'s lamp is currently offline.`, "error");
        return;
    }

    // Pre-flight check 2: Neither lamp can be in night mode
    if (isLampInNightMode(mySettings)) {
        showToast("Cannot light bonfire: Your lamp is currently in Night Mode.", "error");
        return;
    }
    const partnerSet = getPartnerSettings();
    if (partnerSet && isLampInNightMode(partnerSet)) {
        const pName = partnerName || "Partner";
        showToast(`Cannot light bonfire: ${pName}'s lamp is currently in Night Mode.`, "error");
        return;
    }

    isIgnitingBonfire = true;
    const ignitionUid = localStorage.getItem("ll_uid");
    let signalSent = false;
    const sendIgnitionSignal = () => {
        if (signalSent) return;
        if (localStorage.getItem("ll_uid") !== ignitionUid) return;
        signalSent = true;
        const nowSec = Math.floor(Date.now() / 1000);
        const payload = `ON:${nowSec}`;

        // If Co-Pomodoro was active, clear its retained topic cleanly first
        if (pomodoroState.active) {
            mqttClient.publish(getTopic(myDeviceId, "pomodoro"), "OFF", { retain: true, qos: 1 });
            mqttClient.publish(getTopic(partnerDeviceId, "pomodoro"), "OFF", { retain: true, qos: 1 });
            deactivatePomodoro(false);
        }

        // Retained topic publish so lamps and reconnecting clients restore state
        mqttClient.publish(getTopic(myDeviceId, "bonfire"), payload, { retain: true, qos: 1 });
        mqttClient.publish(getTopic(partnerDeviceId, "bonfire"), payload, { retain: true, qos: 1 });

        // Direct triggers for zero-latency execution
        mqttClient.publish(getTopic(myDeviceId, "color_trigger"), "BONFIRE:START");
        mqttClient.publish(getTopic(partnerDeviceId, "color_trigger"), "BONFIRE:START");

        bonfireState.active = true;
        bonfireState.lastLogEpoch = nowSec * 1000;
        const activeState = ignitionUid ? backgroundMqttClients[ignitionUid] : null;
        if (activeState) {
            activeState.bonfireActive = true;
            activeState.lastBonfireLogEpoch = bonfireState.lastLogEpoch;
        }
    };

    // All checks passed! Play Zippo lighter animation
    playZippoLighterAnimation({
        onIgnite: () => {
            sendIgnitionSignal();
        },
        onComplete: () => {
            isIgnitingBonfire = false;
            if (localStorage.getItem("ll_uid") !== ignitionUid) return;
            sendIgnitionSignal();
            activateBonfire(bonfireState.lastLogEpoch || Date.now(), true);
            switchTab("partner");
        }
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
 * Realistic full-screen Zippo Lighter animation sequence.
 * Perspective: Lighter starts close to the viewer (large foreground),
 * strikes flame, moves away towards the logs, ignites the kindling at the base,
 * and triggers onIgnite the exact moment fire catches.
 */
function playZippoLighterAnimation(callbacks) {
    const onIgnite = typeof callbacks === 'object' && callbacks ? callbacks.onIgnite : null;
    const onComplete = typeof callbacks === 'function' ? callbacks : (callbacks ? callbacks.onComplete : null);

    const overlay = document.getElementById("bonfireLighterOverlay");
    if (!overlay) {
        if (onIgnite) onIgnite();
        if (onComplete) onComplete();
        return;
    }

    const zippo = document.getElementById("zippoLighter");
    const lid = overlay.querySelector(".zippo-lid");
    const flintWheel = overlay.querySelector(".zippo-flint-wheel");
    const sparks = document.getElementById("zippoSparks");
    const flame = document.getElementById("zippoFlame");
    const hearthEruption = document.getElementById("hearthFireEruption");
    const kindlingSpark = document.getElementById("kindlingCatchSpark");

    zippoOverlayTimers.forEach(id => clearTimeout(id));
    zippoOverlayTimers = [];

    // Reset initial state: close to viewer in foreground (scale 1.45)
    overlay.style.display = "flex";
    overlay.style.opacity = "1";
    if (zippo) zippo.className = "zippo-lighter";
    if (lid) lid.classList.remove("open");
    if (flintWheel) flintWheel.classList.remove("sparking");
    if (sparks) sparks.classList.remove("active");
    if (flame) flame.classList.remove("ignited");
    if (kindlingSpark) kindlingSpark.classList.remove("active");
    if (hearthEruption) hearthEruption.classList.remove("ignited");

    // Step 1: Open Zippo Lid close to viewer (400ms)
    zippoOverlayTimers.push(setTimeout(() => {
        if (lid) lid.classList.add("open");
    }, 400));

    // Step 2: Spin Flint Wheel & Shower Sparks in foreground (800ms)
    zippoOverlayTimers.push(setTimeout(() => {
        if (flintWheel) flintWheel.classList.add("sparking");
        if (sparks) sparks.classList.add("active");
    }, 800));

    // Step 3: Flame catches on wick right in front of you! (1200ms)
    zippoOverlayTimers.push(setTimeout(() => {
        if (sparks) sparks.classList.remove("active");
        if (flame) flame.classList.add("ignited");
    }, 1200));

    // Step 4: Move Zippo away from you towards the logs at its base (1650ms)
    zippoOverlayTimers.push(setTimeout(() => {
        if (zippo) zippo.classList.add("move-to-logs");
    }, 1650));

    // Step 5: Flame reaches and touches kindling at the base (2500ms)
    zippoOverlayTimers.push(setTimeout(() => {
        if (kindlingSpark) kindlingSpark.classList.add("active");
    }, 2500));

    // Step 6: Logs catch fire at the base & erupt into flame! (2800ms)
    // Send the bonfire signal the exact moment the fire is actually lit!
    zippoOverlayTimers.push(setTimeout(() => {
        if (hearthEruption) hearthEruption.classList.add("ignited");
        if (zippo) zippo.classList.add("retract");
        if (onIgnite) onIgnite();
    }, 2800));

    // Step 7: Fade Out & Complete (3600ms)
    zippoOverlayTimers.push(setTimeout(() => {
        overlay.style.transition = "opacity 0.45s ease";
        overlay.style.opacity = "0";
    }, 3600));

    zippoOverlayTimers.push(setTimeout(() => {
        zippoOverlayTimers = [];
        overlay.style.display = "none";
        overlay.style.opacity = "1";
        overlay.style.transition = "";
        if (onComplete) onComplete();
    }, 4100));
}

let waterAnimFrameId = null;

/**
 * Realistic full-screen Water Bucket Extinguish animation sequence.
 * Renders physical cascading water pouring from the tilted bucket mouth,
 * falling under gravity directly into the campfire, splashing, quenching the flames,
 * and billowing white steam.
 */
function playWaterBucketAnimation(onComplete) {
    const overlay = document.getElementById("bonfireWaterOverlay");
    if (!overlay) {
        if (onComplete) onComplete();
        return;
    }

    const bucket = document.getElementById("waterBucket");
    const dyingFlames = document.getElementById("dyingFireFlames");
    const canvas = document.getElementById("waterPourCanvas");
    const ctx = canvas ? canvas.getContext("2d") : null;

    waterOverlayTimers.forEach(id => clearTimeout(id));
    waterOverlayTimers = [];

    if (waterAnimFrameId) {
        cancelAnimationFrame(waterAnimFrameId);
        waterAnimFrameId = null;
    }

    // Reset initial state
    overlay.style.display = "flex";
    overlay.style.opacity = "1";
    if (bucket) bucket.className = "water-bucket";
    if (dyingFlames) dyingFlames.className = "dying-fire-flames";

    if (ctx && canvas) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
    }

    const waterParticles = [];
    const splashParticles = [];
    const steamParticles = [];

    let isPouring = false;
    let waterHitFire = false;
    const animStartTime = Date.now();

    function renderWaterSim() {
        if (!ctx || !canvas) return;
        const now = Date.now();
        const elapsed = now - animStartTime;

        ctx.clearRect(0, 0, canvas.width, canvas.height);

        // 1. Spawn waterfall stream while bucket is tilted
        if (isPouring) {
            // Dynamically locate the pouring mouth of the bucket from its DOM rect
            const bucketEl = document.getElementById("waterBucket");
            const rimEl = bucketEl ? bucketEl.querySelector(".bucket-rim") : null;
            const stageEl = document.querySelector(".water-bucket-stage");

            let baseSpoutX = 176;
            let baseSpoutY = 160;
            if (rimEl && stageEl) {
                const rimRect = rimEl.getBoundingClientRect();
                const stageRect = stageEl.getBoundingClientRect();
                baseSpoutX = rimRect.left - stageRect.left + 5; // Pouring lip of tilted rim
                baseSpoutY = rimRect.bottom - stageRect.top - 2;
            }

            const count = 10;
            const logTargetY = 360; // Hearth fire logs impact line
            const ay = 0.52; // Gravity acceleration

            for (let i = 0; i < count; i++) {
                const px0 = baseSpoutX + (Math.random() - 0.5) * 8;
                const py0 = baseSpoutY + (Math.random() - 0.5) * 6;
                // Target the exact middle of the campfire logs (x = 160)
                const targetX = 160 + (Math.random() - 0.5) * 16;
                const dy = Math.max(10, logTargetY - py0);
                const vy0 = 1.8 + Math.random() * 2.0;

                // Time of flight to reach the logs under gravity
                const t = (-vy0 + Math.sqrt(vy0 * vy0 + 2 * ay * dy)) / ay;
                // Exact horizontal velocity to land dead-center on the logs
                const vx = (targetX - px0) / t;

                waterParticles.push({
                    x: px0,
                    y: py0,
                    vx: vx,
                    vy: vy0,
                    size: 3.5 + Math.random() * 3.5,
                    alpha: 0.8 + Math.random() * 0.2,
                    color: Math.random() > 0.4 ? '#93c5fd' : '#bfdbfe'
                });
            }
        }

        const logTargetY = 360; // Hearth fire logs impact line

        // Draw fluid stream body as a smooth curved water ribbon
        if (waterParticles.length > 6) {
            const sorted = waterParticles.slice().sort((a, b) => a.y - b.y);
            const spinePoints = [];
            const stepY = 22;
            let currentBucketY = sorted[0].y;
            let sumX = 0, countX = 0;
            for (const p of sorted) {
                if (p.y - currentBucketY < stepY) {
                    sumX += p.x;
                    countX++;
                } else {
                    if (countX > 0) spinePoints.push({ x: sumX / countX, y: currentBucketY + stepY / 2 });
                    currentBucketY = p.y;
                    sumX = p.x;
                    countX = 1;
                }
            }
            if (countX > 0) spinePoints.push({ x: sumX / countX, y: currentBucketY });

            if (spinePoints.length > 1) {
                ctx.save();
                ctx.beginPath();
                ctx.moveTo(spinePoints[0].x, spinePoints[0].y);
                for (let i = 1; i < spinePoints.length; i++) {
                    const xc = (spinePoints[i - 1].x + spinePoints[i].x) / 2;
                    const yc = (spinePoints[i - 1].y + spinePoints[i].y) / 2;
                    ctx.quadraticCurveTo(spinePoints[i - 1].x, spinePoints[i - 1].y, xc, yc);
                }
                const last = spinePoints[spinePoints.length - 1];
                ctx.lineTo(last.x, last.y);

                // Outer fluid sheen
                ctx.strokeStyle = 'rgba(147, 197, 253, 0.45)';
                ctx.lineWidth = 18;
                ctx.lineCap = 'round';
                ctx.filter = 'blur(4px)';
                ctx.stroke();

                // Inner bright water core
                ctx.strokeStyle = 'rgba(219, 234, 254, 0.65)';
                ctx.lineWidth = 9;
                ctx.filter = 'blur(1.5px)';
                ctx.stroke();
                ctx.restore();
            }
        }

        // 2. Physics & Draw for falling water droplets
        for (let i = waterParticles.length - 1; i >= 0; i--) {
            const p = waterParticles[i];
            p.vy += 0.52; // Gravity acceleration
            p.x += p.vx;
            p.y += p.vy;

            // When water hits the fire/logs
            if (p.y >= logTargetY) {
                if (!waterHitFire && elapsed > 550) {
                    waterHitFire = true;
                    if (dyingFlames) dyingFlames.classList.add("quenched");
                }

                // Impact splash droplets erupting symmetrically around middle of the logs
                const splashNum = 2 + Math.floor(Math.random() * 3);
                for (let s = 0; s < splashNum; s++) {
                    splashParticles.push({
                        x: p.x,
                        y: logTargetY - 2,
                        vx: (Math.random() - 0.5) * 6.5,
                        vy: -Math.random() * 4.5 - 1.5,
                        size: 2.0 + Math.random() * 2.0,
                        alpha: 0.85,
                        life: 1.0,
                        decay: 0.045 + Math.random() * 0.04
                    });
                }

                // Rising steam puffs billowing right over the center of the hearth logs (x = 160)
                if (Math.random() < 0.65) {
                    steamParticles.push({
                        x: 160 + (Math.random() - 0.5) * 26,
                        y: logTargetY - 8,
                        vx: (Math.random() - 0.5) * 1.3,
                        vy: -1.6 - Math.random() * 2.2,
                        radius: 10 + Math.random() * 12,
                        maxRadius: 32 + Math.random() * 22,
                        alpha: 0.75,
                        decay: 0.015 + Math.random() * 0.012
                    });
                }

                waterParticles.splice(i, 1);
                continue;
            }

            // Draw falling droplet elongated along velocity vector
            ctx.fillStyle = p.color;
            ctx.globalAlpha = p.alpha;
            ctx.beginPath();
            ctx.ellipse(p.x, p.y, p.size * 0.75, p.size * 1.5, Math.atan2(p.vy, p.vx), 0, Math.PI * 2);
            ctx.fill();
        }

        // 3. Update & Draw Splash Particles
        for (let i = splashParticles.length - 1; i >= 0; i--) {
            const sp = splashParticles[i];
            sp.vy += 0.42;
            sp.x += sp.vx;
            sp.y += sp.vy;
            sp.life -= sp.decay;

            if (sp.life <= 0) {
                splashParticles.splice(i, 1);
                continue;
            }

            ctx.fillStyle = '#dbeafe';
            ctx.globalAlpha = sp.alpha * sp.life;
            ctx.beginPath();
            ctx.arc(sp.x, sp.y, sp.size, 0, Math.PI * 2);
            ctx.fill();
        }

        // 4. Update & Draw Rising Steam Clouds centered directly over the fire
        for (let i = steamParticles.length - 1; i >= 0; i--) {
            const st = steamParticles[i];
            st.x += st.vx;
            st.y += st.vy;
            st.radius += 0.48;
            st.alpha -= st.decay;

            if (st.alpha <= 0 || st.y < 30) {
                steamParticles.splice(i, 1);
                continue;
            }

            const grad = ctx.createRadialGradient(st.x, st.y, 0, st.x, st.y, st.radius);
            grad.addColorStop(0, `rgba(245, 248, 255, ${st.alpha * 0.75})`);
            grad.addColorStop(0.5, `rgba(225, 235, 250, ${st.alpha * 0.45})`);
            grad.addColorStop(1, 'rgba(210, 225, 245, 0)');

            ctx.fillStyle = grad;
            ctx.globalAlpha = 1;
            ctx.beginPath();
            ctx.arc(st.x, st.y, st.radius, 0, Math.PI * 2);
            ctx.fill();
        }

        ctx.globalAlpha = 1;

        if (elapsed < 2700) {
            waterAnimFrameId = requestAnimationFrame(renderWaterSim);
        }
    }

    // Step 1: Bucket tilts to pour (300ms)
    waterOverlayTimers.push(setTimeout(() => {
        if (bucket) bucket.classList.add("pouring");
    }, 300));

    // Step 2: Water begins pouring out of the bucket mouth (500ms)
    waterOverlayTimers.push(setTimeout(() => {
        isPouring = true;
    }, 500));

    // Step 3: Bucket finishes pouring (1500ms)
    waterOverlayTimers.push(setTimeout(() => {
        isPouring = false;
    }, 1500));

    // Step 4: Fade out overlay (2300ms)
    waterOverlayTimers.push(setTimeout(() => {
        overlay.style.transition = "opacity 0.45s ease";
        overlay.style.opacity = "0";
    }, 2300));

    // Step 5: Complete & close (2800ms)
    waterOverlayTimers.push(setTimeout(() => {
        waterOverlayTimers = [];
        if (waterAnimFrameId) {
            cancelAnimationFrame(waterAnimFrameId);
            waterAnimFrameId = null;
        }
        overlay.style.display = "none";
        overlay.style.opacity = "1";
        overlay.style.transition = "";
        if (onComplete) onComplete();
    }, 2800));

    // Start simulation loop
    waterAnimFrameId = requestAnimationFrame(renderWaterSim);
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
    if (isFlare) {
        bonfireState.isFlaring = true;
        bonfireState.flareStartTime = Date.now();
    }

    const activeUid = localStorage.getItem("ll_uid");
    const activeState = activeUid ? backgroundMqttClients[activeUid] : null;
    if (activeState) {
        activeState.bonfireActive = true;
        activeState.lastBonfireLogEpoch = bonfireState.lastLogEpoch;
    }

    const toggle = document.getElementById("bonfireToggle");
    if (toggle) toggle.checked = true;

    setBonfireModeUI(true, refreshGroups);
    startBonfireCountdown();
    startBonfireCanvas();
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
    stopBonfireCanvas();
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

/**
 * Procedural Organic Canvas Fire Simulation matching lamp flame brightness.
 */
let flameParticles = [];
let emberSparks = [];

function startBonfireCanvas() {
    stopBonfireCanvas();
    const canvas = document.getElementById("bonfireCanvas");
    if (!canvas) return;

    flameParticles = [];
    emberSparks = [];

    const ctx = canvas.getContext("2d");

    function renderLoop() {
        renderBonfireCanvasFrame(canvas, ctx);
        bonfireCanvasAnimId = requestAnimationFrame(renderLoop);
    }
    bonfireCanvasAnimId = requestAnimationFrame(renderLoop);
}

function stopBonfireCanvas() {
    if (bonfireCanvasAnimId) {
        cancelAnimationFrame(bonfireCanvasAnimId);
        bonfireCanvasAnimId = null;
    }
    flameParticles = [];
    emberSparks = [];
    const canvas = document.getElementById("bonfireCanvas");
    if (canvas) {
        const ctx = canvas.getContext("2d");
        if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
}

function renderBonfireCanvasFrame(canvas, ctx) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    if (!bonfireState.active || bonfireState.lastLogEpoch === 0) return;

    const now = Date.now();
    const elapsedMinutes = (now - bonfireState.lastLogEpoch) / 60000.0;

    // Calculate current perceived intensity I matching lamp firmware
    let intensity = 0.75;
    if (bonfireState.isFlaring) {
        const flareSec = (now - bonfireState.flareStartTime) / 1000.0;
        if (flareSec < 15.0) {
            intensity = 1.0 - (flareSec / 15.0) * 0.25;
        } else {
            bonfireState.isFlaring = false;
            intensity = 0.75;
        }
    } else if (elapsedMinutes > 30.0) {
        const dyingFraction = (elapsedMinutes - 30.0) / 30.0;
        intensity = Math.max(0.01, 0.75 * (1.0 - dyingFraction));
    }

    // Origin of fire hearth
    const originX = canvas.width / 2;
    const originY = canvas.height - 24;

    // Spawn new flame particles based on intensity
    const spawnRate = Math.floor(4 * (intensity / 0.75));
    for (let i = 0; i < spawnRate; i++) {
        flameParticles.push({
            x: originX + (Math.random() - 0.5) * 60,
            y: originY + (Math.random() - 0.5) * 8,
            vx: (Math.random() - 0.5) * 0.8,
            vy: -(1.8 + Math.random() * 2.8) * (intensity / 0.75),
            size: (16 + Math.random() * 20) * (intensity / 0.75),
            maxLife: 35 + Math.random() * 25,
            life: 0,
            heat: 1.0
        });
    }

    // Spawn occasional rising ember sparks
    if (Math.random() < 0.35 * (intensity / 0.75)) {
        emberSparks.push({
            x: originX + (Math.random() - 0.5) * 50,
            y: originY - 10,
            vx: (Math.random() - 0.5) * 1.5,
            vy: -(2.5 + Math.random() * 3.5),
            size: 1.5 + Math.random() * 2.5,
            life: 0,
            maxLife: 45 + Math.random() * 40,
            driftFreq: 0.05 + Math.random() * 0.08
        });
    }

    // Draw flame particles with additive blending
    ctx.save();
    ctx.globalCompositeOperation = "lighter";

    for (let i = flameParticles.length - 1; i >= 0; i--) {
        const p = flameParticles[i];
        p.life++;
        p.x += p.vx + Math.sin(p.life * 0.1) * 0.4;
        p.y += p.vy;
        p.size *= 0.96;

        const progress = p.life / p.maxLife;
        if (progress >= 1.0 || p.size < 1.0) {
            flameParticles.splice(i, 1);
            continue;
        }

        // Color shift from hot core to outer flame mantle
        let r = 255, g = 100, b = 20, alpha = (1.0 - progress) * 0.8;
        if (progress < 0.25) {
            // White-gold core
            r = 255;
            g = Math.floor(220 * intensity);
            b = Math.floor(100 * intensity);
        } else if (progress < 0.65) {
            // Vibrant orange
            r = 255;
            g = Math.floor(120 * intensity);
            b = 10;
        } else {
            // Deep crimson amber
            r = Math.floor(200 * intensity);
            g = Math.floor(40 * intensity);
            b = 0;
        }

        const rad = Math.max(1, p.size);
        const grad = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, rad);
        grad.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${alpha})`);
        grad.addColorStop(0.6, `rgba(${r}, ${Math.floor(g * 0.6)}, 0, ${alpha * 0.5})`);
        grad.addColorStop(1, `rgba(${r}, 0, 0, 0)`);

        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(p.x, p.y, rad, 0, Math.PI * 2);
        ctx.fill();
    }

    // Draw rising ember sparks
    for (let i = emberSparks.length - 1; i >= 0; i--) {
        const s = emberSparks[i];
        s.life++;
        s.x += s.vx + Math.sin(s.life * s.driftFreq) * 0.8;
        s.y += s.vy;

        const progress = s.life / s.maxLife;
        if (progress >= 1.0) {
            emberSparks.splice(i, 1);
            continue;
        }

        const alpha = (1.0 - progress);
        ctx.fillStyle = `rgba(255, ${Math.floor(200 + Math.random() * 55)}, 60, ${alpha})`;
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.size, 0, Math.PI * 2);
        ctx.fill();
    }

    ctx.restore();
}

/**
 * Action: User clicks "Add Log" in Bonfire tab.
 * Does NOT update lastTapTimestamp. Spikes fire to 100% flare.
 */
function handleAddLogFromUI() {
    if (!mqttClient || !mqttClient.connected) {
        showToast("Cannot add log: Not connected to lamp network.", "error");
        return;
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const payload = `ON:${nowSec}`;

    // Retained state topic
    mqttClient.publish(getTopic(myDeviceId, "bonfire"), payload, { retain: true, qos: 1 });
    mqttClient.publish(getTopic(partnerDeviceId, "bonfire"), payload, { retain: true, qos: 1 });

    // Direct log trigger command
    mqttClient.publish(getTopic(myDeviceId, "color_trigger"), "BONFIRE:LOG");
    mqttClient.publish(getTopic(partnerDeviceId, "color_trigger"), "BONFIRE:LOG");

    // Local flare spike
    bonfireState.active = true;
    bonfireState.lastLogEpoch = nowSec * 1000;
    bonfireState.isFlaring = true;
    bonfireState.flareStartTime = Date.now();

    const activeUid = localStorage.getItem("ll_uid");
    const activeState = activeUid ? backgroundMqttClients[activeUid] : null;
    if (activeState) {
        activeState.bonfireActive = true;
        activeState.lastBonfireLogEpoch = bonfireState.lastLogEpoch;
    }

    updateBonfireTimerUI();
    showToast("Added a log to the fire. Flames roaring strong.");
}

/**
 * Action: User clicks "Put Out Fire" in Bonfire tab.
 * Plays the full-screen Water Bucket animation and extinguishes fire.
 */
function handleExtinguishFromUI() {
    const extinguishUid = localStorage.getItem("ll_uid");
    playWaterBucketAnimation(() => {
        if (localStorage.getItem("ll_uid") !== extinguishUid) return;
        if (mqttClient && mqttClient.connected) {
            mqttClient.publish(getTopic(myDeviceId, "bonfire"), "OFF", { retain: true, qos: 1 });
            mqttClient.publish(getTopic(partnerDeviceId, "bonfire"), "OFF", { retain: true, qos: 1 });
            mqttClient.publish(getTopic(myDeviceId, "color_trigger"), "BONFIRE:STOP");
            mqttClient.publish(getTopic(partnerDeviceId, "color_trigger"), "BONFIRE:STOP");
        }
        const activeState = extinguishUid ? backgroundMqttClients[extinguishUid] : null;
        if (activeState) {
            activeState.bonfireActive = false;
            activeState.lastBonfireLogEpoch = 0;
        }
        deactivateBonfire();
    });
}

/**
 * Remote or Retained Bonfire message handler on the primary MQTT connection.
 */
function handleIncomingBonfireMessage(msg) {
    if (msg.startsWith("ON:")) {
        const epochSec = parseInt(msg.substring(3), 10);
        if (isNaN(epochSec) || epochSec <= 0) return;

        const epochMs = epochSec * 1000;
        const elapsedMs = Date.now() - epochMs;

        // If retained message is older than 60 minutes, clean it up
        if (elapsedMs >= 60 * 60 * 1000) {
            console.log("Incoming retained bonfire is older than 60m — extinguishing.");
            if (mqttClient && mqttClient.connected) {
                mqttClient.publish(getTopic(myDeviceId, "bonfire"), "OFF", { retain: true, qos: 1 });
            }
            if (bonfireState.active) deactivateBonfire();
            return;
        }

        // Active bonfire!
        if (!bonfireState.active) {
            activateBonfire(epochMs, false);
        } else {
            // Log was added remotely
            bonfireState.lastLogEpoch = epochMs;
            bonfireState.isFlaring = true;
            bonfireState.flareStartTime = Date.now();
            updateBonfireTimerUI();
        }
    } else if (msg === "OFF" || msg.startsWith("OFF:")) {
        if (bonfireState.active) {
            deactivateBonfire();
        }
    }
}

/**
 * Groups Page Actions & Synchronization
 */
function handleGroupBonfireTap(uid) {
    handleGroupAddLog(uid);
}

function handleGroupAddLog(uid, event) {
    if (event) event.stopPropagation();

    // If this is currently the active account, route through primary handler
    const activeUid = localStorage.getItem("ll_uid");
    if (uid === activeUid) {
        handleAddLogFromUI();
        return;
    }

    const state = backgroundMqttClients[uid];
    if (!state || !state.client || !state.client.connected) {
        showToast("Not connected to this group's lamp network.", "error");
        return;
    }

    const decoded = decodeUID(uid);
    if (!decoded) return;

    const myDevId = decoded.id.toUpperCase() === "B" ? "B" : "A";
    const partnerDevId = myDevId === "A" ? "B" : "A";
    const delim = decoded.d || "/";

    const nowSec = Math.floor(Date.now() / 1000);
    const payload = `ON:${nowSec}`;

    state.client.publish(buildAccountTopic(delim, decoded.u, myDevId, "bonfire"), payload, { retain: true, qos: 1 });
    state.client.publish(buildAccountTopic(delim, decoded.u, partnerDevId, "bonfire"), payload, { retain: true, qos: 1 });
    state.client.publish(buildAccountTopic(delim, decoded.u, myDevId, "color_trigger"), "BONFIRE:LOG");
    state.client.publish(buildAccountTopic(delim, decoded.u, partnerDevId, "color_trigger"), "BONFIRE:LOG");

    state.bonfireActive = true;
    state.lastBonfireLogEpoch = nowSec * 1000;

    showToast("Added a log to the fire.");
}

function handleGroupExtinguish(uid, event) {
    if (event) event.stopPropagation();

    // Trigger full-screen water bucket animation
    playWaterBucketAnimation(() => {
        const activeUid = localStorage.getItem("ll_uid");
        if (uid === activeUid) {
            if (mqttClient && mqttClient.connected) {
                mqttClient.publish(getTopic(myDeviceId, "bonfire"), "OFF", { retain: true, qos: 1 });
                mqttClient.publish(getTopic(partnerDeviceId, "bonfire"), "OFF", { retain: true, qos: 1 });
                mqttClient.publish(getTopic(myDeviceId, "color_trigger"), "BONFIRE:STOP");
                mqttClient.publish(getTopic(partnerDeviceId, "color_trigger"), "BONFIRE:STOP");
            }
            const activeState = backgroundMqttClients[uid];
            if (activeState) {
                activeState.bonfireActive = false;
                activeState.lastBonfireLogEpoch = 0;
            }
            deactivateBonfire();
        } else {
            const state = backgroundMqttClients[uid];
            if (state && state.client && state.client.connected) {
                const decoded = decodeUID(uid);
                if (decoded) {
                    const myDevId = decoded.id.toUpperCase() === "B" ? "B" : "A";
                    const partnerDevId = myDevId === "A" ? "B" : "A";
                    const delim = decoded.d || "/";
                    state.client.publish(buildAccountTopic(delim, decoded.u, myDevId, "bonfire"), "OFF", { retain: true, qos: 1 });
                    state.client.publish(buildAccountTopic(delim, decoded.u, partnerDevId, "bonfire"), "OFF", { retain: true, qos: 1 });
                    state.client.publish(buildAccountTopic(delim, decoded.u, myDevId, "color_trigger"), "BONFIRE:STOP");
                    state.client.publish(buildAccountTopic(delim, decoded.u, partnerDevId, "color_trigger"), "BONFIRE:STOP");
                }
                state.bonfireActive = false;
                state.lastBonfireLogEpoch = 0;
            }
        }
        renderGroupsPage();
    });
}

function handleGroupIncomingBonfireMessage(uid, msg) {
    const state = backgroundMqttClients[uid];
    if (!state) return;

    if (msg.startsWith("ON:")) {
        const epochSec = parseInt(msg.substring(3), 10);
        if (!isNaN(epochSec) && epochSec > 0) {
            const elapsed = Date.now() - (epochSec * 1000);
            if (elapsed < 60 * 60 * 1000) {
                state.bonfireActive = true;
                state.lastBonfireLogEpoch = epochSec * 1000;
                state.pomoActive = false;
                state.pomoStartEpoch = 0;
            } else {
                state.bonfireActive = false;
                state.lastBonfireLogEpoch = 0;
            }
        }
    } else if (msg === "OFF" || msg.startsWith("OFF:")) {
        state.bonfireActive = false;
        state.lastBonfireLogEpoch = 0;
    }

    // If groups view is currently active, re-render
    if (document.getElementById("view-groups") && document.getElementById("view-groups").classList.contains("active")) {
        renderGroupsPage();
    }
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

function parsePomodoroPayloadString(payload) {
    // Format: <startEpochSec>:<totalMin>:<workMin>:<breakMin>
    const parts = (payload || "").split(":");
    if (parts.length < 4) return null;
    const startSec = parseInt(parts[0], 10);
    const totalMin = parseInt(parts[1], 10);
    const workMin = parseInt(parts[2], 10);
    const breakMin = parseInt(parts[3], 10);
    if (isNaN(startSec) || startSec <= 0 || isNaN(totalMin) || totalMin < 1 || isNaN(workMin) || workMin < 1 || isNaN(breakMin) || breakMin < 0) {
        return null;
    }
    return {
        startEpoch: startSec * 1000,
        totalMin,
        workMin,
        breakMin
    };
}

function buildPomodoroSegments(totalMin, workMin, breakMin) {
    const segments = [];
    let cursor = 0;
    let round = 1;
    while (cursor < totalMin && segments.length < 40) {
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

    // Pre-flight check 1: Both lamps must be online
    if (myLampOnline !== true) {
        showToast("Cannot start Co-Pomodoro: Your lamp is currently offline.", "error");
        return;
    }
    if (partnerLampOnline !== true) {
        const pName = partnerName || "Partner";
        showToast(`Cannot start Co-Pomodoro: ${pName}'s lamp is currently offline.`, "error");
        return;
    }

    // Pre-flight check 2: Neither lamp can be in night mode
    if (isLampInNightMode(mySettings)) {
        showToast("Cannot start Co-Pomodoro: Your lamp is currently in Night Mode.", "error");
        return;
    }
    const partnerSet = getPartnerSettings();
    if (partnerSet && isLampInNightMode(partnerSet)) {
        const pName = partnerName || "Partner";
        showToast(`Cannot start Co-Pomodoro: ${pName}'s lamp is currently in Night Mode.`, "error");
        return;
    }

    const totalMin = Math.min(240, Math.max(10, parseInt(document.getElementById("pomoTotalSlider")?.value || "60", 10)));
    const workMin = Math.min(totalMin, Math.max(5, parseInt(document.getElementById("pomoWorkSlider")?.value || "25", 10)));
    const breakMin = Math.min(30, Math.max(1, parseInt(document.getElementById("pomoBreakSlider")?.value || "5", 10)));

    try {
        localStorage.setItem("ll_pomo_prefs", JSON.stringify({ totalMin, workMin, breakMin }));
    } catch (e) { }

    const nowSec = Math.floor(Date.now() / 1000);
    const retainedPayload = `ON:${nowSec}:${totalMin}:${workMin}:${breakMin}`;
    const triggerPayload = `POMO:START:${nowSec}:${totalMin}:${workMin}:${breakMin}`;

    // If Bonfire was active, turn it off cleanly first
    if (bonfireState.active) {
        mqttClient.publish(getTopic(myDeviceId, "bonfire"), "OFF", { retain: true, qos: 1 });
        mqttClient.publish(getTopic(partnerDeviceId, "bonfire"), "OFF", { retain: true, qos: 1 });
        deactivateBonfire(false);
    }

    // Retained topic publish so lamps and reconnecting clients restore exact phase
    mqttClient.publish(getTopic(myDeviceId, "pomodoro"), retainedPayload, { retain: true, qos: 1 });
    mqttClient.publish(getTopic(partnerDeviceId, "pomodoro"), retainedPayload, { retain: true, qos: 1 });

    // Direct trigger commands for zero-latency execution on both lamps
    mqttClient.publish(getTopic(myDeviceId, "color_trigger"), triggerPayload);
    mqttClient.publish(getTopic(partnerDeviceId, "color_trigger"), triggerPayload);

    closePomodoroSetupModal();
    activatePomodoro(nowSec * 1000, totalMin, workMin, breakMin, true);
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

    const activeUid = localStorage.getItem("ll_uid");
    const activeState = activeUid ? backgroundMqttClients[activeUid] : null;
    if (activeState) {
        activeState.pomoActive = true;
        activeState.pomoStartEpoch = pomodoroState.startEpoch;
        activeState.pomoTotalMin = pomodoroState.totalMin;
        activeState.pomoWorkMin = pomodoroState.workMin;
        activeState.pomoBreakMin = pomodoroState.breakMin;
    }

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
        if (mqttClient && mqttClient.connected) {
            mqttClient.publish(getTopic(myDeviceId, "pomodoro"), "OFF", { retain: true, qos: 1 });
            mqttClient.publish(getTopic(partnerDeviceId, "pomodoro"), "OFF", { retain: true, qos: 1 });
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
            stageBadgeEl.style.color = isLight ? "#0284c7" : "#38bdf8";
        }
        if (navSend) navSend.classList.remove("break-phase");
    } else {
        if (headingEl) headingEl.innerText = "Break Time";
        if (subheadingEl) subheadingEl.innerText = `Taking a breather with ${pName}.`;
        if (totalTextEl) totalTextEl.innerText = `${formatMinSec(m.totalRemainingMs)} left total`;
        if (stageBadgeEl) {
            stageBadgeEl.innerText = `Break · Round ${m.currentRound} of ${m.totalWorkRounds}`;
            stageBadgeEl.style.color = isLight ? "#059669" : "#34d399";
        }
        if (navSend) navSend.classList.add("break-phase");
    }

    // Update segmented session progress bar
    const timelineEl = document.getElementById("pomodoroTimeline");
    if (timelineEl) {
        const elapsedMin = m.elapsedMs / 60000;
        const html = m.segments.map(seg => {
            let fillPct = 0;
            if (elapsedMin >= seg.startMin + seg.durationMin) fillPct = 100;
            else if (elapsedMin > seg.startMin) fillPct = Math.min(100, ((elapsedMin - seg.startMin) / seg.durationMin) * 100);
            return `<div class="pomo-seg ${seg.type}" style="flex:${seg.durationMin};"><div class="pomo-seg-fill" style="width:${fillPct.toFixed(1)}%;"></div></div>`;
        }).join("");
        timelineEl.innerHTML = html;
    }

    // Refresh groups view timer label if currently visible
    if (document.getElementById("view-groups")?.classList.contains("active")) {
        renderGroupsPage();
    }
}

/**
 * Procedural 60fps Canvas Ring & Ambient Particle Animation for Co-Pomodoro.
 * Mirrors the exact Focus (sapphire-cyan), Break (mint-emerald), and Complete (gold) lamp states.
 */
let pomoMotes = [];

function startPomodoroCanvas() {
    stopPomodoroCanvas();
    const canvas = document.getElementById("pomodoroCanvas");
    if (!canvas) return;

    // Seed gentle floating focus/break motes
    pomoMotes = [];
    for (let i = 0; i < 22; i++) {
        pomoMotes.push({
            angle: Math.random() * Math.PI * 2,
            radiusOffset: (Math.random() - 0.5) * 34,
            speed: (0.002 + Math.random() * 0.004) * (Math.random() < 0.5 ? 1 : -1),
            size: 1.4 + Math.random() * 2.2,
            phase: Math.random() * Math.PI * 2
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
        secondaryHex = isLight ? "#059669" : "#34d399";
        glowRgba = "251, 191, 36";
        pillLabel = "COMPLETE";
    } else if (m.isWork) {
        const headsUpMs = m.phaseDurationMs >= 120000 ? 60000 : m.phaseDurationMs / 4;
        const nearBreak = m.phaseRemainingMs <= headsUpMs && m.totalRemainingMs > m.phaseRemainingMs;
        primaryHex = isLight ? "#0284c7" : "#38bdf8";
        secondaryHex = nearBreak ? (isLight ? "#0d9488" : "#2dd4bf") : (isLight ? "#3b82f6" : "#60a5fa");
        glowRgba = nearBreak ? "45, 212, 191" : "56, 189, 248";
        pillLabel = "FOCUS";
    } else {
        primaryHex = isLight ? "#059669" : "#34d399";
        secondaryHex = isLight ? "#10b981" : "#6ee7b7";
        glowRgba = "52, 211, 153";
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
        mote.angle += mote.speed * (m.isWork ? 1.0 : 0.65);
        const r = radius + mote.radiusOffset + Math.sin(tSec * 1.4 + mote.phase) * 5;
        const mx = cx + Math.cos(mote.angle) * r;
        const my = cy + Math.sin(mote.angle) * r;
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
    const stopUid = localStorage.getItem("ll_uid");
    if (mqttClient && mqttClient.connected) {
        mqttClient.publish(getTopic(myDeviceId, "pomodoro"), "OFF", { retain: true, qos: 1 });
        mqttClient.publish(getTopic(partnerDeviceId, "pomodoro"), "OFF", { retain: true, qos: 1 });
        mqttClient.publish(getTopic(myDeviceId, "color_trigger"), "POMO:STOP");
        mqttClient.publish(getTopic(partnerDeviceId, "color_trigger"), "POMO:STOP");
    }
    const activeState = stopUid ? backgroundMqttClients[stopUid] : null;
    if (activeState) {
        activeState.pomoActive = false;
        activeState.pomoStartEpoch = 0;
    }
    deactivatePomodoro();
    showToast("Co-Pomodoro session ended.");
}

/**
 * Remote or Retained Co-Pomodoro message handler on the primary active account.
 */
function handleIncomingPomodoroMessage(msg) {
    if (msg.startsWith("ON:")) {
        const parsed = parsePomodoroPayloadString(msg.substring(3));
        if (!parsed) return;

        const totalMs = parsed.totalMin * 60 * 1000;
        const elapsedMs = Date.now() - parsed.startEpoch;

        // Clean up stale retained sessions
        if (elapsedMs >= totalMs + 5000) {
            console.log("Incoming retained Co-Pomodoro has expired — cleaning up.");
            if (mqttClient && mqttClient.connected) {
                mqttClient.publish(getTopic(myDeviceId, "pomodoro"), "OFF", { retain: true, qos: 1 });
            }
            if (pomodoroState.active) deactivatePomodoro();
            return;
        }

        if (!pomodoroState.active ||
            pomodoroState.startEpoch !== parsed.startEpoch ||
            pomodoroState.totalMin !== parsed.totalMin ||
            pomodoroState.workMin !== parsed.workMin ||
            pomodoroState.breakMin !== parsed.breakMin) {
            activatePomodoro(parsed.startEpoch, parsed.totalMin, parsed.workMin, parsed.breakMin, true);
        }
    } else if (msg === "OFF" || msg.startsWith("OFF:")) {
        if (pomodoroState.active) {
            deactivatePomodoro();
            if (msg === "OFF:NIGHT") {
                showToast("Co-Pomodoro ended for Night Mode.");
            }
        }
    }
}

/**
 * Groups Page Co-Pomodoro Actions & Synchronization
 */
function handleGroupPomodoroTap(uid) {
    const accounts = loadAccounts() || [];
    const idx = accounts.findIndex(a => a.uid === uid);
    if (idx >= 0) {
        if (uid !== localStorage.getItem("ll_uid")) {
            switchToAccount(idx);
        }
        switchTab("partner");
    }
}

function handleGroupPomodoroOpen(uid, event) {
    if (event) event.stopPropagation();
    handleGroupPomodoroTap(uid);
}

function handleGroupStopPomodoro(uid, event) {
    if (event) event.stopPropagation();

    const activeUid = localStorage.getItem("ll_uid");
    if (uid === activeUid) {
        handleStopPomodoroFromUI();
        renderGroupsPage();
        return;
    }

    const state = backgroundMqttClients[uid];
    if (state && state.client && state.client.connected) {
        const decoded = decodeUID(uid);
        if (decoded) {
            const myDevId = decoded.id.toUpperCase() === "B" ? "B" : "A";
            const partnerDevId = myDevId === "A" ? "B" : "A";
            const delim = decoded.d || "/";
            state.client.publish(buildAccountTopic(delim, decoded.u, myDevId, "pomodoro"), "OFF", { retain: true, qos: 1 });
            state.client.publish(buildAccountTopic(delim, decoded.u, partnerDevId, "pomodoro"), "OFF", { retain: true, qos: 1 });
            state.client.publish(buildAccountTopic(delim, decoded.u, myDevId, "color_trigger"), "POMO:STOP");
            state.client.publish(buildAccountTopic(delim, decoded.u, partnerDevId, "color_trigger"), "POMO:STOP");
        }
        state.pomoActive = false;
        state.pomoStartEpoch = 0;
        showToast("Co-Pomodoro session ended.");
    }
    renderGroupsPage();
}

function handleGroupIncomingPomodoroMessage(uid, msg) {
    const state = backgroundMqttClients[uid];
    if (!state) return;

    if (msg.startsWith("ON:")) {
        const parsed = parsePomodoroPayloadString(msg.substring(3));
        if (parsed) {
            const elapsed = Date.now() - parsed.startEpoch;
            if (elapsed < (parsed.totalMin * 60 * 1000) + 5000) {
                state.pomoActive = true;
                state.pomoStartEpoch = parsed.startEpoch;
                state.pomoTotalMin = parsed.totalMin;
                state.pomoWorkMin = parsed.workMin;
                state.pomoBreakMin = parsed.breakMin;
                state.bonfireActive = false;
                state.lastBonfireLogEpoch = 0;
            } else {
                state.pomoActive = false;
                state.pomoStartEpoch = 0;
            }
        }
    } else if (msg === "OFF" || msg.startsWith("OFF:")) {
        state.pomoActive = false;
        state.pomoStartEpoch = 0;
    }

    if (document.getElementById("view-groups")?.classList.contains("active")) {
        renderGroupsPage();
    }
}


