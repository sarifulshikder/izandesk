'use client';

import React from 'react';
import Link from 'next/link';
import { ArrowRight, Workflow } from 'lucide-react';

/**
 * Contextual entry point into System Health → Automation & Schedulers.
 * Rules are configured centrally, so pages only need to surface the relevant
 * category or rule key.
 */
export function AutomationShortcut({
  label = 'Automation rules',
  description,
  category,
  ruleKey,
  compact = false,
  className = '',
}: {
  label?: string;
  description?: string;
  category?: string;
  ruleKey?: string;
  compact?: boolean;
  className?: string;
}) {
  const params = new URLSearchParams({ tab: 'automation' });
  if (category) params.set('category', category);
  if (ruleKey) params.set('rule', ruleKey);
  const href = `/system/health?${params.toString()}`;

  if (compact) {
    return (
      <Link
        href={href}
        className={`btn btn-outline btn-sm inline-flex items-center gap-1.5 ${className}`.trim()}
        title={description || 'Open automation rules & schedulers'}
      >
        <Workflow className="w-3.5 h-3.5" aria-hidden="true" />
        {label}
      </Link>
    );
  }

  return (
    <Link href={href} className={`automation-shortcut ${className}`.trim()}>
      <span className="automation-shortcut-icon" aria-hidden="true"><Workflow className="w-4 h-4" /></span>
      <span className="min-w-0 flex-1">
        <span className="automation-shortcut-title">{label}</span>
        {description ? <span className="automation-shortcut-desc">{description}</span> : null}
      </span>
      <ArrowRight className="w-3.5 h-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
    </Link>
  );
}
