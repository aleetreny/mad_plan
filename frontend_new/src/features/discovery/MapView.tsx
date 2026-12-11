import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AttributionControl, CircleMarker, MapContainer, Popup, TileLayer, ZoomControl, useMap } from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { LocateFixed } from 'lucide-react';
import { MADRID_BOUNDS, MADRID_CENTER } from '../../domain/madplan/constants';
import type { MadPlanEvent } from '../../domain/madplan/types';
import { cn } from '../../shared/lib/cn';
import { useTheme } from '../theme/context/useTheme';

const MAX_BOUNDS = L.latLngBounds(
  [MADRID_BOUNDS.latMin, MADRID_BOUNDS.lonMin],
  [MADRID_BOUNDS.latMax, MADRID_BOUNDS.lonMax],
);

const TOP_PLACES = 12;

interface MapPoint {
  key: string;
  lat: number;
  lon: number;
  events: MadPlanEvent[];
}

function FitBounds({ points }: { points: MapPoint[] }) {
  const map = useMap();
  const previousKey = useRef('');

  useEffect(() => {
    if (points.length === 0) {
      map.setView(MADRID_CENTER, 12);
      previousKey.current = '';
      return;
    }

    const key = points.map((point) => point.key).join('|');
    if (key === previousKey.current) return;

    const bounds = L.latLngBounds(points.map((point) => [point.lat, point.lon] as [number, number]));
    map.fitBounds(bounds, { padding: [40, 40], maxZoom: 15 });
    previousKey.current = key;
  }, [points, map]);

  return null;
}

function markerRadius(count: number): number {
  return count === 1 ? 6.5 : Math.min(15, 7.5 + Math.log2(count) * 2);
}

interface MapViewProps {
  events: MadPlanEvent[];
  /** Planes que pasan los filtros, con o sin ubicación (para explicar los que no salen). */
  totalFiltered: number;
  onOpenEvent: (event: MadPlanEvent) => void;
  controls?: ReactNode;
}

export function MapView({ events, totalFiltered, onOpenEvent, controls }: MapViewProps) {
  const { timeOfDay } = useTheme();
  const night = timeOfDay === 'night';
  const mapRef = useRef<L.Map | null>(null);
  const markerRefs = useRef(new Map<string, L.CircleMarker>());
  const locateTimerRef = useRef<number | null>(null);
  const popupTimerRef = useRef<number | null>(null);
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const [userPos, setUserPos] = useState<[number, number] | null>(null);
  const [locateMsg, setLocateMsg] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      if (locateTimerRef.current !== null) window.clearTimeout(locateTimerRef.current);
      if (popupTimerRef.current !== null) window.clearTimeout(popupTimerRef.current);
    };
  }, []);

  function flashLocateMsg(message: string) {
    setLocateMsg(message);
    if (locateTimerRef.current !== null) window.clearTimeout(locateTimerRef.current);
    locateTimerRef.current = window.setTimeout(() => {
      setLocateMsg(null);
      locateTimerRef.current = null;
    }, 3200);
  }

  function locateMe() {
    if (!navigator.geolocation) {
      flashLocateMsg('Tu navegador no permite usar la ubicación.');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        const { latitude, longitude } = coords;
        const insideMadrid =
          latitude >= MADRID_BOUNDS.latMin &&
          latitude <= MADRID_BOUNDS.latMax &&
          longitude >= MADRID_BOUNDS.lonMin &&
          longitude <= MADRID_BOUNDS.lonMax;
        if (!insideMadrid) {
          flashLocateMsg('Estás fuera de Madrid: el mapa sigue en la ciudad.');
          return;
        }
        setUserPos([latitude, longitude]);
        mapRef.current?.flyTo([latitude, longitude], 14, { duration: 0.8 });
      },
      () => flashLocateMsg('No hemos podido saber dónde estás. Revisa el permiso de ubicación.'),
      { timeout: 8000, maximumAge: 60000 },
    );
  }

  // Muchos planes comparten sitio (Matadero, IFEMA…): un punto por sitio con
  // la lista completa en el popup, en vez de 50 puntos apilados.
  const points = useMemo(() => {
    const byPoint = new Map<string, MapPoint>();
    events.forEach((event) => {
      if (!event.hasCoordinates || event.latitud == null || event.longitud == null) return;
      const key = `${event.latitud.toFixed(4)},${event.longitud.toFixed(4)}`;
      const existing = byPoint.get(key);
      if (existing) existing.events.push(event);
      else byPoint.set(key, { key, lat: event.latitud, lon: event.longitud, events: [event] });
    });
    return Array.from(byPoint.values());
  }, [events]);

  const topPlaces = useMemo(
    () => [...points].sort((left, right) => right.events.length - left.events.length).slice(0, TOP_PLACES),
    [points],
  );

  const totalOnMap = points.reduce((sum, point) => sum + point.events.length, 0);
  const withoutLocation = Math.max(0, totalFiltered - totalOnMap);

  function focusPlace(point: MapPoint) {
    setFocusKey(point.key);
    const map = mapRef.current;
    if (!map) return;
    map.flyTo([point.lat, point.lon], Math.max(map.getZoom(), 15), { duration: 0.7 });
    if (popupTimerRef.current !== null) window.clearTimeout(popupTimerRef.current);
    popupTimerRef.current = window.setTimeout(() => {
      markerRefs.current.get(point.key)?.openPopup();
      popupTimerRef.current = null;
    }, 750);
    // En móvil el mapa queda encima de la lista: se vuelve a él.
    if (window.matchMedia('(max-width: 1023px)').matches) {
      map.getContainer().scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }

  function pointTitle(point: MapPoint): string {
    const named = point.events.find((event) => event.lugar);
    if (named?.lugar) return named.lugar;
    const addressed = point.events.find((event) => event.direccion);
    return addressed?.direccion || 'Sitio sin nombre';
  }

  const baseFill = night ? '#f1b91e' : '#2362ab';
  const baseStroke = night ? '#0e0e0e' : '#0e0e0e';

  return (
    <div className="grid lg:h-[calc(100dvh-75px)] lg:min-h-[560px] lg:grid-cols-[400px_minmax(0,1fr)] xl:grid-cols-[430px_minmax(0,1fr)]">
      {/* Panel lateral en papel: filtros arriba y los sitios con más planes debajo. */}
      <aside className="order-2 border-t-[3px] border-foreground px-4 pb-10 pt-7 sm:px-6 lg:order-1 lg:overflow-y-auto lg:border-r-[3px] lg:border-t-0 lg:pb-8">
        <p className="label-caps">El mapa</p>
        <h2 className="display-caps mt-3 text-[38px]">
          <span className="block">Madrid,</span> <span className="block text-hot">calle a calle.</span>
        </h2>
        <p className="mt-4 text-[15.5px] leading-snug text-muted-foreground">
          <strong className="tabular font-semibold text-foreground">{totalOnMap.toLocaleString('es-ES')} planes</strong> en{' '}
          <strong className="tabular font-semibold text-foreground">{points.length.toLocaleString('es-ES')} sitios</strong> con los
          filtros actuales.
          {withoutLocation > 0
            ? ` Otros ${withoutLocation.toLocaleString('es-ES')} no tienen ubicación exacta y no salen en el mapa.`
            : ''}
        </p>

        {controls ? <div className="mt-6 border-t-2 border-foreground pt-5">{controls}</div> : null}

        {topPlaces.length > 0 ? (
          <div className="mt-6 border-t-2 border-foreground pt-5">
            <h3 className="display-caps text-[20px]">Los sitios con más planes</h3>
            <p className="mt-1.5 text-[14px] text-muted-foreground">Toca uno para verlo en el mapa.</p>
            <ol className="mt-4 space-y-2.5">
              {topPlaces.map((point, index) => {
                const [first] = point.events;
                const focused = focusKey === point.key;
                return (
                  <li key={point.key}>
                    <button
                      type="button"
                      onClick={() => focusPlace(point)}
                      aria-pressed={focused}
                      className={cn(
                        'grid w-full grid-cols-[34px_minmax(0,1fr)_auto] items-center gap-3 border-2 border-foreground px-3 py-2.5 text-left transition-colors',
                        focused ? 'bg-rojo text-cream [&_*]:!text-cream' : 'bg-card hover:bg-muted',
                      )}
                    >
                      <span className="display-caps tabular text-[24px]">{index + 1}</span>
                      <span className="min-w-0">
                        <span className="block truncate text-[15px] font-semibold text-foreground">
                          {pointTitle(point)}
                        </span>
                        <span className="block truncate text-[13px] text-muted-foreground">
                          {first.scheduleLabel} · {first.titulo}
                        </span>
                      </span>
                      <span className="display-caps tabular text-right text-[19px]">
                        {point.events.length}
                        <span className="label-caps block !text-[10px] text-muted-foreground [font-stretch:100%]">
                          {point.events.length === 1 ? 'plan' : 'planes'}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
          </div>
        ) : null}
      </aside>

      <div className="relative isolate order-1 h-[62vh] min-h-[380px] lg:order-2 lg:h-full">
        {points.length === 0 ? (
          <div className="grid h-full place-items-center bg-muted p-8 text-center">
            <div className="max-w-sm">
              <h3 className="display-caps text-[26px]">Ningún sitio con estos filtros</h3>
              <p className="mt-2 text-[15px] leading-6 text-muted-foreground">
                Quita algún filtro o amplía las fechas para ver planes en el mapa.
              </p>
            </div>
          </div>
        ) : (
          <MapContainer
            ref={mapRef}
            center={MADRID_CENTER}
            zoom={12}
            minZoom={11}
            maxBounds={MAX_BOUNDS}
            maxBoundsViscosity={0.9}
            style={{ height: '100%', width: '100%' }}
            scrollWheelZoom
            zoomControl={false}
            attributionControl={false}
            preferCanvas
          >
            <AttributionControl position="bottomright" prefix={false} />
            <TileLayer
              // CARTO raster ya exige clave (responde con una tesela «API KEY
              // REQUIRED»): usamos OpenStreetMap y lo atenuamos en CSS.
              attribution='&copy; <a href="https://www.openstreetmap.org/copyright">colaboradores de OpenStreetMap</a>'
              url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
              maxZoom={19}
              className="madplan-tiles"
            />
            <ZoomControl position="bottomright" zoomInTitle="Acercar" zoomOutTitle="Alejar" />
            <FitBounds points={points} />
            {userPos ? (
              <CircleMarker
                center={userPos}
                radius={9}
                pathOptions={{ color: '#0e0e0e', weight: 3, fillColor: '#f1b91e', fillOpacity: 1 }}
              >
                <Popup closeButton={false} className="madplan-popup">
                  <p className="text-sm font-semibold">Estás aquí</p>
                </Popup>
              </CircleMarker>
            ) : null}
            {points.map((point) => {
              const [first] = point.events;
              const count = point.events.length;
              const focused = focusKey === point.key;
              return (
                <CircleMarker
                  key={point.key}
                  ref={(marker) => {
                    if (marker) markerRefs.current.set(point.key, marker);
                    else markerRefs.current.delete(point.key);
                  }}
                  center={[point.lat, point.lon]}
                  radius={markerRadius(count) + (focused ? 2 : 0)}
                  eventHandlers={{ click: () => setFocusKey(point.key) }}
                  pathOptions={{
                    color: baseStroke,
                    weight: focused ? 2.5 : 1.5,
                    fillColor: focused ? '#cc3a2c' : baseFill,
                    fillOpacity: 0.9,
                  }}
                >
                  <Popup closeButton={false} className="madplan-popup" maxWidth={300}>
                    {count === 1 ? (
                      <div className="min-w-[220px] max-w-[260px]">
                        <p className="tag-box">
                          {first.scheduleLabel}
                        </p>
                        <h3 className="title-plan mt-2.5 text-[18px]">{first.titulo}</h3>
                        <p className="mt-1 text-[13px] text-muted-foreground">{first.lugar || first.direccion}</p>
                        <button
                          type="button"
                          onClick={() => onOpenEvent(first)}
                          className="btn btn-ink mt-3 !min-h-[38px] !px-4 !text-[12px]"
                        >
                          Ver el plan
                        </button>
                      </div>
                    ) : (
                      <div className="min-w-[230px] max-w-[280px]">
                        <p className="tag-box">{count} planes aquí</p>
                        <h3 className="title-plan mt-2.5 text-[18px]">
                          {pointTitle(point)}
                        </h3>
                        <div className="mt-2.5 max-h-[210px] space-y-1 overflow-y-auto pr-1">
                          {point.events.map((event) => (
                            <button
                              key={event.id}
                              type="button"
                              onClick={() => onOpenEvent(event)}
                              className="block w-full border-2 border-foreground px-2.5 py-1.5 text-left text-[13px] leading-snug hover:bg-foreground hover:text-background"
                            >
                              <span className="mr-1.5 font-bold">{event.scheduleLabel}</span>
                              {event.titulo.length > 52 ? `${event.titulo.slice(0, 51)}…` : event.titulo}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </Popup>
                </CircleMarker>
              );
            })}
          </MapContainer>
        )}

        {points.length > 0 ? (
          <>
            <div className="absolute right-3 top-3 z-[400] flex flex-col items-end gap-2">
              <button
                type="button"
                onClick={locateMe}
                className="btn btn-ink !min-h-[42px] !px-4 shadow-[4px_4px_0_var(--foreground)]"
                title="Centrar el mapa en tu ubicación"
              >
                <LocateFixed className="h-4 w-4" />
                Cerca de mí
              </button>
              {locateMsg ? (
                <p role="status" className="max-w-[260px] border-2 border-foreground bg-card px-3 py-2 text-[13px] font-semibold shadow-[4px_4px_0_var(--foreground)]">
                  {locateMsg}
                </p>
              ) : null}
            </div>

            <div className="pointer-events-none absolute bottom-6 left-3 z-[400] hidden w-[230px] border-2 border-foreground bg-card px-4 pb-3 pt-3 shadow-[5px_5px_0_var(--foreground)] sm:block">
              <p className="label-caps !font-semibold">Cada punto es un sitio</p>
              <div className="mt-2.5 grid gap-1.5 text-[13px]">
                <span className="flex items-center gap-2">
                  <span className="inline-block h-[13px] w-[13px] rounded-full border-[1.5px] border-ink" style={{ background: baseFill }} />
                  un plan
                </span>
                <span className="flex items-center gap-2">
                  <span className="inline-block h-[24px] w-[24px] rounded-full border-[1.5px] border-ink" style={{ background: baseFill }} />
                  más grande, más planes
                </span>
                <span className="flex items-center gap-2">
                  <span className="inline-block h-[15px] w-[15px] rounded-full border-2 border-ink bg-rojo" />
                  el sitio que miras
                </span>
              </div>
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}
