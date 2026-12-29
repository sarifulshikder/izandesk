'use client';

import { useEffect, useRef } from 'react';

/**
 * Lightweight auto-refresh scheduler for pages that already own their loader.
 *
 * - Pauses while the tab is hidden (and catches up when it becomes visible).
 * - Never overlaps an in-flight refresh.
 * - Resets its timer on each callback change, so loader dependencies stay
 *   declarative in the calling component.
 */
export function useLiveRefresh(
  callback: () => void | Promise<void>,
  {
    intervalMs = 30000,
    enabled = true,
    pauseWhenHidden = true,
    refreshOnFocus = true,
  }: {
    intervalMs?: number;
    enabled?: boolean;
    pauseWhenHidden?: boolean;
    refreshOnFocus?: boolean;
  } = {},
) {
  const callbackRef = useRef(callback);
  const runningRef = useRef(false);
  const hiddenAtRef = useRef<number | null>(null);
  callbackRef.current = callback;

  useEffect(() => {
    if (!enabled || intervalMs <= 0) return;
    let alive = true;

    const run = async () => {
      if (!alive || runningRef.current) return;
      if (pauseWhenHidden && typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      runningRef.current = true;
      try {
        await callbackRef.current();
      } catch {
        // The caller owns error display; keep the scheduler alive.
      } finally {
        runningRef.current = false;
      }
    };

    const timer = window.setInterval(() => { void run(); }, Math.max(2000, intervalMs));

    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAtRef.current = Date.now();
        return;
      }
      const hiddenFor = hiddenAtRef.current ? Date.now() - hiddenAtRef.current : 0;
      hiddenAtRef.current = null;
      if (refreshOnFocus && hiddenFor >= Math.max(5000, intervalMs / 2)) void run();
    };

    if (pauseWhenHidden) document.addEventListener('visibilitychange', onVisibility);
    return () => {
      alive = false;
      window.clearInterval(timer);
      if (pauseWhenHidden) document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [enabled, intervalMs, pauseWhenHidden, refreshOnFocus]);
}
