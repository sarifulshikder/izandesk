'use client';

import { Megaphone } from 'lucide-react';
import { fmtDate } from './portal-utils';
import type { Translator } from './portal-utils';

export function PortalNotices({ t, language, displayAnnouncements }: { t: Translator; language: string; displayAnnouncements: any[] }) {
  return (
    <div className="card p-4 space-y-3">
      <h2 className="font-bold flex items-center gap-2"><Megaphone className="w-4 h-4 text-info" />{t('portal.notices')}</h2>
      <div className="space-y-2">
        {displayAnnouncements.map((a: any, i: number) => (
          <div key={a.id || i} className="p-3 rounded-xl bg-muted/30 border border-border/60">
            <div className="flex items-center justify-between gap-2"><div className="font-medium text-sm">{a.title}{a.is_marquee ? ' 📣' : ''}</div>{a.created_at && <span className="text-[11px] text-muted-foreground">{fmtDate(a.created_at, language)}</span>}</div>
            <div className="text-sm mt-1 whitespace-pre-wrap">{a.body}</div>
          </div>
        ))}
        {!displayAnnouncements.length && <div className="empty-state">{t('portal.notifications.none')}</div>}
      </div>
    </div>
  );
}
