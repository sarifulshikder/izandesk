'use client';

import React from 'react';
import Link from 'next/link';
import { AlertTriangle, RotateCcw, ArrowLeft } from 'lucide-react';

/** Route-level error boundary: a malformed API payload or render bug in one
 *  page must show a recoverable message instead of a white screen. */
export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main className="mx-auto max-w-lg py-12 px-4">
      <div className="card p-6 text-center space-y-4">
        <span className="mx-auto inline-flex h-11 w-11 items-center justify-center rounded-xl bg-danger/10 text-danger border border-danger/20">
          <AlertTriangle className="w-5 h-5" />
        </span>
        <div className="space-y-1.5">
          <span className="page-eyebrow justify-center">Workspace recovery</span>
          <h1 className="text-base font-bold tracking-tight">Something went wrong loading this view</h1>
          <p className="text-xs text-muted-foreground leading-relaxed">
            The data behind this page could not be rendered safely. Your saved records are unaffected.
          </p>
          {error?.message ? (
            <code className="block mt-2 rounded-lg border border-border bg-muted/60 px-3 py-2 font-mono text-[11px] text-foreground break-words text-left">
              {error.message}
            </code>
          ) : null}
        </div>
        <div className="flex items-center justify-center gap-2 pt-1">
          <button onClick={() => reset()} className="btn btn-primary btn-sm">
            <RotateCcw className="w-3.5 h-3.5" /> Try again
          </button>
          <Link href="/" className="btn btn-outline btn-sm">
            <ArrowLeft className="w-3.5 h-3.5" /> Dashboard
          </Link>
        </div>
      </div>
    </main>
  );
}
