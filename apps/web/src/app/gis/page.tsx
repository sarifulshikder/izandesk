'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import dynamic from 'next/dynamic';
import { useAuth } from '@/lib/auth-context';
import { apiFetch } from '@/lib/api';
import {
  MapPin, Route, Plus, RefreshCw, X, Box, LocateFixed, Search, Maximize2,
  Download, Pencil, Trash2, Layers, Building2, Users, Network, CheckCircle2,
  Upload, Map as MapIcon, Ruler, History, MapPinOff, Copy, AlertTriangle,
} from 'lucide-react';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { ErrorState } from '@/components/ui/state-panels';
import { AutomationShortcut } from '@/components/ui/automation-shortcut';

const GisMap = dynamic(() => import('./gis-map'), {
  ssr: false,
  loading: () => <div className="h-[440px] md:h-[650px] card flex items-center justify-center text-muted-foreground text-sm">Loading map…</div>,
});

type Mode =
  | 'none' | 'add-box' | 'edit-box' | 'delete-box'
  | 'add-route' | 'edit-route' | 'delete-route'
  | 'trace' | 'measure' | 'unmapped' | 'manage' | 'details' | 'import' | 'audit' | 'trash';
type MapStyle = 'streets' | 'satellite';

/** Haversine polyline length in meters from [lat, lng] points. */
function polylineMeters(pts: [number, number][]): number {
  if (pts.length < 2) return 0;
  const R = 6371000;
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    const [lat1, lon1] = pts[i - 1];
    const [lat2, lon2] = pts[i];
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLon = (lon2 - lon1) * Math.PI / 180;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLon / 2) ** 2;
    total += 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }
  return total;
}

function fmtDist(meters: number) {
  if (meters >= 1000) return `${(meters / 1000).toFixed(2)} km`;
  return `${Math.round(meters)} m`;
}

export default function GisPage() {
  const { token, user } = useAuth();
  const searchParams = useSearchParams();
  const canWrite = ['SUPER_ADMIN', 'NOC_ENGINEER'].includes(String(user?.role || ''));
  const [data, setData] = useState<any>(null);
  const [mapLimit, setMapLimit] = useState(5000);
  const [areaFilter, setAreaFilter] = useState('');
  const [zoneFilter, setZoneFilter] = useState('');
  const [areas, setAreas] = useState<any[]>([]);
  const [zones, setZones] = useState<any[]>([]);
  const [boxesList, setBoxesList] = useState<any[]>([]);
  const [routesList, setRoutesList] = useState<any[]>([]);
  const [unmapped, setUnmapped] = useState<any[]>([]);
  const [unmappedTotal, setUnmappedTotal] = useState(0);
  const [unmappedQ, setUnmappedQ] = useState('');
  const [unmappedBusy, setUnmappedBusy] = useState(false);
  const [pinTarget, setPinTarget] = useState<any | null>(null);
  const [pinBoxId, setPinBoxId] = useState('');
  const [loading, setLoading] = useState(false);
  const [confirmAction, setConfirmAction] = useState<{title:string;message:string;onConfirm:()=>void}|null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>('none');
  const [form, setForm] = useState<any>({});
  const [picked, setPicked] = useState<{ lat: number; lng: number } | null>(null);
  const [draftPoints, setDraftPoints] = useState<[number, number][]>([]);
  const [layers, setLayers] = useState<Record<string, boolean>>({
    boxes: true, routes: true, status_active: true, status_suspended: true,
    status_other: true, heat: false, live: false, cluster: true,
  });
  const [query, setQuery] = useState('');
  const [focus, setFocus] = useState<{ lat: number; lng: number; zoom?: number; key: number } | null>(null);
  const [fitKey, setFitKey] = useState(0);
  const [locateKey, setLocateKey] = useState(0);
  const [details, setDetails] = useState<any>(null);
  const [areaName, setAreaName] = useState('');
  const [zoneName, setZoneName] = useState('');
  const [zoneArea, setZoneArea] = useState('');
  const [renaming, setRenaming] = useState<{ type: 'area' | 'zone'; id: string; name: string } | null>(null);
  const [undoMove, setUndoMove] = useState<{ id: string; name: string; lat: number; lng: number } | null>(null);
  const [mapStyle, setMapStyle] = useState<MapStyle>('satellite');
  const [satelliteLabels, setSatelliteLabels] = useState(true);
  const [showLive, setShowLive] = useState(false);
  const [liveSessions, setLiveSessions] = useState<any[]>([]);
  const [bbox, setBbox] = useState<[number, number, number, number] | null>(null);
  const bboxTimer = useRef<any>(null);
  const overviewReqRef = useRef(0);
  const [importText, setImportText] = useState('');
  const [importResult, setImportResult] = useState<any>(null);
  const [geoQuery, setGeoQuery] = useState('');
  const [geoResults, setGeoResults] = useState<any[]>([]);
  const [geoBusy, setGeoBusy] = useState(false);
  const [auditRows, setAuditRows] = useState<any[]>([]);
  const [trashRows, setTrashRows] = useState<any[]>([]);

  useEffect(() => {
    try {
      const saved = localStorage.getItem('izandesk-gis-map-style');
      if (saved === 'streets' || saved === 'satellite') setMapStyle(saved);
      if (localStorage.getItem('izandesk-gis-satellite-labels') === '0') setSatelliteLabels(false);
    } catch {}
  }, []);
  useEffect(() => () => { if (bboxTimer.current) clearTimeout(bboxTimer.current); }, []);

  // Escape exits active editing/drawing/tool modes cleanly
  useEffect(() => {
    if (mode === 'none') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMode('none'); setForm({}); setPicked(null); setDraftPoints([]); setDetails(null); setPinTarget(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mode]);

  const changeMapStyle = (style: MapStyle) => {
    setMapStyle(style);
    try { localStorage.setItem('izandesk-gis-map-style', style); } catch {}
  };
  const toggleSatelliteLabels = () => {
    setSatelliteLabels(v => {
      try { localStorage.setItem('izandesk-gis-satellite-labels', v ? '0' : '1'); } catch {}
      return !v;
    });
  };

  // Decoupled fetches: panning/zooming only reloads /api/gis/overview.
  const loadTopology = useCallback(async () => {
    if (!token || user?.role === 'RESELLER') return;
    try {
      const [a, z, b, r] = await Promise.all([
        apiFetch<{ data: any[] }>('/api/topology/areas', {}, token),
        apiFetch<{ data: any[] }>('/api/topology/zones', {}, token),
        apiFetch<{ data: any[] }>('/api/topology/boxes', {}, token),
        apiFetch<{ data: any[] }>('/api/topology/fiber-routes', {}, token),
      ]);
      setAreas(a.data || []); setZones(z.data || []);
      setBoxesList(b.data || []); setRoutesList(r.data || []);
    } catch (e: any) { setError(e.message); }
  }, [token, user]);

  const loadOverview = useCallback(async (opts?: { silent?: boolean }) => {
    if (!token || user?.role === 'RESELLER') return;
    const reqId = ++overviewReqRef.current;
    if (!opts?.silent) setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ limit: String(mapLimit) });
      if (bbox) params.set('bbox', bbox.join(','));
      if (areaFilter) params.set('area_id', areaFilter);
      if (zoneFilter) params.set('zone_id', zoneFilter);
      const g = await apiFetch<any>(`/api/gis/overview?${params}`, {}, token);
      if (reqId === overviewReqRef.current) setData(g);
    } catch (e: any) {
      if (reqId === overviewReqRef.current) setError(e.message);
    } finally {
      if (!opts?.silent && reqId === overviewReqRef.current) setLoading(false);
    }
  }, [token, user, mapLimit, bbox, areaFilter, zoneFilter]);

  const loadLiveSessions = useCallback(async () => {
    if (!token || user?.role === 'RESELLER' || !showLive) return;
    try {
      const r = await apiFetch<{ data: any[] }>('/api/gis/live-sessions', {}, token);
      setLiveSessions(r.data || []);
    } catch {}
  }, [token, user, showLive]);

  const loadUnmapped = useCallback(async (search = '') => {
    if (!token || user?.role === 'RESELLER') return;
    setUnmappedBusy(true);
    try {
      const params = new URLSearchParams({ limit: '60' });
      if (search.trim()) params.set('q', search.trim());
      const r = await apiFetch<{ data: any[]; total: number }>(`/api/gis/unmapped?${params}`, {}, token);
      setUnmapped(r.data || []);
      setUnmappedTotal(Number(r.total || 0));
    } catch (e: any) { setError(e.message); }
    finally { setUnmappedBusy(false); }
  }, [token, user]);

  const refreshAll = useCallback(async () => {
    await Promise.all([loadOverview(), loadTopology(), showLive ? loadLiveSessions() : Promise.resolve()]);
  }, [loadOverview, loadTopology, loadLiveSessions, showLive]);

  useEffect(() => { void loadTopology(); }, [loadTopology]);
  useEffect(() => { void loadOverview(); }, [loadOverview]);
  useEffect(() => {
    if (!showLive) { setLiveSessions([]); return; }
    void loadLiveSessions();
    const id = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void loadLiveSessions();
    }, 15_000);
    return () => clearInterval(id);
  }, [showLive, loadLiveSessions]);

  useEffect(() => {
    if (searchParams?.get('manage') === '1' || searchParams?.get('mode') === 'manage') setMode('manage');
  }, [searchParams]);

  // Debounced search inside Unmapped mode
  useEffect(() => {
    if (mode !== 'unmapped') return;
    const tmr = setTimeout(() => { void loadUnmapped(unmappedQ); }, 250);
    return () => clearTimeout(tmr);
  }, [mode, unmappedQ, loadUnmapped]);

  const loadAudit = useCallback(async () => {
    if (!token) return;
    try { setAuditRows((await apiFetch<{ data: any[] }>('/api/topology/audit?limit=100', {}, token)).data || []); }
    catch (e: any) { fail(e); }
  }, [token]);
  const loadTrash = useCallback(async () => {
    if (!token) return;
    try { setTrashRows((await apiFetch<{ data: any[] }>('/api/topology/trash?limit=100', {}, token)).data || []); }
    catch (e: any) { fail(e); }
  }, [token]);
  const restoreTrash = async (id: string) => {
    setBusy(true);
    try {
      const r = await apiFetch<any>(`/api/topology/trash/${id}/restore`, { method: 'POST' }, token);
      flash(`Restored ${r.entity_type}`);
      await Promise.all([loadTrash(), refreshAll()]);
    } catch (e: any) { fail(e); } finally { setBusy(false); }
  };

  const flash = (msg: string) => { setNotice(msg); setError(null); };
  const fail = (e: any) => { setError(e.message || String(e)); setNotice(null); };
  const endMode = () => { setMode('none'); setForm({}); setPicked(null); setDraftPoints([]); setDetails(null); setPinTarget(null); setPinBoxId(''); };
  const flyTo = (lat: number, lng: number, zoom = 16) => setFocus({ lat, lng, zoom, key: Date.now() + Math.random() });

  const boxCount = data?.boxes?.features?.length || 0;
  const subCount = data?.subscribers?.features?.length || 0;
  const routeCount = data?.fiberRoutes?.features?.length || 0;
  const summary = data?.summary || {};
  const mappedSubscribers = useMemo(() => (data?.subscribers?.features || []).map((f: any) => f.properties).filter(Boolean), [data]);
  const filteredZones = useMemo(() => areaFilter ? zones.filter(z => String(z.area_id) === areaFilter) : zones, [zones, areaFilter]);
  const draftLengthM = useMemo(() => polylineMeters(draftPoints), [draftPoints]);
  const portUtilPct = summary.capacity_ports > 0 ? Math.round(((summary.used_ports || 0) / summary.capacity_ports) * 100) : 0;

  const isPickMode = ['add-box', 'edit-box', 'add-route', 'edit-route', 'trace', 'measure', 'unmapped'].includes(mode);

  const onPick = (lat: number, lng: number) => {
    setPicked({ lat, lng });
    if (mode === 'add-box' || mode === 'edit-box') {
      setForm((f: any) => ({ ...f, latitude: lat.toFixed(6), longitude: lng.toFixed(6) }));
    }
    if (['add-route', 'edit-route', 'trace', 'measure'].includes(mode)) {
      setDraftPoints(p => [...p, [lat, lng]]);
    }
  };

  // ----- Pin unmapped subscriber -----
  const savePinLocation = async () => {
    if (!pinTarget || !picked) return fail(new Error('Select a subscriber and click the map to place their pin'));
    setBusy(true);
    try {
      await apiFetch(`/api/gis/subscribers/${pinTarget.id}/location`, {
        method: 'PUT',
        body: JSON.stringify({
          latitude: picked.lat,
          longitude: picked.lng,
          ...(pinBoxId ? { distribution_box_id: pinBoxId } : {}),
        }),
      }, token);
      flash(`Pinned ${pinTarget.full_name} (${pinTarget.client_code}) at ${picked.lat.toFixed(5)}, ${picked.lng.toFixed(5)}`);
      setPinTarget(null); setPicked(null); setPinBoxId('');
      await Promise.all([loadUnmapped(unmappedQ), loadOverview({ silent: true }), loadTopology()]);
    } catch (e: any) { fail(e); } finally { setBusy(false); }
  };

  const suggestNearestBox = () => {
    if (!picked) { fail(new Error('Place a pin on the map first.')); return; }
    const candidates = boxesList.filter((b: any) => Number.isFinite(Number(b.lat ?? b.latitude)) && Number.isFinite(Number(b.lng ?? b.longitude)));
    if (!candidates.length) { fail(new Error('No distribution boxes with coordinates found.')); return; }
    const toRad = (v: number) => (v * Math.PI) / 180;
    const distM = (a: any, b: any) => {
      const R = 6371000;
      const dLat = toRad(b.lat - a.lat);
      const dLng = toRad(b.lng - a.lng);
      const la1 = toRad(a.lat); const la2 = toRad(b.lat);
      const h = Math.sin(dLat/2)**2 + Math.cos(la1)*Math.cos(la2)*Math.sin(dLng/2)**2;
      return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
    };
    let best: any = null; let bestD = Infinity;
    for (const b of candidates) {
      const p = { lat: Number(b.lat ?? b.latitude), lng: Number(b.lng ?? b.longitude) };
      const d = distM(picked, p);
      if (d < bestD) { bestD = d; best = b; }
    }
    if (best) {
      setPinBoxId(String(best.id));
      flash(`Suggested nearest box: ${best.name || best.code || best.id} (${Math.round(bestD)} m away).`);
    }
  };

  // ----- Distribution boxes -----
  const openNewBox = () => {
    setForm({ name: '', code: '', zone_id: zoneFilter || zones[0]?.id || '', box_type: 'TJ', capacity_ports: 8, latitude: '', longitude: '', address: '', notes: '' });
    setPicked(null); setMode('add-box'); setNotice(null);
  };
  const saveBox = async () => {
    if (busy) return;
    setBusy(true);
    try {
      if (!form.name?.trim()) throw new Error('Name is required');
      const payload = {
        name: form.name.trim(),
        code: form.code?.trim() || null,
        zone_id: form.zone_id || null,
        box_type: form.box_type || 'TJ',
        capacity_ports: Math.max(1, Number(form.capacity_ports) || 8),
        latitude: form.latitude === '' ? null : Number(form.latitude),
        longitude: form.longitude === '' ? null : Number(form.longitude),
        address: form.address || null,
        notes: form.notes || null,
      };
      if (form.id) await apiFetch(`/api/topology/boxes/${form.id}`, { method: 'PUT', body: JSON.stringify(payload) }, token);
      else await apiFetch('/api/topology/boxes', { method: 'POST', body: JSON.stringify(payload) }, token);
      flash(form.id ? 'Distribution box updated' : 'Distribution box created');
      endMode(); await refreshAll();
    } catch (e: any) { fail(e); } finally { setBusy(false); }
  };
  const removeBox = async (id: string) => {
    if (busy) return;
    setConfirmAction({ title:'Delete distribution box?', message:'Delete this distribution box? Attached subscribers will be unlinked.', onConfirm: () => { void (async () => { setBusy(true); try { await apiFetch(`/api/topology/boxes/${id}`, { method: 'DELETE' }, token); flash('Distribution box deleted'); endMode(); await refreshAll(); } catch (e: any) { fail(e); } finally { setBusy(false); } })(); } });
  };
  const handleBoxAction = async (id: string, action: 'details' | 'edit' | 'delete') => {
    const b = boxesList.find(x => x.id === id);
    if (action === 'details') {
      try {
        const d = await apiFetch<any>(`/api/gis/boxes/${id}/details`, {}, token);
        setDetails(d); setMode('details');
        if (b?.latitude && b?.longitude) flyTo(Number(b.latitude), Number(b.longitude), 17);
      } catch (e: any) { fail(e); }
      return;
    }
    if (action === 'edit') {
      setForm({ ...b }); setPicked(b?.latitude && b?.longitude ? { lat: Number(b.latitude), lng: Number(b.longitude) } : null);
      setMode('edit-box');
      if (b?.latitude && b?.longitude) flyTo(Number(b.latitude), Number(b.longitude), 16);
      return;
    }
    setForm({ id, name: b?.name || '' }); setMode('delete-box');
  };
  const handleBoxMove = async (id: string, lat: number, lng: number) => {
    const b = boxesList.find(x => x.id === id); if (!b) return;
    const oldLat = Number(b.latitude), oldLng = Number(b.longitude);
    if (!Number.isFinite(oldLat) || !Number.isFinite(oldLng)) return;
    try {
      await apiFetch(`/api/topology/boxes/${id}`, { method: 'PUT', body: JSON.stringify({ latitude: lat, longitude: lng }) }, token);
      setUndoMove({ id, name: b.name, lat: oldLat, lng: oldLng });
      flash(`Moved ${b.name} to ${lat.toFixed(5)}, ${lng.toFixed(5)}`);
      await refreshAll();
    } catch (e: any) { fail(e); }
  };
  const undoBoxMove = async () => {
    if (!undoMove || busy) return;
    setBusy(true);
    try {
      await apiFetch(`/api/topology/boxes/${undoMove.id}`, { method: 'PUT', body: JSON.stringify({ latitude: undoMove.lat, longitude: undoMove.lng }) }, token);
      setUndoMove(null); flash('Move undone'); await refreshAll();
    } catch (e: any) { fail(e); } finally { setBusy(false); }
  };

  // ----- Fiber routes -----
  const routePayload = () => {
    const path = draftPoints.map(([lat, lng]) => [lng, lat]);
    return {
      name: form.name?.trim(),
      route_type: form.route_type || 'FIBER',
      from_box_id: form.from_box_id || null,
      to_box_id: form.to_box_id || null,
      notes: form.notes || null,
      path: path.length >= 2 ? path : undefined,
    };
  };
  const openNewRoute = (seedPoints: [number, number][] = []) => {
    setForm({ name: '', route_type: 'FIBER', from_box_id: '', to_box_id: '', notes: '' });
    setDraftPoints(seedPoints); setMode('add-route'); setNotice(null);
  };
  const openEditRoute = (r: any) => {
    let coords: [number, number][] = [];
    try { if (r.path_geojson) coords = JSON.parse(r.path_geojson).coordinates.map(([lng, lat]: any) => [lat, lng] as [number, number]); } catch {}
    setDraftPoints(coords);
    setForm({ id: r.id, name: r.name, route_type: r.route_type, from_box_id: r.from_box_id || '', to_box_id: r.to_box_id || '', notes: r.notes || '' });
    setMode('edit-route');
    if (coords.length) flyTo(coords[0][0], coords[0][1], 15);
  };
  const saveRoute = async () => {
    if (busy) return;
    setBusy(true);
    try {
      if (!form.name?.trim()) throw new Error('Route name is required');
      if (draftPoints.length < 2) throw new Error('Click the map to add at least 2 path points');
      const payload = routePayload();
      if (form.id) await apiFetch(`/api/topology/fiber-routes/${form.id}`, { method: 'PUT', body: JSON.stringify(payload) }, token);
      else await apiFetch('/api/topology/fiber-routes', { method: 'POST', body: JSON.stringify(payload) }, token);
      flash(form.id ? 'Fiber route updated' : 'Fiber route saved');
      endMode(); await refreshAll();
    } catch (e: any) { fail(e); } finally { setBusy(false); }
  };
  const removeRoute = async (id: string) => {
    if (busy) return;
    setConfirmAction({ title:'Delete fiber route?', message:'Delete this fiber route?', onConfirm: () => { void (async () => { setBusy(true); try { await apiFetch(`/api/topology/fiber-routes/${id}`, { method: 'DELETE' }, token); flash('Fiber route deleted'); endMode(); await refreshAll(); } catch (e: any) { fail(e); } finally { setBusy(false); } })(); } });
  };
  const handleRouteAction = (id: string, action: 'edit' | 'delete') => {
    const r = routesList.find(x => x.id === id);
    if (action === 'edit') { if (r) openEditRoute(r); }
    else { setForm({ id, name: r?.name || '' }); setMode('delete-route'); }
  };

  const locate = () => {
    if (!navigator.geolocation) return fail(new Error('Geolocation is not supported by this browser'));
    setLocateKey(k => k + 1);
  };
  const zoomToFitAll = () => {
    setBbox(null);
    setTimeout(() => setFitKey(k => k + 1), 80);
  };
  const handleBoundsChange = useCallback((next: [number, number, number, number]) => {
    if (bbox && next.every((v, i) => Math.abs(v - bbox[i]) < 0.015)) return;
    if (bboxTimer.current) clearTimeout(bboxTimer.current);
    bboxTimer.current = setTimeout(() => setBbox(next), 450);
  }, [bbox]);

  const openImport = () => { setImportText(''); setImportResult(null); setMode('import'); setNotice(null); };
  const runImport = async () => {
    if (busy) return;
    setBusy(true);
    try {
      let parsed: any;
      try { parsed = JSON.parse(importText); } catch { throw new Error('Invalid JSON'); }
      if (!Array.isArray(parsed?.features)) throw new Error('Expected a GeoJSON FeatureCollection with a features array');
      const res = await apiFetch<any>('/api/topology/import', { method: 'POST', body: JSON.stringify({ features: parsed.features }) }, token);
      setImportResult(res);
      flash(`Imported ${res.created.boxes} boxes and ${res.created.routes} routes`);
      await refreshAll();
    } catch (e: any) { fail(e); } finally { setBusy(false); }
  };
  const onImportFile = async (file?: File) => {
    if (!file) return;
    try { setImportText(await file.text()); setImportResult(null); } catch (e: any) { fail(e); }
  };

  const runGeocode = async () => {
    if (geoQuery.trim().length < 3) return fail(new Error('Enter at least 3 characters to geocode'));
    setGeoBusy(true); setError(null);
    try {
      const r = await apiFetch<{ data: any[] }>(`/api/gis/geocode?q=${encodeURIComponent(geoQuery)}`, {}, token);
      setGeoResults(r.data || []);
      if (!r.data?.length) flash('No geocoding matches');
    } catch (e: any) { fail(e); } finally { setGeoBusy(false); }
  };
  const pickGeo = (g: any) => {
    if (mode === 'unmapped') {
      setPicked({ lat: g.lat, lng: g.lng });
    } else {
      setForm((f: any) => ({ ...f, latitude: String(g.lat), longitude: String(g.lng), address: f.address || g.label }));
    }
    setGeoResults([]); flyTo(g.lat, g.lng, 17); flash('Coordinates filled from geocoding result');
  };

  const traceToSubscriber = async () => {
    if (busy) return;
    if (!form.subscriber_id) return fail(new Error('Select a subscriber'));
    const sub = mappedSubscribers.find((s: any) => s.id === form.subscriber_id);
    const box = form.from_box_id ? boxesList.find(b => b.id === form.from_box_id) : null;
    if (!sub) return fail(new Error('Subscriber not found in current mapped view'));
    if (form.from_box_id && !box) return fail(new Error('Source box not found'));
    const points: [number, number][] = [];
    if (box?.latitude && box?.longitude) points.push([Number(box.longitude), Number(box.latitude)]);
    points.push(...draftPoints.map(([lat, lng]) => [lng, lat] as [number, number]));
    if (sub.longitude && sub.latitude) points.push([Number(sub.longitude), Number(sub.latitude)]);
    if (points.length < 2) return fail(new Error('Need at least 2 points — select a geocoded box or add path points by clicking the map'));
    setBusy(true);
    try {
      await apiFetch('/api/topology/fiber-routes', {
        method: 'POST',
        body: JSON.stringify({
          name: form.name || `Trace ${box ? (box.code || box.name) : 'Field'} → ${sub.client_code}`,
          route_type: 'DROP_FIBER', from_box_id: box?.id || null, to_box_id: null, path: points,
          notes: `Traced to subscriber ${sub.client_code}`,
        }),
      }, token);
      flash('Subscriber fiber trace saved'); endMode(); await refreshAll();
    } catch (e: any) { fail(e); } finally { setBusy(false); }
  };
  const traceFromPin = (subscriberId: string) => {
    setForm({ name: '', from_box_id: '', subscriber_id: subscriberId }); setDraftPoints([]);
    setMode('trace'); setNotice(null);
    const sub = mappedSubscribers.find((s: any) => s.id === subscriberId);
    if (sub?.latitude && sub?.longitude) flyTo(Number(sub.latitude), Number(sub.longitude), 16);
  };

  // ----- Areas & zones -----
  const saveArea = async () => {
    if (busy) return;
    setBusy(true);
    try {
      if (!areaName.trim()) throw new Error('Area name is required');
      await apiFetch('/api/topology/areas', { method: 'POST', body: JSON.stringify({ name: areaName.trim() }) }, token);
      setAreaName(''); flash('Area created'); await refreshAll();
    } catch (e: any) { fail(e); } finally { setBusy(false); }
  };
  const saveZone = async () => {
    if (busy) return;
    setBusy(true);
    try {
      if (!zoneName.trim() || !zoneArea) throw new Error('Zone name and area are required');
      await apiFetch('/api/topology/zones', { method: 'POST', body: JSON.stringify({ name: zoneName.trim(), area_id: zoneArea }) }, token);
      setZoneName(''); flash('Zone created'); await refreshAll();
    } catch (e: any) { fail(e); } finally { setBusy(false); }
  };
  const saveRename = async () => {
    if (!renaming || busy) return;
    setBusy(true);
    try {
      if (!renaming.name.trim()) throw new Error('Name is required');
      await apiFetch(`/api/topology/${renaming.type === 'area' ? 'areas' : 'zones'}/${renaming.id}`,
        { method: 'PUT', body: JSON.stringify({ name: renaming.name.trim() }) }, token);
      flash(`${renaming.type === 'area' ? 'Area' : 'Zone'} renamed`);
      setRenaming(null); await refreshAll();
    } catch (e: any) { fail(e); } finally { setBusy(false); }
  };
  const removeArea = async (id: string) => {
    if (busy) return;
    setConfirmAction({ title:'Delete area?', message:'Delete this area and its zones?', onConfirm: () => { void (async () => { setBusy(true); try { await apiFetch(`/api/topology/areas/${id}`, { method: 'DELETE' }, token); flash('Area deleted'); await refreshAll(); } catch (e: any) { fail(e); } finally { setBusy(false); } })(); } });
  };
  const removeZone = async (id: string) => {
    if (busy) return;
    setConfirmAction({ title:'Delete zone?', message:'Delete this zone?', onConfirm: () => { void (async () => { setBusy(true); try { await apiFetch(`/api/topology/zones/${id}`, { method: 'DELETE' }, token); flash('Zone deleted'); await refreshAll(); } catch (e: any) { fail(e); } finally { setBusy(false); } })(); } });
  };

  const exportGeoJson = () => {
    const fc = {
      type: 'FeatureCollection',
      features: [
        ...(data?.boxes?.features || []),
        ...(data?.subscribers?.features || []),
        ...(data?.fiberRoutes?.features || []),
      ],
    };
    const url = URL.createObjectURL(new Blob([JSON.stringify(fc, null, 2)], { type: 'application/geo+json' }));
    const a = document.createElement('a'); a.href = url; a.download = 'izandesk-topology.geojson'; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    flash(`Exported ${fc.features.length} features`);
  };

  const searchResults = useMemo(() => {
    const q = query.trim().toLowerCase(); if (!q) return [];
    const out: any[] = [];
    for (const b of boxesList) {
      if (`${b.name} ${b.code || ''} ${b.address || ''}`.toLowerCase().includes(q) && b.latitude && b.longitude) {
        out.push({ kind: 'Box', id: b.id, label: b.name, sub: `${b.box_type} • ${b.code || `${b.subscriber_count || 0}/${b.capacity_ports || 0}`}`, lat: +b.latitude, lng: +b.longitude });
      }
    }
    for (const s of mappedSubscribers) {
      if (`${s.full_name} ${s.client_code} ${s.username || ''}`.toLowerCase().includes(q) && s.latitude && s.longitude) {
        out.push({ kind: 'Subscriber', id: s.id, label: s.full_name, sub: `${s.client_code} • ${s.status}`, lat: +s.latitude, lng: +s.longitude });
      }
    }
    for (const r of routesList) {
      if (`${r.name} ${r.notes || ''}`.toLowerCase().includes(q)) {
        try { const c = JSON.parse(r.path_geojson).coordinates[0]; out.push({ kind: 'Route', id: r.id, label: r.name, sub: r.route_type, lat: c[1], lng: c[0] }); } catch {}
      }
    }
    return out.slice(0, 15);
  }, [query, boxesList, mappedSubscribers, routesList]);

  if (user?.role === 'RESELLER') {
    return (
      <div className="card p-6 space-y-2">
        <h1 className="page-title"><span className="page-title-icon"><MapIcon /></span>Access restricted</h1>
        <p className="text-sm text-muted-foreground">The Fiber GIS Map covers ISP-wide topology and customer locations, and is available to administrators only.</p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="page-header items-start">
        <div>
          <span className="page-eyebrow">Geospatial operations · Fiber topology</span>
          <div className="flex items-center gap-2 flex-wrap">
            <h1 className="page-title"><span className="page-title-icon"><MapIcon /></span>Fiber map</h1>
            {!canWrite && <span className="badge badge-warning">Read-only</span>}
          </div>
          <p className="page-subtitle">
            {summary.subscribers_geocoded ?? subCount} mapped {((summary.subscribers_geocoded ?? subCount) === 1) ? 'subscriber' : 'subscribers'} · {boxCount} {boxCount === 1 ? 'box' : 'boxes'} · {routeCount} {routeCount === 1 ? 'route' : 'routes'}
            {summary.subscribers_unmapped > 0 ? ` · ${summary.subscribers_unmapped} unmapped` : ''}
          </p>
        </div>
        <div className="page-actions">
          <AutomationShortcut compact category="network" label="Automation" />
          <button onClick={() => void refreshAll()} className="btn btn-outline" disabled={loading}><RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />Refresh</button>
          {canWrite && <button onClick={openNewBox} className="btn btn-primary"><Plus className="w-4 h-4" />Add distribution box</button>}
        </div>
      </div>

      <div className="page-tabbar overflow-x-auto flex-nowrap">
        {canWrite && <>
          <button onClick={() => openNewRoute()} className={`page-tab shrink-0 ${mode === 'add-route' ? 'active' : ''}`}><Route className="w-3.5 h-3.5" />Draw Route</button>
          <button onClick={() => { setForm({ name: '', from_box_id: '', subscriber_id: '' }); setDraftPoints([]); setMode('trace'); }} className={`page-tab shrink-0 ${mode === 'trace' ? 'active' : ''}`}><LocateFixed className="w-3.5 h-3.5" />Trace to Subscriber</button>
          <button onClick={() => { setMode('unmapped'); setPicked(null); setPinTarget(null); setNotice(null); }} className={`page-tab shrink-0 ${mode === 'unmapped' ? 'active' : ''}`}>
            <MapPinOff className="w-3.5 h-3.5" />Unmapped{summary.subscribers_unmapped > 0 ? ` (${summary.subscribers_unmapped})` : ''}
          </button>
          <span className="toolbar-divider shrink-0" />
        </>}
        <button onClick={() => { setDraftPoints([]); setMode('measure'); setNotice(null); }} className={`page-tab shrink-0 ${mode === 'measure' ? 'active' : ''}`}><Ruler className="w-3.5 h-3.5" />Measure</button>
        <button onClick={zoomToFitAll} className="page-tab shrink-0"><Maximize2 className="w-3.5 h-3.5" />Zoom to fit</button>
        <button onClick={locate} className="page-tab shrink-0"><LocateFixed className="w-3.5 h-3.5" />Locate me</button>
        <button onClick={exportGeoJson} className="page-tab shrink-0"><Download className="w-3.5 h-3.5" />Export GeoJSON</button>
        {canWrite && <>
          <button onClick={() => { setMode('manage'); setNotice(null); }} className={`page-tab shrink-0 ${mode === 'manage' ? 'active' : ''}`}><Building2 className="w-3.5 h-3.5" />Areas &amp; Zones</button>
          <button onClick={openImport} className={`page-tab shrink-0 ${mode === 'import' ? 'active' : ''}`}><Upload className="w-3.5 h-3.5" />Import</button>
        </>}
        <button onClick={() => { setMode('audit'); void loadAudit(); setNotice(null); }} className={`page-tab shrink-0 ${mode === 'audit' ? 'active' : ''}`}><History className="w-3.5 h-3.5" />Audit log</button>
        <button onClick={() => { setMode('trash'); void loadTrash(); setNotice(null); }} className={`page-tab shrink-0 ${mode === 'trash' ? 'active' : ''}`}><Trash2 className="w-3.5 h-3.5" />Trash</button>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-2.5">
        <Kpi icon={<Users />} label="Subscribers" value={summary.subscribers_total ?? '—'} hint={`${summary.subscribers_geocoded ?? 0} mapped`} tone="primary" />
        <Kpi icon={<MapPin />} label="Geo coverage" value={`${summary.geocoded_coverage_pct ?? 0}%`} hint={`${summary.subscribers_unmapped ?? 0} unmapped`} tone="success" />
        <Kpi icon={<Box />} label="Boxes" value={summary.boxes_total ?? 0} hint={`${summary.boxes_mapped ?? 0} mapped · ${summary.boxes_in_use ?? 0} in use`} tone="info" />
        <Kpi icon={<Network />} label="Port utilization" value={`${portUtilPct}%`} hint={`${summary.used_ports ?? 0}/${summary.capacity_ports ?? 0}${summary.boxes_high_util ? ` · ${summary.boxes_high_util} ≥80%` : ''}`} tone={summary.boxes_high_util > 0 ? 'warning' : 'teal'} />
        <Kpi icon={<Route />} label="Fiber routes" value={summary.routes_total ?? 0} hint="drawn / traced" tone="purple" />
        <Kpi icon={<Ruler />} label="Mapped fiber" value={`${((summary.route_length_m ?? 0) / 1000).toFixed(2)} km`} hint="total length" tone="orange" />
      </div>

      {notice && <div className="alert alert-success flex items-center gap-2"><CheckCircle2 className="w-4 h-4 shrink-0" />{notice}</div>}
      {error && <ErrorState message={error} onRetry={() => void loadOverview()} retryLabel="Retry" />}
      {summary.truncated && <div className="alert alert-warning">Map pin limit reached — showing the first {subCount} geocoded subscribers in this view. Raise “Max pins” to load more.</div>}
      {summary.boxes_high_util > 0 && (
        <div className="alert alert-warning flex items-center gap-2 text-xs">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span><b>{summary.boxes_high_util}</b> distribution {summary.boxes_high_util === 1 ? 'box is' : 'boxes are'} at ≥80% port capacity (highlighted amber/red on the map).</span>
        </div>
      )}
      {picked && isPickMode && mode !== 'measure' && (
        <div className="text-xs text-muted-foreground">Last map pick: <span className="font-mono">{picked.lat.toFixed(5)}, {picked.lng.toFixed(5)}</span></div>
      )}
      {undoMove && (
        <div className="p-2.5 rounded-xl border border-primary/30 bg-primary/10 text-sm flex items-center justify-between gap-3">
          <span>Moved <b>{undoMove.name}</b> — position changed.</span>
          <button onClick={undoBoxMove} disabled={busy} className="px-3 py-1 rounded-lg bg-primary text-primary-foreground font-semibold text-xs disabled:opacity-60">Undo move</button>
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-3">
        <div className="xl:col-span-2 h-[440px] md:h-[650px] card overflow-hidden relative">
          <div className="absolute top-3 right-3 z-[1100] flex rounded-xl overflow-hidden border border-border bg-card/95 shadow backdrop-blur">
            <button onClick={() => changeMapStyle('streets')} className={`px-3 py-1.5 text-xs font-semibold ${mapStyle === 'streets' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground'}`}>Streets</button>
            <button onClick={() => changeMapStyle('satellite')} className={`px-3 py-1.5 text-xs font-semibold ${mapStyle === 'satellite' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground'}`}>Satellite</button>
            {mapStyle === 'satellite' && (
              <button onClick={toggleSatelliteLabels} className={`px-3 py-1.5 text-xs font-semibold border-l border-border ${satelliteLabels ? 'text-primary' : 'text-muted-foreground'}`}>Labels {satelliteLabels ? 'on' : 'off'}</button>
            )}
          </div>

          {bbox && (
            <div className="absolute top-3 left-3 z-[1100] flex items-center gap-2 rounded-xl border border-border bg-card/92 px-2.5 py-1 text-[11px] shadow backdrop-blur">
              <span className="text-muted-foreground">{subCount} in view</span>
              <button onClick={zoomToFitAll} className="font-semibold text-primary hover:underline">Show all</button>
            </div>
          )}

          <div className="hidden sm:flex absolute bottom-3 left-1/2 -translate-x-1/2 z-[1040] items-center gap-3 rounded-full border border-border bg-card/90 px-3 py-1 text-[10px] text-muted-foreground shadow-sm backdrop-blur pointer-events-none">
            <span className="inline-flex items-center gap-1"><span className="w-2.5 h-0.5 rounded bg-indigo-500 inline-block" />Backbone</span>
            <span className="inline-flex items-center gap-1"><span className="w-2.5 h-0.5 rounded bg-cyan-500 inline-block" />Fiber</span>
            <span className="inline-flex items-center gap-1"><span className="w-2.5 h-0.5 rounded bg-emerald-500 inline-block" />Drop</span>
            <span className="inline-flex items-center gap-1"><span className="w-2.5 h-0.5 rounded bg-orange-500 inline-block" />Uplink</span>
            <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-sm bg-blue-600 inline-block" />&lt;80%</span>
            <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-sm bg-amber-500 inline-block" />80–99%</span>
            <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-sm bg-red-500 inline-block" />Full</span>
          </div>

          <GisMap
            data={data}
            mapStyle={mapStyle}
            satelliteLabels={satelliteLabels}
            readOnly={!canWrite}
            heatmap={layers.heat}
            clustering={layers.cluster !== false}
            liveSessions={liveSessions}
            onBoundsChange={handleBoundsChange}
            onPick={isPickMode ? onPick : undefined}
            draftLine={draftPoints}
            draftColor={mode === 'measure' ? '#ec4899' : '#f59e0b'}
            pickedPoint={['add-box', 'edit-box', 'unmapped'].includes(mode) ? picked : null}
            layers={layers}
            focus={focus}
            fitKey={fitKey}
            locateKey={locateKey}
            selectedBoxId={mode === 'edit-box' || mode === 'details' ? form.id || details?.box?.id : null}
            selectedRouteId={mode === 'edit-route' ? form.id : null}
            onBoxMove={handleBoxMove}
            onBoxAction={handleBoxAction}
            onSubscriberAction={traceFromPin}
            onRouteAction={handleRouteAction}
            onLocateError={() => fail(new Error('Location unavailable — check browser permission'))}
          />
        </div>

        <div className="space-y-3">
          <div className="card p-3 space-y-2">
            <div className="relative">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search boxes, subscribers, routes…" className="form-control w-full !pl-9" />
            </div>
            {(areas.length > 0 || zones.length > 0) && (
              <div className="grid grid-cols-2 gap-2">
                <select value={areaFilter} onChange={e => { setAreaFilter(e.target.value); setZoneFilter(''); }} className="form-select !h-8 !text-[11px]" aria-label="Filter by area">
                  <option value="">All areas</option>
                  {areas.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select>
                <select value={zoneFilter} onChange={e => setZoneFilter(e.target.value)} className="form-select !h-8 !text-[11px]" aria-label="Filter by zone">
                  <option value="">All zones</option>
                  {filteredZones.map(z => <option key={z.id} value={z.id}>{z.name}</option>)}
                </select>
              </div>
            )}
            {query.trim() && (
              <div className="max-h-56 overflow-auto space-y-1">
                {searchResults.length === 0 && <div className="text-xs text-muted-foreground p-2">No matches in loaded view</div>}
                {searchResults.map((r, i) => (
                  <button key={`${r.kind}-${r.id}-${i}`} onClick={() => flyTo(r.lat, r.lng, 17)} className="w-full text-left p-2 rounded-lg hover:bg-muted text-xs">
                    <div className="font-semibold">{r.label}</div>
                    <div className="text-[11px] text-muted-foreground">{r.kind} • {r.sub}</div>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="card p-3">
            <button onClick={() => setLayers(l => ({ ...l, _open: l._open === false }))} className="w-full flex items-center justify-between font-bold text-sm mb-2">
              <span className="flex items-center gap-2"><Layers className="w-4 h-4 text-primary" />Map layers</span>
              <span className="text-xs text-muted-foreground">{layers._open === false ? 'Show' : 'Hide'}</span>
            </button>
            {layers._open !== false && (
              <div className="grid grid-cols-2 gap-2 text-xs">
                <Chk label="Boxes" checked={layers.boxes} onChange={v => setLayers(l => ({ ...l, boxes: v }))} color="bg-info" />
                <Chk label="Routes" checked={layers.routes} onChange={v => setLayers(l => ({ ...l, routes: v }))} color="bg-teal" />
                <Chk label="Active subs" checked={layers.status_active} onChange={v => setLayers(l => ({ ...l, status_active: v }))} color="bg-success" />
                <Chk label="Suspended" checked={layers.status_suspended} onChange={v => setLayers(l => ({ ...l, status_suspended: v }))} color="bg-danger" />
                <Chk label="Other subs" checked={layers.status_other} onChange={v => setLayers(l => ({ ...l, status_other: v }))} color="bg-warning" />
                <Chk label="Cluster pins" checked={layers.cluster !== false} onChange={v => setLayers(l => ({ ...l, cluster: v }))} color="bg-primary" />
                <Chk label="Heatmap" checked={layers.heat} onChange={v => setLayers(l => ({ ...l, heat: v }))} color="bg-orange" />
                <Chk label="Live (15s)" checked={layers.live} onChange={v => { setLayers(l => ({ ...l, live: v })); setShowLive(v); }} color="bg-teal" />
              </div>
            )}
            <div className="flex items-center justify-between gap-2 pt-2.5 mt-2.5 border-t border-border text-xs">
              <span className="text-muted-foreground">Max pins</span>
              <select value={mapLimit} onChange={e => setMapLimit(Number(e.target.value))} className="form-select !w-auto !h-8 !text-[11px]">
                <option value={1000}>1,000</option><option value={5000}>5,000</option><option value={10000}>10,000</option>
              </select>
            </div>
            <div className="text-[11px] text-muted-foreground pt-2">
              {canWrite ? 'Drag a box marker to relocate it. Press Esc to exit any active tool.' : 'Read-only mode: click pins or boxes to inspect details.'}
            </div>
          </div>

          {mode === 'measure' && (
            <Panel title="Measure Distance" onClose={endMode}>
              <p className="text-xs text-muted-foreground mb-2">Click points along poles/roads to measure span length ({draftPoints.length} points).</p>
              <div className="rounded-lg bg-muted/40 border border-border p-3 text-center mb-3">
                <div className="text-[11px] uppercase tracking-wide text-muted-foreground">Total fiber span</div>
                <div className="text-2xl font-bold font-mono text-primary mt-0.5">{fmtDist(draftLengthM)}</div>
              </div>
              <div className="flex flex-wrap gap-2">
                <button onClick={() => setDraftPoints(p => p.slice(0, -1))} disabled={!draftPoints.length} className="btn btn-outline btn-sm flex-1">Undo</button>
                <button onClick={() => setDraftPoints([])} disabled={!draftPoints.length} className="btn btn-outline btn-sm flex-1">Clear</button>
                <button
                  onClick={() => { navigator.clipboard?.writeText(fmtDist(draftLengthM)).catch(() => {}); flash(`Copied ${fmtDist(draftLengthM)}`); }}
                  disabled={draftPoints.length < 2}
                  className="btn btn-outline btn-sm"
                  aria-label="Copy distance"
                ><Copy className="w-3.5 h-3.5" /></button>
              </div>
              {canWrite && draftPoints.length >= 2 && (
                <button onClick={() => openNewRoute([...draftPoints])} className="btn btn-primary w-full mt-2">Save as Fiber Route</button>
              )}
            </Panel>
          )}

          {mode === 'unmapped' && (
            <Panel title={`Pin Unmapped Subscribers (${unmappedTotal})`} onClose={endMode}>
              <p className="text-xs text-muted-foreground mb-2">Pick a subscriber, then click the map (or search an address) to save their GPS pin.</p>
              <div className="space-y-2">
                <input className="form-control w-full" placeholder="Filter by name, code, phone, address…" value={unmappedQ} onChange={e => setUnmappedQ(e.target.value)} />
                <div className="max-h-44 overflow-auto space-y-1">
                  {unmappedBusy && <div className="text-xs text-muted-foreground p-2">Loading…</div>}
                  {!unmappedBusy && !unmapped.length && <div className="text-xs text-muted-foreground p-2">All subscribers have coordinates!</div>}
                  {unmapped.map(s => (
                    <button
                      key={s.id}
                      onClick={() => { setPinTarget(s); setPinBoxId(s.distribution_box_id || ''); }}
                      className={`w-full text-left p-2 rounded-lg text-xs border transition-colors ${pinTarget?.id === s.id ? 'border-primary bg-primary/10' : 'border-transparent bg-muted/40 hover:bg-muted'}`}
                    >
                      <div className="font-semibold">{s.full_name || s.username} <span className="font-mono text-[10px] text-muted-foreground">{s.client_code}</span></div>
                      <div className="text-[11px] text-muted-foreground truncate">{[s.phone, s.zone_name, s.address].filter(Boolean).join(' • ') || 'No address'}</div>
                    </button>
                  ))}
                </div>
                {pinTarget && (
                  <div className="pt-2 border-t border-border space-y-2">
                    <div className="text-xs">Selected: <b>{pinTarget.full_name}</b> {picked ? <span className="font-mono text-primary">({picked.lat.toFixed(5)}, {picked.lng.toFixed(5)})</span> : <span className="text-warning">(click map to place)</span>}</div>
                    <div className="space-y-1.5">
                      <Sel label="Assign box (optional)" value={pinBoxId} onChange={setPinBoxId} options={[{ v: '', l: 'Keep current' }, ...boxesList.map(b => ({ v: b.id, l: `${b.name} (${b.subscriber_count || 0}/${b.capacity_ports || 0})` }))]} />
                      <button type="button" onClick={suggestNearestBox} disabled={!picked} className="btn btn-outline btn-sm w-full">Suggest nearest box</button>
                    </div>
                    <div className="flex gap-2">
                      <input value={geoQuery} onChange={e => setGeoQuery(e.target.value)} placeholder="Search address…" className="form-control flex-1 min-w-0" />
                      <button onClick={runGeocode} disabled={geoBusy} className="btn btn-outline btn-sm shrink-0">{geoBusy ? '…' : 'Find'}</button>
                    </div>
                    {geoResults.length > 0 && (
                      <div className="max-h-28 overflow-auto space-y-1">
                        {geoResults.map((g, i) => (
                          <button key={i} onClick={() => pickGeo(g)} className="w-full text-left p-1.5 rounded-lg hover:bg-muted text-[11px]">
                            <span className="font-mono text-muted-foreground">{g.lat.toFixed(4)}, {g.lng.toFixed(4)}</span> — {g.label}
                          </button>
                        ))}
                      </div>
                    )}
                    <button onClick={savePinLocation} disabled={busy || !picked} className="btn btn-primary w-full">{busy ? 'Saving…' : 'Save Pin Location'}</button>
                  </div>
                )}
              </div>
            </Panel>
          )}

          {(mode === 'add-box' || mode === 'edit-box') && (
            <Panel title={`${mode === 'edit-box' ? 'Edit' : 'Add'} Distribution Box`} onClose={endMode}>
              <div className="text-xs text-muted-foreground mb-2">Click the map to set coordinates, or type them below.</div>
              <div className="space-y-2">
                <Inp label="Name" value={form.name || ''} onChange={v => setForm({ ...form, name: v })} />
                <Inp label="Code" value={form.code || ''} onChange={v => setForm({ ...form, code: v })} />
                <Sel label="Zone" value={form.zone_id || ''} onChange={v => setForm({ ...form, zone_id: v })} options={[{ v: '', l: 'Select zone' }, ...zones.map(z => ({ v: z.id, l: `${z.area_name} / ${z.name}` }))]} />
                <Sel label="Type" value={form.box_type || 'TJ'} onChange={v => setForm({ ...form, box_type: v })} options={['TJ', 'Splitter', 'FAT', 'FDB', 'Closure']} />
                <Inp label="Capacity Ports" value={form.capacity_ports ?? 8} onChange={v => setForm({ ...form, capacity_ports: Number(v) })} type="number" />
                <div className="grid grid-cols-2 gap-2"><Inp label="Latitude" value={form.latitude || ''} onChange={v => setForm({ ...form, latitude: v })} /><Inp label="Longitude" value={form.longitude || ''} onChange={v => setForm({ ...form, longitude: v })} /></div>
                <Inp label="Address" value={form.address || ''} onChange={v => setForm({ ...form, address: v })} />
                <div className="pt-1">
                  <div className="text-xs font-semibold text-muted-foreground mb-1">Find coordinates from address</div>
                  <div className="flex gap-2">
                    <input value={geoQuery} onChange={e => setGeoQuery(e.target.value)} placeholder="Area, street, city…" className="form-control flex-1 min-w-0" />
                    <button onClick={runGeocode} disabled={geoBusy} className="btn btn-outline shrink-0">{geoBusy ? '…' : 'Find'}</button>
                  </div>
                  {geoResults.length > 0 && (
                    <div className="mt-2 max-h-32 overflow-auto space-y-1">
                      {geoResults.map((g, i) => (
                        <button key={i} onClick={() => pickGeo(g)} className="w-full text-left p-1.5 rounded-lg hover:bg-muted text-xs">
                          <span className="font-mono text-muted-foreground">{g.lat.toFixed(5)}, {g.lng.toFixed(5)}</span> — {g.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <Inp label="Notes" value={form.notes || ''} onChange={v => setForm({ ...form, notes: v })} />
                <button onClick={saveBox} disabled={busy} className="w-full mt-2 btn btn-primary">{busy ? 'Saving…' : 'Save box'}</button>
              </div>
            </Panel>
          )}

          {mode === 'delete-box' && (
            <Panel title="Delete Distribution Box" onClose={endMode}>
              <p className="text-sm text-muted-foreground">Delete <b>{form.name}</b>? Subscribers attached to it will be unlinked.</p>
              <div className="flex gap-2 mt-3">
                <button onClick={() => removeBox(form.id)} disabled={busy} className="btn btn-danger flex-1">{busy ? 'Deleting…' : 'Delete'}</button>
                <button onClick={endMode} className="btn btn-outline flex-1">Cancel</button>
              </div>
            </Panel>
          )}

          {(mode === 'add-route' || mode === 'edit-route') && (
            <Panel title={`${mode === 'edit-route' ? 'Edit' : 'Draw'} Fiber Route`} onClose={endMode}>
              <div className="text-xs text-muted-foreground mb-2">
                Click map to add path points ({draftPoints.length} · <b className="font-mono text-foreground">{fmtDist(draftLengthM)}</b>).
              </div>
              <div className="space-y-2">
                <Inp label="Route Name" value={form.name || ''} onChange={v => setForm({ ...form, name: v })} />
                <Sel label="Route type" value={form.route_type || 'FIBER'} onChange={v => setForm({ ...form, route_type: v })} options={['FIBER', 'DROP_FIBER', 'BACKBONE', 'UPLINK']} />
                <Sel label="From Box" value={form.from_box_id || ''} onChange={v => setForm({ ...form, from_box_id: v })} options={[{ v: '', l: 'None' }, ...boxesList.map(b => ({ v: b.id, l: b.name }))]} />
                <Sel label="To Box" value={form.to_box_id || ''} onChange={v => setForm({ ...form, to_box_id: v })} options={[{ v: '', l: 'None' }, ...boxesList.map(b => ({ v: b.id, l: b.name }))]} />
                <Inp label="Notes" value={form.notes || ''} onChange={v => setForm({ ...form, notes: v })} />
                <div className="flex gap-2">
                  <button onClick={() => setDraftPoints(p => p.slice(0, -1))} className="btn btn-outline btn-sm flex-1">Undo point</button>
                  <button onClick={() => setDraftPoints([])} className="btn btn-outline btn-sm flex-1">Clear points</button>
                </div>
                <button onClick={saveRoute} disabled={busy} className="w-full mt-2 btn btn-primary">{busy ? 'Saving…' : 'Save fiber route'}</button>
              </div>
            </Panel>
          )}

          {mode === 'delete-route' && (
            <Panel title="Delete Fiber Route" onClose={endMode}>
              <p className="text-sm text-muted-foreground">Delete <b>{form.name}</b>?</p>
              <div className="flex gap-2 mt-3">
                <button onClick={() => removeRoute(form.id)} disabled={busy} className="btn btn-danger flex-1">{busy ? 'Deleting…' : 'Delete'}</button>
                <button onClick={endMode} className="btn btn-outline flex-1">Cancel</button>
              </div>
            </Panel>
          )}

          {mode === 'trace' && (
            <Panel title="Trace Fiber Line to Subscriber" onClose={endMode}>
              <div className="text-xs text-muted-foreground mb-2">Select a source box and subscriber. Add intermediate points by clicking the map ({draftPoints.length} · <span className="font-mono">{fmtDist(draftLengthM)}</span>).</div>
              <div className="space-y-2">
                <Inp label="Trace name (optional)" value={form.name || ''} onChange={v => setForm({ ...form, name: v })} />
                <Sel label="From Distribution Box" value={form.from_box_id || ''} onChange={v => setForm({ ...form, from_box_id: v })} options={[{ v: '', l: 'Select box' }, ...boxesList.map(b => ({ v: b.id, l: b.name }))]} />
                <Sel label="Subscriber" value={form.subscriber_id || ''} onChange={v => setForm({ ...form, subscriber_id: v })} options={[{ v: '', l: 'Select mapped subscriber' }, ...mappedSubscribers.map((s: any) => ({ v: s.id, l: `${s.full_name} (${s.client_code})` }))]} />
                <div className="flex gap-2">
                  <button onClick={() => setDraftPoints(p => p.slice(0, -1))} className="btn btn-outline btn-sm flex-1">Undo</button>
                  <button onClick={() => setDraftPoints([])} className="btn btn-outline btn-sm flex-1">Clear</button>
                </div>
                <button onClick={traceToSubscriber} disabled={busy} className="btn btn-primary w-full mt-2">{busy ? 'Saving…' : 'Create Trace'}</button>
              </div>
            </Panel>
          )}

          {mode === 'details' && details && (() => {
            const cap = Number(details.box.capacity_ports || 0);
            const used = details.subscribers.length;
            const pct = cap > 0 ? Math.min(100, Math.round((used / cap) * 100)) : 0;
            return (
              <Panel title="Distribution Box Details" onClose={endMode}>
                <div className="text-xs space-y-1.5 mb-3">
                  <div className="font-bold text-sm">{details.box.name} <span className="text-muted-foreground font-mono text-xs">{details.box.code}</span></div>
                  <div className="text-muted-foreground">{[details.box.box_type, `${used}/${cap} ports`, [details.box.zone_name, details.box.area_name].filter(Boolean).join(', ')].filter(Boolean).join(' • ')}</div>
                  {cap > 0 && (
                    <div className="w-full h-2 rounded-full bg-muted overflow-hidden">
                      <div className={`h-full transition-all ${pct >= 100 ? 'bg-danger' : pct >= 80 ? 'bg-warning' : 'bg-primary'}`} style={{ width: `${pct}%` }} />
                    </div>
                  )}
                  <div className="text-muted-foreground">{details.box.address || 'No address'} • <span className="font-mono">{Number(details.box.latitude).toFixed(5)}, {Number(details.box.longitude).toFixed(5)}</span></div>
                  {canWrite && (
                    <div className="flex gap-2 pt-1.5">
                      <button onClick={() => handleBoxAction(details.box.id, 'edit')} className="btn btn-secondary btn-sm inline-flex items-center gap-1"><Pencil className="w-3 h-3" />Edit</button>
                      <button onClick={() => handleBoxAction(details.box.id, 'delete')} className="btn btn-danger btn-sm inline-flex items-center gap-1"><Trash2 className="w-3 h-3" />Delete</button>
                    </div>
                  )}
                </div>
                <h4 className="font-bold text-[11px] uppercase tracking-wide text-muted-foreground mt-3">Subscribers ({used})</h4>
                <div className="max-h-40 overflow-auto mt-1 space-y-1">
                  {used === 0 && <div className="text-xs text-muted-foreground">No subscribers attached</div>}
                  {details.subscribers.map((s: any) => (
                    <Link key={s.id} href={`/subscribers/${encodeURIComponent(s.id)}`} className="text-xs flex justify-between gap-2 p-1.5 rounded-lg bg-muted/40 hover:bg-muted transition-colors">
                      <span className="truncate"><b className="font-medium">{s.full_name}</b> <span className="text-muted-foreground font-mono">{s.client_code}</span></span>
                      <span className="text-[11px] shrink-0">{s.status}</span>
                    </Link>
                  ))}
                </div>
                <h4 className="font-bold text-[11px] uppercase tracking-wide text-muted-foreground mt-3">Downstream Fiber Impact</h4>
                <div className="mt-1 p-2 rounded-lg bg-muted/30 border border-border text-xs space-y-1">
                  <div>Attached subscribers: <b>{used}</b>{cap ? <> / {cap} ports ({pct}%)</> : null}</div>
                  <div>Linked routes: <b>{details.routes.length}</b> {details.routes.length ? `(potentially affected if this box/feed is cut)` : '(no linked route metadata)'}</div>
                  <div>Status: <span className={`badge ${pct >= 100 ? 'badge-danger' : pct >= 80 ? 'badge-warning' : 'badge-success'}`}>{pct >= 100 ? 'Over capacity' : pct >= 80 ? 'High utilization' : 'Healthy'}</span></div>
                </div>
                <h4 className="font-bold text-[11px] uppercase tracking-wide text-muted-foreground mt-3">Linked routes ({details.routes.length})</h4>
                <div className="max-h-32 overflow-auto mt-1 space-y-1">
                  {details.routes.length === 0 && <div className="text-xs text-muted-foreground">No fiber routes linked</div>}
                  {details.routes.map((r: any) => (
                    <div key={r.id} className="text-xs flex justify-between gap-2 p-1.5 rounded-lg bg-muted/40">
                      <span>{r.name}</span>
                      <span className="text-[11px] text-muted-foreground">{r.length_m ? fmtDist(Number(r.length_m)) : r.route_type}</span>
                    </div>
                  ))}
                </div>
              </Panel>
            );
          })()}

          {mode === 'manage' && (
            <Panel title="Areas & Zones" onClose={endMode}>
              <div className="space-y-2 text-xs">
                <div className="flex gap-2">
                  <input value={areaName} onChange={e => setAreaName(e.target.value)} placeholder="New area name" className="form-control flex-1 min-w-0" />
                  <button onClick={saveArea} disabled={busy} className="btn btn-primary btn-sm">Add</button>
                </div>
                <div className="max-h-28 overflow-auto space-y-1">
                  {areas.map(a => (
                    <NameRow key={a.id} name={a.name} testId={`area-${a.id}`} renaming={renaming?.type === 'area' && renaming.id === a.id ? renaming.name : null}
                      onStart={() => setRenaming({ type: 'area', id: a.id, name: a.name })}
                      onChange={v => setRenaming(r => r && { ...r, name: v })} onSave={saveRename} onCancel={() => setRenaming(null)}
                      onDelete={() => removeArea(a.id)} />
                  ))}
                </div>
                <div className="flex gap-2 pt-2 border-t border-border">
                  <input value={zoneName} onChange={e => setZoneName(e.target.value)} placeholder="New zone name" className="form-control flex-1 min-w-0" />
                  <select value={zoneArea} onChange={e => setZoneArea(e.target.value)} className="form-select !w-auto max-w-[130px]"><option value="">Area…</option>{areas.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select>
                  <button onClick={saveZone} disabled={busy} className="btn btn-primary btn-sm">Add</button>
                </div>
                <div className="max-h-28 overflow-auto space-y-1">
                  {zones.map(z => (
                    <NameRow key={z.id} name={z.name} sub={`/ ${z.area_name}`} testId={`zone-${z.id}`} renaming={renaming?.type === 'zone' && renaming.id === z.id ? renaming.name : null}
                      onStart={() => setRenaming({ type: 'zone', id: z.id, name: z.name })}
                      onChange={v => setRenaming(r => r && { ...r, name: v })} onSave={saveRename} onCancel={() => setRenaming(null)}
                      onDelete={() => removeZone(z.id)} />
                  ))}
                </div>
              </div>
            </Panel>
          )}

          {mode === 'import' && (
            <Panel title="Import Topology (GeoJSON)" onClose={endMode}>
              <div className="space-y-2">
                <div className="text-xs text-muted-foreground">Upload the GeoJSON exported from /gis, or paste a FeatureCollection below. Point features become boxes; LineString features become routes. Use <code className="font-mono">code</code>, <code className="font-mono">zone_id</code>, <code className="font-mono">from_code</code> and <code className="font-mono">to_code</code> properties to link records.</div>
                <input type="file" accept=".geojson,.json,application/json" onChange={e => onImportFile(e.target.files?.[0])} className="w-full text-xs text-muted-foreground" />
                <textarea value={importText} onChange={e => setImportText(e.target.value)} rows={8} placeholder='{"type":"FeatureCollection","features":[]}' className="form-control w-full font-mono text-xs" />
                <button onClick={runImport} disabled={busy || !importText.trim()} className="w-full btn btn-primary disabled:opacity-50">{busy ? 'Importing…' : 'Import features'}</button>
                {importResult && (
                  <div className="p-2 rounded-lg bg-muted/50 text-xs space-y-1">
                    <div>Created: <b>{importResult.created.boxes}</b> boxes, <b>{importResult.created.routes}</b> routes; skipped: {importResult.skipped}</div>
                    {importResult.errors?.length > 0 && <div className="text-danger">{importResult.errors.length} row(s) failed: {importResult.errors.slice(0, 3).map((e: any) => `#${e.index + 1} ${e.message}`).join('; ')}</div>}
                  </div>
                )}
              </div>
            </Panel>
          )}

          {mode === 'audit' && (
            <Panel title="Topology Audit Log" onClose={endMode}>
              <div className="text-xs text-muted-foreground mb-2">Most recent topology changes across areas, zones, boxes and routes.</div>
              <div className="max-h-[420px] overflow-auto space-y-1">
                {auditRows.length === 0 && <div className="text-xs text-muted-foreground">No changes recorded yet.</div>}
                {auditRows.map(a => (
                  <div key={a.id} className="p-2 rounded-lg bg-muted/40 text-xs space-y-0.5">
                    <div className="flex justify-between gap-2">
                      <span className="font-semibold">{a.action} · {a.entity_type}</span>
                      <span className="text-muted-foreground shrink-0">{new Date(a.created_at).toLocaleString()}</span>
                    </div>
                    <div className="text-muted-foreground truncate">{a.actor_email || a.actor_id || 'system'} — {a.entity_id}</div>
                    <div className="font-mono text-[11px] truncate">{JSON.stringify(a.details)}</div>
                  </div>
                ))}
              </div>
            </Panel>
          )}

          {mode === 'trash' && (
            <Panel title="Deleted Topology (Trash)" onClose={endMode}>
              <div className="text-xs text-muted-foreground mb-2">Deleted items keep their relationships and can be restored by an admin/NOC user.</div>
              <div className="max-h-[420px] overflow-auto space-y-1">
                {trashRows.length === 0 && <div className="text-xs text-muted-foreground">Trash is empty.</div>}
                {trashRows.map(t => (
                  <div key={t.id} className="flex items-center justify-between gap-2 p-2 rounded-lg bg-muted/40 text-xs">
                    <div className="min-w-0">
                      <div className="font-semibold">{t.entity_type}: {t.name || t.entity_id}</div>
                      <div className="text-muted-foreground">Deleted {new Date(t.deleted_at).toLocaleString()} by {t.deleted_by || 'unknown'}</div>
                    </div>
                    {canWrite && <button onClick={() => restoreTrash(t.id)} disabled={busy} className="btn btn-primary btn-sm shrink-0">Restore</button>}
                  </div>
                ))}
              </div>
            </Panel>
          )}

          {mode === 'none' && (
            <>
              <div className="card p-3">
                <h3 className="font-bold text-sm mb-2 flex items-center gap-2"><Box className="w-4 h-4 text-primary" />Distribution boxes <span className="text-xs font-normal text-muted-foreground">({boxesList.length})</span></h3>
                <div className="max-h-48 overflow-auto space-y-1">
                  {boxesList.length === 0 && <div className="text-xs text-muted-foreground">None yet — use “Add distribution box”.</div>}
                  {boxesList.map(b => {
                    const count = Number(b.subscriber_count || 0);
                    const cap = Number(b.capacity_ports || 0);
                    const high = cap > 0 && count / cap >= 0.8;
                    const meta = [b.box_type, `${count}/${cap} ports`, b.zone_name].filter(Boolean).join(' • ');
                    return (
                      <div key={b.id} data-box-row={b.id} className="flex items-center justify-between gap-2 p-2 rounded-lg bg-muted/40 text-xs">
                        <button className="text-left flex-1 min-w-0" onClick={() => { if (b.latitude && b.longitude) flyTo(+b.latitude, +b.longitude, 17); void handleBoxAction(b.id, 'details'); }}>
                          <div className="font-semibold truncate flex items-center gap-1.5">
                            {b.name}
                            {high && <span className="badge badge-warning !py-0 !px-1 !text-[9px]">{Math.round((count / cap) * 100)}%</span>}
                          </div>
                          <div className="text-[11px] text-muted-foreground truncate">{meta}</div>
                        </button>
                        {canWrite && (
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button onClick={() => handleBoxAction(b.id, 'edit')} className="text-primary p-1 rounded hover:bg-muted" title="Edit" aria-label={`Edit ${b.name}`}><Pencil className="w-3.5 h-3.5" /></button>
                            <button onClick={() => handleBoxAction(b.id, 'delete')} className="text-danger p-1 rounded hover:bg-danger/10" title="Delete" aria-label={`Delete ${b.name}`}><Trash2 className="w-3.5 h-3.5" /></button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
              <div className="card p-3">
                <h3 className="font-bold text-sm mb-2 flex items-center gap-2"><Route className="w-4 h-4 text-teal" />Fiber routes <span className="text-xs font-normal text-muted-foreground">({routesList.length})</span></h3>
                <div className="max-h-40 overflow-auto space-y-1">
                  {routesList.length === 0 && <div className="text-xs text-muted-foreground">None yet — use “Draw Route” or trace a subscriber.</div>}
                  {routesList.map((r: any) => (
                    <div key={r.id} className="flex items-center justify-between gap-2 p-2 rounded-lg bg-muted/40 text-xs">
                      <button className="text-left flex-1 min-w-0" onClick={() => openEditRoute(r)}>
                        <div className="font-semibold truncate">{r.name}</div>
                        <div className="text-[11px] text-muted-foreground">{[r.route_type, r.length_m ? fmtDist(Number(r.length_m)) : null].filter(Boolean).join(' • ')}</div>
                      </button>
                      {canWrite && (
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button onClick={() => openEditRoute(r)} className="text-primary p-1 rounded hover:bg-muted" title="Edit" aria-label={`Edit ${r.name}`}><Pencil className="w-3.5 h-3.5" /></button>
                          <button onClick={() => { setForm({ id: r.id, name: r.name }); setMode('delete-route'); }} className="text-danger p-1 rounded hover:bg-danger/10" title="Delete" aria-label={`Delete ${r.name}`}><Trash2 className="w-3.5 h-3.5" /></button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
      <ConfirmDialog open={!!confirmAction} title={confirmAction?.title || 'Confirm'} message={confirmAction?.message} tone="danger" confirmLabel="Confirm" onConfirm={() => { const a=confirmAction; setConfirmAction(null); a?.onConfirm(); }} onCancel={() => setConfirmAction(null)} />
    </div>
  );
}

function NameRow({ name, sub, renaming, testId, onStart, onChange, onSave, onCancel, onDelete }: {
  name: string; sub?: string; renaming: string | null; testId: string; onStart: () => void; onChange: (v: string) => void;
  onSave: () => void; onCancel: () => void; onDelete: () => void;
}) {
  if (renaming !== null) return (
    <div data-name-row={testId} className="flex items-center gap-1 p-1 rounded-lg bg-muted/40">
      <input autoFocus value={renaming} onChange={e => onChange(e.target.value)} className="form-control flex-1 min-w-0 !h-7 !text-xs" />
      <button onClick={onSave} className="btn btn-primary btn-sm">Save</button>
      <button onClick={onCancel} className="btn btn-outline btn-sm">Cancel</button>
    </div>
  );
  return (
    <div data-name-row={testId} className="flex items-center justify-between p-1.5 rounded-lg bg-muted/40">
      <span className="min-w-0 truncate">{name} {sub && <span className="text-xs text-muted-foreground">{sub}</span>}</span>
      <span className="flex gap-2 shrink-0">
        <button onClick={onStart} className="text-primary hover:text-primary/70" title="Rename" aria-label={`Rename ${name}`}><Pencil className="w-3.5 h-3.5" /></button>
        <button onClick={onDelete} className="text-danger hover:text-danger/80" title="Delete" aria-label={`Delete ${name}`}><Trash2 className="w-3.5 h-3.5" /></button>
      </span>
    </div>
  );
}
function Kpi({ icon, label, value, hint, tone = 'primary' }: { icon: React.ReactNode; label: string; value: React.ReactNode; hint: string; tone?: string }) {
  return <div className={`dash-stat dash-stat-${tone}`}><span className="dash-stat-icon">{icon}</span><span className="dash-stat-body"><span className="dash-stat-label">{label}</span><span className="dash-stat-value">{value}</span><span className="dash-stat-hint">{hint}</span></span></div>;
}
function Chk({ label, checked, onChange, color }: { label: string; checked: boolean; onChange: (v: boolean) => void; color: string }) {
  return <label className="flex items-center gap-2 cursor-pointer"><input type="checkbox" checked={!!checked} onChange={e => onChange(e.target.checked)} className="accent-primary" /><span className={`w-2.5 h-2.5 rounded ${color} inline-block`} />{label}</label>;
}
function Panel({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return <div className="card p-3"><div className="flex items-center justify-between mb-3"><h3 className="font-bold text-sm">{title}</h3><button onClick={onClose} className="p-1 rounded hover:bg-muted" aria-label="Close panel"><X className="w-4 h-4" /></button></div>{children}</div>;
}
function Inp({ label, value, onChange, type = 'text' }: { label: string; value: any; onChange: (v: string) => void; type?: string }) {
  return <label className="block"><div className="text-xs font-semibold text-muted-foreground mb-1">{label}</div><input type={type} value={value} onChange={e => onChange(e.target.value)} className="form-control w-full" /></label>;
}
function Sel({ label, value, onChange, options }: { label: string; value: any; onChange: (v: string) => void; options: any[] }) {
  return <label className="block"><div className="text-xs font-semibold text-muted-foreground mb-1">{label}</div><select value={value} onChange={e => onChange(e.target.value)} className="form-select w-full">{options.map((o: any) => <option key={o.v} value={o.v}>{o.l}</option>)}</select></label>;
}
