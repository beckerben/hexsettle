import { useEffect, useState } from 'react';

/** The browser's offer to install the site as an app (Chrome, Edge and other Chromium browsers). */
interface InstallOffer extends Event {
  prompt(): Promise<unknown>;
}

// The browser makes its offer once, often before the page has drawn, so it is kept from the start.
let offer: InstallOffer | null = null;
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((listener) => listener());

window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  offer = event as InstallOffer;
  tell();
});
window.addEventListener('appinstalled', () => {
  offer = null;
  tell();
});

/** True when the game is already running as an installed app, without the browser around it. */
function installed(): boolean {
  return window.matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;
}

/** iPhones and iPads cannot be asked to install; the player has to use the Share menu. */
function appleTouchDevice(): boolean {
  return /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
}

/**
 * How this browser can install the game, if at all: `install` asks the browser to do it, and
 * `byHand` says the player must add it to the home screen themselves.
 */
export function useInstall(): { install: (() => void) | null; byHand: boolean } {
  const [, redraw] = useState(0);
  useEffect(() => {
    const listener = () => redraw((n) => n + 1);
    listeners.add(listener);
    return () => void listeners.delete(listener);
  }, []);
  if (installed()) return { install: null, byHand: false };
  const current = offer;
  return {
    install: current
      ? () => {
          // An offer can be used once.
          offer = null;
          tell();
          void current.prompt();
        }
      : null,
    byHand: !current && appleTouchDevice(),
  };
}
