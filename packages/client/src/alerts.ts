import { useEffect, useRef, useState } from 'react';

/**
 * Nudges for people who have looked away: the browser tab's title flashes while it is your
 * move and the page is in the background, and a phone buzzes when your move begins.
 * (iPhones do not let web pages vibrate, so there it is the title and the sound only.)
 */

const ALERTS_KEY = 'hexsettle.alerts';

function stored(): boolean {
  try {
    return localStorage.getItem(ALERTS_KEY) !== '0';
  } catch {
    return true;
  }
}

export function useAlertsSetting(): [boolean, () => void] {
  const [on, setOn] = useState(stored);
  const toggle = () =>
    setOn((value) => {
      try {
        localStorage.setItem(ALERTS_KEY, value ? '0' : '1');
      } catch {
        // not remembered, but still applies for this visit
      }
      return !value;
    });
  return [on, toggle];
}

/**
 * Keep the screen from dimming and locking while a game is on. A locked phone drops its
 * connection, and its owner comes back to a turn already played for them. Browsers without
 * this (older iPhones) simply carry on as before.
 */
export function useWakeLock(active: boolean): void {
  useEffect(() => {
    const wakeLock = (navigator as Navigator & { wakeLock?: { request(type: 'screen'): Promise<WakeLockSentinel> } }).wakeLock;
    if (!active || !wakeLock) return;
    let lock: WakeLockSentinel | null = null;
    let asking = false;
    let done = false;
    const acquire = async () => {
      if (done || asking || lock || document.visibilityState !== 'visible') return;
      asking = true;
      try {
        const got = await wakeLock.request('screen');
        if (done) void got.release().catch(() => {});
        else {
          lock = got;
          // The browser drops the lock whenever the page is hidden; it is taken again on return.
          got.addEventListener('release', () => {
            if (lock === got) lock = null;
          });
        }
      } catch {
        // refused (low battery, say): nothing to do
      } finally {
        asking = false;
      }
    };
    void acquire();
    document.addEventListener('visibilitychange', acquire);
    window.addEventListener('focus', acquire);
    return () => {
      done = true;
      document.removeEventListener('visibilitychange', acquire);
      window.removeEventListener('focus', acquire);
      void lock?.release().catch(() => {});
      lock = null;
    };
  }, [active]);
}

export function useTurnAlerts(yourMove: boolean, enabled: boolean): void {
  const before = useRef<boolean | null>(null);

  useEffect(() => {
    const was = before.current;
    before.current = yourMove;
    // Not for the first view of a game (joining or refreshing part-way through a turn).
    if (was === null || !enabled || !yourMove || was) return;
    try {
      navigator.vibrate?.([120, 70, 120]);
    } catch {
      // some browsers refuse without a recent tap
    }
  }, [yourMove, enabled]);

  useEffect(() => {
    if (!yourMove || !enabled) return;
    const original = document.title;
    let timer: ReturnType<typeof setInterval> | null = null;
    let lit = false;
    const stop = () => {
      if (timer) clearInterval(timer);
      timer = null;
      document.title = original;
    };
    const update = () => {
      if (!document.hidden) return stop();
      if (timer) return;
      const flash = () => {
        lit = !lit;
        document.title = lit ? '● Your turn!' : `Your turn · ${original}`;
      };
      flash();
      timer = setInterval(flash, 1000);
    };
    update();
    document.addEventListener('visibilitychange', update);
    return () => {
      document.removeEventListener('visibilitychange', update);
      stop();
    };
  }, [yourMove, enabled]);
}
