const standalone = matchMedia('(display-mode: standalone)');
const fullscreen = matchMedia('(display-mode: fullscreen)');
const minimal = matchMedia('(display-mode: minimal-ui)');
let deferredPrompt;
let installedHere = false;
let offline = 'pending';

export function platform() {
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/i.test(ua) || (/Mac/i.test(navigator.platform) && navigator.maxTouchPoints > 1)) return 'ios';
  if (/Android/i.test(ua)) return 'android';
  if (/Mac/i.test(navigator.platform)) return 'mac';
  return 'desktop';
}

export function inTelegram() {
  return /Telegram|\bTgWebView/i.test(navigator.userAgent) || Boolean(window.TelegramWebview || window.TelegramWebviewProxy) ||
    /(?:^|[?#&])tgWebApp(?:Platform|Version|Data)=/.test(location.search + location.hash) ||
    Boolean(window.webkit?.messageHandlers?.TelegramWebviewProxy);
}

export function installed() {
  return installedHere || navigator.standalone === true || standalone.matches || fullscreen.matches || minimal.matches ||
    document.referrer.startsWith('android-app://');
}

export function canPrompt() {
  return Boolean(deferredPrompt) || typeof navigator.install === 'function';
}

export function offlineStatus() {
  return offline;
}

export function initInstallation(onChange) {
  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    deferredPrompt = event;
    onChange();
  });
  window.addEventListener('appinstalled', () => {
    installedHere = true;
    deferredPrompt = null;
    onChange();
  });
  for (const query of [standalone, fullscreen, minimal]) query.addEventListener('change', onChange);
  if (!('serviceWorker' in navigator) || !window.isSecureContext) {
    offline = 'unavailable';
    onChange();
    return;
  }
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    offline = 'ready';
    onChange();
  });
  navigator.serviceWorker.register('./sw.js').then(registration => {
    function update() {
      if (navigator.serviceWorker.controller?.scriptURL === registration.active?.scriptURL && registration.active) {
        offline = 'ready';
      } else if (registration.installing?.state === 'redundant' && !registration.active) {
        offline = 'unavailable';
      }
      onChange();
    }
    registration.installing?.addEventListener('statechange', update);
    update();
  }).catch(() => {
    offline = navigator.serviceWorker.controller ? 'ready' : 'unavailable';
    onChange();
  });
}

export async function promptInstall() {
  if (deferredPrompt) {
    const event = deferredPrompt;
    deferredPrompt = null;
    await event.prompt();
    const choice = await event.userChoice;
    if (choice?.outcome === 'accepted') installedHere = true;
    return true;
  }
  if (typeof navigator.install === 'function') {
    await navigator.install();
    installedHere = true;
    return true;
  }
  return false;
}
