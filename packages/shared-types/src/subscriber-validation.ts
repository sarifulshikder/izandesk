/** Shared subscriber wizard/API validation rules (keep in sync with API buildPayload). */
export const SUBSCRIBER_RULES = {
  fullName: { required: true, max: 120 },
  email: { pattern: /^[^\s@]+@[^\s@]+\.[^\s@]+$/ },
  phone: { pattern: /^\+?[0-9\s\-()]{7,20}$/ },
  username: { pattern: /^[A-Za-z0-9@._\-]{3,64}$/ },
  mac: { pattern: /^([0-9A-Fa-f]{2}[:-]){5}([0-9A-Fa-f]{2})$/ },
  ipv4: { pattern: /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/ },
  latitude: { min: -90, max: 90 },
  longitude: { min: -180, max: 180 },
} as const;

export type SubscriberWizardStep = 1 | 2 | 3 | 4 | 5;
