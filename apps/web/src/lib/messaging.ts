import { apiFetch } from './api';

export interface SendSmsInput {
  to: string;
  body: string;
  relatedType?: string;
  relatedId?: string | null;
  requireEnabled?: boolean;
}

export interface SendSmsOutcome {
  simulated: boolean;
  status: string;
}

function providerError(res: any): string {
  return String(
    res?.result?.error
      || res?.result?.note
      || res?.log?.error_message
      || res?.message
      || 'SMS provider rejected the message',
  );
}

/**
 * Dispatch an SMS through `/api/messaging/send`.
 *
 * The endpoint can return HTTP 200 with `{ ok: false }` when a provider rejects
 * the message, so callers must inspect the normalized outcome instead of
 * assuming a resolved promise means delivery. SIMULATED dispatches are flagged
 * explicitly because nothing was actually sent.
 */
export async function sendSmsMessage(input: SendSmsInput, token?: string | null): Promise<SendSmsOutcome> {
  const res = await apiFetch<any>('/api/messaging/send', {
    method: 'POST',
    body: JSON.stringify({
      channel_type: 'SMS',
      to: input.to,
      body: input.body,
      related_type: input.relatedType || 'SUBSCRIBER',
      related_id: input.relatedId || undefined,
      requireEnabled: input.requireEnabled === true,
    }),
  }, token);
  if (!res?.ok) throw new Error(providerError(res));
  const status = String(res?.result?.status || res?.log?.status || '').toUpperCase();
  const simulated = status === 'SIMULATED' || String(res?.result?.mode || '').toLowerCase() === 'simulated';
  return { simulated, status };
}
