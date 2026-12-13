'use client';

import React from 'react';
import Link from 'next/link';

/** Route-level error boundary: a malformed API payload or render bug in one
 *  page must show a recoverable message instead of a white screen. */
export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main className="mx-auto max-w-xl p-6">
      <div className="card p-6 text-center space-y-3">
        <h1 className="text-lg font-bold">Something went wrong loading this page</h1>
        <p className="text-sm text-muted-foreground">
          The data behind this page could not be displayed safely. Your saved work is not affected.
          {error?.message ? <span className="block mt-1 font-mono text-xs break-words">{error.message}</span> : null}
        </p>
        <div className="flex items-center justify-center gap-2">
          <button onClick={() => reset()} className="btn btn-primary">Try again</button>
          <Link href="/dashboard" className="btn btn-outline">Go to dashboard</Link>
        </div>
      </div>
    </main>
  );
}
