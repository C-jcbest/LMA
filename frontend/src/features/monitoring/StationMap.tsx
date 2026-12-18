import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { cn } from 'cn';
import { useTheme } from '@/app/providers/ThemeProvider';
import { useMediaQuery } from '@/hooks/use-media-query';
import { MapLayerControl, MapStationSheet, MapZoomControls, type ClusterOption, type MapSheetInfo } from './MapLayerControl';
import {
  amapPosition,
  applyMapStyle,
  bindMapWheelZoom,
  createBaseLayers,
  DEFAULT_LAYER_SELECTION,
  MAP_2D_OPTIONS,
  mapStyleFor,
  useAMap,
  type MapLayerSelection,
} from './basemap';
import {
  azimuthOf,
  createMapMarker,
  directionName,
  directionText,
  placeMapMarkerLabels,
  setDisplacementArrow,
  type PlaceableMarker,
} from './map-markers';
import { validCoordinates } from './coordinates';

export interface MapStation {
  id: string;
  name: string;
  stationType: string | null;
  latitude: number;
  longitude: number;
  northMillimeters: number | null;
  eastMillimeters: number | null;
  period?: string;
  status: string | null;
  reason: string | null;
  colorToken: string;
}

export interface ReferenceStation {
  id: string;
  name: string;
  stationType: string | null;
  latitude: number;
  longitude: number;
}

const MAX_ARROW_PIXELS = 42;
const MIN_ARROW_PIXELS = 14;
const SEPARABLE_COORD_DEG = 0.00018;

const isBaseStation = (station: { stationType: string | null }) => station.stationType === '基准站';

const arrowLength = (magnitude: number, largest: number) =>
  MIN_ARROW_PIXELS + (MAX_ARROW_PIXELS - MIN_ARROW_PIXELS) * (magnitude / largest);

const compactDisplacementDetail = (north: number, east: number) => {
  const magnitude = Math.hypot(north, east);
  return magnitude > 0 ? `${magnitude.toFixed(1)}mm ${directionName(azimuthOf(north, east))}` : '0.0mm';
};

const stationPriority = (station: MapStation) => {
  if (station.colorToken === '--status-critical') return 40;
  if (station.colorToken === '--status-attention') return 30;
  if (!isBaseStation(station) && station.northMillimeters !== null && station.eastMillimeters !== null) return 20;
  return 15;
};

interface SelectionState {
  activeKey: string;
  clusterKeys: string[];
}

const EMPTY_REFERENCES: readonly ReferenceStation[] = [];

export default function StationMap({ stations, references = EMPTY_REFERENCES, onSelect, selectLabel = '查看测点依据 →', framed = true }: {
  stations: readonly MapStation[];
  references?: readonly ReferenceStation[];
  onSelect: (id: string) => void;
  selectLabel?: string;
  framed?: boolean;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<AMap.Map | null>(null);
  const allMarkersRef = useRef<AMap.Marker[]>([]);
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const { resolvedTheme } = useTheme();
  const isCompact = useMediaQuery('(max-width: 639px)');
  const amap = useAMap();
  const sdk = amap.status === 'ready' ? amap.sdk : null;
  const [layerSelection, setLayerSelection] = useState<MapLayerSelection>(DEFAULT_LAYER_SELECTION);
  const layerSelectionRef = useRef(layerSelection);
  layerSelectionRef.current = layerSelection;
  const resolvedThemeRef = useRef(resolvedTheme);
  resolvedThemeRef.current = resolvedTheme;
  const layersRef = useRef<ReturnType<typeof createBaseLayers> | null>(null);
  const [mapError, setMapError] = useState('');
  const [selection, setSelection] = useState<SelectionState | null>(null);
  const [sizeReady, setSizeReady] = useState(0);

  const fitAllMarkers = useCallback(() => {
    const map = mapRef.current;
    const markers = allMarkersRef.current;
    if (!map || markers.length === 0) return;
    map.setFitView(markers, false, [64, 64, 64, 64], 16);
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    const located = stations.filter(validCoordinates);
    if (!container || !sdk || located.length === 0) {
      return;
    }
    if (container.clientWidth === 0 || container.clientHeight === 0) {
      if (typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver(() => {
        if (container.clientWidth > 0 && container.clientHeight > 0) {
          observer.disconnect();
          setSizeReady((value) => value + 1);
        }
      });
      observer.observe(container);
      return () => observer.disconnect();
    }
    const layers = createBaseLayers(sdk, layerSelectionRef.current);
    layersRef.current = layers;
    const map = new sdk.Map(container, {
      layers: layers.layers,
      center: amapPosition(located[0]!),
      zoom: 16,
      zooms: [2, 20],
      mapStyle: mapStyleFor(layerSelectionRef.current.baseLayer, resolvedThemeRef.current),
      ...MAP_2D_OPTIONS,
      scrollWheel: false,
      resizeEnable: true,
      dragEnable: true,
      touchZoom: true,
      rotateEnable: false,
    });
    mapRef.current = map;
    map.addControl(new sdk.Scale());
    const unbindWheel = bindMapWheelZoom(map, container);
    const largest = Math.max(0, ...located.map((station) => (
      isBaseStation(station) || station.northMillimeters === null || station.eastMillimeters === null
        ? 0
        : Math.hypot(station.northMillimeters, station.eastMillimeters)
    )));

    const markerByKey = new Map<string, { marker: AMap.Marker; lat: number; lng: number }>();

    const handleMarkerClick = (key: string, element: HTMLElement) => {
      const clusterKeys = (element.dataset.clusterIds ?? '').split(',').filter(Boolean);
      if (clusterKeys.length > 1) {
        const entries = clusterKeys.map((k) => markerByKey.get(k)).filter((v): v is NonNullable<typeof v> => Boolean(v));
        const lats = entries.map((e) => e.lat);
        const lngs = entries.map((e) => e.lng);
        const span = Math.max(Math.max(...lats) - Math.min(...lats), Math.max(...lngs) - Math.min(...lngs));
        if (span > SEPARABLE_COORD_DEG && map.getZoom() < 18) {
          setSelection(null);
          map.setFitView(entries.map((e) => e.marker), false, [72, 72, 72, 72], 18);
          return;
        }
        setSelection({ activeKey: clusterKeys[0]!, clusterKeys });
        return;
      }
      setSelection({ activeKey: key, clusterKeys: [key] });
    };

    const markers: PlaceableMarker[] = located.map((station) => {
      const key = `station:${station.id}`;
      const hasDisplacement = !isBaseStation(station) && station.northMillimeters !== null && station.eastMillimeters !== null;
      const element = createMapMarker({
        name: station.name,
        detail: hasDisplacement ? compactDisplacementDetail(station.northMillimeters!, station.eastMillimeters!) : (isBaseStation(station) ? '基准站' : ''),
        colorToken: station.colorToken,
        reference: isBaseStation(station),
      });
      const magnitude = hasDisplacement ? Math.hypot(station.northMillimeters!, station.eastMillimeters!) : 0;
      if (magnitude > 0 && largest > 0) {
        setDisplacementArrow(element, {
          azimuth: azimuthOf(station.northMillimeters!, station.eastMillimeters!),
          lengthPixels: arrowLength(magnitude, largest),
        });
      }
      const position = amapPosition(station);
      const marker = new sdk.Marker({ position, content: element, anchor: 'center' });
      markerByKey.set(key, { marker, lat: station.latitude, lng: station.longitude });
      element.addEventListener('click', (event) => {
        event.stopPropagation();
        handleMarkerClick(key, element);
      });
      marker.setMap(map);
      return { marker, element, id: key, priority: stationPriority(station), isPrimary: true };
    });

    const referenceMarkers: PlaceableMarker[] = references.filter(validCoordinates).map((station) => {
      const key = `ref:${station.id}`;
      const element = createMapMarker({
        name: station.name,
        detail: isBaseStation(station) ? '基准站' : '',
        colorToken: '--status-unknown',
        reference: isBaseStation(station),
      });
      element.classList.add('evidence-map-marker--context');
      const position = amapPosition(station);
      const marker = new sdk.Marker({ position, content: element, anchor: 'center' });
      markerByKey.set(key, { marker, lat: station.latitude, lng: station.longitude });
      element.addEventListener('click', (event) => {
        event.stopPropagation();
        handleMarkerClick(key, element);
      });
      marker.setMap(map);
      return { marker, element, id: key, priority: isBaseStation(station) ? 8 : 5, isPrimary: false };
    });

    const allMarkers = [...markers, ...referenceMarkers];
    allMarkersRef.current = allMarkers.map((item) => item.marker);
    map.setFitView(allMarkersRef.current, true, [64, 64, 64, 64], 16);

    let destroyed = false;
    const placeLabels = () => {
      if (destroyed || container.clientWidth === 0 || container.clientHeight === 0) {
        return;
      }
      placeMapMarkerLabels(map, container, allMarkers);
    };
    const onComplete = () => {
      if (destroyed) return;
      window.clearTimeout(loadTimeout);
      setMapError('');
      placeLabels();
    };
    const onMapClick = () => setSelection(null);
    map.on('click', onMapClick);
    map.on('mapmove', placeLabels);
    map.on('moveend', placeLabels);
    map.on('zoomchange', placeLabels);
    map.on('zoomend', placeLabels);
    map.on('resize', placeLabels);
    const loadTimeout = window.setTimeout(() => setMapError('高德地图暂时不可用，请检查地图密钥授权和网络后刷新。'), 20000);
    map.on('complete', onComplete);
    return () => {
      destroyed = true;
      unbindWheel();
      window.clearTimeout(loadTimeout);
      map.off('click', onMapClick);
      map.off('mapmove', placeLabels);
      map.off('moveend', placeLabels);
      map.off('zoomchange', placeLabels);
      map.off('zoomend', placeLabels);
      map.off('resize', placeLabels);
      map.off('complete', onComplete);
      map.destroy();
      mapRef.current = null;
      allMarkersRef.current = [];
      layersRef.current = null;
    };
  }, [stations, references, sdk, sizeReady]);

  useEffect(() => {
    layersRef.current?.select(layerSelection);
    if (mapRef.current) {
      applyMapStyle(mapRef.current, layerSelection.baseLayer, resolvedTheme);
    }
  }, [layerSelection, resolvedTheme]);

  const clusterOptions = useMemo<ClusterOption[]>(() => {
    if (!selection || selection.clusterKeys.length <= 1) return [];
    return selection.clusterKeys.flatMap((key) => {
      if (key.startsWith('station:')) {
        const station = stations.find((item) => item.id === key.slice('station:'.length));
        return station ? [{ id: key, name: station.name, colorToken: station.colorToken }] : [];
      }
      const refStation = references.find((item) => item.id === key.slice('ref:'.length));
      return refStation ? [{ id: key, name: refStation.name, colorToken: '--status-unknown' }] : [];
    });
  }, [selection, stations, references]);

  const sheetInfo = useMemo<MapSheetInfo | null>(() => {
    if (!selection) return null;
    const key = selection.activeKey;
    if (key.startsWith('ref:')) {
      const refStation = references.find((item) => item.id === key.slice('ref:'.length));
      if (!refStation) return null;
      return {
        id: key,
        name: refStation.name,
        context: '同组参照',
        stationType: refStation.stationType,
        colorToken: '--status-unknown',
        fields: [{ label: '坐标（WGS84）', value: `${refStation.latitude.toFixed(6)}, ${refStation.longitude.toFixed(6)}`, wide: true }],
        note: '本次未读取该测点的位移序列。',
      };
    }
    const station = stations.find((item) => item.id === key.slice('station:'.length));
    if (!station) return null;
    const { northMillimeters: north, eastMillimeters: east } = station;
    const hasDisplacement = !isBaseStation(station) && north !== null && east !== null;
    const magnitude = hasDisplacement ? Math.hypot(north!, east!) : null;
    const displacementAzimuth = magnitude ? azimuthOf(north!, east!) : null;
    const fields: MapSheetInfo['fields'] = [];
    if (hasDisplacement) {
      fields.push(
        { label: '北向分量', value: `${north!.toFixed(1)} mm` },
        { label: '东向分量', value: `${east!.toFixed(1)} mm` },
      );
    }
    fields.push({ label: '坐标（WGS84）', value: `${station.latitude.toFixed(6)}, ${station.longitude.toFixed(6)}`, wide: true });
    let note: string | undefined;
    if (isBaseStation(station)) {
      note = '提供差分基准，不展示位移方向。';
    } else if (!hasDisplacement) {
      note = '暂无可用位移序列。';
    }
    return {
      id: key,
      name: station.name,
      context: '调查测点',
      stationType: station.stationType,
      colorToken: station.colorToken,
      status: station.status,
      reason: station.reason,
      metric: magnitude === null ? undefined : {
        label: station.period ?? '本窗口水平变化',
        value: magnitude.toFixed(1),
        unit: 'mm',
        direction: displacementAzimuth === null ? null : directionText(displacementAzimuth),
      },
      fields,
      note,
      action: {
        label: selectLabel,
        run: () => {
          setSelection(null);
          onSelectRef.current(station.id);
        },
      },
    };
  }, [selection, stations, references, selectLabel]);

  const hasBase = stations.some((station) => isBaseStation(station)) || references.some((station) => isBaseStation(station));
  const hasContextPeer = references.some((station) => !isBaseStation(station));
  const zoomBy = (delta: number) => {
    const map = mapRef.current;
    if (!map) return;
    const [min, max] = map.getZooms();
    map.setZoom(Math.max(min, Math.min(max, map.getZoom() + delta)), false);
  };

  return (
    <div className={framed ? 'space-y-2' : undefined}>
      <div
        data-map-basemap={layerSelection.baseLayer}
        className={cn(
          'overflow-hidden bg-card',
          framed && 'rounded-xl border border-border/70',
        )}
      >
        <div className="relative isolate bg-muted/40">
          <div
            ref={containerRef}
            role="region"
            aria-label="测点位置与水平位移方向"
            aria-busy={amap.status === 'loading'}
            className={cn('h-[min(56dvh,25rem)] min-h-76 w-full touch-none', amap.status === 'loading' && 'animate-pulse')}
          />

          <div className="pointer-events-none absolute inset-x-3 top-3 z-20 flex items-start justify-end">
            <MapLayerControl selection={layerSelection} onChange={setLayerSelection} />
          </div>

          <div className="pointer-events-none absolute end-3 bottom-3 z-20">
            <MapZoomControls
              onZoomIn={() => zoomBy(1)}
              onZoomOut={() => zoomBy(-1)}
              onFitView={fitAllMarkers}
            />
          </div>

          {!isCompact && (
            <MapStationSheet
              info={sheetInfo}
              clusterOptions={clusterOptions}
              activeClusterId={selection?.activeKey}
              onSelectClusterMember={(activeKey) => setSelection((prev) => (prev ? { ...prev, activeKey } : null))}
              onClose={() => setSelection(null)}
            />
          )}
        </div>

        {isCompact && (
          <MapStationSheet
            docked
            info={sheetInfo}
            clusterOptions={clusterOptions}
            activeClusterId={selection?.activeKey}
            onSelectClusterMember={(activeKey) => setSelection((prev) => (prev ? { ...prev, activeKey } : null))}
            onClose={() => setSelection(null)}
          />
        )}
      </div>

      <ul
        aria-label="地图图例"
        className={cn(
          'flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground',
          framed ? 'px-0.5' : 'border-t border-border/60 bg-muted/25 px-3 py-2',
        )}
      >
        <li className="inline-flex items-center gap-1.5">
          <span className="size-2.5 rounded-full border border-background bg-foreground/75" aria-hidden />
          移动站
        </li>
        {hasBase && (
          <li className="inline-flex items-center gap-1.5">
            <span className="size-2.5 rotate-45 rounded-xs border border-background bg-status-unknown" aria-hidden />
            基准站
          </li>
        )}
        <li className="inline-flex items-center gap-1.5">
          <svg viewBox="0 0 16 16" className="size-3.5" aria-hidden><path d="M8 14V3M8 3l-4 4M8 3l4 4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
          水平位移
        </li>
        {hasContextPeer && (
          <li className="inline-flex items-center gap-1.5">
            <span className="size-2.5 rounded-full border border-status-unknown bg-transparent" aria-hidden />
            同组参照
          </li>
        )}
      </ul>
      {amap.status === 'error' && <p role="status" className={cn('text-xs text-muted-foreground', !framed && 'px-3 pb-2')}>{amap.message}</p>}
      {mapError && <p role="status" className={cn('text-xs text-muted-foreground', !framed && 'px-3 pb-2')}>{mapError}</p>}
    </div>
  );
}
