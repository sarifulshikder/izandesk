'use client';

import { Clapperboard } from 'lucide-react';
import type { Translator } from './portal-utils';

export function PortalMovies({ t, movieServers }: { t: Translator; movieServers: any[] }) {
  return (
    <div className="card p-4 space-y-3">
      <h2 className="font-bold flex items-center gap-2"><Clapperboard className="w-4 h-4 text-info" />{t('portal.movies')}</h2>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
        {movieServers.map((m: any) => (
          <a key={m.id} href={m.url} target="_blank" rel="noopener noreferrer" className="p-4 rounded-xl bg-muted/30 border border-border/60 hover:border-primary/50 transition-colors">
            <div className="font-medium text-sm flex items-center gap-2"><Clapperboard className="w-4 h-4 text-primary" />{m.name}</div>
            <div className="text-[11px] text-muted-foreground mt-1">{m.category || '-'}</div>
            <div className="text-[11px] text-primary mt-2 truncate">{m.url}</div>
          </a>
        ))}
        {!movieServers.length && <div className="empty-state col-span-full">{t('portal.movies.empty')}</div>}
      </div>
    </div>
  );
}
