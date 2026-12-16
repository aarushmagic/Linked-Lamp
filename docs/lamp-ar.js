// Keep the gallery usable from disk. Only load the selected AR backend on phones.
const arButton = viewer.querySelector('#ar-button');
const arMessage = viewer.querySelector('#ar-message');
const arOverlay = document.querySelector('#ar-overlay');
const phone = document.querySelector('#phone');
const phoneLink = phone.querySelector('a');
const qrImage = phone.querySelector('img');
const appleMobile = /iPhone|iPad|iPod/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const handheld = appleMobile || navigator.userAgentData?.mobile || /Android|Mobile/i.test(navigator.userAgent);
let backend, qrLoader, quickLookURL;

function arNotice(text = '') {
    arMessage.textContent = text;
    arMessage.hidden = !text;
}

function supportsQuickLook() {
    // Chrome on iOS handles USDZ downloads in the app even when its web view
    // reports no support for rel="ar". Keep other browsers on feature detection.
    return (appleMobile && /\bCriOS\//i.test(navigator.userAgent)) ||
        document.createElement('a').relList.supports?.('ar');
}

async function phoneBackend() {
    if (location.protocol === 'file:' || !window.isSecureContext) return null;
    if (supportsQuickLook()) {
        return import('./ar/quick-look.js');
    }
    if (await navigator.xr?.isSessionSupported('immersive-ar')) {
        return import('./ar/webxr.js');
    }
    return null;
}

function prepareAR() {
    arNotice();
    arButton.hidden = true;
    arButton.title = 'View in AR';
    viewer.querySelector('#lamp-height').textContent = '';
}

async function lampReady() {
    if (handheld) {
        const loading = model;
        const support = await phoneBackend().catch(() => null);
        if (!viewer.open || loading !== model || !support) return;
        backend = support;
    } else {
        arButton.setAttribute('aria-haspopup', 'dialog');
    }
    arButton.hidden = false;
}

function phoneURL() {
    // A phone cannot reach the computer's file system or its localhost.
    const page = location.protocol === 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)
        ? location.href : 'https://www.linkedlamp.com/designs.html';
    const url = new URL(page);
    url.hash = '';
    url.search = new URLSearchParams({
        ar: currentSlug, hw: hardware, color: customColor.value.slice(1),
        light: illuminated ? '1' : '0', base: baseOnly.checked ? '1' : '0'
    });
    return url.href;
}

function renderQR() {
    if (!phone.open) return;
    const qr = qrcode(0, 'M');
    qr.addData(phoneLink.href);
    qr.make();
    qrImage.src = qr.createDataURL(4, 16);
    qrImage.hidden = false;
}

function showQR() {
    phoneLink.href = phoneURL();
    phoneLink.hidden = true;
    qrImage.hidden = true;
    phone.querySelector('#phone-help').hidden = false;
    phone.showModal();
    if (window.qrcode) return renderQR();
    if (qrLoader) return;
    qrLoader = document.createElement('script');
    qrLoader.src = 'vendor/qrcode-1.4.4.js';
    qrLoader.onload = renderQR;
    qrLoader.onerror = () => {
        qrLoader.remove();
        qrLoader = null;
        phone.querySelector('#phone-help').hidden = true;
        phoneLink.hidden = false;
    };
    document.head.append(qrLoader);
}

function closeARPreview() {
    if (phone.open) phone.close();
    if (quickLookURL) URL.revokeObjectURL(quickLookURL);
    quickLookURL = null;
    const url = new URL(location.href);
    if (url.searchParams.has('ar') && location.protocol !== 'file:') {
        for (const key of ['ar', 'color', 'light', 'base']) url.searchParams.delete(key);
        history.replaceState(null, '', url);
    }
}

function openQuickLook(blob) {
    if (quickLookURL) URL.revokeObjectURL(quickLookURL);
    quickLookURL = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.rel = 'ar';
    link.href = quickLookURL + '#allowsContentScaling=0';
    link.download = currentSlug + '.usdz';
    link.append(document.createElement('img'));
    link.hidden = true;
    viewer.append(link);
    link.click();
    link.remove();
    arButton.title = 'Reset AR placement';
}

arButton.onclick = async () => {
    if (!handheld) return showQR();
    arButton.disabled = true;
    arNotice();
    try {
        // The module has already loaded. Keep the user gesture for Quick Look and WebXR.
        const api = backend;
        const lamp = api.geometry(model, hardware, baseOnly.checked, defaultAngle);
        if (api.usdz) {
            openQuickLook(api.usdz(lamp, swatches, customColor.value, illuminated));
        } else {
            // Share the actual controls with the immersive overlay. A modal dialog
            // would make all controls outside it inert while the session runs.
            arOverlay.hidden = false;
            arOverlay.append(appearance);
            viewer.close();
            await api.present(arOverlay, lamp, () => ({ color: designColor, on: illuminated }));
        }
    } catch (error) {
        if (error.name === 'NotSupportedError') {
            arButton.hidden = true;
            return;
        }
        console.warn('Unable to start AR', error);
        arNotice(error.name === 'NotAllowedError' || error.name === 'SecurityError'
            ? 'Allow camera and AR access to try again. You can still use the 3D preview.'
            : 'Could not start AR. Try again or continue with the 3D preview.');
    } finally {
        if (!arOverlay.hidden) {
            arOverlay.hidden = true;
            viewer.querySelector('.viewer-controls').before(appearance);
            viewer.showModal();
            redraw();
        }
        arButton.disabled = false;
    }
};

// A QR link lands in the matching viewer. Starting the camera needs a fresh tap.
const previewParams = new URLSearchParams(location.search);
const previewSlug = previewParams.get('ar');
const previewDesign = designs.find(item => designSlug(item) === previewSlug);
if (previewDesign) {
    const hex = previewParams.get('color');
    document.getElementById(previewSlug).scrollIntoView({ block: 'center' });
    openLamp(previewDesign, previewSlug, preferredHardware, {
        color: /^[0-9a-f]{6}$/i.test(hex) ? '#' + hex.toLowerCase() : null,
        light: previewParams.get('light') === '1',
        baseOnly: previewParams.get('base') === '1'
    });
}
