'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import Link from 'next/link';
import {
  Sparkles, X, Send, RotateCcw, Volume2, VolumeX, Bot,
  Loader2, Maximize2,
} from 'lucide-react';
import { useAuth } from '@/lib/auth-context';
import { apiFetch } from '@/lib/api';
import ChatMessage, { speakReply, type AiMessage } from './chat-message';
import { useAiActions } from './use-ai-actions';

export default function AiChatBubble() {
  const pathname = usePathname();
  const { token, user } = useAuth();
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<any>(null);
  const [messages, setMessages] = useState<AiMessage[]>([]);
  const handleActionResult = useCallback((m: AiMessage) => setMessages((prev) => [...prev, m]), []);
  const handleAction = useAiActions(handleActionResult);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [voice, setVoice] = useState(false);
  const [chatMode, setChatMode] = useState<'auto' | 'local' | 'llm'>('auto');
  const [err, setErr] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const hidden = pathname === '/ai-assistant' || !user;

  const loadStatus = useCallback(async () => {
    if (!token) return;
    try { setStatus(await apiFetch<any>('/api/ai/status', {}, token)); } catch { /* non-critical */ }
  }, [token]);

  useEffect(() => { if (!hidden) void loadStatus(); }, [hidden, loadStatus]);
  useEffect(() => { if (pathname === '/ai-assistant') setOpen(false); }, [pathname]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'j') {
        const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
        const editable = (e.target as HTMLElement | null)?.isContentEditable;
        if (tag === 'input' || tag === 'textarea' || tag === 'select' || editable) {
          // allow toggle even from inputs? better still allow global shortcut
        }
        e.preventDefault();
        setOpen((o) => { const next = !o; if (next) void loadStatus(); return next; });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [loadStatus]);
  useEffect(() => { if (open) endRef.current?.scrollIntoView({ behavior: 'smooth' }); }, [messages, busy, open]);
  useEffect(() => {
    const saved = window.localStorage.getItem('izandesk.aiChatMode');
    if (saved === 'local' || saved === 'llm' || saved === 'auto') setChatMode(saved);
  }, []);
  useEffect(() => { window.localStorage.setItem('izandesk.aiChatMode', chatMode); }, [chatMode]);

  const send = useCallback(async (text: string) => {
    const msg = String(text || '').trim();
    if (!token || !msg || busy) return;
    const history = messages.map((m) => ({ role: m.role, content: m.content })).slice(-20);
    setMessages((prev) => [...prev, { role: 'user', content: msg }]);
    setInput(''); setBusy(true); setErr(null);
    if (inputRef.current) inputRef.current.style.height = 'auto';
    try {
      const res = await apiFetch<any>('/api/ai/chat', {
        method: 'POST', body: JSON.stringify({ message: msg, history, mode: chatMode, current_path: pathname }),
      }, token);
      const reply: AiMessage = {
        role: 'assistant', content: res.reply || 'No reply returned.',
        cards: res.cards || [], provider: res.provider, intent: res.intent, meta: res.meta,
        action: res.action,
      };
      setMessages((prev) => [...prev, reply]);
      speakReply(res.reply || '', voice);
    } catch (e: any) {
      setErr(e.message);
      setMessages((prev) => [...prev, { role: 'assistant', content: `⚠️ ${e.message || 'Request failed.'}` }]);
    } finally { setBusy(false); inputRef.current?.focus(); }
  }, [token, busy, messages, voice, chatMode, pathname]);

  const newChat = () => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) window.speechSynthesis.cancel();
    setMessages([]); setErr(null);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(input); }
  };
  const resize = (el: HTMLTextAreaElement) => { el.style.height = 'auto'; el.style.height = `${Math.min(el.scrollHeight, 100)}px`; };

  if (hidden) return null;

  return (
    <div className="fixed z-50 bottom-[4.5rem] lg:bottom-4 right-3 lg:right-4 flex flex-col items-end gap-2 pointer-events-none">
      {open && (
        <div className="pointer-events-auto palette-panel w-[calc(100vw-1.5rem)] sm:w-[376px] h-[60vh] sm:h-[520px] max-h-[calc(100dvh-8.5rem)] flex flex-col rounded-2xl border border-border bg-card shadow-2xl overflow-hidden">
          <div className="flex items-center gap-2 px-3 py-2 border-b border-border bg-card-cap shrink-0">
            <span className="icon-tile w-7 h-7 rounded-lg shrink-0">
              <Bot className="w-3.5 h-3.5" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="font-bold text-[12.5px] leading-tight truncate">AI Copilot</div>
              <div className="text-[10px] font-mono text-muted-foreground truncate">{status?.active_mode || 'Local engine'}</div>
            </div>
            <div className="inline-flex p-0.5 rounded-md border border-border bg-muted shrink-0">
              {(['auto', 'local', 'llm'] as const).map((m) => (
                <button
                  key={m}
                  className={`px-1.5 py-0.5 rounded-[4px] text-[9.5px] font-semibold transition-colors ${chatMode === m ? 'bg-card text-primary shadow-xs' : 'text-muted-foreground hover:text-foreground'}`}
                  onClick={() => setChatMode(m)}
                  title={m === 'auto' ? 'External provider when ready, else local engine' : m === 'local' ? 'Built-in engine only' : 'External provider'}
                >
                  {m === 'auto' ? 'Auto' : m === 'local' ? 'Local' : 'LLM'}
                </button>
              ))}
            </div>
            <button className="topbar-icon-btn !w-7 !h-7" onClick={() => setVoice((v) => !v)} title={voice ? 'Voice on' : 'Voice off'}>
              {voice ? <Volume2 className="w-3.5 h-3.5 text-primary" /> : <VolumeX className="w-3.5 h-3.5" />}
            </button>
            <button className="topbar-icon-btn !w-7 !h-7" onClick={newChat} title="New chat">
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
            <Link href="/ai-assistant" className="topbar-icon-btn !w-7 !h-7" title="Open full assistant" onClick={() => setOpen(false)}>
              <Maximize2 className="w-3.5 h-3.5" />
            </Link>
            <button className="topbar-icon-btn !w-7 !h-7" onClick={() => setOpen(false)} title="Close">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-3 space-y-3 min-h-0" aria-live="polite">
            {!messages.length && (
              <div className="space-y-3 pt-4">
                <div className="text-center space-y-1.5">
                  <span className="empty-panel-icon mx-auto"><Sparkles className="w-4 h-4" /></span>
                  <p className="text-[12.5px] font-bold">Ask your ISP anything</p>
                  <p className="text-[11px] text-muted-foreground">Bangla or English · scoped to your role</p>
                </div>
                <div className="flex flex-wrap justify-center gap-1.5">
                  {(status?.quick_prompts || []).slice(0, 5).map((p: string) => (
                    <button key={p} className="filter-chip" onClick={() => void send(p)}>{p}</button>
                  ))}
                </div>
              </div>
            )}
            {messages.map((m, idx) => <ChatMessage key={idx} msg={m} index={idx} voice={voice} compact onAction={handleAction} />)}
            {busy && (
              <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
                <Bot className="w-3.5 h-3.5 text-primary" /><Loader2 className="w-3 h-3 animate-spin" /> Thinking…
              </div>
            )}
            {err && <div className="alert alert-danger text-[11px] py-1.5">{err}</div>}
            <div ref={endRef} />
          </div>

          <div className="border-t border-border bg-card-cap/60 p-2 shrink-0">
            <div className="flex items-end gap-1.5">
              <textarea
                ref={inputRef}
                value={input}
                onChange={(e) => { setInput(e.target.value); resize(e.target); }}
                onKeyDown={onKeyDown}
                rows={1}
                placeholder="Ask about collection, clients, routers…"
                className="form-control resize-none !min-h-[34px] max-h-[100px] !py-1.5 text-[12px]"
                disabled={busy || status?.available === false}
              />
              <button
                className="btn btn-primary btn-icon !w-[34px] !h-[34px] shrink-0"
                onClick={() => void send(input)}
                disabled={busy || !input.trim() || status?.available === false}
                title="Send"
              >
                {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
              </button>
            </div>
          </div>
        </div>
      )}

      <button
        type="button"
        onClick={() => { setOpen((o) => !o); if (!open) void loadStatus(); }}
        className="pointer-events-auto h-9 rounded-full bg-primary text-primary-foreground shadow-md hover:bg-[var(--primary-hover)] transition-all flex items-center gap-1.5 px-3 border border-white/15"
        title={open ? 'Close AI Copilot' : 'Open AI Copilot'}
        aria-label={open ? 'Close AI Copilot' : 'Open AI Copilot'}
      >
        {open ? <X className="w-3.5 h-3.5" /> : <Sparkles className="w-3.5 h-3.5" />}
        <span className="text-[11.5px] font-semibold hidden sm:inline">{open ? 'Close' : 'Copilot'}</span>
      </button>
    </div>
  );
}
