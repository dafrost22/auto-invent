import { useEffect, useMemo, useRef, useState } from 'react';
import * as maplibregl from 'maplibre-gl';
import type { ExpressionSpecification, GeoJSONSource, MapGeoJSONFeature, PointLike, StyleSpecification } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
// MapLibre v6 resolves its worker relative to its own module, which bundling breaks:
// let Vite bundle the worker (with its shared chunk) and point MapLibre at it.
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import type { LngLat } from '@auto-invent/core';
import { campus, monorail } from '../lib/world';
import { MODE_LABEL, tf } from '../lib/format';
import { useStore } from '../lib/store';
import { FLOW, flowImage, swatchStyle, type FlowMode } from '../lib/flow';
import { buildRoute } from '../lib/route-model';
import { lineTip, placeTip, stationTip, stopTip, tripTip } from '../lib/map-tips';
import { MapRail } from './MapRail';
import { useCurrent } from '../lib/clock';

maplibregl.setWorkerUrl(workerUrl);

const FLOW_MODES = Object.keys(FLOW) as FlowMode[];
const ROUTE_LAYERS = ['route-casing', 'route-track', ...FLOW_MODES.map((m) => `flow-${m}`)];
/** What the pointer can land on, most specific first. */
const HIT_LAYERS = ['route-hit', 'monorail-stops', 'monorail-line', 'campus-fill'];
const SODIUM = '#ffb81c';

const OFFSET: ExpressionSpecification = ['get', 'offset'];
const TRACK_OPACITY: ExpressionSpecification = ['match', ['get', 'mode'], 'walk', 0.16, 0.26];
const baseOpacity = (id: string): number | ExpressionSpecification => (id === 'route-casing' ? 0.95 : id === 'route-track' ? TRACK_OPACITY : 1);

/**
 * MapLibre places a marker by rewriting its element's inline `transform` every frame, so it gets
 * a bare shell. The styled button inside can transition and grow on hover: scaling the shell
 * itself would also scale its translate, throwing the marker toward the bottom right.
 */
function markerShell(inner: HTMLElement): HTMLElement {
  const shell = document.createElement('div');
  shell.className = 'map-marker';
  shell.append(inner);
  return shell;
}

/** Room around the route: the rail on the left on a wide screen, the sheet and key at the bottom on a phone. */
function viewPadding(compact: boolean, edge: number): number | maplibregl.PaddingOptions {
  if (compact) return 50;
  if (window.innerWidth > 720) return { top: edge, bottom: edge, right: edge, left: 360 + edge / 2 };
  return { top: 40, bottom: 220, right: 50, left: 30 };
}

/** Basemap: Amazon Location (AWS-native, with transit lines) when a key is set; otherwise OpenFreeMap (OSM). */
function basemap(key: string | undefined, region: string, dark: boolean): string | StyleSpecification {
  if (key) {
    return `https://maps.geo.${region}.amazonaws.com/v2/styles/Standard/descriptor?key=${encodeURIComponent(key)}&color-scheme=${dark ? 'Dark' : 'Light'}&travel-modes=Transit`;
  }
  return 'https://tiles.openfreemap.org/styles/positron';
}

export function MapView({ date, compact = false }: { date: string; compact?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markers = useRef<Array<{ marker: maplibregl.Marker; el: HTMLElement; placeId: string; kind: 'num' | 'stop' }>>([]);
  const tipRef = useRef<maplibregl.Popup | null>(null);
  const pinned = useRef(false);
  // Our layers exist (set at the end of 'load'). A day change before then waits here: the map's
  // own isStyleLoaded() can read false again later, and 'load' never fires twice.
  const ready = useRef(false);
  const pending = useRef<(() => void) | null>(null);
  const world = useStore((s) => s.world);
  const week = useStore((s) => s.week);
  const catalog = useStore((s) => s.catalog);
  const select = useStore((s) => s.select);
  const hotelId = useStore((s) => s.request?.hotelId);
  const locationKey = useStore((s) => s.overrides.locationKey) ?? (import.meta.env.VITE_AMAZON_LOCATION_KEY as string | undefined);
  const day = week?.days.find((d) => d.date === date);
  const t = tf(world);
  const route = useMemo(() => buildRoute(world, day, catalog), [world, day, catalog]);
  const [focus, setFocus] = useState<number | null>(null);

  // Today only: the place the plan has you at is lit, or the trip you're on glows.
  const { today, current } = useCurrent();
  const nowItem = date === today ? current.item : null;
  const nowPlace = nowItem && nowItem.kind !== 'travel' ? nowItem.placeId : null;
  const nowTrip = nowItem?.kind === 'travel' ? (route.trips.find((x) => x.item.id === nowItem.id)?.n ?? null) : null;

  // The map's event handlers are bound once; they read the latest values through this ref.
  const live = useRef({ world, route, date, hotelId, t, setFocus, nowPlace, nowTrip });
  live.current = { world, route, date, hotelId, t, setFocus, nowPlace, nowTrip };

  /** Light the marker for where you are now. Your stop there if it has one, otherwise the place's own number. */
  const markNow = () => {
    const map = mapRef.current;
    if (!map || !ready.current) return;
    const { nowPlace: place, nowTrip: trip } = live.current;
    const hasStop = markers.current.some((m) => m.kind === 'stop' && m.placeId === place);
    for (const m of markers.current) m.el.classList.toggle('is-now', m.placeId === place && (m.kind === 'stop' || !hasStop));
    if (map.getLayer('route-now')) map.setFilter('route-now', ['==', ['get', 'trip'], trip ?? -1]);
  };

  const showTip = (at: LngLat, content: HTMLElement, pin = false) => {
    const map = mapRef.current;
    if (!map || (pinned.current && !pin)) return;
    pinned.current = pin;
    tipRef.current!.setLngLat(at).setDOMContent(content).addTo(map);
  };
  const hideTip = (force = false) => {
    if (pinned.current && !force) return;
    pinned.current = false;
    tipRef.current?.remove();
  };

  useEffect(() => {
    if (!ref.current) return;
    const dark = window.matchMedia('(prefers-color-scheme: dark)').matches && document.documentElement.dataset.theme !== 'light';
    const map = new maplibregl.Map({
      container: ref.current,
      style: basemap(locationKey, (import.meta.env.VITE_AMAZON_LOCATION_REGION as string | undefined) ?? 'us-east-1', dark),
      center: [-115.1705, 36.1165],
      zoom: compact ? 13.4 : 13.8,
      attributionControl: { compact: true },
      cooperativeGestures: compact,
    });
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
    mapRef.current = map;
    tipRef.current = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 14, maxWidth: '330px', className: 'map-tip-popup' });

    map.on('load', () => {
      // Campus: venues in full yellow, rooms-only hotels quiet until you point at them.
      map.addSource('campus', { type: 'geojson', data: campus as unknown as GeoJSON.FeatureCollection, promoteId: 'id' });
      map.addLayer({
        id: 'campus-fill',
        type: 'fill',
        source: 'campus',
        filter: ['==', ['get', 'kind'], 'property'],
        paint: {
          'fill-color': ['case', ['==', ['get', 'role'], 'hotel'], '#7cc4f0', '#ffc629'],
          'fill-opacity': ['case', ['boolean', ['feature-state', 'hover'], false], 0.6, ['==', ['get', 'role'], 'hotel'], 0.16, 0.34],
        },
      });
      map.addLayer({
        id: 'campus-line',
        type: 'line',
        source: 'campus',
        filter: ['==', ['get', 'kind'], 'property'],
        paint: {
          'line-color': ['case', ['==', ['get', 'role'], 'hotel'], '#3b8fc4', '#c99400'],
          'line-width': ['case', ['==', ['get', 'role'], 'hotel'], 0.6, 1.1],
          'line-opacity': ['case', ['==', ['get', 'role'], 'hotel'], 0.55, 0.9],
        },
      });

      // Transit reference lines: quiet, so your own trips read first.
      map.addSource('monorail', { type: 'geojson', data: monorail as unknown as GeoJSON.FeatureCollection });
      map.addLayer({ id: 'monorail-line', type: 'line', source: 'monorail', filter: ['==', ['get', 'kind'], 'line'], paint: { 'line-color': '#1f63e8', 'line-width': 2.5, 'line-opacity': 0.3 } });

      // Your route: a sodium glow under the trip in focus, a white casing, a faint full-length
      // track, the moving pattern on top, and a wide invisible line that's easy to point at.
      map.addSource('route', { type: 'geojson', data: live.current.route.features });
      map.addLayer({
        id: 'route-glow',
        type: 'line',
        source: 'route',
        filter: ['==', ['get', 'trip'], -1],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': SODIUM, 'line-width': 18, 'line-blur': 5, 'line-opacity': 0.7, 'line-offset': OFFSET },
      });
      // The trip you're on right now keeps a steady glow, whatever else is in focus.
      map.addLayer({
        id: 'route-now',
        type: 'line',
        source: 'route',
        filter: ['==', ['get', 'trip'], -1],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': SODIUM, 'line-width': 22, 'line-blur': 8, 'line-opacity': 0.55, 'line-offset': OFFSET },
      });
      map.addLayer({
        id: 'route-casing',
        type: 'line',
        source: 'route',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#ffffff', 'line-width': ['match', ['get', 'mode'], 'walk', 9, 9.5], 'line-opacity': 0.95, 'line-offset': OFFSET },
      });
      map.addLayer({
        id: 'route-track',
        type: 'line',
        source: 'route',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': ['match', ['get', 'mode'], ...FLOW_MODES.flatMap((m) => [m, FLOW[m].color]), '#0b172a'] as unknown as ExpressionSpecification,
          'line-width': 6,
          'line-opacity': TRACK_OPACITY,
          'line-offset': OFFSET,
        },
      });
      const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      for (const m of FLOW_MODES) {
        if (!map.hasImage(`flow-${m}`)) map.addImage(`flow-${m}`, flowImage(m, still), { pixelRatio: 2 });
        map.addLayer({
          id: `flow-${m}`,
          type: 'line',
          source: 'route',
          filter: ['==', ['get', 'mode'], m],
          layout: { 'line-cap': 'butt', 'line-join': 'round' },
          paint: { 'line-pattern': `flow-${m}`, 'line-width': FLOW[m].height, 'line-offset': OFFSET },
        });
      }
      map.addLayer({
        id: 'route-hit',
        type: 'line',
        source: 'route',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#000000', 'line-width': 20, 'line-opacity': 0.001, 'line-offset': OFFSET },
      });

      // Stations on top of everything else on the map.
      map.addLayer({
        id: 'monorail-stops',
        type: 'circle',
        source: 'monorail',
        filter: ['==', ['get', 'kind'], 'stop'],
        paint: { 'circle-radius': 4.5, 'circle-color': '#ffffff', 'circle-stroke-color': '#1f63e8', 'circle-stroke-width': 2.5 },
      });

      // Point at anything for a sign that says what it is. Tap (or click) to keep it open.
      let hovered: string | number | undefined;
      const setHover = (id?: string | number) => {
        if (hovered !== undefined) map.setFeatureState({ source: 'campus', id: hovered }, { hover: false });
        hovered = id;
        if (id !== undefined) map.setFeatureState({ source: 'campus', id }, { hover: true });
      };
      const pick = (point: PointLike): MapGeoJSONFeature | undefined => {
        const layers = HIT_LAYERS.filter((l) => map.getLayer(l));
        const hits = map.queryRenderedFeatures(point, { layers });
        return hits.sort((a, b) => layers.indexOf(a.layer.id) - layers.indexOf(b.layer.id))[0];
      };
      const describe = (f: MapGeoJSONFeature): { content: HTMLElement; trip: number | null; at?: LngLat } | null => {
        const { world: w, route: r, date: d, hotelId: h, t: tt } = live.current;
        const p = f.properties as Record<string, unknown>;
        switch (f.layer.id) {
          case 'route-hit': {
            const trip = r.trips[Number(p.trip) - 1];
            return trip ? { content: tripTip(w, trip, r.trips.length, Number(p.part), tt), trip: trip.n } : null;
          }
          case 'monorail-stops': {
            const stop = w.monorailStations.find((s) => s.id === p.id);
            return stop ? { content: stationTip(w, stop), trip: null, at: stop.point } : null;
          }
          case 'monorail-line':
            return { content: lineTip(w, d), trip: null };
          case 'campus-fill': {
            const place = w.places.get(String(p.id));
            return place ? { content: placeTip(w, place, h), trip: null, at: place.point } : null;
          }
        }
        return null;
      };
      // Marker events bubble up to the map: a marker shows its own sign, so ignore them here.
      const onMarker = (ev: Event) => !!(ev.target as Element | null)?.closest?.('.maplibregl-marker');
      map.on('mousemove', (e) => {
        if (pinned.current || onMarker(e.originalEvent)) return;
        const f = pick(e.point);
        const info = f && describe(f);
        map.getCanvas().style.cursor = info ? 'pointer' : '';
        setHover(f?.layer.id === 'campus-fill' ? (f.id as string) : undefined);
        if (!info) {
          hideTip();
          live.current.setFocus(null);
          return;
        }
        showTip(info.at ?? [e.lngLat.lng, e.lngLat.lat], info.content);
        live.current.setFocus(info.trip);
      });
      map.on('mouseout', (e) => {
        setHover(undefined);
        // Moving onto a marker leaves the canvas too: the marker shows its own sign.
        const to = (e.originalEvent as MouseEvent).relatedTarget as Element | null;
        if (to?.closest?.('.maplibregl-marker')) return;
        if (!pinned.current) {
          hideTip();
          live.current.setFocus(null);
        }
      });
      map.on('click', (e) => {
        if (onMarker(e.originalEvent)) return;
        const f = pick(e.point);
        const info = f && describe(f);
        if (!info) {
          hideTip(true);
          live.current.setFocus(null);
          return;
        }
        showTip(info.at ?? [e.lngLat.lng, e.lngLat.lat], info.content, true);
        live.current.setFocus(info.trip);
      });

      ready.current = true;
      pending.current?.();
      pending.current = null;
    });
    return () => {
      ready.current = false;
      pending.current = null;
      tipRef.current?.remove();
      map.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locationKey]);

  // The day: route data, markers, and a view that fits it all.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const update = () => {
      (map.getSource('route') as GeoJSONSource | undefined)?.setData(route.features);
      hideTip(true);
      setFocus(null);
      for (const m of markers.current) m.marker.remove();
      markers.current = [];

      // Official campus numbers. Venues full size; rooms-only hotels smaller, except yours.
      for (const p of world.properties) {
        const el = document.createElement('button');
        el.type = 'button';
        el.className = `num map-num ${p.role === 'hotel' ? 'hotel' : 'venue'} ${p.id === hotelId ? 'is-home' : p.role === 'hotel' ? 'quiet' : ''}`;
        // The number sits in its own span, nudged to centre the digits' ink (see .marker-digits).
        const digits = document.createElement('span');
        digits.className = 'marker-digits';
        digits.textContent = String(p.officialNumber ?? '');
        el.append(digits);
        el.setAttribute('aria-label', `${p.name}${p.id === hotelId ? ', your hotel' : ''}`);
        el.addEventListener('mouseenter', () => showTip(p.point, placeTip(world, p, hotelId)));
        el.addEventListener('mouseleave', () => hideTip());
        el.addEventListener('click', (ev) => {
          ev.stopPropagation();
          showTip(p.point, placeTip(world, p, hotelId), true);
        });
        markers.current.push({ marker: new maplibregl.Marker({ element: markerShell(el) }).setLngLat(p.point).addTo(map), el, placeId: p.id, kind: 'num' });
      }
      // Your stops, one marker per place ("2·5" when you come back).
      const byPlace = new Map<string, typeof route.stops>();
      for (const s of route.stops) byPlace.set(s.placeId, [...(byPlace.get(s.placeId) ?? []), s]);
      for (const [placeId, stops] of byPlace) {
        const p = world.places.get(placeId);
        if (!p) continue;
        const el = document.createElement('button');
        el.type = 'button';
        el.className = 'stop-marker';
        // One segment per visit, so stops 2 and 5 read as "2 | 5", never "25".
        for (const s of stops) {
          const seg = document.createElement('span');
          seg.className = 'marker-digits';
          seg.textContent = String(s.n);
          el.append(seg);
        }
        el.setAttribute('aria-label', `Stop ${stops.map((s) => s.n).join(' and ')}: ${p.name}`);
        el.addEventListener('mouseenter', () => showTip(p.point, stopTip(world, stops, t, hotelId)));
        el.addEventListener('mouseleave', () => hideTip());
        el.addEventListener('click', (ev) => {
          ev.stopPropagation();
          showTip(p.point, stopTip(world, stops, t, hotelId), true);
        });
        markers.current.push({ marker: new maplibregl.Marker({ element: markerShell(el), offset: [17, -17] }).setLngLat(p.point).addTo(map), el, placeId, kind: 'stop' });
      }

      const pts: LngLat[] = [
        ...route.features.features.flatMap((f) => f.geometry.coordinates as LngLat[]),
        ...route.stops.flatMap((s) => {
          const p = world.places.get(s.placeId);
          return p ? [p.point] : [];
        }),
      ];
      if (pts.length > 1) {
        const b = new maplibregl.LngLatBounds(pts[0]!, pts[0]!);
        for (const p of pts) b.extend(p);
        map.fitBounds(b, { padding: viewPadding(compact, 70), maxZoom: 15.5, duration: 600 });
      }
      markNow();
    };
    if (ready.current) update();
    else pending.current = update;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route, world, hotelId, compact]);

  // Focus: light the trip up in sodium, fade the others, and mark its two ends.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready.current) return;
    map.setFilter('route-glow', ['==', ['get', 'trip'], focus ?? -1]);
    for (const id of ROUTE_LAYERS) {
      const base = baseOpacity(id);
      map.setPaintProperty(id, 'line-opacity', focus === null ? base : (['case', ['==', ['get', 'trip'], focus], base, ['*', base, 0.18]] as ExpressionSpecification));
    }
    const trip = focus !== null ? route.trips[focus - 1] : undefined;
    const ends = new Set(trip ? [trip.item.leg.from, trip.item.leg.to] : []);
    for (const m of markers.current) m.el.classList.toggle('is-focus', ends.has(m.placeId));
  }, [focus, route]);

  useEffect(() => {
    markNow();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nowPlace, nowTrip]);

  const pickTrip = (n: number) => {
    const map = mapRef.current;
    const trip = route.trips[n - 1];
    if (!map || !trip) return;
    setFocus(n);
    map.fitBounds(trip.bounds, { padding: viewPadding(compact, 90), maxZoom: 16.5, duration: 700 });
    const k = Math.floor(trip.parts.length / 2);
    const mid = trip.parts[k]!;
    showTip(mid.coordinates[Math.floor(mid.coordinates.length / 2)]!, tripTip(world, trip, route.trips.length, k, t), true);
  };
  const pickStop = (placeId: string) => {
    const map = mapRef.current;
    const p = world.places.get(placeId);
    if (!map || !p) return;
    setFocus(null);
    map.flyTo({ center: p.point, zoom: 16, duration: 700 });
    showTip(p.point, stopTip(world, route.stops.filter((s) => s.placeId === placeId), t, hotelId), true);
  };

  const usedModes = [...new Set(route.features.features.map((f) => f.properties.mode))].sort((a, b) => FLOW_MODES.indexOf(a) - FLOW_MODES.indexOf(b));

  return (
    <div className={`map-wrap ${compact ? '' : 'map-full'}`}>
      <div ref={ref} style={{ position: 'absolute', inset: 0 }} aria-label="Map of the Strip with your route" />
      {!compact && day && (
        <MapRail
          world={world}
          date={date}
          route={route}
          {...(hotelId ? { hotelId } : {})}
          focus={focus}
          walkKm={day.stats.walkKm}
          t={t}
          onFocus={(n) => {
            if (!pinned.current) setFocus(n);
          }}
          onPick={pickTrip}
          onStop={pickStop}
          onSession={(id) => select(id)}
        />
      )}
      <div className={`map-legend ${compact ? '' : 'is-key'}`}>
        {usedModes.map((m) => (
          <div key={m}>
            <i className="flow-swatch" style={swatchStyle(m)} aria-hidden />
            {MODE_LABEL[m]}
          </div>
        ))}
        <div className="map-legend-hint">Point at anything for details</div>
      </div>
    </div>
  );
}
