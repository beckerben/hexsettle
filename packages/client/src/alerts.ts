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
