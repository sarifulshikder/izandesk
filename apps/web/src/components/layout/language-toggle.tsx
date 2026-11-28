'use client';

import React from 'react';
import { Languages } from 'lucide-react';
import { useAuth } from '@/lib/auth-context';

export function LanguageToggle({ className = '' }: { className?: string }) {
  const { language, toggleLanguage } = useAuth();
  const label = language === 'en' ? 'Switch to বাংলা' : 'Switch to English';

  return (
    <button
      type="button"
      onClick={toggleLanguage}
      className={`topbar-chip shrink-0 ${className}`}
      title={label}
      aria-label={label}
      data-testid="language-toggle"
    >
      <Languages className="w-3.5 h-3.5 text-primary" />
      <span className="text-[10px] font-bold">{language === 'en' ? 'EN' : 'বাং'}</span>
    </button>
  );
}
