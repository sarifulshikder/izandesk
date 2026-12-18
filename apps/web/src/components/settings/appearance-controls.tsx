'use client';

import React from 'react';
import { useAuth, ThemePalette } from '@/lib/auth-context';
import { useT } from '@/lib/use-translation';
import { Sun, Moon, Check, PanelLeftClose, PanelLeftOpen } from 'lucide-react';

const PALETTES: { id: ThemePalette; label: string; swatch: string }[] = [
  { id: 'emerald', label: 'Emerald', swatch: 'linear-gradient(135deg,#34d399,#059669)' },
  { id: 'ocean', label: 'Ocean', swatch: 'linear-gradient(135deg,#60a5fa,#2563eb)' },
  { id: 'indigo', label: 'Indigo', swatch: 'linear-gradient(135deg,#a5b4fc,#4f46e5)' },
  { id: 'sand', label: 'Sand', swatch: 'linear-gradient(135deg,#0f766e 0 48%,#e7dcc8 48% 100%)' },
];

export function AppearanceControls({ showSidebarOption = true }: { showSidebarOption?: boolean }) {
  const { theme, setTheme, palette, setPalette, density, setDensity, sidebarCollapsed, toggleSidebarCollapsed } = useAuth();
  const t = useT();

  return (
    <div className="appearance-controls">
      <div className="appearance-row">
        <div className="appearance-label">{t('Mode')}</div>
        <div className="appearance-seg" role="group" aria-label={t('Mode')}>
          <button
            type="button"
            className={theme === 'light' ? 'active' : ''}
            onClick={() => setTheme('light')}
            aria-pressed={theme === 'light'}
          >
            <Sun className="w-3.5 h-3.5" /> {t('Light')}
          </button>
          <button
            type="button"
            className={theme === 'dark' ? 'active' : ''}
            onClick={() => setTheme('dark')}
            aria-pressed={theme === 'dark'}
          >
            <Moon className="w-3.5 h-3.5" /> {t('Dark')}
          </button>
        </div>
      </div>

      <div className="appearance-row">
        <div className="appearance-label">{t('Color theme')}</div>
        <div className="appearance-palette-grid" role="group" aria-label={t('Color theme')}>
          {PALETTES.map((p) => (
            <button
              key={p.id}
              type="button"
              className={`appearance-swatch ${palette === p.id ? 'active' : ''}`}
              onClick={() => setPalette(p.id)}
              aria-pressed={palette === p.id}
              title={t(p.label)}
            >
              <span className="appearance-swatch-dot" style={{ background: p.swatch }}>
                {palette === p.id && <Check className="w-2.5 h-2.5" />}
              </span>
              <span>{t(p.label)}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="appearance-row">
        <div className="appearance-label">{t('Density')}</div>
        <div className="appearance-seg" role="group" aria-label={t('Density')}>
          <button
            type="button"
            className={density === 'comfortable' ? 'active' : ''}
            onClick={() => setDensity('comfortable')}
            aria-pressed={density === 'comfortable'}
          >
            {t('Comfortable')}
          </button>
          <button
            type="button"
            className={density === 'compact' ? 'active' : ''}
            onClick={() => setDensity('compact')}
            aria-pressed={density === 'compact'}
          >
            {t('Compact')}
          </button>
        </div>
      </div>

      {showSidebarOption && (
        <div className="appearance-row">
          <div className="appearance-label">{t('Sidebar')}</div>
          <button type="button" onClick={toggleSidebarCollapsed} className="btn btn-outline btn-sm w-full justify-start">
            {sidebarCollapsed ? <PanelLeftOpen className="w-4 h-4 text-primary" /> : <PanelLeftClose className="w-4 h-4 text-primary" />}
            {sidebarCollapsed ? t('Expand sidebar') : t('Collapse sidebar')}
          </button>
        </div>
      )}
    </div>
  );
}
