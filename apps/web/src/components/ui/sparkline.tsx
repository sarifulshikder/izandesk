'use client';

import React, { useId, useMemo } from 'react';

export function Sparkline({
  data,
  width = 120,
  height = 36,
  stroke = 'var(--primary)',
  fill = 'var(--primary)',
  className = '',
}: {
  data: number[];
  width?: number;
  height?: number;
  stroke?: string;
  fill?: string;
  className?: string;
}) {
  const id = useId().replace(/:/g, '');
  const { path, area } = useMemo(() => {
    if (!data.length) return { path: '', area: '' };
    const min = Math.min(...data);
    const max = Math.max(...data);
    const range = max - min || 1;
    const pad = 2;
    const pts = data.map((v, i) => {
      const x = (i / Math.max(1, data.length - 1)) * (width - pad * 2) + pad;
      const y = height - pad - ((v - min) / range) * (height - pad * 2);
      return { x, y };
    });
    const line = pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(2)} ${p.y.toFixed(2)}`).join(' ');
    const last = pts[pts.length - 1];
    const first = pts[0];
    const a = `${line} L ${last.x.toFixed(2)} ${(height - pad).toFixed(2)} L ${first.x.toFixed(2)} ${(height - pad).toFixed(2)} Z`;
    return { path: line, area: a };
  }, [data, width, height]);

  if (!data.length) return <div className={`inline-block ${className}`} style={{ width, height }} />;
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className={className} aria-hidden="true">
      <defs>
        <linearGradient id={`spark-${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={fill} stopOpacity="0.28" />
          <stop offset="100%" stopColor={fill} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={area} fill={`url(#spark-${id})`} />
      <path d={path} fill="none" stroke={stroke} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function DeltaPill({ value, suffix = '%' }: { value: number; suffix?: string }) {
  const positive = value >= 0;
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-semibold font-mono ${positive ? 'bg-[var(--success)]/10 text-[var(--success)]' : 'bg-[var(--danger)]/10 text-[var(--danger)]'}`}>
      {positive ? '+' : ''}{value.toFixed(1)}{suffix}
    </span>
  );
}
