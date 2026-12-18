'use client';

import { useRef } from 'react';
import { useServerInsertedHTML } from 'next/navigation';

// Mirrors the saved theme mode, palette and density from localStorage onto
// <html> while the initial HTML is parsed, before the browser paints.
// Using useServerInsertedHTML avoids React's warning for literal <script> tags.
const THEME_SCRIPT = `try{var d=document.documentElement;var t=localStorage.getItem('izandesk_theme');if(t==='dark'){d.classList.add('dark');d.classList.remove('light')}else{d.classList.add('light');d.classList.remove('dark')}var p=localStorage.getItem('izandesk_palette');if(p==='emerald'||p==='ocean'||p==='indigo'||p==='sand'){d.setAttribute('data-palette',p)}else{d.setAttribute('data-palette','emerald')}var dn=localStorage.getItem('izandesk_density');if(dn==='compact'||dn==='comfortable'){d.setAttribute('data-density',dn)}else{d.setAttribute('data-density','comfortable')}}catch(e){}`;

export function ThemeScript() {
  const inserted = useRef(false);

  useServerInsertedHTML(() => {
    if (inserted.current) return null;
    inserted.current = true;
    return <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />;
  });

  return null;
}
