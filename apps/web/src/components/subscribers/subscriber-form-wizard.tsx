'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { listDistricts, listThanas, listUpazilas, listVillages, listWards, matchLocationOption } from '@/data/bd-locations';
import { useAuth } from '@/lib/auth-context';
import { todayYmd as tzTodayYmd } from '@/lib/timezone';
import { apiFetch, getApiBaseUrl } from '@/lib/api';
import { ComboInput, Input, ReviewCard, Select, Textarea } from './subscriber-wizard-ui';
import {
  MapPin, LocateFixed, ChevronLeft, ChevronRight, CheckCircle2, X, Copy, Sparkles,
  Eye, EyeOff, Plus, RefreshCw, AlertTriangle, CheckCircle, UserPlus, Languages, Wifi,
} from 'lucide-react';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';

// Same MapLibre map picker the admin panel uses. Loaded client-side only (WebGL needs window).
const LocationPicker = dynamic(() => import('@/app/subscribers/location-picker'), {
  ssr: false,
  loading: () => <div className="h-[320px] sm:h-[380px] rounded-xl border border-border bg-muted/20 flex items-center justify-center text-sm text-muted-foreground">Loading map picker...</div>,
});

const todayYmd = () => tzTodayYmd();

const emptyForm = {
  full_name: '', subscriber_type: 'HOME', connection_type: 'PPPOE', username: '', password: '', phone: '', email: '', nid_number: '',
  package_name: '', package_id: '', bandwidth_mbps: '', monthly_bill: '', status: 'PENDING', area_id: '', zone_id: '', distribution_box_id: '',
  address: '', latitude: '', longitude: '', ip_address: '', mac_address: '', installation_date: '',
  district: '', thana: '', upazila: '', post_office: '', village: '', area_name: '', ward_no: '', road_no: '', house_no: '',
  provisioning_mode: 'RADIUS', router_id: '', reseller_id: '',
  billing_cycle_day: '1', tax_percent: '', auto_suspend_enabled: true, auto_pay_enabled: false, notes: '',
  billing_mode: 'POSTPAID', permanent_discount: '', invoice_due_day: '', grace_days: '', tax_profile_id: '', auto_renew: false,
  expiry_date: '',
};

const BASE_STEPS = [
  { id: 1, title: 'Basic Info', desc: 'Identity & contact' },
  { id: 2, title: 'Connection & Package', desc: 'Service profile' },
  { id: 3, title: 'Location & Topology', desc: 'Map pin & address' },
  { id: 4, title: 'Review & Save', desc: 'Confirm details' },
];

/** Fields the reseller portal needs that the admin wizard doesn't expose.
 *  Shown as an extra final step only when showExtraFields is set. */
const EXTRA_DETAIL_FIELDS: [string, string][] = [
  ['Customer ID', 'external_customer_id'], ['Company', 'company_name'], ['Alt Email', 'alt_email'], ['Alt Phone', 'alt_phone'],
  ['NID Information', 'nid_info'], ['GPS Location', 'gps_location'], ['Division', 'division'], ['Block', 'block_no'],
  ['Cable Serial', 'cable_serial_no'], ['Cable Length', 'cable_length'], ['Cable Info', 'cable_info'],
  ['ONU Info', 'onu_info'], ['ONU Owner', 'onu_owner'], ['Established By', 'connection_established_by'],
  ['IPv6 Address', 'ipv6_address'], ['IPv6 Prefix', 'ipv6_prefix'],
  ['Old Expiry', 'old_expiry_date'],
  ['Expiry Date', 'expiry_date'], ['Price Override', 'price_override'],
  ['Custom Package Note', 'custom_package_note'], ['Branch', 'branch_name'],
];
const EXTRA_DETAIL_BOOLS: [string, string][] = [
  ['Extended expiry / custom validity', 'extended_expiry'],
  ['Static IP', 'static_ip'],
  ['MAC Lock', 'mac_lock'],
  ['Multiple Sessions', 'multi_session'],
  ['Enable Bill Cycle', 'bill_cycle_enabled'],
  ['Parental Control', 'parental_control_enabled'],
];

/** Only editable columns are sent back; the API record may contain computed,
 *  joined or sensitive fields that must never be echoed from the form. */
const WIZARD_FIELDS = [
  'full_name', 'subscriber_type', 'connection_type', 'status', 'username', 'password',
  'phone', 'email', 'nid_number', 'package_name', 'bandwidth_mbps', 'monthly_bill',
  'area_id', 'zone_id', 'distribution_box_id', 'address', 'latitude', 'longitude',
  'ip_address', 'mac_address', 'installation_date', 'district', 'thana', 'upazila',
  'post_office', 'village', 'area_name', 'ward_no', 'road_no', 'house_no', 'notes',
  'billing_cycle_day', 'expiry_date', 'due_date', 'next_bill_date',
  'billing_mode', 'permanent_discount', 'invoice_due_day', 'grace_days', 'tax_profile_id', 'auto_renew',
  'auto_suspend_enabled', 'auto_pay_enabled', 'provisioning_mode', 'router_id',
  'reseller_id', 'price_override', 'custom_package_note', 'extended_expiry', 'branch_name', 'tax_percent',
  ...EXTRA_DETAIL_FIELDS.map(([, key]) => key),
  ...EXTRA_DETAIL_BOOLS.map(([, key]) => key),
];

const KYC_DOC_TYPES = ['NID', 'PASSPORT', 'CONTRACT', 'UTILITY_BILL', 'BUSINESS_REGISTRATION', 'OTHER'];

const LANGS = {
  en: {
    addSubscriber: 'Add Subscriber', editSubscriber: 'Edit Subscriber',
    step: 'Step', of: 'of', back: 'Back', next: 'Next', cancel: 'Cancel',
    create: 'Create Subscriber', saveChanges: 'Save Changes', saving: 'Saving…',
    createAnother: 'Create & add another', done: 'Done', copyCreds: 'Copy credentials',
    single: 'Single subscriber', bulk: 'Bulk / MDU', bulkHint: 'One subscriber per line. Use “Name, phone, email” — credentials are generated automatically.',
    basicInfo: 'Basic Info', connection: 'Connection & Package', location: 'Location & Topology', review: 'Review & Save',
    identity: 'Identity & contact', ownership: 'Subscriber ownership', credentials: 'PPPoE credentials',
    generate: 'Generate', show: 'Show', hide: 'Hide', firstInvoice: 'First invoice preview',
    billing: 'Billing & validity', equipment: 'CPE / ONU (optional)', kyc: 'KYC document (optional)',
    installOrder: 'Create installation order', draftFound: 'Unsaved draft found in this browser.', restore: 'Restore', discardDraft: 'Discard',
    possibleDuplicate: 'Possible duplicate subscriber found', quickAdd: 'Missing an option?',
    results: 'Save results', addAnother: 'Add another', close: 'Done', success: 'Created', failed: 'Failed',
    paymentGated: 'Package-assigned subscribers start EXPIRED/blocked until a recharge or activation payment is recorded.',
    provisioning: 'Provisioning result', refresh: 'Refresh list', additionalDetails: 'Additional Details',
  },
  bn: {
    addSubscriber: 'গ্রাহক যোগ করুন', editSubscriber: 'গ্রাহক সম্পাদনা',
    step: 'ধাপ', of: '/', back: 'পেছনে', next: 'পরবর্তী', cancel: 'বাতিল',
    create: 'গ্রাহক তৈরি করুন', saveChanges: 'পরিবর্তন সংরক্ষণ', saving: 'সংরক্ষণ হচ্ছে…',
    createAnother: 'তৈরি করে আরেকটি যোগ করুন', done: 'সম্পন্ন', copyCreds: 'ক্রেডেনশিয়াল কপি',
    single: 'একজন গ্রাহক', bulk: 'বাল্ক / এমডিইউ', bulkHint: 'প্রতি লাইনে একজন গ্রাহক। “নাম, ফোন, ইমেইল” লিখুন — ইউজারনেম/পাসওয়ার্ড স্বয়ংক্রিয়ভাবে তৈরি হবে।',
    basicInfo: 'মৌলিক তথ্য', connection: 'সংযোগ ও প্যাকেজ', location: 'অবস্থান ও টপোলজি', review: 'পর্যালোচনা ও সংরক্ষণ',
    identity: 'পরিচয় ও যোগাযোগ', ownership: 'গ্রাহকের মালিকানা', credentials: 'পিপিপিওই ক্রেডেনশিয়াল',
    generate: 'তৈরি করুন', show: 'দেখান', hide: 'লুকান', firstInvoice: 'প্রথম বিলের প্রাক্কলন',
    billing: 'বিলিং ও বৈধতা', equipment: 'সিপিই / ওএনইউ (ঐচ্ছিক)', kyc: 'কেওয়াইসি নথি (ঐচ্ছিক)',
    installOrder: 'ইনস্টলেশন অর্ডার তৈরি করুন', draftFound: 'এই ব্রাউজারে সংরক্ষিত খসড়া পাওয়া গেছে।', restore: 'পুনরুদ্ধার', discardDraft: 'খসড়া মুছুন',
    possibleDuplicate: 'সম্ভাব্য ডুপ্লিকেট গ্রাহক পাওয়া গেছে', quickAdd: 'অপশন নেই?',
    results: 'সংরক্ষণের ফলাফল', addAnother: 'আরেকটি যোগ করুন', close: 'সম্পন্ন', success: 'তৈরি হয়েছে', failed: 'ব্যর্থ',
    paymentGated: 'প্যাকেজযুক্ত নতুন গ্রাহক রিচার্জ/পেমেন্ট নিশ্চিত না হওয়া পর্যন্ত EXPIRED/বন্ধ থাকবে।',
    provisioning: 'প্রভিশনিং ফলাফল', refresh: 'তালিকা রিফ্রেশ', additionalDetails: 'অতিরিক্ত তথ্য',
  },
} as const;

function slugUsername(name: string) {
  const base = String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '.').replace(/^\.+|\.+$/g, '').slice(0, 22) || 'user';
  const rand = Math.floor(Math.random() * 9000 + 1000);
  return `${base}${rand}`;
}

function randomPassword(len = 12) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#%';
  const bytes = new Uint32Array(len);
  if (typeof window !== 'undefined' && window.crypto?.getRandomValues) window.crypto.getRandomValues(bytes);
  else for (let i = 0; i < len; i++) bytes[i] = Math.floor(Math.random() * 4294967296);
  return Array.from(bytes).map(n => alphabet[n % alphabet.length]).join('');
}

function money(v: any, symbol: string) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '-';
  return `${symbol}${n.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
}

interface SubscriberFormWizardProps {
  /** Existing subscriber to edit; omit/null to create a new one. */
  initial?: any | null;
  /** When set, the subscriber is forced to this reseller and the ownership selector is hidden. */
  lockedResellerId?: string | null;
  /** Display label for the locked reseller (shown in review). */
  lockedResellerName?: string | null;
  /** Called after a successful create/update — parent should refresh its list and close the modal. */
  onSaved: (result: any) => void;
  onCancel: () => void;
  token?: string | null;
  /** Adds a final "Additional Details" step for the reseller portal's parity fields. */
  showExtraFields?: boolean;
  /** Optional background refresh after each successful row in bulk / add-another mode. */
  onRefresh?: () => void;
}

export function SubscriberFormWizard({
  initial, lockedResellerId, lockedResellerName, onSaved, onCancel, token: tokenProp, showExtraFields = false, onRefresh,
}: SubscriberFormWizardProps) {
  const { token: ctxToken, user } = useAuth();
  const token = tokenProp ?? ctxToken;
  const isRestrictedRole = !!lockedResellerId || ['RESELLER', 'TECHNICIAN'].includes(String(user?.role || ''));
  const activeSteps = showExtraFields
    ? [...BASE_STEPS, { id: 5, title: 'Additional Details', desc: 'SRZone parity fields' }]
    : BASE_STEPS;

  const [lang, setLang] = useState<'en' | 'bn'>('en');
  const t = (key: keyof typeof LANGS.en) => (LANGS[lang] as any)[key] || LANGS.en[key] || key;
  const stepKey = (id: number): keyof typeof LANGS.en => (['basicInfo', 'connection', 'location', 'review', 'additionalDetails'] as const)[id - 1] || 'basicInfo';

  const [mode, setMode] = useState<'single' | 'bulk'>('single');
  const [bulkNames, setBulkNames] = useState('');
  const [form, setForm] = useState<any>(() => ({
    ...emptyForm,
    ...(initial || {}),
    installation_date: initial ? (initial.installation_date ? String(initial.installation_date).slice(0, 10) : '') : todayYmd(),
    latitude: initial?.latitude ?? '',
    longitude: initial?.longitude ?? '',
    bandwidth_mbps: initial?.bandwidth_mbps ?? '',
    monthly_bill: initial?.monthly_bill ?? '',
    router_id: initial?.router_id ?? '',
    provisioning_mode: initial?.provisioning_mode ?? 'RADIUS',
    reseller_id: lockedResellerId || initial?.reseller_id || '',
    tax_percent: initial?.tax_percent ?? '',
    billing_mode: initial?.billing_settings?.billing_mode || initial?.billing_mode || 'POSTPAID',
    permanent_discount: initial?.billing_settings?.permanent_discount ?? '',
    invoice_due_day: initial?.billing_settings?.invoice_due_day ?? '',
    grace_days: initial?.billing_settings?.grace_days ?? '',
    tax_profile_id: initial?.billing_settings?.tax_profile_id ?? '',
    auto_renew: !!initial?.billing_settings?.auto_renew,
    password: '', // never prefill / echo the existing hash
  }));
  const initialSnapshot = useRef(JSON.stringify(form));
  const isDirty = useMemo(() => JSON.stringify(form) !== initialSnapshot.current, [form]);
  const modalRef = useRef<HTMLDivElement>(null);
  const draftKey = `izandesk:subscriber-wizard:${lockedResellerId || 'staff'}:${initial?.id || 'new'}`;
  const [step, setStep] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState<string | null>(null);
  const [draft, setDraft] = useState<any | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [currency, setCurrency] = useState('৳');
  const dateToDisplay = (v: any) => {
    const s = String(v || '').slice(0, 10);
    const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return m ? `${m[3]}-${m[2]}-${m[1]}` : (v ? String(v) : '');
  };
  const dateFromDisplay = (v: string) => {
    const s = String(v || '').trim();
    if (!s) return '';
    const m = s.match(/^(\d{2})[-/](\d{2})[-/](\d{4})$/);
    if (m) return `${m[3]}-${m[2]}-${m[1]}`;
    const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
    return s;
  };
  const [generatedPassword, setGeneratedPassword] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  const requestClose = useCallback(() => {
    if (saving) return;
    if (isDirty) { setConfirmDiscard(true); return; }
    onCancel();
  }, [saving, isDirty, onCancel]);
  const [geoLoading, setGeoLoading] = useState(false);
  const [geoMsg, setGeoMsg] = useState<string | null>(null);
  const [overwriteGeo, setOverwriteGeo] = useState(false);
  const [geoApi, setGeoApi] = useState<{ districts: string[]; upazilas: string[]; thanas: string[]; wards: string[]; villages: string[] }>({ districts: [], upazilas: [], thanas: [], wards: [], villages: [] });
  const [refDataLoading, setRefDataLoading] = useState(false);
  const [refDataError, setRefDataError] = useState<string | null>(null);
  const [usernameCheck, setUsernameCheck] = useState<{ checking: boolean; available: boolean | null; message?: string }>({ checking: false, available: null });
  const [phoneCheck, setPhoneCheck] = useState<{ checking: boolean; available: boolean | null; message?: string }>({ checking: false, available: null });
  const [dupMatches, setDupMatches] = useState<any[]>([]);
  const [areas, setAreas] = useState<any[]>([]);
  const [zones, setZones] = useState<any[]>([]);
  const [boxes, setBoxes] = useState<any[]>([]);
  const [routers, setRouters] = useState<any[]>([]);
  const [resellers, setResellers] = useState<any[]>([]);
  const [packages, setPackages] = useState<any[]>([]);
  const [taxProfiles, setTaxProfiles] = useState<any[]>([]);
  const [preview, setPreview] = useState<{ loading: boolean; data: any | null; error: string | null }>({ loading: false, data: null, error: null });
  const [kycFile, setKycFile] = useState<File | null>(null);
  const [kycDocType, setKycDocType] = useState('NID');
  const [equip, setEquip] = useState({ type: 'ONU', serial: '', mac: '' });
  const [createInstallOrder, setCreateInstallOrder] = useState(true);
  const [createAnother, setCreateAnother] = useState(false);
  const [results, setResults] = useState<any[] | null>(null);
  const [quickAdd, setQuickAdd] = useState<null | 'area' | 'zone' | 'box' | 'package'>(null);
  const [quickName, setQuickName] = useState('');
  const [quickExtra, setQuickExtra] = useState({ down: '', up: '', price: '' });
  const [quickBusy, setQuickBusy] = useState(false);

  // Reference data is best-effort: a reseller token may be denied admin-only catalogues.
  const loadRefData = React.useCallback(async () => {
    if (!token) return;
    setRefDataLoading(true); setRefDataError(null);
    const endpoints: [string, (d: any[]) => void][] = [
      ['/api/topology/areas', (d: any[]) => setAreas(d)],
      ['/api/topology/zones', (d: any[]) => setZones(d)],
      ['/api/topology/boxes', (d: any[]) => setBoxes(d)],
      // Staff-only catalogues: restricted roles are denied these and the 403s
      // would otherwise surface as a noisy "could not load" banner.
      ...(isRestrictedRole ? [] : [
        ['/api/network/routers', (d: any[]) => setRouters(d)] as [string, (d: any[]) => void],
        ['/api/resellers', (d: any[]) => setResellers(d)] as [string, (d: any[]) => void],
      ]),
      ['/api/subscribers/packages/catalog', (d: any[]) => setPackages(d)],
      ...(isRestrictedRole ? [] : [
        ['/api/billing/tax-profiles', (d: any[]) => setTaxProfiles(d)] as [string, (d: any[]) => void],
      ]),
    ];
    const results = await Promise.allSettled(endpoints.map(([url]) => apiFetch<{ data: any[] }>(url, {}, token)));
    const failed: string[] = [];
    results.forEach((r, i) => {
      if (r.status === 'fulfilled') endpoints[i][1](r.value.data || []);
      else failed.push(endpoints[i][0].split('/').pop() || endpoints[i][0]);
    });
    if (failed.length) setRefDataError(`Could not load: ${failed.join(', ')}. You can retry or continue with available data.`);
    setRefDataLoading(false);
  }, [token, isRestrictedRole]);

  useEffect(() => { loadRefData(); }, [loadRefData]);

  // Currency from brand settings (public endpoint) so the wizard is not BD-hardcoded.
  useEffect(() => {
    let alive = true;
    fetch(`${getApiBaseUrl()}/api/portal/brand`, { cache: 'no-store' })
      .then(r => r.json())
      .then(d => { if (alive && d?.brand?.currency_symbol) setCurrency(String(d.brand.currency_symbol)); })
      .catch(() => {});
    return () => { alive = false; };
  }, []);

  // Draft detection on mount.
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(draftKey);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && Object.keys(parsed).length) setDraft(parsed);
    } catch { /* ignore corrupt drafts */ }
  }, [draftKey]);

  // Debounced draft autosave — never stores the password or KYC file.
  useEffect(() => {
    if (results) return;
    if (!isDirty && !bulkNames) return;
    const timer = setTimeout(() => {
      try {
        const safe = { ...form };
        delete safe.password;
        window.localStorage.setItem(draftKey, JSON.stringify(safe));
      } catch { /* storage full / disabled */ }
    }, 700);
    return () => clearTimeout(timer);
  }, [form, draftKey, results, bulkNames, isDirty]);

  useEffect(() => { if (lockedResellerId) setForm((f: any) => ({ ...f, reseller_id: lockedResellerId })); }, [lockedResellerId]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (quickAdd) { setQuickAdd(null); setQuickName(''); return; }
      requestClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [requestClose, quickAdd]);
  useEffect(() => {
    const root = modalRef.current;
    if (!root) return;
    const focusable = () => Array.from(root.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')).filter(el => !el.hasAttribute('disabled'));
    const first = focusable()[0];
    first?.focus();
    const trap = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return;
      const els = focusable(); if (!els.length) return;
      const firstEl = els[0]; const lastEl = els[els.length - 1];
      if (e.shiftKey && document.activeElement === firstEl) { e.preventDefault(); lastEl.focus(); }
      else if (!e.shiftKey && document.activeElement === lastEl) { e.preventDefault(); firstEl.focus(); }
    };
    root.addEventListener('keydown', trap);
    return () => root.removeEventListener('keydown', trap);
  }, []);
  useEffect(() => {
    if (!isDirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [isDirty]);

  // Map the selected package name back to its id (edit mode stock records).
  useEffect(() => {
    if (form.package_id || !form.package_name || !packages.length) return;
    const p = packages.find((x: any) => x.name === form.package_name);
    if (p) setForm((f: any) => ({ ...f, package_id: p.id }));
  }, [packages, form.package_id, form.package_name]);

  // Cascading geo data (debounced so typing does not fire a request per keystroke).
  useEffect(() => {
    if (!token) return;
    const timer = setTimeout(() => {
      apiFetch<{ data: any[] }>('/api/geo/districts', {}, token)
        .then(r => setGeoApi(g => ({ ...g, districts: (r.data || []).map((x: any) => x.name) })))
        .catch(() => { /* static fallback */ });
    }, 250);
    return () => clearTimeout(timer);
  }, [token]);
  useEffect(() => {
    if (!token || !form.district) { setGeoApi(g => ({ ...g, upazilas: [], thanas: [], wards: [], villages: [] })); return; }
    const timer = setTimeout(() => {
      apiFetch<{ data: any[] }>(`/api/geo/upazilas?district=${encodeURIComponent(form.district)}`, {}, token)
        .then(r => setGeoApi(g => ({ ...g, upazilas: (r.data || []).map((x: any) => x.name), thanas: [], wards: [], villages: [] })))
        .catch(() => setGeoApi(g => ({ ...g, upazilas: [], thanas: [], wards: [], villages: [] })));
    }, 350);
    return () => clearTimeout(timer);
  }, [token, form.district]);
  useEffect(() => {
    if (!token || !form.district || !form.upazila) { setGeoApi(g => ({ ...g, thanas: [], wards: [], villages: [] })); return; }
    const timer = setTimeout(() => {
      apiFetch<{ data: any[] }>(`/api/geo/thanas?district=${encodeURIComponent(form.district)}&upazila=${encodeURIComponent(form.upazila)}`, {}, token)
        .then(r => setGeoApi(g => ({ ...g, thanas: (r.data || []).map((x: any) => x.name), wards: [], villages: [] })))
        .catch(() => setGeoApi(g => ({ ...g, thanas: [], wards: [], villages: [] })));
    }, 350);
    return () => clearTimeout(timer);
  }, [token, form.district, form.upazila]);
  useEffect(() => {
    if (!token || !form.district || !form.upazila || !form.thana) { setGeoApi(g => ({ ...g, wards: [], villages: [] })); return; }
    const timer = setTimeout(() => {
      apiFetch<{ data: any[] }>(`/api/geo/wards?district=${encodeURIComponent(form.district)}&upazila=${encodeURIComponent(form.upazila)}&thana=${encodeURIComponent(form.thana)}`, {}, token)
        .then(r => setGeoApi(g => ({ ...g, wards: (r.data || []).map((x: any) => x.name), villages: [] })))
        .catch(() => setGeoApi(g => ({ ...g, wards: [], villages: [] })));
    }, 350);
    return () => clearTimeout(timer);
  }, [token, form.district, form.upazila, form.thana]);
  useEffect(() => {
    if (!token || !form.district || !form.upazila || !form.thana || !form.ward_no) { setGeoApi(g => ({ ...g, villages: [] })); return; }
    const timer = setTimeout(() => {
      apiFetch<{ data: any[] }>(`/api/geo/villages?district=${encodeURIComponent(form.district)}&upazila=${encodeURIComponent(form.upazila)}&thana=${encodeURIComponent(form.thana)}&ward=${encodeURIComponent(form.ward_no)}`, {}, token)
        .then(r => setGeoApi(g => ({ ...g, villages: (r.data || []).map((x: any) => x.name) })))
        .catch(() => setGeoApi(g => ({ ...g, villages: [] })));
    }, 350);
    return () => clearTimeout(timer);
  }, [token, form.district, form.upazila, form.thana, form.ward_no]);

  // Live uniqueness checks (disabled in bulk mode — usernames are generated).
  useEffect(() => {
    const username = String(form.username || '').trim();
    if (mode === 'bulk' || !token || !username || username.length < 3) { setUsernameCheck({ checking: false, available: null }); return; }
    setUsernameCheck({ checking: true, available: null });
    const tmr = setTimeout(async () => {
      try {
        const qs = new URLSearchParams({ username });
        if (initial?.id) qs.set('exclude_id', String(initial.id));
        const r = await apiFetch<{ available: boolean; reason?: string }>(`/api/subscribers/check-username?${qs.toString()}`, {}, token);
        setUsernameCheck({ checking: false, available: !!r.available, message: r.reason });
      } catch { setUsernameCheck({ checking: false, available: null }); }
    }, 400);
    return () => clearTimeout(tmr);
  }, [token, form.username, initial?.id, mode]);
  useEffect(() => {
    const phone = String(form.phone || '').trim();
    if (!token || !phone || phone.length < 7) { setPhoneCheck({ checking: false, available: null }); return; }
    setPhoneCheck({ checking: true, available: null });
    const tmr = setTimeout(async () => {
      try {
        const qs = new URLSearchParams({ phone });
        if (initial?.id) qs.set('exclude_id', String(initial.id));
        const r = await apiFetch<{ available: boolean; reason?: string }>(`/api/subscribers/check-phone?${qs.toString()}`, {}, token);
        setPhoneCheck({ checking: false, available: !!r.available, message: r.reason });
      } catch { setPhoneCheck({ checking: false, available: null }); }
    }, 400);
    return () => clearTimeout(tmr);
  }, [token, form.phone, initial?.id]);

  // NID + geo duplicate detection (warning only — families/share addresses are common).
  useEffect(() => {
    if (!token || mode === 'bulk') return;
    const nid = String(form.nid_number || '').trim();
    const lat = form.latitude === '' ? null : Number(form.latitude);
    const lng = form.longitude === '' ? null : Number(form.longitude);
    if (!nid && !(lat != null && lng != null)) { setDupMatches([]); return; }
    const tmr = setTimeout(async () => {
      try {
        const qs = new URLSearchParams();
        if (nid) qs.set('nid_number', nid);
        if (lat != null && Number.isFinite(lat) && lng != null && Number.isFinite(lng)) { qs.set('latitude', String(lat)); qs.set('longitude', String(lng)); }
        if (initial?.id) qs.set('exclude_id', String(initial.id));
        const r = await apiFetch<{ matches: any[] }>(`/api/subscribers/check-duplicate?${qs.toString()}`, {}, token);
        setDupMatches(r.matches || []);
      } catch { /* advisory only */ }
    }, 650);
    return () => clearTimeout(tmr);
  }, [token, form.nid_number, form.latitude, form.longitude, initial?.id, mode]);

  // Auto-suggest nearest distribution box when map pin is set.
  useEffect(() => {
    const lat = form.latitude === '' ? null : Number(form.latitude);
    const lng = form.longitude === '' ? null : Number(form.longitude);
    if (lat == null || lng == null || !Number.isFinite(lat) || !Number.isFinite(lng)) return;
    if (form.distribution_box_id) return; // don't override manual choice
    const candidates = (boxes || []).filter((b: any) => b.latitude != null && b.longitude != null);
    if (!candidates.length) return;
    const toRad = (v: number) => (v * Math.PI) / 180;
    const dist = (aLat: number, aLng: number, bLat: number, bLng: number) => {
      const R = 6371000;
      const dLat = toRad(bLat - aLat);
      const dLng = toRad(bLng - aLng);
      const x = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLng / 2) ** 2;
      return 2 * R * Math.asin(Math.sqrt(x));
    };
    let best: any = null;
    let bestD = Infinity;
    for (const b of candidates) {
      const d = dist(lat, lng, Number(b.latitude), Number(b.longitude));
      if (d < bestD) { bestD = d; best = b; }
    }
    if (best && bestD <= 3000) {
      setForm((p: any) => ({
        ...p,
        distribution_box_id: p.distribution_box_id || String(best.id),
        zone_id: p.zone_id || (best.zone_id ? String(best.zone_id) : p.zone_id),
        area_id: p.area_id || (best.area_id ? String(best.area_id) : p.area_id),
      }));
      setGeoMsg(`Nearest distribution box suggested: ${best.name || best.code || best.id} (${Math.round(bestD)}m)`);
    }
  }, [form.latitude, form.longitude, boxes, form.distribution_box_id]);

  // First-invoice preview (proration + tax), debounced.
  useEffect(() => {
    if (!token) return;
    const timer = setTimeout(async () => {
      setPreview(p => ({ ...p, loading: true }));
      try {
        const qs = new URLSearchParams({
          installation_date: String(form.installation_date || todayYmd()),
          monthly_bill: String(form.monthly_bill || 0),
        });
        if (form.package_name) qs.set('package_name', form.package_name);
        if (form.tax_percent !== '' && form.tax_percent != null) qs.set('tax_percent', String(form.tax_percent));
        const r = await apiFetch<any>(`/api/subscribers/billing-preview?${qs.toString()}`, {}, token);
        setPreview({ loading: false, data: r, error: null });
      } catch (e: any) {
        setPreview({ loading: false, data: null, error: e?.message || 'Preview unavailable' });
      }
    }, 450);
    return () => clearTimeout(timer);
  }, [token, form.package_name, form.monthly_bill, form.installation_date, form.tax_percent]);

  const isHotspotPackage = (p: any) => {
    const profile = String(p?.profile_name || '').trim().toLowerCase();
    const name = String(p?.name || '').trim().toLowerCase();
    return profile === 'hs888' || profile.startsWith('hs') || name.startsWith('hotspot');
  };
  const visiblePackages = useMemo(() => {
    const conn = String(form.connection_type || '').toUpperCase();
    if (conn === 'HOTSPOT') return packages.filter(isHotspotPackage);
    return packages.filter((p: any) => !isHotspotPackage(p));
  }, [packages, form.connection_type]);
  const selectedPackage = useMemo(
    () => visiblePackages.find((p: any) => p.id === form.package_id) || visiblePackages.find((p: any) => p.name === form.package_name) || packages.find((p: any) => p.id === form.package_id) || packages.find((p: any) => p.name === form.package_name) || null,
    [visiblePackages, packages, form.package_id, form.package_name],
  );

  useEffect(() => {
    if (!form.package_id) return;
    const p = packages.find((x: any) => x.id === form.package_id);
    if (!p) return;
    const conn = String(form.connection_type || '').toUpperCase();
    const hotspot = isHotspotPackage(p);
    if ((conn === 'HOTSPOT' && !hotspot) || (conn !== 'HOTSPOT' && hotspot)) {
      setForm((f: any) => ({ ...f, package_id: '', package_name: '' }));
    }
  }, [form.connection_type, form.package_id, packages]);
  const filteredZones = useMemo(() => form.area_id ? zones.filter(z => z.area_id === form.area_id) : zones, [zones, form.area_id]);
  const filteredBoxes = useMemo(() => form.zone_id ? boxes.filter(b => b.zone_id === form.zone_id) : boxes, [boxes, form.zone_id]);
  const directRouters = useMemo(() => routers.filter((r: any) => ['API', 'REST'].includes(String(r.integration_mode || 'API').toUpperCase()) && r.is_enabled !== false), [routers]);
  const radiusRouters = useMemo(() => routers.filter((r: any) => String(r.integration_mode || '').toUpperCase() === 'RADIUS' && r.is_enabled !== false), [routers]);
  const districtOptions = useMemo(() => geoApi.districts.length ? geoApi.districts : listDistricts(), [geoApi.districts]);
  const upazilaOptions = useMemo(() => geoApi.upazilas.length ? geoApi.upazilas : listUpazilas(form.district || ''), [geoApi.upazilas, form.district]);
  const thanaOptions = useMemo(() => geoApi.thanas.length ? geoApi.thanas : listThanas(form.district || '', form.upazila || ''), [geoApi.thanas, form.district, form.upazila]);
  const wardOptions = useMemo(() => geoApi.wards.length ? geoApi.wards : listWards(form.district || '', form.upazila || '', form.thana || ''), [geoApi.wards, form.district, form.upazila, form.thana]);
  const villageOptions = useMemo(() => geoApi.villages.length ? geoApi.villages : listVillages(form.district || '', form.upazila || '', form.thana || '', form.ward_no || ''), [geoApi.villages, form.district, form.upazila, form.thana, form.ward_no]);

  const setField = (key: string, value: any) => {
    setForm((f: any) => ({ ...f, [key]: value }));
    if (fieldErrors[key]) setFieldErrors(fe => ({ ...fe, [key]: '' }));
  };

  const applyReverseGeocode = (addr: any, display?: string) => {
    const pick = (...keys: string[]) => {
      for (const k of keys) {
        const v = addr?.[k];
        if (v !== undefined && v !== null && String(v).trim() !== '') return String(v).trim();
      }
      return '';
    };
    const districtRaw = pick('state_district', 'district', 'county', 'state');
    const upazilaRaw = pick('upazila', 'subdistrict', 'county', 'state_district', 'municipality', 'city_district', 'town');
    const thanaRaw = pick('thana', 'police', 'suburb', 'town', 'city_district', 'municipality', 'city', upazilaRaw);
    const postOffice = pick('post_office', 'postcode', 'postal_code');
    const villageRaw = pick('village', 'hamlet', 'isolated_dwelling', 'croft', 'locality');
    const areaName = pick('neighbourhood', 'quarter', 'residential', 'suburb', 'city_district', 'commercial', 'industrial', 'locality');
    const road = pick('road', 'street', 'pedestrian', 'footway', 'path', 'highway', 'residential', 'living_street', 'service');
    const house = pick('house_number', 'house_name', 'building', 'amenity');
    const wardRaw = pick('ward', 'city_block', 'quarter', 'neighbourhood', 'suburb', 'municipality');

    const district = matchLocationOption(listDistricts(), districtRaw) || districtRaw;
    const upazila = matchLocationOption(listUpazilas(district), upazilaRaw) || upazilaRaw;
    const thana = matchLocationOption(listThanas(district, upazila), thanaRaw) || matchLocationOption(listThanas(district, upazila), upazilaRaw) || thanaRaw;
    const ward_no = matchLocationOption(listWards(district, upazila, thana), wardRaw) || wardRaw;
    const village = matchLocationOption(listVillages(district, upazila, thana, ward_no), villageRaw) || villageRaw;

    const fullAddress = display || [house, road, ward_no ? `Ward ${ward_no}` : '', village || areaName, thana || upazila, postOffice, district].filter(Boolean).join(', ');
    setForm((f: any) => {
      const pickVal = (next: string, prev: any) => {
        const prevS = String(prev ?? '').trim();
        const nextS = String(next ?? '').trim();
        if (!overwriteGeo && prevS) return prevS;
        return nextS || prevS || '';
      };
      return {
        ...f,
        district: pickVal(district, f.district),
        thana: pickVal(thana, f.thana),
        upazila: pickVal(upazila, f.upazila),
        post_office: pickVal(postOffice, f.post_office),
        village: pickVal(village, f.village),
        area_name: pickVal(areaName, f.area_name),
        ward_no: pickVal(ward_no, f.ward_no),
        road_no: pickVal(road, f.road_no),
        house_no: pickVal(house, f.house_no),
        address: pickVal(fullAddress, f.address),
      };
    });
  };

  const reverseGeocode = async (lat: number, lng: number) => {
    try {
      setGeoLoading(true); setGeoMsg('Resolving address from map location...');
      const r = await apiFetch<{ data: { address: any; display_name: string } }>(`/api/geo/reverse?lat=${lat}&lng=${lng}`, {}, token);
      applyReverseGeocode(r?.data?.address || {}, r?.data?.display_name);
      setGeoMsg('Address fields auto-filled from pinned location. Review and edit if needed.');
    } catch {
      setGeoMsg('Could not auto-fill address (reverse geocoding unavailable). You can fill fields manually.');
    } finally { setGeoLoading(false); }
  };

  const onPickLocation = (lat: number, lng: number) => {
    setForm((f: any) => ({ ...f, latitude: Number(lat.toFixed(6)), longitude: Number(lng.toFixed(6)) }));
    reverseGeocode(lat, lng);
  };

  const pickCurrentLocation = () => {
    if (!navigator.geolocation) { setGeoMsg('Geolocation is not supported by this browser.'); return; }
    setGeoLoading(true); setGeoMsg('Detecting current location...');
    navigator.geolocation.getCurrentPosition(
      (pos) => onPickLocation(pos.coords.latitude, pos.coords.longitude),
      () => { setGeoLoading(false); setGeoMsg('Unable to access current location. Please allow permission or pin on map.'); },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  };

  const validate = (targetStep?: number) => {
    const errs: Record<string, string> = {};
    const s = targetStep ?? step;
    const isCreate = !initial?.id;
    const email = String(form.email || '').trim();
    const phone = String(form.phone || '').trim();
    const lat = form.latitude === '' || form.latitude === null || form.latitude === undefined ? null : Number(form.latitude);
    const lng = form.longitude === '' || form.longitude === null || form.longitude === undefined ? null : Number(form.longitude);

    if (s === 1 || targetStep === undefined) {
      if (mode === 'single' && !String(form.full_name || '').trim()) errs.full_name = 'Full name is required';
      if (mode === 'bulk' && !parseBulkRows().length) errs.bulkNames = 'Add at least one subscriber name';
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errs.email = 'Invalid email address';
      if (phone && !/^\+?[0-9\s\-()]{7,20}$/.test(phone)) errs.phone = 'Invalid phone number';
      if (phone && phoneCheck.available === false) errs.phone = phoneCheck.message || 'Phone number already in use';
    }
    if (s === 2 || targetStep === undefined) {
      if (form.provisioning_mode === 'ROUTER' && !form.router_id) errs.router_id = 'Select a router or use RADIUS mode';
      if (mode === 'single') {
        if (String(form.connection_type || '').toUpperCase() === 'PPPOE' && !String(form.username || '').trim()) errs.username = 'PPPoE username is required';
        if (usernameCheck.available === false && String(form.username || '').trim()) errs.username = usernameCheck.message || 'Username already in use';
        if (isCreate && String(form.connection_type || '').toUpperCase() === 'PPPOE' && !String(form.password || '').trim()) errs.password = 'PPPoE password is required for new subscribers';
      }
      if (lockedResellerId && !String(form.package_name || '').trim()) errs.package_name = 'Package is required for reseller subscribers';
      if (form.ip_address && !/^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/.test(String(form.ip_address).trim())) errs.ip_address = 'Invalid IPv4 address';
      if (form.mac_address && !/^([0-9A-Fa-f]{2}[:-]){5}([0-9A-Fa-f]{2})$/.test(String(form.mac_address).trim())) errs.mac_address = 'Invalid MAC address (AA:BB:CC:DD:EE:FF)';
      if (form.bandwidth_mbps !== '' && form.bandwidth_mbps != null && (!Number.isFinite(Number(form.bandwidth_mbps)) || Number(form.bandwidth_mbps) < 0)) errs.bandwidth_mbps = 'Bandwidth must be a non-negative number';
      if (form.monthly_bill !== '' && form.monthly_bill != null && (!Number.isFinite(Number(form.monthly_bill)) || Number(form.monthly_bill) < 0)) errs.monthly_bill = 'Monthly bill must be a non-negative number';
      if (form.billing_cycle_day !== '' && (!Number.isFinite(Number(form.billing_cycle_day)) || Number(form.billing_cycle_day) < 1 || Number(form.billing_cycle_day) > 31)) errs.billing_cycle_day = 'Cycle day must be 1-31';
      if (form.tax_percent !== '' && (!Number.isFinite(Number(form.tax_percent)) || Number(form.tax_percent) < 0 || Number(form.tax_percent) > 100)) errs.tax_percent = 'Tax must be between 0 and 100';
    }
    if (s === 3 || targetStep === undefined) {
      if ((lat !== null || lng !== null) && (lat === null || lng === null || !Number.isFinite(lat) || !Number.isFinite(lng))) errs.latitude = 'Latitude and longitude must be valid numbers together';
      if (lat !== null && Number.isFinite(lat) && (lat < -90 || lat > 90)) errs.latitude = 'Latitude must be between -90 and 90';
      if (lng !== null && Number.isFinite(lng) && (lng < -180 || lng > 180)) errs.longitude = 'Longitude must be between -180 and 180';
    }
    return errs;
  };

  const stepForField: Record<string, number> = {
    full_name: 1, bulkNames: 1, phone: 1, email: 1, nid_number: 1, subscriber_type: 1, status: 1, reseller_id: 1,
    provisioning_mode: 2, router_id: 2, connection_type: 2, username: 2, password: 2, package_name: 2, bandwidth_mbps: 2, monthly_bill: 2, ip_address: 2, mac_address: 2, tax_percent: 2, billing_cycle_day: 2,
    latitude: 3, longitude: 3, district: 3, upazila: 3, thana: 3, ward_no: 3, village: 3, address: 3,
  };

  const focusField = (field: string) => {
    requestAnimationFrame(() => {
      const el = document.querySelector(`[data-field="${field}"]`) as HTMLElement | null;
      if (el) { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); el.focus(); }
    });
  };

  const showErrors = (errs: Record<string, string>) => {
    setFieldErrors(errs);
    const keys = Object.keys(errs);
    if (!keys.length) { setError(null); return true; }
    const firstStep = Math.min(...keys.map(k => stepForField[k] || 1));
    const firstKey = keys.find(k => (stepForField[k] || 1) === firstStep) || keys[0];
    setStep(firstStep);
    setError(errs[firstKey]);
    focusField(firstKey);
    return false;
  };

  /** Validate every step up to (and including) target, so tab jumps can never skip a step. */
  const validateThrough = (target: number) => {
    const errs: Record<string, string> = {};
    for (let s = 1; s <= target; s++) Object.assign(errs, validate(s));
    return showErrors(errs);
  };

  const nextStep = () => { if (validateThrough(step)) setStep(s => Math.min(activeSteps.length, s + 1)); };
  const prevStep = () => { setError(null); setStep(s => Math.max(1, s - 1)); };

  const parseBulkRows = () => {
    return String(bulkNames || '')
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean)
      .map(line => {
        const [full_name, phone = '', email = ''] = line.split(',').map(s => s.trim());
        return { full_name, phone, email };
      })
      .filter(r => r.full_name);
  };

  const refresh = () => { try { onRefresh?.(); } catch { /* non-fatal */ } };

  const uploadKycIfAny = async (subscriberId: string) => {
    if (!kycFile || !token) return null;
    const fd = new FormData();
    fd.append('file', kycFile);
    fd.append('doc_type', kycDocType);
    const res = await fetch(`${getApiBaseUrl()}/api/subscribers/${subscriberId}/kyc`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: fd,
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data?.message || `KYC upload failed (${res.status})`);
    }
    return res.json().catch(() => ({}));
  };

  const assignEquipmentIfAny = async (subscriberId: string) => {
    if (!equip.serial.trim()) return null;
    return apiFetch('/api/subscriber-equipment', {
      method: 'POST',
      body: JSON.stringify({
        subscriber_id: subscriberId,
        equipment_type: equip.type,
        serial_number: equip.serial.trim(),
        mac_address: equip.mac.trim() || null,
        status: 'ASSIGNED',
      }),
    }, token);
  };

  const createInstallOrderIfAny = async (subscriberId: string) => {
    if (!createInstallOrder) return null;
    return apiFetch('/api/installation-orders', {
      method: 'POST',
      body: JSON.stringify({
        subscriber_id: subscriberId,
        order_type: 'INSTALLATION',
        priority: 'NORMAL',
        scheduled_date: form.installation_date || todayYmd(),
        site_address: form.address || null,
        site_latitude: form.latitude === '' ? null : Number(form.latitude),
        site_longitude: form.longitude === '' ? null : Number(form.longitude),
        site_contact_name: form.full_name || null,
        site_contact_phone: form.phone || null,
      }),
    }, token);
  };

  const buildPayload = (overrides: any = {}) => {
    const source = { ...form, ...overrides };
    const payload: any = {};
    for (const key of WIZARD_FIELDS) if (key in source) payload[key] = source[key];
    ['bandwidth_mbps', 'monthly_bill', 'latitude', 'longitude', 'tax_percent', 'billing_cycle_day', 'permanent_discount', 'invoice_due_day', 'grace_days'].forEach(k => { if (payload[k] === '') payload[k] = null; });
    ['area_id', 'zone_id', 'distribution_box_id', 'installation_date', 'router_id', 'reseller_id', 'expiry_date', 'tax_profile_id'].forEach(k => { if (payload[k] === '') payload[k] = null; });
    EXTRA_DETAIL_FIELDS.forEach(([, key]) => { if (payload[key] === '') payload[key] = null; });
    if (payload.provisioning_mode === 'RADIUS') payload.router_id = null;
    if (lockedResellerId) payload.reseller_id = lockedResellerId;
    if (payload.password === '') delete payload.password;
    if (selectedPackage?.id) payload.package_id = selectedPackage.id;
    if (selectedPackage?.name) payload.package_name = selectedPackage.name;
    return payload;
  };

  const resetForAnother = () => {
    const keep = {
      subscriber_type: form.subscriber_type,
      connection_type: form.connection_type,
      provisioning_mode: form.provisioning_mode,
      router_id: form.router_id,
      reseller_id: form.reseller_id,
      area_id: form.area_id,
      zone_id: form.zone_id,
      distribution_box_id: form.distribution_box_id,
      package_id: form.package_id,
      package_name: form.package_name,
      bandwidth_mbps: form.bandwidth_mbps,
      monthly_bill: form.monthly_bill,
      tax_percent: form.tax_percent,
      billing_cycle_day: form.billing_cycle_day,
      auto_suspend_enabled: form.auto_suspend_enabled,
      auto_pay_enabled: form.auto_pay_enabled,
      installation_date: todayYmd(),
    };
    const next = { ...emptyForm, ...keep };
    setForm(next);
    setBulkNames('');
    initialSnapshot.current = JSON.stringify(next);
    setStep(1);
    setError(null); setFieldErrors({}); setResults(null); setSaveMsg(null);
    setKycFile(null); setEquip({ type: 'ONU', serial: '', mac: '' });
    setGeneratedPassword(null); setUsernameCheck({ checking: false, available: null });
    setDupMatches([]);
    try { window.localStorage.removeItem(draftKey); } catch {}
  };

  const finishSingle = (result: any, extras: any = {}) => {
    try { window.localStorage.removeItem(draftKey); } catch {}
    refresh();
    if (createAnother && !initial?.id) {
      resetForAnother();
      const warnings = [
        extras.kycError ? `KYC: ${extras.kycError}` : '',
        extras.equipmentError ? `Equipment: ${extras.equipmentError}` : '',
        extras.orderError ? `Install order: ${extras.orderError}` : '',
      ].filter(Boolean);
      setSaveMsg(`Created ${result?.client_code || result?.username || 'subscriber'} — form reset for the next one.`);
      if (warnings.length) setError(`Saved with follow-up warning(s) — ${warnings.join(' · ')}`);
      return;
    }
    if (initial?.id) { onSaved(result); return; }
    setResults([{ ok: true, result, generatedPassword, ...extras }]);
  };

  const save = async () => {
    if (!token) return;
    if (!validateThrough(activeSteps.length)) return;
    setError(null); setSaving(true); setSaveMsg(null);

    // ---- Bulk / MDU mode ----
    if (mode === 'bulk' && !initial?.id) {
      const rows = parseBulkRows();
      const out: any[] = [];
      for (const row of rows) {
        const username = slugUsername(row.full_name);
        const password = randomPassword(12);
        try {
          const payload = buildPayload({
            full_name: row.full_name,
            phone: row.phone || form.phone,
            email: row.email || form.email,
            username,
            password,
          });
          payload.package_id = selectedPackage?.id;
          payload.package_name = selectedPackage?.name || form.package_name;
          const r = await apiFetch<any>('/api/subscribers', { method: 'POST', body: JSON.stringify(payload) }, token);
          let orderError = null;
          try { await createInstallOrderIfAny(r.id); } catch (e: any) { orderError = e?.message; }
          out.push({ ok: true, result: r, generatedPassword: password, username, orderError });
        } catch (e: any) {
          out.push({ ok: false, name: row.full_name, error: e?.message || 'Create failed' });
        }
      }
      setResults(out);
      refresh();
      setSaving(false);
      try { window.localStorage.removeItem(draftKey); } catch {}
      return;
    }

    // ---- Single mode ----
    try {
      const payload = buildPayload();
      const result = initial?.id
        ? await apiFetch<any>(`/api/subscribers/${initial.id}`, { method: 'PUT', body: JSON.stringify(payload) }, token)
        : await apiFetch<any>('/api/subscribers', { method: 'POST', body: JSON.stringify(payload) }, token);

      let kycError: string | null = null;
      let equipmentError: string | null = null;
      let orderError: string | null = null;
      if (!initial?.id || kycFile) {
        try { await uploadKycIfAny(result.id); } catch (e: any) { kycError = e?.message || 'KYC upload failed'; }
      }
      try { await assignEquipmentIfAny(result.id); } catch (e: any) { equipmentError = e?.message || 'Equipment assignment failed'; }
      if (!initial?.id) {
        try { await createInstallOrderIfAny(result.id); } catch (e: any) { orderError = e?.message || 'Installation order failed'; }
      }
      finishSingle(result, { kycError, equipmentError, orderError });
    } catch (e: any) {
      const msg = e?.message || 'Failed to save subscriber';
      setError(msg);
      // Best-effort map common API messages to fields/steps
      const lower = msg.toLowerCase();
      const map: Array<[RegExp, string]> = [[/full name/, 'full_name'], [/email/, 'email'], [/phone/, 'phone'], [/username/, 'username'], [/password/, 'password'], [/router/, 'router_id'], [/package/, 'package_name'], [/latitude|longitude/, 'latitude'], [/ip address/, 'ip_address'], [/mac/, 'mac_address'], [/tax/, 'tax_percent']];
      for (const [re, field] of map) { if (re.test(lower)) { setFieldErrors(p => ({ ...p, [field]: msg })); setStep(stepForField[field] || 1); focusField(field); break; } }
    }
    finally { setSaving(false); }
  };

  const ownershipLabel = lockedResellerId
    ? (lockedResellerName || 'My Reseller Account')
    : (form.reseller_id ? (resellers.find((r: any) => r.id === form.reseller_id)?.name || 'Reseller') : 'Own Subscriber (ISP)');

  const provisionText = (result: any) => {
    const p = result?.provision_result;
    if (!p) return null;
    if (p.ok === false) return `failed: ${p.error || 'provisioning error'}`;
    if (Array.isArray(p)) return p.map((x: any) => x?.target || x?.mode || (x?.ok === false ? 'error' : 'ok')).join(', ');
    if (typeof p === 'object') {
      const keys = Object.keys(p).filter(k => !['ok', 'error'].includes(k));
      if (!keys.length) return p.ok === true ? 'synced' : null;
      return keys.map(k => `${k}: ${typeof p[k] === 'object' ? (p[k]?.ok === false ? 'failed' : 'ok') : p[k]}`).join(', ');
    }
    return String(p);
  };

  // ---------- Quick add helpers ----------
  const doQuickAdd = async () => {
    if (!token || !quickAdd) return;
    const name = quickName.trim();
    if (!name) { setError('Name is required'); return; }
    setQuickBusy(true); setError(null);
    try {
      if (quickAdd === 'area') {
        const r = await apiFetch<any>('/api/topology/areas', { method: 'POST', body: JSON.stringify({ name }) }, token);
        setAreas(a => [...a, r]); setForm((f: any) => ({ ...f, area_id: r.id, zone_id: '', distribution_box_id: '' }));
      } else if (quickAdd === 'zone') {
        if (!form.area_id) throw new Error('Select an area first');
        const r = await apiFetch<any>('/api/topology/zones', { method: 'POST', body: JSON.stringify({ name, area_id: form.area_id }) }, token);
        setZones(z => [...z, r]); setForm((f: any) => ({ ...f, zone_id: r.id, distribution_box_id: '' }));
      } else if (quickAdd === 'box') {
        if (!form.zone_id) throw new Error('Select a zone first');
        const r = await apiFetch<any>('/api/topology/boxes', { method: 'POST', body: JSON.stringify({ name, zone_id: form.zone_id, box_type: 'TJ' }) }, token);
        setBoxes(b => [...b, r]); setForm((f: any) => ({ ...f, distribution_box_id: r.id }));
      } else if (quickAdd === 'package') {
        const r = await apiFetch<any>('/api/network/packages', {
          method: 'POST',
          body: JSON.stringify({ name, download_mbps: quickExtra.down || null, upload_mbps: quickExtra.up || null, price: quickExtra.price || 0, is_active: true }),
        }, token);
        setPackages(p => [...p, r]);
        setForm((f: any) => ({
          ...f,
          package_id: r.id, package_name: r.name,
          monthly_bill: String(r.price ?? f.monthly_bill ?? ''),
          bandwidth_mbps: String(r.download_mbps ?? f.bandwidth_mbps ?? ''),
        }));
      }
      setQuickAdd(null); setQuickName(''); setQuickExtra({ down: '', up: '', price: '' });
    } catch (e: any) {
      setError(e?.message || 'Could not create');
    } finally { setQuickBusy(false); }
  };

  const sectionCls = 'p-3 rounded-xl border border-border bg-muted/20 space-y-2.5';
  const sectionTitle = 'font-semibold text-[13px]';

  // ---------- Saved-results screen ----------
  if (results) {
    const okCount = results.filter(r => r.ok).length;
    return (
      <div className="fixed inset-0 z-50 modal-backdrop flex items-start justify-center p-2 sm:p-4 overflow-auto" role="dialog" aria-modal="true">
        <div className="w-full max-w-3xl card my-4 sm:my-8">
          <div className="flex items-center justify-between px-4 sm:px-5 py-4 border-b border-border">
            <div>
              <h2 className="font-bold text-lg">{t('results')}</h2>
              <p className="text-xs text-muted-foreground">{okCount} / {results.length} {t('success')}</p>
            </div>
            <button onClick={() => onSaved({ bulk: results.length > 1, created: okCount, results })} className="p-2 rounded-lg hover:bg-muted"><X className="w-4 h-4" /></button>
          </div>
          <div className="p-4 sm:p-5 space-y-2 max-h-[65vh] overflow-auto">
            {results.map((r, i) => (
              <div key={i} className={`p-3 rounded-xl border text-sm ${r.ok ? 'border-success/30 bg-success/5' : 'border-danger/30 bg-danger/5'}`}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-semibold flex items-center gap-1.5">
                      {r.ok ? <CheckCircle className="w-4 h-4 text-success" /> : <AlertTriangle className="w-4 h-4 text-danger" />}
                      {r.ok ? (r.result?.full_name || r.username) : (r.name || 'Row')}
                    </div>
                    {r.ok ? (
                      <div className="text-xs text-muted-foreground mt-1 space-y-0.5">
                        <div>Client code: <b>{r.result?.client_code || '-'}</b> · Status: <b>{r.result?.status || '-'}</b></div>
                        <div>Username: <b>{r.username || r.result?.username || '-'}</b>{r.generatedPassword ? <> · Password: <b>{r.generatedPassword}</b></> : null}</div>
                        {provisionText(r.result) && <div>{t('provisioning')}: {provisionText(r.result)}</div>}
                        {r.kycError && <div className="text-danger">KYC: {r.kycError}</div>}
                        {r.equipmentError && <div className="text-danger">Equipment: {r.equipmentError}</div>}
                        {r.orderError && <div className="text-danger">Install order: {r.orderError}</div>}
                      </div>
                    ) : <div className="text-xs text-danger mt-1">{r.error}</div>}
                  </div>
                  {r.ok && (
                    <button
                      className="btn btn-outline btn-sm shrink-0"
                      onClick={() => navigator.clipboard?.writeText(`${r.username || r.result?.username || ''}\t${r.generatedPassword || '(existing)'}\t${r.result?.client_code || ''}`)}
                    ><Copy className="w-3.5 h-3.5" /> {t('copyCreds')}</button>
                  )}
                </div>
              </div>
            ))}
          </div>
          <div className="px-4 sm:px-5 py-4 border-t border-border flex flex-wrap justify-end gap-2">
            {mode === 'single' && !initial?.id && (
              <button onClick={() => { onRefresh?.(); resetForAnother(); }} className="btn btn-outline">{t('addAnother')}</button>
            )}
            <button onClick={() => onSaved({ bulk: results.length > 1, created: okCount, results })} className="btn btn-primary">{t('close')}</button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-50 modal-backdrop flex items-start justify-center p-0 sm:p-4 overflow-auto" role="dialog" aria-modal="true" onMouseDown={(e) => { if (e.target === e.currentTarget) requestClose(); }}>
      <div ref={modalRef} className="subscriber-wizard w-full max-w-5xl card my-0 sm:my-4 md:my-6 min-h-[100dvh] sm:min-h-0 flex flex-col sm:max-h-[92vh]">
        <div className="flex items-center justify-between px-4 sm:px-5 py-3 sm:py-4 border-b border-border gap-2">
          <div className="min-w-0">
            <h2 className="font-bold text-base sm:text-lg truncate">{initial ? t('editSubscriber') : t('addSubscriber')}</h2>
            <p className="text-xs text-muted-foreground">{t('step')} {step} {t('of')} {activeSteps.length}: {t(stepKey(step))}</p>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button onClick={() => setLang(l => l === 'en' ? 'bn' : 'en')} title="Language" className="p-2 rounded-lg hover:bg-muted inline-flex items-center gap-1 text-xs font-semibold">
              <Languages className="w-4 h-4" />{lang === 'en' ? 'বাংলা' : 'EN'}
            </button>
            <button onClick={requestClose} className="p-2 rounded-lg hover:bg-muted" aria-label="Close"><X className="w-4 h-4" /></button>
          </div>
        </div>

        <div className="px-3 sm:px-5 pt-3 sm:pt-4">
          <div className="wizard-step-rail flex gap-2 overflow-x-auto pb-1 -mx-1 px-1">
            {activeSteps.map(s => (
              <button key={s.id} onClick={() => { if (s.id < step || validateThrough(s.id - 1)) setStep(s.id); }} className={`text-left p-2.5 rounded-xl border text-xs min-w-[120px] shrink-0 ${step === s.id ? 'border-primary bg-primary/10' : 'border-border bg-muted/20'}`}>
                <div className="flex items-center gap-2 font-semibold text-foreground"><span className={`w-5 h-5 rounded-full inline-flex items-center justify-center text-[10px] ${step >= s.id ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground'}`}>{step > s.id ? <CheckCircle2 className="w-3.5 h-3.5" /> : s.id}</span>{t(stepKey(s.id))}</div>
                <div className="text-muted-foreground mt-0.5 hidden sm:block">{s.desc}</div>
              </button>
            ))}
          </div>
        </div>

        {draft && (
          <div className="mx-3 sm:mx-5 mt-3 alert alert-warning flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs inline-flex items-center gap-1.5"><AlertTriangle className="w-4 h-4" />{t('draftFound')}</span>
            <div className="flex gap-2">
              <button onClick={() => { setForm((f: any) => ({ ...f, ...draft })); setDraft(null); }} className="btn btn-outline btn-sm">{t('restore')}</button>
              <button onClick={() => { setDraft(null); try { window.localStorage.removeItem(draftKey); } catch {} }} className="btn btn-outline btn-sm">{t('discardDraft')}</button>
            </div>
          </div>
        )}
        {error && <div className="mx-3 sm:mx-5 mt-3 alert alert-danger">{error}</div>}
        {saveMsg && <div className="mx-3 sm:mx-5 mt-3 alert alert-success text-xs">{saveMsg}</div>}
        {refDataError && <div className="mx-3 sm:mx-5 mt-3 alert alert-warning flex items-center justify-between gap-2"><span className="text-xs">{refDataError}</span><button onClick={loadRefData} className="btn btn-outline btn-sm shrink-0" disabled={refDataLoading}>{refDataLoading ? 'Loading…' : 'Retry'}</button></div>}

        <div className="p-3 sm:p-4 flex-1 overflow-y-auto">
          {/* ---------- Step 1 ---------- */}
          {step === 1 && (
            <div className="space-y-3">
              {!initial?.id && (
                <div className="flex flex-wrap items-center gap-2 p-1 rounded-xl border border-border bg-muted/20 w-fit">
                  <button onClick={() => setMode('single')} className={`px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 ${mode === 'single' ? 'bg-primary text-primary-foreground' : ''}`}><UserPlus className="w-3.5 h-3.5" />{t('single')}</button>
                  <button onClick={() => setMode('bulk')} className={`px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 ${mode === 'bulk' ? 'bg-primary text-primary-foreground' : ''}`}><Wifi className="w-3.5 h-3.5" />{t('bulk')}</button>
                </div>
              )}

              {mode === 'bulk' && !initial?.id ? (
                <div className={sectionCls}>
                  <div className={sectionTitle}>{t('bulk')}</div>
                  <Textarea label="Subscribers" name="bulkNames" rows={8} value={bulkNames} onChange={v => { setBulkNames(v); if (fieldErrors.bulkNames) setFieldErrors(fe => ({ ...fe, bulkNames: '' })); }} placeholder={`Karim Ahmed, 01812345678, karim@example.com\nFatima Begum\nRahim Uddin, 01798765432`} error={fieldErrors.bulkNames} hint={t('bulkHint')} />
                  <div className="text-xs text-muted-foreground">Rows parsed: <b>{parseBulkRows().length}</b>. The package, area, zone, router and billing options from the next steps apply to every row. Username/password are generated per row and shown once after saving.</div>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  <Input label="Full Name" required name="full_name" value={form.full_name} error={fieldErrors.full_name} onChange={v => setField('full_name', v)} autoComplete="name" />
                  <Select label="Subscriber Type" value={form.subscriber_type} onChange={v => setField('subscriber_type', v)} options={['HOME', 'CORPORATE']} />
                  {initial?.id ? (
                    <Select
                      label="Status"
                      value={form.status}
                      disabled={false}
                      error={fieldErrors.status}
                      onChange={v => setField('status', v)}
                      hint={['EXPIRED', 'SUSPENDED', 'TERMINATED', 'LEFT'].includes(String(initial.status || '').toUpperCase()) ? 'Blocked accounts reactivate via Renew / Reactivate / Undo Left.' : undefined}
                      options={[
                        ...(!['EXPIRED', 'SUSPENDED', 'TERMINATED', 'LEFT'].includes(String(initial.status || '').toUpperCase()) ? ['PENDING', 'ACTIVE'] : []),
                        'SUSPENDED', 'EXPIRED', 'TERMINATED',
                        ...(String(initial.status || '').toUpperCase() === 'LEFT' ? ['LEFT'] : []),
                      ]}
                    />
                  ) : (
                    <div className="p-3 rounded-xl border border-border bg-muted/30">
                      <div className="text-xs font-semibold text-muted-foreground mb-1">Status</div>
                      <div className="text-sm font-semibold">{form.package_name ? 'EXPIRED (payment required)' : 'PENDING'}</div>
                      <div className="text-[11px] text-muted-foreground mt-0.5">Set automatically by the API; not user-editable on create.</div>
                    </div>
                  )}
                  {lockedResellerId ? (
                    <div className="p-3 rounded-xl border border-primary/30 bg-primary/5">
                      <div className="text-xs font-semibold text-muted-foreground mb-1">{t('ownership')}</div>
                      <div className="text-sm font-semibold text-foreground">{ownershipLabel}</div>
                      <div className="text-[11px] text-muted-foreground mt-0.5">Customers you create belong to your reseller account.</div>
                    </div>
                  ) : (
                    <Select label={t('ownership')} value={form.reseller_id || ''} onChange={v => setField('reseller_id', v)} options={[{ v: '', l: 'Own Subscriber (ISP)' }, ...resellers.map((r: any) => ({ v: r.id, l: `Reseller: ${r.name}${r.company_name ? ' (' + r.company_name + ')' : ''}` }))]} />
                  )}
                  <div>
                    <Input label="Phone" name="phone" value={form.phone || ''} error={fieldErrors.phone || (phoneCheck.available === false ? (phoneCheck.message || 'Phone number already in use') : undefined)} onChange={v => setField('phone', v)} autoComplete="tel" />
                    {phoneCheck.checking && <div className="text-[11px] text-muted-foreground mt-1">Checking phone...</div>}
                    {!phoneCheck.checking && phoneCheck.available === true && <div className="text-[11px] text-success mt-1">Phone available</div>}
                  </div>
                  <Input label="Email" name="email" type="email" value={form.email || ''} error={fieldErrors.email} onChange={v => setField('email', v)} autoComplete="email" />
                  <Input label="NID Number" name="nid_number" value={form.nid_number || ''} onChange={v => setField('nid_number', v)} />
                  <Input label="Installation Date" name="installation_date" value={dateToDisplay(form.installation_date)} onChange={v => setField('installation_date', dateFromDisplay(v))} placeholder="dd-mm-yyyy" />
                </div>
              )}

              {dupMatches.length > 0 && (
                <div className="alert alert-warning text-xs">
                  <div className="font-semibold inline-flex items-center gap-1.5"><AlertTriangle className="w-4 h-4" />{t('possibleDuplicate')}</div>
                  <ul className="mt-1 space-y-0.5">
                    {dupMatches.map(m => <li key={m.id}>• {m.full_name} ({m.client_code || m.username || m.id}) — matched by {m.match}</li>)}
                  </ul>
                </div>
              )}

              {!initial?.id && form.package_name && <div className="text-[11px] text-warning">{t('paymentGated')}</div>}
            </div>
          )}

          {/* ---------- Step 2 ---------- */}
          {step === 2 && (
            <div className="space-y-3">
              <div className={sectionCls}>
                <div className={sectionTitle}>Network provisioning (required)</div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <Select label="Provision via" name="provisioning_mode" value={form.provisioning_mode || 'RADIUS'} onChange={v => setForm((f: any) => ({ ...f, provisioning_mode: v, router_id: v === 'RADIUS' ? '' : f.router_id }))} options={[{ v: 'ROUTER', l: 'Specific Router (API/REST) — direct per-router' }, { v: 'RADIUS', l: 'RADIUS (all RADIUS-enabled routers / NAS pool)' }]} />
                  {form.provisioning_mode === 'ROUTER' ? (
                    <Select label="Select Router (API/REST)" name="router_id" value={form.router_id || ''} error={fieldErrors.router_id} onChange={v => setField('router_id', v)} options={[{ v: '', l: 'Select router by name...' }, ...directRouters.map((r: any) => ({ v: r.id, l: `${r.name} (${String(r.integration_mode || 'API').toUpperCase()} • ${r.host})` }))]} />
                  ) : (
                    <div className="alert alert-primary text-[11px]">Subscriber will authenticate via centralized RADIUS across <b>all enabled RADIUS NAS routers</b> ({radiusRouters.length} available).</div>
                  )}
                </div>
                {form.provisioning_mode === 'ROUTER' && !directRouters.length && <div className="alert alert-warning text-[11px]">No API/REST routers available. Add one in Network &amp; Routers or choose RADIUS mode.</div>}
              </div>

              <div className={sectionCls}>
                <div className="flex items-center justify-between gap-2">
                  <div className={sectionTitle}>{t('credentials')}</div>
                  <div className="flex items-center gap-1.5">
                    <button type="button" onClick={() => { const name = form.full_name || 'user'; const u = slugUsername(name); setForm((f: any) => ({ ...f, username: u })); }} className="btn btn-outline btn-sm" title="Suggest username from name"><Sparkles className="w-3.5 h-3.5" />{t('generate')}</button>
                  </div>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <Input label={String(form.connection_type || '').toUpperCase() === 'PPPOE' ? 'PPPoE Username' : 'Username'} required={mode === 'single'} name="username" value={form.username || ''} error={fieldErrors.username || (usernameCheck.available === false ? (usernameCheck.message || 'Username already in use') : undefined)} onChange={v => setField('username', v)} autoComplete="off" />
                    {usernameCheck.checking && <div className="text-[11px] text-muted-foreground mt-1">Checking username...</div>}
                    {!usernameCheck.checking && usernameCheck.available === true && <div className="text-[11px] text-success mt-1">Username available</div>}
                  </div>
                  <Input
                    label={String(form.connection_type || '').toUpperCase() === 'PPPOE' ? `PPPoE/Access Password ${initial ? '' : '*'}`.trim() : 'Access Password'}
                    required={mode === 'single' && !initial?.id && String(form.connection_type || '').toUpperCase() === 'PPPOE'}
                    name="password"
                    value={form.password || ''}
                    error={fieldErrors.password}
                    onChange={v => setField('password', v)}
                    type={showPassword ? 'text' : 'password'}
                    placeholder={initial ? 'Leave blank to keep' : ''}
                    autoComplete="new-password"
                    trailing={<>
                      <button type="button" className="px-2 py-1 rounded-md border border-border text-[10px] font-semibold inline-flex items-center gap-1" onClick={() => { const p = randomPassword(12); setForm((f: any) => ({ ...f, password: p })); setGeneratedPassword(p); setShowPassword(true); }} title="Generate password"><Sparkles className="w-3 h-3" />{t('generate')}</button>
                      <button type="button" className="px-2 py-1 rounded-md border border-border inline-flex items-center" onClick={() => setShowPassword(s => !s)} title={showPassword ? t('hide') : t('show')}>{showPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}</button>
                    </>}
                  />
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <Select label="Connection type" value={form.connection_type} onChange={v => setForm((f: any) => ({ ...f, connection_type: v }))} options={['PPPOE', 'STATIC_IP', 'DHCP']} />
                  <Select label="Package" name="package_name" value={selectedPackage?.id || (form.package_name ? '__legacy' : '')} error={fieldErrors.package_name} onChange={v => {
                    if (v === '__legacy') return;
                    const pkg = packages.find((p: any) => p.id === v);
                    setForm((f: any) => ({
                      ...f,
                      package_id: pkg?.id || '',
                      package_name: pkg?.name || '',
                      monthly_bill: pkg ? String(pkg.price ?? f.monthly_bill ?? '') : f.monthly_bill,
                      bandwidth_mbps: pkg ? String(pkg.download_mbps ?? f.bandwidth_mbps ?? '') : f.bandwidth_mbps,
                    }));
                    if (fieldErrors.package_name) setFieldErrors(fe => ({ ...fe, package_name: '' }));
                  }} options={[
                    { v: '', l: lockedResellerId ? 'Select package (required)...' : 'Select package...' },
                    ...(form.package_name && !selectedPackage ? [{ v: '__legacy', l: `${form.package_name} (current / legacy)` }] : []),
                    ...visiblePackages.map((p: any) => ({ v: p.id, l: `${p.name} (${p.download_mbps ?? '-'}↓/${p.upload_mbps ?? '-'}↑ Mbps • ${money(p.price, currency)})` })),
                  ]} />
                </div>
              </div>

              <div className={sectionCls}>
                <div className={sectionTitle}>Billing</div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  <Select label="Billing mode" name="billing_mode" value={form.billing_mode || 'POSTPAID'} onChange={v => setField('billing_mode', v)}
                    options={[{ v: 'POSTPAID', l: 'Postpaid (monthly)' }, { v: 'PREPAID', l: 'Prepaid (renewal)' }, { v: 'FREE', l: 'Free' }]} />
                  <Select label="Billing cycle day" name="billing_cycle_day" value={String(form.billing_cycle_day || '1')} error={fieldErrors.billing_cycle_day} onChange={v => setField('billing_cycle_day', v)} options={Array.from({ length: 31 }, (_, i) => String(i + 1))} />
                  <Input label="Expiry date (override)" name="expiry_date" value={dateToDisplay(form.expiry_date)} onChange={v => setField('expiry_date', dateFromDisplay(v))} placeholder="dd-mm-yyyy" hint="Blank = package validity." />
                  <Input label="Grace days" name="grace_days" value={form.grace_days ?? ''} onChange={v => setField('grace_days', v)} hint="0-60 (optional)." />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  <Input label="Tax / VAT (%)" name="tax_percent" value={form.tax_percent ?? ''} error={fieldErrors.tax_percent} onChange={v => setField('tax_percent', v)} />
                  <Select label="Tax profile" name="tax_profile_id" value={form.tax_profile_id || ''} onChange={v => setField('tax_profile_id', v)}
                    options={[{ v: '', l: 'Use VAT %' }, ...taxProfiles.map((t: any) => ({ v: t.id, l: `${t.name} (${t.rate}%)${t.is_default ? ' • default' : ''}` }))]} />
                  <Input label="Permanent discount" name="permanent_discount" value={form.permanent_discount ?? ''} onChange={v => setField('permanent_discount', v)} />
                  <Input label="Invoice due day" name="invoice_due_day" value={form.invoice_due_day ?? ''} onChange={v => setField('invoice_due_day', v)} hint="1-31 (optional)." />
                </div>
                <div className="flex flex-wrap gap-4 pt-1 text-sm">
                  <label className="flex items-center gap-2"><input type="checkbox" checked={form.auto_suspend_enabled !== false} onChange={e => setField('auto_suspend_enabled', e.target.checked)} /> Auto-suspend on non-payment</label>
                  <label className="flex items-center gap-2"><input type="checkbox" checked={!!form.auto_pay_enabled} onChange={e => setField('auto_pay_enabled', e.target.checked)} /> Auto-pay / advance credit</label>
                  <label className="flex items-center gap-2"><input type="checkbox" checked={!!form.auto_renew} onChange={e => setField('auto_renew', e.target.checked)} /> Auto-renew</label>
                </div>
                {!lockedResellerId && (
                  <button type="button" onClick={() => { setQuickAdd('package'); setQuickName(''); setQuickExtra({ down: form.bandwidth_mbps ? String(form.bandwidth_mbps) : '', up: form.bandwidth_mbps ? String(form.bandwidth_mbps) : '', price: form.monthly_bill ? String(form.monthly_bill) : '' }); }} className="text-[11px] text-primary inline-flex items-center gap-1"><Plus className="w-3 h-3" />{t('quickAdd')} New package</button>
                )}
              </div>

              <div className={sectionCls}>
                <div className="flex items-center justify-between gap-2">
                  <div className={sectionTitle}>{t('firstInvoice')}</div>
                  {preview.loading && <RefreshCw className="w-3.5 h-3.5 animate-spin text-muted-foreground" />}
                </div>
                {preview.error ? <div className="text-xs text-danger">{preview.error}</div> : preview.data ? (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                    <div><div className="text-muted-foreground">Bill month</div><div className="font-semibold">{preview.data.bill_month}</div></div>
                    <div><div className="text-muted-foreground">Period</div><div className="font-semibold">{preview.data.period_start} → {preview.data.period_end}</div></div>
                    <div><div className="text-muted-foreground">Amount{preview.data.prorated ? ` (prorated ${preview.data.prorated_days}/${preview.data.month_days} days)` : ''}</div><div className="font-semibold">{money(preview.data.amount, currency)}</div></div>
                    <div><div className="text-muted-foreground">Tax ({preview.data.tax_percent}%) + total</div><div className="font-semibold">{money(preview.data.tax, currency)} → {money(preview.data.total, currency)}</div></div>
                    <div><div className="text-muted-foreground">Due date</div><div className="font-semibold">{preview.data.due_date}</div></div>
                    <div><div className="text-muted-foreground">Validity ends (after activation)</div><div className="font-semibold">{preview.data.expiry_date || '-'}</div></div>
                    <div className="col-span-2"><div className="text-muted-foreground">Note</div><div className="font-semibold">{preview.data.prorated ? 'First invoice is prorated from the installation date.' : 'Full month (installation date is before this billing period).'}</div></div>
                  </div>
                ) : <div className="text-xs text-muted-foreground">Select a package or set a monthly bill to preview the first invoice.</div>}
              </div>

              <div className={sectionCls}>
                <div className={sectionTitle}>{t('equipment')}</div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <Select label="Equipment type" value={equip.type} onChange={v => setEquip(e => ({ ...e, type: v }))} options={['ONU', 'ROUTER', 'CPE', 'MODEM', 'SWITCH', 'AP', 'OTHER']} />
                  <Input label="Serial number" value={equip.serial} onChange={v => setEquip(e => ({ ...e, serial: v }))} placeholder="e.g. ONU serial / CPE S/N" />
                  <Input label="MAC (optional)" value={equip.mac} onChange={v => setEquip(e => ({ ...e, mac: v }))} />
                </div>
                <div className="text-[11px] text-muted-foreground">{mode === 'bulk' ? 'Skipped in Bulk / MDU mode — assign equipment per subscriber after save.' : 'Assigned to the subscriber after save and recorded in equipment/inventory. Leave serial blank to skip.'}</div>
              </div>

              {mode === 'single' && (
                <div className={sectionCls}>
                  <div className={sectionTitle}>{t('kyc')}</div>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
                    <Select label="Document type" value={kycDocType} onChange={setKycDocType} options={KYC_DOC_TYPES} />
                    <label className="block md:col-span-2">
                      <div className="form-label">File (PNG, JPEG, WebP, GIF, or PDF)</div>
                      <input type="file" accept="image/png,image/jpeg,image/webp,image/gif,application/pdf" className="text-xs w-full" onChange={e => setKycFile(e.target.files?.[0] || null)} />
                    </label>
                  </div>
                  {kycFile && <div className="text-[11px] text-muted-foreground">Ready to upload: <b>{kycFile.name}</b></div>}
                </div>
              )}

              <label className="flex items-center gap-2 text-sm p-3 rounded-xl border border-border bg-muted/20">
                <input type="checkbox" checked={createInstallOrder} onChange={e => setCreateInstallOrder(e.target.checked)} />
                {t('installOrder')} <span className="text-[11px] text-muted-foreground">(new subscribers only)</span>
              </label>
            </div>
          )}

          {/* ---------- Step 3 ---------- */}
          {step === 3 && (
            <div className="space-y-3">
              {dupMatches.length > 0 && (
                <div className="alert alert-warning text-xs">
                  <div className="font-semibold inline-flex items-center gap-1.5"><AlertTriangle className="w-4 h-4" />{t('possibleDuplicate')}</div>
                  <ul className="mt-1 space-y-0.5">
                    {dupMatches.map(m => <li key={m.id}>• {m.full_name} ({m.client_code || m.username || m.id}) — matched by {m.match}</li>)}
                  </ul>
                </div>
              )}
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-semibold text-sm flex items-center gap-2"><MapPin className="w-4 h-4 text-primary" />Map pin picker</div>
                    <button type="button" onClick={pickCurrentLocation} className="px-3 py-1.5 rounded-lg border border-primary/40 text-primary text-xs font-semibold inline-flex items-center gap-1.5"><LocateFixed className="w-3.5 h-3.5" />Pick my current location</button>
                  </div>
                  <LocationPicker lat={form.latitude === '' ? null : Number(form.latitude)} lng={form.longitude === '' ? null : Number(form.longitude)} onChange={onPickLocation} />
                  <div className="grid grid-cols-2 gap-2">
                    <Input label="Latitude" name="latitude" value={form.latitude ?? ''} error={fieldErrors.latitude} onChange={v => setField('latitude', v)} />
                    <Input label="Longitude" name="longitude" value={form.longitude ?? ''} error={fieldErrors.longitude} onChange={v => setField('longitude', v)} />
                  </div>
                  <div className="text-xs text-muted-foreground">Click the map or drag the pin. Reverse geocoding runs server-side and fills empty address fields.</div>
                  <label className="flex items-center gap-2 text-xs text-muted-foreground"><input type="checkbox" checked={overwriteGeo} onChange={e => setOverwriteGeo(e.target.checked)} />Overwrite existing address fields on geocode</label>
                  {geoMsg && <div className={`text-xs px-3 py-2 rounded-lg border ${geoLoading ? 'border-primary/30 bg-primary/10 text-primary' : 'border-border bg-muted/30 text-foreground/80'}`}>{geoMsg}</div>}
                </div>

                <div className="space-y-3">
                  <div className="font-semibold text-sm">Auto-filled address details</div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <ComboInput label="District" name="district" value={form.district || ''} options={districtOptions} error={fieldErrors.district} onChange={v => setForm((f: any) => ({ ...f, district: v, upazila: '', thana: '', ward_no: '', village: '' }))} placeholder="Select or type district" />
                    <ComboInput label="Upazila" name="upazila" value={form.upazila || ''} options={upazilaOptions} error={fieldErrors.upazila} onChange={v => setForm((f: any) => ({ ...f, upazila: v, thana: '', ward_no: '', village: '' }))} placeholder="Select or type upazila" />
                    <ComboInput label="Thana" name="thana" value={form.thana || ''} options={thanaOptions} error={fieldErrors.thana} onChange={v => setForm((f: any) => ({ ...f, thana: v, ward_no: '', village: '' }))} placeholder="Select or type thana" />
                    <ComboInput label="Ward No" name="ward_no" value={form.ward_no || ''} options={wardOptions} error={fieldErrors.ward_no} onChange={v => setForm((f: any) => ({ ...f, ward_no: v, village: '' }))} placeholder="Select or type ward" />
                    <ComboInput label="Village" name="village" value={form.village || ''} options={villageOptions} error={fieldErrors.village} onChange={v => setField('village', v)} placeholder="Select or type village" />
                    <Input label="Post Office" value={form.post_office || ''} onChange={v => setField('post_office', v)} />
                    <Input label="Area / Neighborhood" value={form.area_name || ''} onChange={v => setField('area_name', v)} />
                    <Input label="Road / Street No" value={form.road_no || ''} onChange={v => setField('road_no', v)} />
                    <Input label="House No" value={form.house_no || ''} onChange={v => setField('house_no', v)} />
                  </div>
                  <div className="text-[11px] text-muted-foreground">District → Upazila → Thana → Ward → Village are cascading suggestions. Custom values are allowed.</div>
                  <Input label="Full Address" name="address" value={form.address || ''} onChange={v => setField('address', v)} />
                  <div className="font-semibold text-sm pt-2">Network topology link</div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <Select label="Area (ISP)" value={form.area_id || ''} onChange={v => setForm((f: any) => ({ ...f, area_id: v, zone_id: '', distribution_box_id: '' }))} options={[{ v: '', l: 'Select area' }, ...areas.map(a => ({ v: a.id, l: a.name }))]} />
                    <Select label="Zone" value={form.zone_id || ''} onChange={v => setForm((f: any) => ({ ...f, zone_id: v, distribution_box_id: '' }))} options={[{ v: '', l: 'Select zone' }, ...filteredZones.map(z => ({ v: z.id, l: z.name }))]} />
                    <Select label="Distribution Box" value={form.distribution_box_id || ''} onChange={v => setField('distribution_box_id', v)} options={[{ v: '', l: 'Select box' }, ...filteredBoxes.map(b => ({ v: b.id, l: `${b.name} (${b.code || b.box_type})` }))]} />
                  </div>
                  {!lockedResellerId && (
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-primary">
                      <span className="text-muted-foreground">{t('quickAdd')}</span>
                      <button type="button" onClick={() => { setQuickAdd('area'); setQuickName(''); }} className="inline-flex items-center gap-1"><Plus className="w-3 h-3" />Area</button>
                      <button type="button" onClick={() => { setQuickAdd('zone'); setQuickName(''); }} className="inline-flex items-center gap-1"><Plus className="w-3 h-3" />Zone</button>
                      <button type="button" onClick={() => { setQuickAdd('box'); setQuickName(''); }} className="inline-flex items-center gap-1"><Plus className="w-3 h-3" />Box</button>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* ---------- Step 4 ---------- */}
          {step === 4 && (
            <div className="space-y-3">
              {dupMatches.length > 0 && (
                <div className="alert alert-warning text-xs">
                  <div className="font-semibold inline-flex items-center gap-1.5"><AlertTriangle className="w-4 h-4" />{t('possibleDuplicate')}</div>
                  <ul className="mt-1 space-y-0.5">
                    {dupMatches.map(m => <li key={m.id}>• {m.full_name} ({m.client_code || m.username || m.id}) — matched by {m.match}</li>)}
                  </ul>
                </div>
              )}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <ReviewCard title="Basic & Contact" items={[
                  ['Name', mode === 'bulk' ? `${parseBulkRows().length} subscribers (bulk)` : form.full_name], ['Type', form.subscriber_type], ['Status', (!initial?.id && form.package_name) ? 'EXPIRED (payment-gated)' : (!initial?.id ? 'PENDING (no package)' : form.status)], ['Ownership', ownershipLabel], ['Phone', form.phone || '-'], ['Email', form.email || '-'], ['NID', form.nid_number || '-'], ['Installation', form.installation_date ? String(form.installation_date).slice(0, 10) : '-'],
                ]} />
                <ReviewCard title="Connection & Package" items={[
                  ['Provision Via', form.provisioning_mode === 'ROUTER' ? 'Specific Router (API/REST)' : 'RADIUS (all RADIUS-enabled routers)'],
                  ['Router', form.provisioning_mode === 'ROUTER' ? (routers.find((r: any) => r.id === form.router_id)?.name || '-') : `RADIUS pool (${radiusRouters.length} NAS)`],
                  ['Connection', form.connection_type], ['PPPoE Username', mode === 'bulk' ? 'auto-generated per row' : (form.username || '-')], ['Package', form.package_name || '-'], ['Billing mode', form.billing_mode || 'POSTPAID'], ['Cycle day', form.billing_cycle_day || '1'], ['Expiry override', form.expiry_date ? String(form.expiry_date).slice(0, 10) : '-'],
                ]} />
                <ReviewCard title="Location & Address" items={[
                  ['Latitude, Longitude', (form.latitude && form.longitude) ? `${form.latitude}, ${form.longitude}` : '-'], ['District', form.district || '-'], ['Thana/Upazila', form.thana || form.upazila || '-'], ['Post Office', form.post_office || '-'], ['Village/Area', form.village || form.area_name || '-'], ['Ward/Road/House', [form.ward_no, form.road_no, form.house_no].filter(Boolean).join(', ') || '-'], ['Full Address', form.address || '-'],
                ]} />
                <ReviewCard title="Topology, Equipment & Notes" items={[
                  ['ISP Area', areas.find(a => a.id === form.area_id)?.name || '-'], ['Zone', zones.find(z => z.id === form.zone_id)?.name || '-'], ['Distribution Box', boxes.find(b => b.id === form.distribution_box_id)?.name || '-'], ['Equipment', equip.serial ? `${equip.type}: ${equip.serial}` : '-'], ['Installation order', createInstallOrder ? 'Yes' : 'No'], ['Client Code', initial?.client_code || 'Auto-generated on save'],
                ]} />
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="p-4 rounded-xl border border-border bg-muted/20">
                  <div className="font-semibold text-sm mb-2">{t('firstInvoice')}</div>
                  {preview.data ? (
                    <div className="space-y-1 text-xs">
                      <div className="flex justify-between"><span className="text-muted-foreground">Period</span><span>{preview.data.period_start} → {preview.data.period_end}</span></div>
                      <div className="flex justify-between"><span className="text-muted-foreground">Amount</span><span>{money(preview.data.amount, currency)}{preview.data.prorated ? ` (prorated ${preview.data.prorated_days}/${preview.data.month_days}d)` : ''}</span></div>
                      <div className="flex justify-between"><span className="text-muted-foreground">Tax ({preview.data.tax_percent}%)</span><span>{money(preview.data.tax, currency)}</span></div>
                      <div className="flex justify-between font-semibold"><span>Total</span><span>{money(preview.data.total, currency)}</span></div>
                      <div className="flex justify-between"><span className="text-muted-foreground">Due</span><span>{preview.data.due_date}</span></div>
                      <div className="flex justify-between"><span className="text-muted-foreground">Validity ends (after activation)</span><span>{preview.data.expiry_date || '-'}</span></div>
                    </div>
                  ) : <div className="text-xs text-muted-foreground">—</div>}
                </div>
                <div className="p-4 rounded-xl border border-border bg-muted/20 text-xs text-muted-foreground">
                  Review all details. Client codes are generated automatically. {!initial && form.package_name ? t('paymentGated') : ''}
                </div>
              </div>
              {!initial?.id && (
                <label className="flex items-center gap-2 text-sm p-3 rounded-xl border border-border bg-muted/20">
                  <input type="checkbox" checked={createAnother} onChange={e => setCreateAnother(e.target.checked)} />
                  {t('createAnother')} <span className="text-[11px] text-muted-foreground">(saves, then resets the form keeping package/zone/billing choices)</span>
                </label>
              )}
            </div>
          )}

          {/* ---------- Step 5 (reseller parity) ---------- */}
          {showExtraFields && step === 5 && (
            <div className="space-y-4">
              <div className="text-xs text-muted-foreground p-3 rounded-xl border border-border bg-muted/20">
                These are the partner-portal fields from the subscriber record. Values already captured in the previous steps (name, address, IPv4/MAC, package) are edited there. Advance credit (excess amount) is managed only through payment/refund flows.
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {EXTRA_DETAIL_FIELDS.map(([label, key]) => (
                  <Input key={key} label={label} value={form[key] ?? ''}
                    type={key === 'old_expiry_date' || key === 'expiry_date' ? 'date' : key === 'price_override' ? 'number' : 'text'}
                    onChange={v => setForm((f: any) => ({ ...f, [key]: v }))} />
                ))}
              </div>
              <div className="p-4 rounded-xl border border-border bg-muted/20">
                <div className="font-semibold text-sm mb-3">Provisioning &amp; validity flags</div>
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                  {EXTRA_DETAIL_BOOLS.map(([label, key]) => (
                    <label key={key} className="flex items-center gap-2 text-sm">
                      <input type="checkbox" checked={!!form[key]} onChange={e => setForm((f: any) => ({ ...f, [key]: e.target.checked }))} />
                      {label}
                    </label>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* Quick add panel */}
          {quickAdd && (
            <div className="mt-4 p-4 rounded-xl border border-primary/30 bg-primary/5 space-y-3">
              <div className="font-semibold text-sm inline-flex items-center gap-1.5"><Plus className="w-4 h-4" />New {quickAdd}</div>
              <div className={quickAdd === 'package' ? 'grid grid-cols-1 sm:grid-cols-4 gap-2' : 'grid grid-cols-1 sm:grid-cols-3 gap-2'}>
                <Input label={`${quickAdd} name`} value={quickName} onChange={setQuickName} />
                {quickAdd === 'package' && <>
                  <Input label="Download Mbps" value={quickExtra.down} onChange={v => setQuickExtra(e => ({ ...e, down: v }))} />
                  <Input label="Upload Mbps" value={quickExtra.up} onChange={v => setQuickExtra(e => ({ ...e, up: v }))} />
                  <Input label="Price" value={quickExtra.price} onChange={v => setQuickExtra(e => ({ ...e, price: v }))} />
                </>}
              </div>
              <div className="flex gap-2">
                <button type="button" onClick={doQuickAdd} disabled={quickBusy} className="btn btn-primary btn-sm">{quickBusy ? 'Saving…' : 'Create'}</button>
                <button type="button" onClick={() => { setQuickAdd(null); setQuickName(''); }} className="btn btn-outline btn-sm">Cancel</button>
              </div>
            </div>
          )}
        </div>

        <div className="px-3 sm:px-5 py-3 sm:py-4 border-t border-border flex flex-col sm:flex-row justify-between gap-2 sticky bottom-0 bg-card">
          <button onClick={requestClose} className="px-4 py-2 rounded-xl border border-border order-2 sm:order-1">{t('cancel')}</button>
          <div className="flex gap-2 justify-end order-1 sm:order-2">
            <button onClick={prevStep} disabled={step === 1} className="px-4 py-2 rounded-xl border border-border disabled:opacity-50 inline-flex items-center gap-1"><ChevronLeft className="w-4 h-4" />{t('back')}</button>
            {step < activeSteps.length ? (
              <button onClick={nextStep} className="btn btn-primary inline-flex items-center gap-1">{t('next')}<ChevronRight className="w-4 h-4" /></button>
            ) : (
              <button onClick={save} disabled={saving} className="btn btn-primary disabled:opacity-50">{saving ? t('saving') : (initial ? t('saveChanges') : t('create'))}</button>
            )}
          </div>
        </div>
      </div>
      <ConfirmDialog open={confirmDiscard} title="Discard unsaved changes?" message="Discard unsaved subscriber changes?" tone="danger" confirmLabel="Discard" onConfirm={() => { setConfirmDiscard(false); onCancel(); }} onCancel={() => setConfirmDiscard(false)} />
    </div>
  );
}
