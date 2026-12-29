'use client';

import React from 'react';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';

/**
 * Shared page header used by operational workspaces.
 * Mirrors the existing Signal Atelier `.page-header` primitives so pages can
 * migrate incrementally without changing their visual language.
 */
export function PageHeader({
  eyebrow,
  icon,
  title,
  subtitle,
  actions,
  backHref,
  backLabel = 'Back',
  className = '',
}: {
  eyebrow?: React.ReactNode;
  icon?: React.ReactNode;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  actions?: React.ReactNode;
  backHref?: string;
  backLabel?: string;
  className?: string;
}) {
  return (
    <div className={`page-header items-start ${className}`.trim()}>
      <div className="min-w-0">
        {backHref ? (
          <Link href={backHref} className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-muted-foreground hover:text-primary mb-1.5">
            <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
            {backLabel}
          </Link>
        ) : null}
        {eyebrow ? <span className="page-eyebrow">{eyebrow}</span> : null}
        <h1 className="page-title">
          {icon ? <span className="page-title-icon" aria-hidden="true">{icon}</span> : null}
          <span className="min-w-0">{title}</span>
        </h1>
        {subtitle ? <p className="page-subtitle">{subtitle}</p> : null}
      </div>
      {actions ? <div className="page-actions">{actions}</div> : null}
    </div>
  );
}
