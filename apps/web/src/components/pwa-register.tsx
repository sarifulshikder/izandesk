'use client';

import { useEffect } from 'react';

/**
 * Registers the conservative portal service worker (static assets only,
 * never /api). Production only — in dev an SW makes HMR cycles confusing.
 */
export function PwaRegister() {
  useEffect(() => {
    if (process.env.NODE_ENV !== 'production') return;
    if (!('serviceWorker' in navigator)) return;
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }, []);
  return null;
}
