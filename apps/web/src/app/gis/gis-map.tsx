'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import type { Map as MapLibreMap, Marker as MapLibreMarker, GeoJSONSource } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';

// Single MapLibre map for the whole workbench. One locally hosted style carries
// both basemaps: Esri imagery plus the same OpenFreeMap vector layers the
// streets view uses, so satellite labels have street-view typography/density.
// Point these at internal/self-hosted endpoints for air-gapped deployments.
const BASEMAP_STYLE = process.env.NEXT_PUBLIC_GIS_BASEMAP_STYLE_URL || '/gis-basemap.json';
const SATELLITE_TILE_OVERRIDE = process.env.NEXT_PUBLIC_GIS_SATELLITE_TILE_URL;
const VECTOR_TILE_OVERRIDE = process.env.NEXT_PUBLIC_GIS_VECTOR_TILE_URL;
const DEFAULT_CENTER: [number, number] = [23.8103, 90.4125];
const parseCenter = (): [number, number] => {
  const raw = process.env.NEXT_PUBLIC_GIS_CENTER;
  if (!raw) return DEFAULT_CENTER;
  const [lat, lng] = raw.split(',').map(Number);
  return Number.isFinite(lat) && Number.isFinite(lng) ? [lat, lng] : DEFAULT_CENTER;
};

const STREET_TEXT = '#374151';
const STREET_HALO = 'rgba(255,255,255,0.95)';
const SAT_TEXT = '#ffffff';
const SAT_HALO = 'rgba(0,0,0,0.85)';

const esc = (v: any) => String(v ?? '').replace(/[&<>"']/g, c => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c] as string));
const actionBtn = (bg: string, label: string, action: string) =>
  `<button data-map-action="${action}" style="background:${bg};color:#fff;border:0;border-radius:6px;padding:4px 8px;font-size:11px;font-weight:600;cursor:pointer;margin-right:6px">${label}</button>`;
const linkBtn = (bg: string, label: string, href: string) =>
  `<a href="${esc(href)}" style="display:inline-block;background:${bg};color:#fff;text-decoration:none;border-radius:6px;padding:4px 8px;font-size:11px;font-weight:600;margin-right:6px">${label}</a>`;

export type GisMapStyle = 'streets' | 'satellite';

export interface GisMapProps {
  data: any;
  onPick?: (lat: number, lng: number) => void;
  draftLine?: [number, number][];
  draftColor?: string;
  pickedPoint?: { lat: number; lng: number } | null;
  layers?: Record<string, boolean>;
  focus?: { lat: number; lng: number; zoom?: number; key: number } | null;
  fitKey?: number;
  locateKey?: number;
  selectedBoxId?: string | null;
  selectedRouteId?: string | null;
  mapStyle?: GisMapStyle;
  satelliteLabels?: boolean;
  readOnly?: boolean;
  heatmap?: boolean;
  clustering?: boolean;
  liveSessions?: any[];
  onBoundsChange?: (bbox: [number, number, number, number]) => void;
  onBoxMove?: (id: string, lat: number, lng: number) => void;
  onBoxAction?: (id: string, action: 'details' | 'edit' | 'delete') => void;
  onSubscriberAction?: (id: string, action: 'trace') => void;
  onRouteAction?: (id: string, action: 'edit' | 'delete') => void;
  onLocateError?: () => void;
}

const EMPTY_FC = { type: 'FeatureCollection', features: [] } as any;

/** Topology layers are added once the style loads, above the basemap labels. */
function addTopologyLayers(map: MapLibreMap, clustering: boolean) {
  map.addSource('gis-subscribers-src', {
    type: 'geojson',
    data: EMPTY_FC,
    cluster: clustering,
    clusterMaxZoom: 15,
    clusterRadius: 44,
  });
  map.addSource('gis-routes-src', { type: 'geojson', data: EMPTY_FC });
  map.addSource('gis-heat-src', { type: 'geojson', data: EMPTY_FC });
  map.addSource('gis-draft-src', { type: 'geojson', data: EMPTY_FC });
  map.addSource('gis-draft-pts-src', { type: 'geojson', data: EMPTY_FC });

  map.addLayer({
    id: 'gis-heat', type: 'heatmap', source: 'gis-heat-src', layout: { visibility: 'none' },
    paint: {
      'heatmap-weight': ['get', 'weight'],
      'heatmap-intensity': 1,
      'heatmap-radius': 24,
      'heatmap-opacity': 0.75,
      'heatmap-color': ['interpolate', ['linear'], ['heatmap-density'],
        0, 'rgba(0,0,0,0)', 0.2, '#22c55e', 0.5, '#f59e0b', 0.9, '#ef4444'],
    },
  });
  map.addLayer({
    id: 'gis-routes', type: 'line', source: 'gis-routes-src',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': [
        'case',
        ['==', ['get', '_selected'], 1], '#a855f7',
        ['match', ['get', 'route_type'],
          'BACKBONE', '#6366f1',
          'UPLINK', '#f97316',
          'DROP_FIBER', '#10b981',
          '#06b6d4'],
      ],
      'line-width': [
        'case',
        ['==', ['get', '_selected'], 1], 6,
        ['match', ['get', 'route_type'], 'BACKBONE', 5, 'UPLINK', 4.5, 'DROP_FIBER', 2.5, 3.5],
      ],
      'line-opacity': 0.9,
    },
  });
  map.addLayer({
    id: 'gis-draft', type: 'line', source: 'gis-draft-src',
    paint: { 'line-color': '#f59e0b', 'line-width': 3.5, 'line-dasharray': [2, 2] },
  });
  map.addLayer({
    id: 'gis-draft-pts', type: 'circle', source: 'gis-draft-pts-src',
    paint: {
      'circle-radius': 5,
      'circle-color': '#f59e0b',
      'circle-stroke-width': 2,
      'circle-stroke-color': '#fff',
    },
  });
  map.addLayer({
    id: 'gis-subscriber-clusters', type: 'circle', source: 'gis-subscribers-src',
    filter: ['has', 'point_count'],
    paint: {
      'circle-color': ['step', ['get', 'point_count'], '#0ea5e9', 15, '#14b8a6', 50, '#8b5cf6'],
      'circle-radius': ['step', ['get', 'point_count'], 16, 15, 20, 50, 26],
      'circle-stroke-width': 2.5,
      'circle-stroke-color': '#ffffff',
      'circle-opacity': 0.92,
    },
  });
  map.addLayer({
    id: 'gis-subscriber-cluster-count', type: 'symbol', source: 'gis-subscribers-src',
    filter: ['has', 'point_count'],
    layout: {
      'text-field': ['get', 'point_count_abbreviated'],
      'text-font': ['Noto Sans Bold'],
      'text-size': 12,
    },
    paint: { 'text-color': '#ffffff' },
  });
  map.addLayer({
    id: 'gis-subscribers', type: 'circle', source: 'gis-subscribers-src',
    filter: ['!', ['has', 'point_count']],
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 5, 16, 7],
      'circle-stroke-width': 2,
      'circle-stroke-color': '#fff',
      'circle-color': ['match', ['get', 'status'], 'ACTIVE', '#22c55e', 'SUSPENDED', '#ef4444', '#f59e0b'],
    },
  });
}

function popupWithActions(map: MapLibreMap, lngLat: [number, number], html: string, handlers: Record<string, () => void>) {
  const el = document.createElement('div');
  el.innerHTML = html;
  for (const [action, fn] of Object.entries(handlers)) {
    el.querySelectorAll(`[data-map-action="${action}"]`).forEach(btn =>
      btn.addEventListener('click', (e) => { e.stopPropagation(); fn(); }));
  }
  new maplibregl.Popup({ maxWidth: '300px' }).setLngLat(lngLat).setDOMContent(el).addTo(map);
}

function boxColor(selected: boolean, count: number, cap: number) {
  if (selected) return { bg: '#8b5cf6', ring: 'rgba(139,92,246,.38)' };
  if (cap > 0) {
    const pct = count / cap;
    if (pct >= 1) return { bg: '#ef4444', ring: 'rgba(239,68,68,.38)' };
    if (pct >= 0.8) return { bg: '#f59e0b', ring: 'rgba(245,158,11,.38)' };
  }
  return { bg: '#2563eb', ring: 'rgba(37,99,235,.35)' };
}

export default function GisMap(props: GisMapProps) {
  const {
    data, draftLine, draftColor = '#f59e0b', pickedPoint, layers, focus, fitKey, locateKey,
    selectedBoxId, selectedRouteId, mapStyle = 'satellite', satelliteLabels = true,
    heatmap, clustering = true, liveSessions,
  } = props;
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const boxMarkersRef = useRef<{ id: string; marker: MapLibreMarker }[]>([]);
  const liveMarkersRef = useRef<MapLibreMarker[]>([]);
  const pickMarkerRef = useRef<MapLibreMarker | null>(null);
  const initialFitDoneRef = useRef(false);
  const propsRef = useRef(props);
  propsRef.current = props;
  const [ready, setReady] = useState(false);
  const [tilesLoading, setTilesLoading] = useState(true);
  const [tileError, setTileError] = useState<string | null>(null);
  const center = useMemo(parseCenter, []);

  const shown = (key: string) => layers?.[key] !== false;
  const boxes: any[] = shown('boxes') ? (data?.boxes?.features || []) : [];
  const subs: any[] = (data?.subscribers?.features || []).filter((f: any) => {
    const s = f.properties?.status;
    if (s === 'ACTIVE') return shown('status_active');
    if (s === 'SUSPENDED') return shown('status_suspended');
    return shown('status_other');
  });
  const routes: any[] = shown('routes') ? (data?.fiberRoutes?.features || []) : [];

  const fitPoints = useMemo<[number, number][]>(() => {
    const pts: [number, number][] = [];
    const coord = (g: any): [number, number] | null => {
      const c = g?.coordinates;
      return Array.isArray(c) && c.length >= 2 && Number.isFinite(Number(c[0])) && Number.isFinite(Number(c[1])) ? [Number(c[1]), Number(c[0])] : null;
    };
    for (const f of data?.boxes?.features || []) { const pt = coord(f.geometry); if (pt) pts.push(pt); }
    for (const f of data?.subscribers?.features || []) { const pt = coord(f.geometry); if (pt) pts.push(pt); }
    for (const f of data?.fiberRoutes?.features || []) {
      for (const c of (f.geometry?.coordinates || [])) {
        if (Array.isArray(c) && c.length >= 2 && Number.isFinite(Number(c[0])) && Number.isFinite(Number(c[1]))) pts.push([Number(c[1]), Number(c[0])]);
      }
    }
    return pts;
  }, [data]);
  const fitPointsRef = useRef(fitPoints);
  fitPointsRef.current = fitPoints;

  // ----- create the map once -----
  useEffect(() => {
    let map: MapLibreMap | null = null;
    let cancelled = false;
    (async () => {
      let style: any = BASEMAP_STYLE;
      try {
        const res = await fetch(BASEMAP_STYLE);
        if (res.ok) {
          style = await res.json();
          if (SATELLITE_TILE_OVERRIDE && style.sources?.['gis-satellite'])
            style.sources['gis-satellite'].tiles = [SATELLITE_TILE_OVERRIDE];
          if (VECTOR_TILE_OVERRIDE && style.sources?.openmaptiles)
            style.sources.openmaptiles.url = VECTOR_TILE_OVERRIDE;
        }
      } catch {}
      if (cancelled || !containerRef.current) return;

      map = new maplibregl.Map({
        container: containerRef.current,
        style,
        center: [center[1], center[0]],
        zoom: 12,
        maxZoom: 21,
      });
      mapRef.current = map;
      (window as any).__gisMap = map; // read-only E2E/debug handle
      map.addControl(new maplibregl.FullscreenControl(), 'bottom-right');
      map.addControl(new maplibregl.NavigationControl({ showCompass: true }), 'bottom-right');
      const geoControl = new maplibregl.GeolocateControl({
        positionOptions: { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 },
        trackUserLocation: false,
        showUserLocation: true,
        showAccuracyCircle: true,
        fitBoundsOptions: { maxZoom: 15, padding: 40 },
      });
      map.addControl(geoControl, 'bottom-right');
      geoControl.on('error', () => { /* denied/unavailable: fallback centre stays */ });

      let initialized = false;
      const initialize = () => {
        if (cancelled || initialized || !map) return;
        initialized = true;
        const m = map;
        addTopologyLayers(m, !!propsRef.current.clustering);

        m.on('dataloading', () => { if (!cancelled) setTilesLoading(true); });
        m.on('idle', () => { if (!cancelled) setTilesLoading(false); });
        m.on('error', (ev: any) => {
          const msg = String(ev?.error?.message || '');
          if (!cancelled && /tile|source|fetch|network/i.test(msg)) {
            setTileError('Some map tiles could not be loaded. Switch basemap or check connectivity.');
          }
        });

        m.on('moveend', () => {
          const b = m.getBounds();
          propsRef.current.onBoundsChange?.([
            +b.getWest().toFixed(4), +b.getSouth().toFixed(4),
            +b.getEast().toFixed(4), +b.getNorth().toFixed(4),
          ]);
        });
        m.on('click', (e) => {
          const p = propsRef.current;
          if (!p.onPick) return;
          if (m.queryRenderedFeatures(e.point, { layers: ['gis-routes', 'gis-subscribers', 'gis-subscriber-clusters'] }).length) return;
          p.onPick(e.lngLat.lat, e.lngLat.lng);
        });

        // Click cluster to expand smoothly
        m.on('click', 'gis-subscriber-clusters', async (e: any) => {
          const f = e.features?.[0];
          const clusterId = f?.properties?.cluster_id;
          const src = m.getSource('gis-subscribers-src') as GeoJSONSource | undefined;
          if (!src || clusterId == null) return;
          try {
            const zoom = await src.getClusterExpansionZoom(Number(clusterId));
            m.easeTo({ center: (f.geometry as any).coordinates, zoom: Math.min(zoom + 0.5, 19), duration: 450 });
          } catch {}
        });

        m.on('click', 'gis-routes', (e: any) => {
          const f = e.features?.[0]; if (!f) return;
          const p = f.properties || {}; const id = String(p.id);
          const cur = propsRef.current;
          const actions: Record<string, () => void> = {};
          let buttons = '';
          if (cur.onRouteAction && !cur.readOnly) {
            buttons = `<div style="margin-top:8px">${actionBtn('#7c3aed', 'Edit', 'edit')}${actionBtn('#dc2626', 'Delete', 'delete')}</div>`;
            actions.edit = () => cur.onRouteAction?.(id, 'edit');
            actions.delete = () => cur.onRouteAction?.(id, 'delete');
          }
          popupWithActions(m, [e.lngLat.lng, e.lngLat.lat],
            `<div style="min-width:190px;font-size:12px;line-height:1.45"><b>${esc(p.name)}</b><br />${esc(p.from_box_name || '?')} → ${esc(p.to_box_name || '?')}<br />${esc(p.route_type)}${p.length_m ? ` • ${(Number(p.length_m) / 1000).toFixed(2)} km` : ''}${buttons}</div>`, actions);
        });

        m.on('click', 'gis-subscribers', (e: any) => {
          const f = e.features?.[0]; if (!f) return;
          const p = f.properties || {}; const id = String(p.id);
          const cur = propsRef.current;
          const actions: Record<string, () => void> = {};
          let btns = `<div style="margin-top:8px;display:flex;flex-wrap:wrap;gap:4px">${linkBtn('#0f766e', 'Open 360°', `/subscribers/${encodeURIComponent(id)}`)}`;
          if (cur.onSubscriberAction && !cur.readOnly) {
            btns += actionBtn('#0891b2', 'Trace fiber', 'trace');
            actions.trace = () => cur.onSubscriberAction?.(id, 'trace');
          }
          btns += '</div>';
          const due = Number(p.current_due || 0);
          popupWithActions(m, [e.lngLat.lng, e.lngLat.lat],
            `<div style="min-width:205px;font-size:12px;line-height:1.45"><b>${esc(p.full_name)}</b><br /><span style="opacity:.75">${esc(p.client_code)}${p.username ? ` • ${esc(p.username)}` : ''}</span><br />${esc(p.connection_type || '-')} • <b>${esc(p.status)}</b>${p.package_name ? `<br />Plan: ${esc(p.package_name)}` : ''}${due > 0 ? `<br />Due: <b>৳${due.toFixed(2)}</b>` : ''}${p.expiry_date ? `<br />Expiry: ${esc(String(p.expiry_date).slice(0, 10))}` : ''}<br />Box: ${esc(p.distribution_box_name || '-')}${btns}</div>`, actions);
        });

        for (const layer of ['gis-routes', 'gis-subscribers', 'gis-subscriber-clusters']) {
          m.on('mouseenter', layer, () => { m.getCanvas().style.cursor = 'pointer'; });
          m.on('mouseleave', layer, () => { m.getCanvas().style.cursor = propsRef.current.onPick ? 'crosshair' : ''; });
        }
        setReady(true);
      };
      map.on('style.load', initialize);
      map.on('load', () => {
        if (cancelled || !map) return;
        // Only trigger geolocation when there's no focus target and no mapped topology to fit.
        if (!propsRef.current.focus && !fitPointsRef.current.length) {
          try { void (geoControl.trigger() as any)?.catch?.(() => {}); } catch {}
        }
      });
      if (map.isStyleLoaded()) initialize();
    })();
    return () => {
      cancelled = true;
      pickMarkerRef.current?.remove(); pickMarkerRef.current = null;
      boxMarkersRef.current.forEach(({ marker }) => marker.remove());
      liveMarkersRef.current.forEach(marker => marker.remove());
      boxMarkersRef.current = []; liveMarkersRef.current = [];
      if (map) { try { map.remove(); } catch {} }
      mapRef.current = null;
      delete (window as any).__gisMap;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Crosshair cursor when picking points
  useEffect(() => {
    const map = mapRef.current; if (!map || !ready) return;
    map.getCanvas().style.cursor = props.onPick ? 'crosshair' : '';
  }, [ready, !!props.onPick]); // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-fit once when real topology arrives (if user hasn't focused elsewhere)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || initialFitDoneRef.current || focus || !fitPoints.length) return;
    initialFitDoneRef.current = true;
    const lngs = fitPoints.map(p => p[1]), lats = fitPoints.map(p => p[0]);
    const minLng = Math.min(...lngs), maxLng = Math.max(...lngs);
    const minLat = Math.min(...lats), maxLat = Math.max(...lats);
    if (minLng === maxLng && minLat === maxLat) {
      map.flyTo({ center: [minLng, minLat], zoom: 15, duration: 500 });
    } else {
      map.fitBounds([[minLng, minLat], [maxLng, maxLat]], { padding: 64, maxZoom: 16, duration: 500 });
    }
  }, [ready, fitPoints, focus]);

  // ----- basemap + label visibility -----
  useEffect(() => {
    const map = mapRef.current; if (!map || !ready) return;
    setTileError(null);
    const meta: any = map.getStyle()?.metadata || {};
    const streets = mapStyle === 'streets';
    const setVis = (id: string, visible: boolean) => {
      if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', visible ? 'visible' : 'none');
    };
    for (const id of meta.streetLayers || []) setVis(id, streets);
    setVis(meta.satelliteLayer, !streets);
    if (map.getLayer('background')) {
      map.setPaintProperty('background', 'background-color', streets ? '#f8f4f0' : '#0f172a');
    }
    const showLabels = streets || satelliteLabels;
    for (const id of meta.labelLayers || []) {
      if (!map.getLayer(id)) continue;
      setVis(id, showLabels);
      if (map.getPaintProperty(id, 'text-color') !== undefined) map.setPaintProperty(id, 'text-color', streets ? STREET_TEXT : SAT_TEXT);
      if (map.getPaintProperty(id, 'text-halo-color') !== undefined) map.setPaintProperty(id, 'text-halo-color', streets ? STREET_HALO : SAT_HALO);
    }
  }, [ready, mapStyle, satelliteLabels]);

  // ----- topology source data (filtered before clustering so cluster counts are exact) -----
  useEffect(() => {
    const map = mapRef.current; if (!map || !ready) return;
    const setData = (id: string, fc: any) => (map.getSource(id) as GeoJSONSource | undefined)?.setData(fc);
    setData('gis-subscribers-src', { type: 'FeatureCollection', features: subs });
    setData('gis-routes-src', {
      type: 'FeatureCollection',
      features: routes.map((f: any) => ({
        ...f,
        properties: { ...f.properties, _selected: selectedRouteId && f.properties?.id === selectedRouteId ? 1 : 0 },
      })),
    });
    setData('gis-heat-src', {
      type: 'FeatureCollection',
      features: subs.map((f: any) => ({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [f.geometry.coordinates[0], f.geometry.coordinates[1]] },
        properties: { weight: 0.8 },
      })),
    });
  }, [ready, data, layers, selectedRouteId]); // eslint-disable-line react-hooks/exhaustive-deps

  // ----- layer visibility -----
  useEffect(() => {
    const map = mapRef.current; if (!map || !ready) return;
    const setVis = (id: string, visible: boolean) => {
      if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', visible ? 'visible' : 'none');
    };
    setVis('gis-routes', shown('routes'));
    setVis('gis-heat', !!heatmap);
    setVis('gis-subscriber-clusters', !!clustering);
    setVis('gis-subscriber-cluster-count', !!clustering);
    map.setFilter('gis-subscribers', ['!', ['has', 'point_count']]);
  }, [ready, layers, heatmap, clustering]); // eslint-disable-line react-hooks/exhaustive-deps

  // ----- draft route / trace / measure line + vertices -----
  useEffect(() => {
    const map = mapRef.current; if (!map || !ready) return;
    const lineSrc = map.getSource('gis-draft-src') as GeoJSONSource | undefined;
    const ptsSrc = map.getSource('gis-draft-pts-src') as GeoJSONSource | undefined;
    if (map.getLayer('gis-draft')) map.setPaintProperty('gis-draft', 'line-color', draftColor);
    if (map.getLayer('gis-draft-pts')) map.setPaintProperty('gis-draft-pts', 'circle-color', draftColor);
    lineSrc?.setData(draftLine && draftLine.length >= 2
      ? { type: 'Feature', geometry: { type: 'LineString', coordinates: draftLine.map(([lat, lng]) => [lng, lat]) }, properties: {} }
      : EMPTY_FC);
    ptsSrc?.setData(draftLine && draftLine.length
      ? { type: 'FeatureCollection', features: draftLine.map(([lat, lng]) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [lng, lat] }, properties: {} })) }
      : EMPTY_FC);
  }, [ready, draftLine, draftColor]);

  // ----- temporary picked-point marker (add/edit box, pin subscriber) -----
  useEffect(() => {
    const map = mapRef.current; if (!map || !ready) return;
    pickMarkerRef.current?.remove();
    pickMarkerRef.current = null;
    if (!pickedPoint || !Number.isFinite(pickedPoint.lat) || !Number.isFinite(pickedPoint.lng)) return;
    const el = document.createElement('div');
    el.innerHTML = '<div style="width:18px;height:18px;border-radius:50%;background:#f97316;border:3px solid #fff;box-shadow:0 0 0 4px rgba(249,115,22,.35)"></div>';
    pickMarkerRef.current = new maplibregl.Marker({ element: el }).setLngLat([pickedPoint.lng, pickedPoint.lat]).addTo(map);
  }, [ready, pickedPoint]);

  // ----- box markers (draggable, utilization-colored) -----
  useEffect(() => {
    const map = mapRef.current; if (!map || !ready) return;
    boxMarkersRef.current.forEach(({ marker }) => marker.remove());
    boxMarkersRef.current = [];
    for (const f of boxes) {
      const [lng, lat] = f.geometry.coordinates;
      const p = f.properties || {}; const id = String(p.id);
      const count = Number(p.subscriber_count || 0);
      const cap = Number(p.capacity_ports || 0);
      const selected = selectedBoxId === p.id;
      const { bg, ring } = boxColor(selected, count, cap);
      const size = selected ? 26 : 20;
      const utilLabel = cap > 0 ? `${count}/${cap}` : '';
      const el = document.createElement('div');
      el.className = 'gis-box-marker';
      el.title = `${p.name || 'Box'}${utilLabel ? ` (${utilLabel} ports)` : ''}`;
      el.innerHTML = `<div data-box-id="${esc(id)}" style="position:relative;width:${size}px;height:${size}px;border-radius:6px;background:${bg};border:2px solid #fff;box-shadow:0 0 0 3px ${ring};display:flex;align-items:center;justify-content:center;color:#fff;font-size:9px;font-weight:700">${esc(String(p.box_type || 'B').slice(0, 1))}</div>`;
      const marker = new maplibregl.Marker({
        element: el,
        draggable: !!propsRef.current.onBoxMove && !propsRef.current.readOnly,
      }).setLngLat([lng, lat]).addTo(map);

      const content = document.createElement('div');
      const canEdit = propsRef.current.onBoxAction && !propsRef.current.readOnly;
      const pct = cap > 0 ? Math.min(100, Math.round((count / cap) * 100)) : 0;
      content.innerHTML = `<div style="min-width:200px;font-size:12px;line-height:1.45"><b>${esc(p.name)}</b> ${p.code ? `(${esc(p.code)})` : ''}<br />Type: ${esc(p.box_type)} • Ports: <b>${count}/${cap}</b>${cap > 0 ? ` (${pct}%)` : ''}<br />${esc([p.zone_name, p.area_name].filter(Boolean).join(', ') || 'Unassigned zone')}${canEdit ? `<div style="display:flex;gap:4px;margin-top:8px;flex-wrap:wrap">${actionBtn('#2563eb', 'Details', 'details')}${actionBtn('#7c3aed', 'Edit', 'edit')}${actionBtn('#dc2626', 'Delete', 'delete')}</div>` : `<div style="margin-top:8px">${actionBtn('#2563eb', 'Details', 'details')}</div>`}</div>`;
      for (const action of ['details', 'edit', 'delete']) {
        content.querySelectorAll(`[data-map-action="${action}"]`).forEach(btn =>
          btn.addEventListener('click', (e) => { e.stopPropagation(); propsRef.current.onBoxAction?.(id, action as any); }));
      }
      marker.setPopup(new maplibregl.Popup({ maxWidth: '280px' }).setDOMContent(content));
      marker.on('dragend', () => {
        const ll = marker.getLngLat();
        propsRef.current.onBoxMove?.(id, ll.lat, ll.lng);
      });
      boxMarkersRef.current.push({ id, marker });
    }
  }, [ready, data, layers, selectedBoxId]); // eslint-disable-line react-hooks/exhaustive-deps

  // ----- live session markers -----
  useEffect(() => {
    const map = mapRef.current; if (!map || !ready) return;
    liveMarkersRef.current.forEach(marker => marker.remove());
    liveMarkersRef.current = [];
    if (!shown('live')) return;
    for (const s of liveSessions || []) {
      const el = document.createElement('div');
      el.className = 'gis-live-marker';
      el.innerHTML = '<div style="width:14px;height:14px;border-radius:50%;background:#22d3ee;border:2px solid white;box-shadow:0 0 0 0 rgba(34,211,238,.7);animation:gis-pulse 1.8s infinite"></div>';
      const marker = new maplibregl.Marker({ element: el })
        .setLngLat([Number(s.longitude), Number(s.latitude)]).addTo(map);
      const content = document.createElement('div');
      content.innerHTML = `<div style="min-width:190px;font-size:12px;line-height:1.45"><b>${esc(s.full_name)}</b><br />${esc(s.client_code)}<br />Live session • ${esc(s.session_status)}<br />${s.rx_bps ? `↓ ${(Number(s.rx_bps) / 1e6).toFixed(2)} Mbps • ↑ ${(Number(s.tx_bps || 0) / 1e6).toFixed(2)} Mbps` : 'Idle / no rate sample'}${linkBtn('#0f766e', 'Open 360°', `/subscribers/${encodeURIComponent(String(s.id))}`).replace('display:inline-block;', 'display:inline-block;margin-top:6px;')}</div>`;
      marker.setPopup(new maplibregl.Popup({ maxWidth: '240px' }).setDOMContent(content));
      liveMarkersRef.current.push(marker);
    }
  }, [ready, layers, liveSessions]); // eslint-disable-line react-hooks/exhaustive-deps

  // ----- map commands -----
  useEffect(() => {
    const map = mapRef.current; if (!map || !ready || !focus) return;
    map.flyTo({ center: [focus.lng, focus.lat], zoom: focus.zoom || 16, duration: 700, essential: true });
  }, [ready, focus?.key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const map = mapRef.current; if (!map || !ready || !fitKey || !fitPointsRef.current.length) return;
    const pts = fitPointsRef.current;
    const lngs = pts.map(p => p[1]), lats = pts.map(p => p[0]);
    const minLng = Math.min(...lngs), maxLng = Math.max(...lngs);
    const minLat = Math.min(...lats), maxLat = Math.max(...lats);
    if (minLng === maxLng && minLat === maxLat) {
      map.flyTo({ center: [minLng, minLat], zoom: 16, duration: 600 });
    } else {
      map.fitBounds([[minLng, minLat], [maxLng, maxLat]], { padding: 48, maxZoom: 17, duration: 700 });
    }
  }, [ready, fitKey]);
  useEffect(() => {
    if (!locateKey || !navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(
      (p) => mapRef.current?.flyTo({ center: [p.coords.longitude, p.coords.latitude], zoom: 15, duration: 700 }),
      () => propsRef.current.onLocateError?.(),
      { enableHighAccuracy: false, timeout: 8000 },
    );
  }, [locateKey]);

  return (
    <div
      className={`relative h-full w-full [&_.maplibregl-ctrl-bottom-right]:!mb-14 md:[&_.maplibregl-ctrl-bottom-right]:!mb-0 ${mapStyle === 'satellite' ? 'bg-slate-900' : 'bg-muted/30'}`}
      data-map-style={mapStyle}
      data-labels={satelliteLabels ? 'on' : 'off'}
      data-heatmap={heatmap ? 'on' : 'off'}
      data-map-ready={ready ? '1' : '0'}
    >
      <div ref={containerRef} className="h-full w-full" />
      {tilesLoading && (
        <div className="pointer-events-none absolute bottom-3 left-3 z-[1050] rounded-full bg-card/90 border border-border px-2.5 py-1 text-[11px] font-medium text-muted-foreground shadow-sm backdrop-blur">
          Loading map tiles…
        </div>
      )}
      {tileError && (
        <div className="absolute bottom-3 left-3 z-[1050] max-w-[260px] rounded-lg bg-warning/15 border border-warning/40 px-2.5 py-1.5 text-[11px] text-foreground shadow-sm backdrop-blur">
          {tileError}
        </div>
      )}
    </div>
  );
}
