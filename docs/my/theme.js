// Apply the browser-wide preference before the dashboard or login screen paints.
(() => {
    const key = "ll_theme";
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

        document.querySelectorAll(".theme-option").forEach(option => {
            option.setAttribute("aria-pressed", String(option.value === preference));
        });
        document.querySelectorAll(".theme-button").forEach(button => {
            const icon = preference === "system" ? "brightness_auto" : preference + "_mode";
            button.querySelector("use").setAttribute("href", "#i-" + icon);
            button.title = "Change theme (currently " + preference + ")";
        });
    }

    try {
        preference = localStorage.getItem(key);
    } catch {
        // Storage can be disabled. Theme switching still works for this page.
    }
    applyDeviceIcons();
    applyTheme(preference);
    systemDark.addEventListener("change", () => {
        applyDeviceIcons();
        if (preference === "system") applyTheme("system");
    });
    window.addEventListener("storage", event => {
        if (event.key === key || event.key === null) applyTheme(event.newValue);
    });

    document.addEventListener("DOMContentLoaded", () => {
        const dialog = document.getElementById("themeDialog");
        applyTheme(preference);
        document.querySelectorAll(".theme-button").forEach(button => {
            button.addEventListener("click", () => {
                dialog.showModal();
                dialog.querySelector('[aria-pressed="true"]').focus();
            });
        });
        dialog.querySelectorAll(".theme-option").forEach(option => {
            option.addEventListener("click", () => {
                applyTheme(option.value);
                try {
                    if (preference === "system") localStorage.removeItem(key);
                    else localStorage.setItem(key, preference);
                } catch {
                    // Keep the selection in memory for this session.
                }
                dialog.close();
            });
        });
        dialog.addEventListener("click", event => {
            if (event.target !== dialog) return;
            const rect = dialog.getBoundingClientRect();
            if (event.clientX < rect.left || event.clientX > rect.right ||
                event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
        });
    });
})();
