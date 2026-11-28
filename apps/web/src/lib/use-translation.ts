'use client';

import { useCallback } from 'react';
import { useAuth } from './auth-context';
import { translate } from './i18n';

export function useT() {
  const { language } = useAuth();
  return useCallback(
    (key: string, vars?: Record<string, string | number>) => {
      let text = translate(language, key);
      if (vars) {
        for (const [name, value] of Object.entries(vars)) {
          text = text.replaceAll(`{${name}}`, String(value));
        }
      }
      return text;
    },
    [language],
  );
}
