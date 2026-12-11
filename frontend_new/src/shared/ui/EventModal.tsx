import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bookmark,
  BookmarkCheck,
  CalendarDays,
  CalendarPlus,
  ExternalLink,
  MapPin,
  Navigation,
  Search,
  Share2,
  X,
} from 'lucide-react';
import {
  formatLongDate,
  formatTime,
  getStartOfToday,
  normalizePriceLabel,
  parseMadPlanDate,
  sourceLabel,
} from '../../domain/madplan/formatters';
import type { MadPlanEvent, SourceLink } from '../../domain/madplan/types';
import { useBodyScrollLock } from '../hooks/useBodyScrollLock';
import { cn } from '../lib/cn';
import { CategoryCover } from './CategoryCover';

interface EventModalProps {
  event: MadPlanEvent | null;
  inAgenda: boolean;
  matchScore?: number;
  onClose: () => void;
  onToggleAgenda: () => void;
}

const GENERIC_PLACE_TOKENS = new Set(['madrid', 'madrid, espana', 'madrid, españa', 'espana', 'españa', 'online']);
const SESSION_GRACE_MS = 3 * 3600000;

function isGenericPlace(value?: string | null): boolean {
  if (!value) return true;
  return GENERIC_PLACE_TOKENS.has(value.trim().toLocaleLowerCase('es-ES'));
}

function directionsUrl(event: MadPlanEvent): string | null {
  if (event.hasCoordinates && event.latitud != null && event.longitud != null) {
    return `https://www.google.com/maps/search/?api=1&query=${event.latitud},${event.longitud}`;
  }
  const concreteParts = [event.lugar, event.direccion].filter(
    (part): part is string => Boolean(part && !isGenericPlace(part)),
  );
  if (concreteParts.length === 0) return null;
  const query = [...new Set(concreteParts), 'Madrid'].join(', ');
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
}

function formatMadridCalStamp(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Madrid',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value || '00';
  const hour = get('hour') === '24' ? '00' : get('hour');
  return `${get('year')}${get('month')}${get('day')}T${hour}${get('minute')}00`;
}

function formatMadridCalDay(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Madrid',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value || '00';
  return `${get('year')}${get('month')}${get('day')}`;
}

function googleCalendarUrl(event: MadPlanEvent): string | null {
  if (!event.primaryDate) return null;
  const start = event.primaryDate;
  const isTimed = Boolean(event.startTime && !event.isOngoing);

  let datesParam: string;
  if (isTimed) {
    const end = new Date(start.getTime() + 2 * 3600000);
    datesParam = `${formatMadridCalStamp(start)}/${formatMadridCalStamp(end)}`;
  } else {
    // All-day event in Google Calendar: YYYYMMDD / next YYYYMMDD
    const nextDay = new Date(start.getTime() + 24 * 3600000);
    datesParam = `${formatMadridCalDay(start)}/${formatMadridCalDay(nextDay)}`;
  }

  const locationParts = [event.lugar, event.direccion].filter(
    (part, idx, arr): part is string =>
      Boolean(part) &&
      arr.findIndex((other) => other?.toLocaleLowerCase('es-ES') === part?.toLocaleLowerCase('es-ES')) === idx,
  );

  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: event.titulo,
    dates: datesParam,
    ctz: 'Europe/Madrid',
    details: (event.resumen || event.descripcion || '').slice(0, 400) + (event.url ? `\n${event.url}` : ''),
    location: locationParts.join(', ') || 'Madrid',
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

function isMadridMunicipalUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    return (host === 'www.madrid.es' || host === 'madrid.es') &&
      (parsed.pathname.includes('/sites/v/index.jsp') || parsed.pathname.includes('/portales/'));
  } catch {
    return false;
  }
}

function formatLinkSubtitle(url: string): string {
  if (isMadridMunicipalUrl(url)) {
    return 'www.madrid.es · Ficha oficial del Ayuntamiento';
  }
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.replace(/^www\./, '');
    const path = parsed.pathname.replace(/\/$/, '');
    if (!path || path === '/') return host;
    const compactPath = path.length > 44 ? `${path.slice(0, 43)}…` : path;
    return `${host}${compactPath}`;
  } catch {
    return url.replace(/^https?:\/\//, '');
  }
}

function googleSearchFallbackUrl(event: MadPlanEvent): string {
  const parts = [
    event.titulo,
    event.lugar && !isGenericPlace(event.lugar) ? event.lugar : null,
    'Madrid',
  ].filter(Boolean);
  return `https://www.google.com/search?q=${encodeURIComponent(parts.join(' '))}`;
}

function pickPrimaryLink(event: MadPlanEvent): SourceLink | null {
  if (event.sourceLinks.length === 0) return null;
  const compra = event.sourceLinks.find((link) => link.kind === 'compra');
  if (compra) return compra;
  // Prefer non-municipal link if a venue/aggregator link is also available.
  const nonMunicipal = event.sourceLinks.find((link) => !isMadridMunicipalUrl(link.url));
  return nonMunicipal || event.sourceLinks[0];
}

const LINK_KIND_LABELS: Record<string, string> = {
  compra: 'Comprar entradas',
  detalle: 'Ver web oficial',
  editorial: 'Leer artículo',
};

export function EventModal({ event, inAgenda, matchScore, onClose, onToggleAgenda }: EventModalProps) {
  const [feedbackState, setFeedbackState] = useState<{ eventId: string; message: string } | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const feedbackTimerRef = useRef<number | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useBodyScrollLock(Boolean(event));

  useEffect(() => {
    if (feedbackTimerRef.current !== null) {
      window.clearTimeout(feedbackTimerRef.current);
      feedbackTimerRef.current = null;
    }
    if (!event) return undefined;

    previousFocusRef.current = document.activeElement as HTMLElement | null;

    function onKeyDown(keyEvent: KeyboardEvent) {
      if (keyEvent.key === 'Escape') {
        onClose();
        return;
      }
      // Focus trap: Tab circula dentro del diálogo, nunca hacia la página.
      if (keyEvent.key === 'Tab' && dialogRef.current) {
        const focusables = dialogRef.current.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])',
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;
        if (keyEvent.shiftKey && (active === first || active === dialogRef.current)) {
          keyEvent.preventDefault();
          last.focus();
        } else if (!keyEvent.shiftKey && active === last) {
          keyEvent.preventDefault();
          first.focus();
        } else if (active && !dialogRef.current.contains(active)) {
          keyEvent.preventDefault();
          first.focus();
        }
      }
    }

    window.addEventListener('keydown', onKeyDown);
    dialogRef.current?.focus({ preventScroll: true });
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      if (feedbackTimerRef.current !== null) {
        window.clearTimeout(feedbackTimerRef.current);
        feedbackTimerRef.current = null;
      }
      previousFocusRef.current?.focus?.({ preventScroll: true });
    };
  }, [event, onClose]);

  const upcomingSessions = useMemo(() => {
    if (!event?.sesiones || event.sesiones.length === 0) return [];
    const now = new Date();
    const todayStart = getStartOfToday(now);
    const future = event.sesiones.filter((session) => {
      const parsed = parseMadPlanDate(session.datetime || session.fecha);
      if (!parsed) return false;
      if (session.datetime) {
        return parsed.getTime() >= now.getTime() - SESSION_GRACE_MS;
      }
      return parsed >= todayStart;
    });
    return future.length > 1 ? future.slice(0, 6) : [];
  }, [event]);

  if (!event) return null;
  const activeEvent = event;
  const maps = directionsUrl(activeEvent);
  const calendar = googleCalendarUrl(activeEvent);
  const body = activeEvent.descripcion || activeEvent.resumen;
  const primaryLink = pickPrimaryLink(activeEvent);
  const hasMunicipalLink = activeEvent.sourceLinks.some((link) => isMadridMunicipalUrl(link.url));
  const fallbackSearchUrl = hasMunicipalLink ? googleSearchFallbackUrl(activeEvent) : null;

  const displayVenue = activeEvent.lugar || (activeEvent.direccion && !isGenericPlace(activeEvent.direccion) ? activeEvent.direccion : 'Madrid');
  const displayAddress =
    activeEvent.direccion &&
    activeEvent.direccion.toLocaleLowerCase('es-ES') !== displayVenue.toLocaleLowerCase('es-ES') &&
    !isGenericPlace(activeEvent.direccion)
      ? activeEvent.direccion
      : null;

  const feedback = feedbackState && feedbackState.eventId === activeEvent.id ? feedbackState.message : null;

  function showFeedback(message: string, duration = 2500) {
    setFeedbackState({ eventId: activeEvent.id, message });
    if (feedbackTimerRef.current !== null) {
      window.clearTimeout(feedbackTimerRef.current);
    }
    feedbackTimerRef.current = window.setTimeout(() => {
      setFeedbackState(null);
      feedbackTimerRef.current = null;
    }, duration);
  }

  async function handleShare() {
    // Se comparte el plan DENTRO de madplan (deep-link ?plan=…), no la web
    // de la fuente: quien recibe el enlace aterriza aquí con el detalle abierto.
    const params = new URLSearchParams();
    params.set('plan', activeEvent.id);
    const shareUrl = `${window.location.origin}${window.location.pathname}?${params.toString()}`;

    try {
      if (navigator.share) {
        await navigator.share({
          title: `${activeEvent.titulo} · madplan`,
          text: activeEvent.resumen || activeEvent.primaryCategory,
          url: shareUrl,
        });
        return;
      }
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(shareUrl);
        showFeedback('Enlace copiado: mándaselo a quien quieras.');
        return;
      }
      // Fallback for non-HTTPS local contexts without navigator.clipboard.
      const input = document.createElement('input');
      input.value = shareUrl;
      document.body.appendChild(input);
      input.select();
      document.execCommand('copy');
      document.body.removeChild(input);
      showFeedback('Enlace copiado: mándaselo a quien quieras.');
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      showFeedback('No se pudo compartir ahora mismo.', 2000);
    }
  }

  const whenLine = activeEvent.isOngoing
    ? `En curso${activeEvent.endDate ? ` · hasta el ${formatLongDate(activeEvent.endDate)}` : ''}`
    : formatLongDate(activeEvent.primaryDate);

  const primaryCtaLabel = primaryLink
    ? primaryLink.kind === 'compra'
      ? 'Comprar entradas'
      : primaryLink.kind === 'editorial'
        ? 'Leer artículo'
        : 'Ir a la web oficial'
    : null;

  return (
    <div
      className="anim-fade-in fixed inset-0 z-[1200] flex items-end justify-center bg-ink/60 p-0 sm:items-center sm:p-6"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="anim-sheet relative max-h-[94dvh] w-full max-w-[860px] overflow-x-hidden overflow-y-auto border-t-[3px] border-foreground bg-background text-foreground outline-none sm:border-[3px] sm:shadow-[10px_10px_0_var(--foreground)]"
        onClick={(dialogEvent) => dialogEvent.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="event-modal-title"
      >
        {/* Botón cerrar siempre accesible incluso al hacer scroll en fichas largas. */}
        <div className="pointer-events-none sticky top-0 z-20 flex h-0 justify-end">
          <button
            type="button"
            onClick={onClose}
            className="icon-btn pointer-events-auto mr-3 mt-3 !h-11 !w-11 !bg-background shadow-[3px_3px_0_var(--foreground)] hover:!bg-foreground"
            aria-label="Cerrar detalle del evento"
          >
            <X className="h-5 w-5" strokeWidth={2.5} />
          </button>
        </div>

        <div
          className={cn(
            'relative overflow-hidden border-b-[3px] border-foreground bg-muted',
            // Sin foto, la portada generada es una franja: el título manda.
            activeEvent.imagen ? 'aspect-[16/8] min-h-[200px]' : 'h-[140px] sm:h-[170px]',
          )}
        >
          <CategoryCover
            src={activeEvent.imagen}
            alt=""
            category={activeEvent.primaryCategory}
            seed={activeEvent.id}
            priority
            className="absolute inset-0"
          />
        </div>

        <div className="px-5 pb-7 pt-6 sm:px-9 sm:pt-8">
          <div className="flex flex-wrap items-center gap-2">
            <span className="tag-box">{activeEvent.primaryCategory}</span>
            {activeEvent.isFree ? <span className="tag-free">Gratis</span> : null}
            {matchScore && matchScore > 20 ? (
              <span className="tag-box tabular !border-primary !text-primary">{matchScore} % afín a ti</span>
            ) : null}
          </div>
          <h2 id="event-modal-title" className="title-plan mt-4 max-w-[28ch] break-words text-[28px] !leading-[1.08] sm:text-[40px]">
            {activeEvent.titulo}
          </h2>
          {activeEvent.subtitulo ? (
            <p className="mt-3 max-w-[62ch] text-[17px] leading-[1.5] text-muted-foreground">{activeEvent.subtitulo}</p>
          ) : null}
          <p className="label-caps mt-3 text-muted-foreground">
            Según {activeEvent.sourceLabel}
            {activeEvent.fuentes_relacionadas && activeEvent.fuentes_relacionadas.length > 1
              ? ` y ${activeEvent.fuentes_relacionadas.length - 1} ${activeEvent.fuentes_relacionadas.length === 2 ? 'fuente más' : 'fuentes más'}`
              : ''}
          </p>
        </div>

        {/* Tira de datos del cartel: cuándo, dónde y cuánto. */}
        <dl className="grid border-y-[3px] border-foreground sm:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_minmax(0,0.75fr)]">
          <div className="min-w-0 px-5 py-4 sm:px-6">
            <dt className="label-caps flex items-center gap-2">
              <CalendarDays className="h-3.5 w-3.5 flex-shrink-0" strokeWidth={2.5} aria-hidden="true" />
              Cuándo
            </dt>
            <dd className="mt-2">
              <span className="display-caps block break-words text-[20px] !leading-[1.1] sm:text-[22px]">
                {activeEvent.scheduleLabel}
              </span>
              <span className="mt-1.5 block text-[14.5px] leading-snug text-muted-foreground first-letter:uppercase">
                {whenLine}
              </span>
            </dd>
          </div>
          <div className="min-w-0 border-t-2 border-foreground px-5 py-4 sm:border-l-2 sm:border-t-0 sm:px-6">
            <dt className="label-caps flex items-center gap-2">
              <MapPin className="h-3.5 w-3.5 flex-shrink-0" strokeWidth={2.5} aria-hidden="true" />
              Dónde
            </dt>
            <dd className="mt-2">
              <span className="block break-words text-[17px] font-bold leading-snug">{displayVenue}</span>
              {displayAddress ? (
                <span className="mt-0.5 block break-words text-[14.5px] leading-snug text-muted-foreground">{displayAddress}</span>
              ) : null}
              {maps ? (
                <a
                  href={maps}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-link mt-2 inline-flex items-center gap-1.5 text-[14.5px]"
                >
                  <Navigation className="h-4 w-4 flex-shrink-0" strokeWidth={2.5} />
                  Cómo llegar
                </a>
              ) : null}
            </dd>
          </div>
          <div
            className={cn(
              'min-w-0 border-t-2 border-foreground px-5 py-4 sm:border-l-2 sm:border-t-0 sm:px-6',
              activeEvent.isFree && 'bg-hot text-hot-foreground',
            )}
          >
            <dt className="label-caps">Precio</dt>
            <dd className="display-caps mt-2 break-words text-[20px] !leading-[1.1] sm:text-[22px]">
              {activeEvent.isFree ? (
                'Gratis'
              ) : activeEvent.priceLabel ? (
                activeEvent.priceLabel
              ) : primaryLink ? (
                <a
                  href={primaryLink.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 underline decoration-2 underline-offset-4 transition-colors hover:text-primary"
                >
                  <span>Ver web</span>
                  <ExternalLink className="h-4 w-4 flex-shrink-0" strokeWidth={2.5} />
                </a>
              ) : (
                'Consultar'
              )}
            </dd>
          </div>
        </dl>

        <div className="min-w-0 px-5 pb-8 pt-6 sm:px-9">
          {/* Acciones principales en dos columnas para no recortar nunca texto ni iconos. */}
          <div className={cn('grid gap-2.5', primaryLink ? 'sm:grid-cols-2' : 'grid-cols-1')}>
            {primaryLink && primaryCtaLabel ? (
              <a
                href={primaryLink.url}
                target="_blank"
                rel="noopener noreferrer"
                className="btn w-full gap-2 border-primary bg-primary !px-3.5 !text-[12.5px] !tracking-[0.08em] text-primary-foreground hover:border-foreground hover:bg-foreground hover:text-background md:!px-5 md:!text-[13.5px] md:!tracking-[0.11em]"
              >
                <span>{primaryCtaLabel}</span>
                <ExternalLink className="h-4 w-4 flex-shrink-0" strokeWidth={2.5} />
              </a>
            ) : null}
            <button
              type="button"
              onClick={onToggleAgenda}
              aria-pressed={inAgenda}
              className={cn(
                'btn w-full gap-2 !px-3.5 !text-[12.5px] !tracking-[0.08em] md:!px-5 md:!text-[13.5px] md:!tracking-[0.11em]',
                inAgenda ? 'btn-outline' : 'btn-ink',
              )}
            >
              {inAgenda ? (
                <BookmarkCheck className="h-4 w-4 flex-shrink-0" strokeWidth={2.5} />
              ) : (
                <Bookmark className="h-4 w-4 flex-shrink-0" strokeWidth={2.5} />
              )}
              <span>{inAgenda ? 'En tu agenda' : 'Guardar en agenda'}</span>
            </button>
          </div>

          <div className={cn('mt-2.5 grid gap-2.5', calendar ? 'grid-cols-2' : 'grid-cols-1')}>
            {calendar ? (
              <a
                href={calendar}
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-outline w-full gap-2 !px-2.5 !text-[12px] !tracking-[0.08em] sm:!px-4 sm:!text-[13px] md:!tracking-[0.11em]"
              >
                <CalendarPlus className="h-4 w-4 flex-shrink-0" strokeWidth={2.5} />
                <span>Calendario</span>
              </a>
            ) : null}
            <button
              type="button"
              onClick={handleShare}
              className="btn btn-outline w-full gap-2 !px-2.5 !text-[12px] !tracking-[0.08em] sm:!px-4 sm:!text-[13px] md:!tracking-[0.11em]"
            >
              <Share2 className="h-4 w-4 flex-shrink-0" strokeWidth={2.5} />
              <span>Compartir</span>
            </button>
          </div>

          {feedback ? (
            <p role="status" className="mt-3 text-[14px] font-semibold">
              {feedback}
            </p>
          ) : null}

          {body ? (
            <section className="mt-9">
              <h3 className="display-caps border-b-[3px] border-foreground pb-2.5 text-[20px]">El plan</h3>
              <p className="mt-4 max-w-[70ch] break-words whitespace-pre-line text-[16px] leading-[1.65]">{body}</p>
            </section>
          ) : null}

          {upcomingSessions.length > 0 ? (
            <section className="mt-9">
              <h3 className="display-caps border-b-[3px] border-foreground pb-2.5 text-[20px]">Próximas fechas</h3>
              <ul className="grid gap-x-8 sm:grid-cols-2">
                {upcomingSessions.map((session) => (
                  <li
                    key={`${activeEvent.id}-${session.fecha}-${session.datetime || 'all-day'}`}
                    className="flex min-w-0 items-center justify-between gap-3 border-b-2 border-foreground py-3 text-[15px]"
                  >
                    <span className="min-w-0 first-letter:uppercase">{formatLongDate(session.datetime || session.fecha)}</span>
                    <span className="display-caps tabular flex-shrink-0 whitespace-nowrap text-[14.5px] !leading-none sm:text-[15.5px]">
                      {session.datetime ? formatTime(session.datetime) : 'Todo el día'}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {activeEvent.sourceLinks.length > 0 ? (
            <section className="mt-9 min-w-0">
              <h3 className="display-caps border-b-[3px] border-foreground pb-2.5 text-[20px]">Entradas e info oficial</h3>
              <ul className="mt-4 grid min-w-0 gap-2.5">
                {activeEvent.sourceLinks.map((link) => {
                  const linkPrice = normalizePriceLabel(link.precio, link.es_gratis, link.fuente);
                  return (
                    <li key={`${activeEvent.id}-${link.url}`} className="min-w-0">
                      <a
                        href={link.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="group flex w-full min-w-0 items-center justify-between gap-3 overflow-hidden border-2 border-foreground px-4 py-3 transition-colors hover:bg-foreground hover:text-background"
                      >
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[15px] font-bold">
                            {LINK_KIND_LABELS[link.kind || 'detalle'] || 'Ver web oficial'} · {sourceLabel(link.fuente)}
                            {linkPrice ? ` · ${linkPrice}` : ''}
                          </span>
                          <span className="block truncate text-[13px] opacity-75">{formatLinkSubtitle(link.url)}</span>
                        </span>
                        <ExternalLink className="h-4 w-4 flex-shrink-0" strokeWidth={2.5} />
                      </a>
                    </li>
                  );
                })}
              </ul>
              {fallbackSearchUrl ? (
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-2 border-dashed border-foreground/50 bg-muted/50 px-3.5 py-2.5 text-[13.5px]">
                  <span className="text-muted-foreground">
                    ¿El portal de madrid.es no carga o bloquea tu red?
                  </span>
                  <a
                    href={fallbackSearchUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-link inline-flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <Search className="h-3.5 w-3.5 flex-shrink-0" strokeWidth={2.5} />
                    Buscar en Google
                  </a>
                </div>
              ) : null}
            </section>
          ) : null}
        </div>
      </div>
    </div>
  );
}
