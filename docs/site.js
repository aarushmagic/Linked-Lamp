// Shared public navigation. Keep page-specific tools independent of this script.
(() => {
    const nav = document.querySelector('.site-nav');
    const toggle = nav.querySelector('.menu-toggle');
    const tools = nav.querySelector('.tool-menu');

    function closeMenu() {
        toggle.setAttribute('aria-expanded', 'false');
        tools.open = false;
    }

    toggle.addEventListener('click', () => {
        if (toggle.getAttribute('aria-expanded') === 'true') closeMenu();
        else toggle.setAttribute('aria-expanded', 'true');
    });

    document.addEventListener('click', event => {
        if (!tools.contains(event.target)) tools.open = false;
        if (!nav.contains(event.target) || event.target.closest('a')) closeMenu();
    });
    document.addEventListener('focusin', event => {
        if (!nav.contains(event.target)) closeMenu();
        if (!tools.contains(event.target)) tools.open = false;
    });
    document.addEventListener('keydown', event => {
        if (event.key !== 'Escape') return;
        if (tools.open) {
            tools.open = false;
            tools.querySelector('summary').focus();
        } else if (toggle.getAttribute('aria-expanded') === 'true') {
            closeMenu();
            toggle.focus();
        }
    });
    matchMedia('(max-width: 800px)').addEventListener('change', closeMenu);
    window.addEventListener('pageshow', closeMenu);
})();
