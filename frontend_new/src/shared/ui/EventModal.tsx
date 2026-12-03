import { useEffect, useRef, useState } from 'react';
import {
  Bookmark,
  BookmarkCheck,
  CalendarDays,
  CalendarPlus,
  ExternalLink,
  MapPin,
  Navigation,
  Share2,
  X,
} from 'lucide-react';
import { formatLongDate, formatTime } from '../../domain/madplan/formatters';
import { sourceLabel } from '../../domain/madplan/formatters';
import type { MadPlanEvent } from '../../domain/madplan/types';
import { cn } from '../lib/cn';
import { CategoryCover } from './CategoryCover';

interface EventModalProps {
  event: MadPlanEvent | null;
  inAgenda: boolean;
  matchScore?: number;
  onClose: () => void;
  onToggleAgenda: () => void;
}

function directionsUrl(event: MadPlanEvent): string | null {
  if (event.hasCoordinates && event.latitud != null && event.longitud != null) {
    return `https://www.google.com/maps/search/?api=1&query=${event.latitud},${event.longitud}`;
  }
  const query = [event.lugar, event.direccion, 'Madrid'].filter(Boolean).join(', ');
  if (!query || query === 'Madrid') return null;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
}

function googleCalendarUrl(event: MadPlanEvent): string | null {
  if (!event.primaryDate) return null;
  const start = event.primaryDate;
  const end = new Date(start.getTime() + 2 * 3600000);
  const fmt = (date: Date) =>
    `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, '0')}${String(date.getDate()).padStart(2, '0')}` +
    `T${String(date.getHours()).padStart(2, '0')}${String(date.getMinutes()).padStart(2, '0')}00`;
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: event.titulo,
    dates: `${fmt(start)}/${fmt(end)}`,
    details: (event.resumen || event.descripcion || '').slice(0, 400) + (event.url ? `\n${event.url}` : ''),
    location: [event.lugar, event.direccion].filter(Boolean).join(', ') || 'Madrid',
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

const LINK_KIND_LABELS: Record<string, string> = {
  compra: 'Comprar entradas',
  detalle: 'Ver detalle',
  editorial: 'Artículo',
};

export function EventModal({ event, inAgenda, matchScore, onClose, onToggleAgenda }: EventModalProps) {
  const [feedback, setFeedback] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!event) return;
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
    document.body.style.overflow = 'hidden';
    // Mueve el foco al diálogo para que Escape y el lector de pantalla
    // funcionen sin un clic previo.
    dialogRef.current?.focus({ preventScroll: true });
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = '';
    };
  }, [event, onClose]);

  if (!event) return null;
  const activeEvent = event;
  const maps = directionsUrl(activeEvent);
  const calendar = googleCalendarUrl(activeEvent);
  const body = activeEvent.descripcion || activeEvent.resumen;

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
      } else {
        await navigator.clipboard.writeText(shareUrl);
        setFeedback('Enlace copiado: mándaselo a quien quieras.');
        window.setTimeout(() => setFeedback(null), 2500);
      }
    } catch {
      setFeedback('No se pudo compartir ahora mismo.');
      window.setTimeout(() => setFeedback(null), 2000);
    }
  }

  const whenLine = activeEvent.isOngoing
    ? `En curso${activeEvent.endDate ? ` · hasta el ${formatLongDate(activeEvent.endDate)}` : ''}`
    : formatLongDate(activeEvent.primaryDate);
  const extraSessions = activeEvent.sesiones && activeEvent.sesiones.length > 1 ? activeEvent.sesiones.slice(0, 6) : [];

  return (
    <div
      className="anim-fade-in fixed inset-0 z-[1200] flex items-end justify-center bg-ink/60 p-0 sm:items-center sm:p-6"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="anim-sheet relative max-h-[94dvh] w-full max-w-[860px] overflow-y-auto border-t-[3px] border-foreground bg-background text-foreground outline-none sm:border-[3px] sm:shadow-[10px_10px_0_var(--foreground)]"
        onClick={(dialogEvent) => dialogEvent.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="event-modal-title"
      >
        <button
          type="button"
          onClick={onClose}
          className="icon-btn absolute right-3 top-3 z-10 !h-11 !w-11 !bg-background hover:!bg-foreground"
          aria-label="Cerrar detalle del evento"
        >
          <X className="h-5 w-5" strokeWidth={2.5} />
        </button>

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
          <h2 id="event-modal-title" className="title-plan mt-4 max-w-[28ch] text-[30px] !leading-[1.06] sm:text-[42px]">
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
        <dl className="grid border-y-[3px] border-foreground sm:grid-cols-[1fr_1.2fr_0.7fr]">
          <div className="px-5 py-4 sm:px-6">
            <dt className="label-caps flex items-center gap-2">
              <CalendarDays className="h-3.5 w-3.5" strokeWidth={2.5} aria-hidden="true" />
              Cuándo
            </dt>
            <dd className="mt-2">
              <span className="display-caps block text-[22px]">{activeEvent.scheduleLabel}</span>
              <span className="mt-1.5 block text-[14.5px] leading-snug text-muted-foreground first-letter:uppercase">
                {whenLine}
              </span>
            </dd>
          </div>
          <div className="border-t-2 border-foreground px-5 py-4 sm:border-l-2 sm:border-t-0 sm:px-6">
            <dt className="label-caps flex items-center gap-2">
              <MapPin className="h-3.5 w-3.5" strokeWidth={2.5} aria-hidden="true" />
              Dónde
            </dt>
            <dd className="mt-2">
              <span className="block text-[17px] font-bold leading-snug">{activeEvent.lugar || 'Madrid'}</span>
              {activeEvent.direccion ? (
                <span className="mt-0.5 block text-[14.5px] leading-snug text-muted-foreground">{activeEvent.direccion}</span>
              ) : null}
              {maps ? (
                <a href={maps} target="_blank" rel="noreferrer" className="text-link mt-2 inline-flex items-center gap-1.5 text-[14.5px]">
                  <Navigation className="h-4 w-4" strokeWidth={2.5} />
                  Cómo llegar
                </a>
              ) : null}
            </dd>
          </div>
          <div
            className={cn(
              'border-t-2 border-foreground px-5 py-4 sm:border-l-2 sm:border-t-0 sm:px-6',
              activeEvent.isFree && 'bg-hot text-hot-foreground',
            )}
          >
            <dt className="label-caps">Precio</dt>
            <dd className="display-caps mt-2 text-[22px]">
              {activeEvent.isFree ? 'Gratis' : activeEvent.priceLabel || 'Ver web'}
            </dd>
          </div>
        </dl>

        <div className="px-5 pb-8 pt-6 sm:px-9">
          <div className="grid gap-3 sm:grid-cols-3">
            <button
              type="button"
              onClick={onToggleAgenda}
              aria-pressed={inAgenda}
              className={cn('btn w-full', inAgenda ? 'btn-outline' : 'btn-ink')}
            >
              {inAgenda ? <BookmarkCheck className="h-4 w-4" strokeWidth={2.5} /> : <Bookmark className="h-4 w-4" strokeWidth={2.5} />}
              {inAgenda ? 'Guardado en tu agenda' : 'Guardar en mi agenda'}
            </button>
            {calendar ? (
              <a href={calendar} target="_blank" rel="noreferrer" className="btn btn-outline w-full">
                <CalendarPlus className="h-4 w-4" strokeWidth={2.5} />
                Al calendario
              </a>
            ) : null}
            <button type="button" onClick={handleShare} className="btn btn-outline w-full">
              <Share2 className="h-4 w-4" strokeWidth={2.5} />
              Compartir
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
              <p className="mt-4 max-w-[70ch] whitespace-pre-line text-[16px] leading-[1.65]">{body}</p>
            </section>
          ) : null}

          {extraSessions.length > 0 ? (
            <section className="mt-9">
              <h3 className="display-caps border-b-[3px] border-foreground pb-2.5 text-[20px]">Próximas fechas</h3>
              <ul className="grid gap-x-8 sm:grid-cols-2">
                {extraSessions.map((session) => (
                  <li
                    key={`${activeEvent.id}-${session.fecha}-${session.datetime || 'all-day'}`}
                    className="flex items-center justify-between gap-3 border-b-2 border-foreground py-3 text-[15px]"
                  >
                    <span className="first-letter:uppercase">{formatLongDate(session.datetime || session.fecha)}</span>
                    <span className="display-caps tabular text-[17px]">
                      {session.datetime ? formatTime(session.datetime) : 'Todo el día'}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {activeEvent.sourceLinks.length > 0 ? (
            <section className="mt-9">
              <h3 className="display-caps border-b-[3px] border-foreground pb-2.5 text-[20px]">Entradas e info oficial</h3>
              <ul className="mt-4 grid gap-2.5">
                {activeEvent.sourceLinks.map((link) => (
                  <li key={`${activeEvent.id}-${link.fuente}-${link.url}`}>
                    <a
                      href={link.url}
                      target="_blank"
                      rel="noreferrer"
                      className="group flex items-center justify-between gap-3 border-2 border-foreground px-4 py-3 transition-colors hover:bg-foreground hover:text-background"
                    >
                      <span className="min-w-0">
                        <span className="block text-[15px] font-bold">
                          {LINK_KIND_LABELS[link.kind || 'detalle'] || 'Ver detalle'} · {sourceLabel(link.fuente)}
                        </span>
                        <span className="block truncate text-[13px] opacity-75">{link.url.replace(/^https?:\/\//, '')}</span>
                      </span>
                      <ExternalLink className="h-4 w-4 flex-shrink-0" strokeWidth={2.5} />
                    </a>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      </div>
    </div>
  );
}
