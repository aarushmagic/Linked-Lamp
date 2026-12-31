// Apply the browser-wide preference before the dashboard or login screen paints.
const Appearance = (() => {
    const themeKey = "ll_theme";
    const shapePrefix = "ll_lamp_shape_";
    const shapes = new Map();
    let lampUid = null;
    const systemDark = window.matchMedia("(prefers-color-scheme: dark)");
    const root = document.documentElement;
    const themeColor = document.querySelector('meta[name="theme-color"]');
    const manifestLink = document.querySelector('link[rel="manifest"]');
    const appleTouchIcon = document.querySelector('link[rel="apple-touch-icon"]');
    let preference = "system";

    // PWA icons always follow the device's OS color scheme, independent of the in-app theme.
    function applyDeviceIcons() {
        const dark = systemDark.matches;
        if (appleTouchIcon) {
            appleTouchIcon.href = dark ? "../images/pwa-icon-dark.png" : "../images/pwa-icon-light.png";
        }
        if (manifestLink) {
            manifestLink.href = dark ? "manifest-dark.json" : "manifest-light.json";
        }
    }

    function applyTheme(value) {
        preference = value === "light" || value === "dark" ? value : "system";
        root.dataset.theme = preference === "system" ? (systemDark.matches ? "dark" : "light") : preference;
        themeColor.content = getComputedStyle(root).getPropertyValue("--bg").trim();

        const select = document.getElementById("themeSelect");
        if (select) select.value = preference;
        const icon = preference === "system" ? "brightness_auto" : preference + "_mode";
        document.getElementById("themePreview")?.setAttribute("href", "#i-" + icon);
        document.querySelectorAll(".theme-button").forEach(button => {
            button.querySelector("use").setAttribute("href", "#i-" + icon);
            button.title = "Appearance (" + preference + " theme)";
        });
    }

    // Shapes belong to this browser and lamp, independent of the settings sent over MQTT.
    function lampShape(uid) {
        if (!uid) return "standard";
        if (!shapes.has(uid)) {
            let saved;
            try {
                saved = localStorage.getItem(shapePrefix + uid);
            } catch {
                // The in-memory selection still works without storage.
            }
            const options = document.getElementById("lampShape").options;
            shapes.set(uid, Array.from(options).some(option => option.value === saved) ? saved : "standard");
        }
        return shapes.get(uid);
    }

    function lampHref(uid) {
        const shape = lampShape(uid);
        return shape === "standard" ? "#lamp" : "#lamp-" + shape;
    }

    function setLamp(uid) {
        lampUid = uid;
        document.getElementById("lampShape").value = lampShape(uid);
        const href = lampHref(uid);
        document.querySelectorAll("#btnMainSignal .lamp use, #lampShapeField .lamp use").forEach(use => {
            use.setAttribute("href", href);
        });
    }

    function saveShape(uid, shape) {
        shapes.set(uid, shape);
        try {
            if (shape === "standard") localStorage.removeItem(shapePrefix + uid);
            else localStorage.setItem(shapePrefix + uid, shape);
        } catch {
            // Keep the selection in memory for this session.
        }
    }

    try {
        preference = localStorage.getItem(themeKey);
    } catch {
        // Storage can be disabled. Theme switching still works for this page.
    }
    applyDeviceIcons();
    applyTheme(preference);
    systemDark.addEventListener("change", () => {
        applyDeviceIcons();
        if (preference === "system") applyTheme("system");
    });

    document.addEventListener("DOMContentLoaded", () => {
        const dialog = document.getElementById("themeDialog");
        const theme = document.getElementById("themeSelect");
        const shapeField = document.getElementById("lampShapeField");
        const shape = document.getElementById("lampShape");
        const nameField = document.getElementById("groupNameField");
        const name = document.getElementById("groupName");
        let editingUid = null;
        applyTheme(preference);
        document.querySelectorAll(".theme-button").forEach(button => {
            button.addEventListener("click", () => {
                const onLampPage = button.closest(".app-header") && document.querySelector("#view-partner.active");
                shapeField.hidden = !lampUid || !onLampPage;
                const viewingAccount = button.closest(".app-header") && !document.querySelector("#view-groups.active");
                const account = viewingAccount && lampUid && loadAccounts()?.find(entry => entry.uid === lampUid);
                editingUid = account?.uid || null;
                nameField.hidden = !editingUid;
                name.placeholder = editingUid ? defaultAccountTitle(account, "Lamp") : "";
                name.value = editingUid ? account.customName || "" : "";
                document.getElementById("calibrationLink").hidden = !lampUid || !button.closest(".app-header") ||
                    !!document.querySelector("#view-groups.active");
                dialog.showModal();
            });
        });
        name.addEventListener("input", () => {
            if (editingUid && editingUid === lampUid) renameGroup(editingUid, name.value);
        });
        name.addEventListener("keydown", event => {
            if (!event.isComposing && event.key === "Enter") name.blur();
        });
        theme.addEventListener("change", () => {
            applyTheme(theme.value);
            try {
                if (preference === "system") localStorage.removeItem(themeKey);
                else localStorage.setItem(themeKey, preference);
            } catch {
                // Keep the selection in memory for this session.
            }
        });
        shape.addEventListener("change", () => {
            if (!lampUid || shapeField.hidden) return;
            saveShape(lampUid, shape.value);
            setLamp(lampUid);
        });
        window.addEventListener("storage", event => {
            if (event.key === themeKey || event.key === null) applyTheme(event.newValue);
            if (event.key === null) shapes.clear();
            else if (event.key.startsWith(shapePrefix)) shapes.delete(event.key.slice(shapePrefix.length));
            else return;
            setLamp(lampUid);
            document.querySelectorAll(".group-card").forEach(card => {
                card.querySelector(".lamp use")?.setAttribute("href", lampHref(card.dataset.uid));
            });
        });
        dialog.addEventListener("click", event => {
            if (event.target !== dialog) return;
            const rect = dialog.getBoundingClientRect();
            if (event.clientX < rect.left || event.clientX > rect.right ||
                event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
        });
    });

    return { setLamp, lampHref, forgetLamp: uid => saveShape(uid, "standard") };
})();
