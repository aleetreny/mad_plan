import { Bookmark, BookmarkCheck, MapPin } from 'lucide-react';
import type { MadPlanEvent } from '../../domain/madplan/types';
import { CategoryCover } from './CategoryCover';

interface EventCardProps {
  event: MadPlanEvent;
  matchScore?: number;
  inAgenda: boolean;
  onOpen: () => void;
  onToggleAgenda: () => void;
  priority?: boolean;
}

/**
 * Tarjeta de cartel: recuadro de tinta, imagen con filete y etiqueta
 * enmarcada con la fecha. Al pasar por encima se levanta con sombra dura.
 * En móvil es una fila compacta (miniatura + texto); desde `sm`, vertical.
 */
export function EventCard({ event, matchScore, inAgenda, onOpen, onToggleAgenda, priority = false }: EventCardProps) {
  const summary = event.resumen || event.subtitulo || event.descripcion;
  const relatedCount = event.fuentes_relacionadas ? event.fuentes_relacionadas.length - 1 : 0;
  const showMatch = matchScore != null && matchScore > 20;

  return (
    <article data-testid="event-card" className="card lift group relative flex overflow-hidden sm:flex-col">
      <button
        type="button"
        onClick={onOpen}
        className="relative block w-[116px] flex-shrink-0 self-stretch overflow-hidden border-r-2 border-foreground sm:w-full sm:border-b-2 sm:border-r-0"
        aria-label={`Ver detalle de ${event.titulo}`}
      >
        <div className="relative h-full min-h-[132px] bg-muted sm:aspect-[16/10] sm:h-auto sm:min-h-0">
          <CategoryCover
            src={event.imagen}
            alt=""
            category={event.primaryCategory}
            seed={event.id}
            priority={priority}
            className="absolute inset-0"
          />
        </div>
      </button>

      <div className="flex min-w-0 flex-1 flex-col gap-2 p-3 sm:gap-2.5 sm:p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="tag-box max-w-full overflow-hidden">
            <span className="truncate">{event.scheduleLabel}</span>
          </span>
          {event.priceLabel ? (
            event.isFree ? (
              <span className="tag-free">Gratis</span>
            ) : (
              <span className="tabular text-[13px] font-semibold">{event.priceLabel}</span>
            )
          ) : null}
        </div>

        <button type="button" onClick={onOpen} className="block text-left">
          <h3 className="title-plan line-clamp-2 text-[16.5px] decoration-2 underline-offset-[3px] group-hover:underline sm:text-[18px]">
            {event.titulo}
          </h3>
        </button>

        {summary ? (
          <p className="line-clamp-2 text-[14px] leading-[1.5] text-muted-foreground max-sm:hidden">{summary}</p>
        ) : null}

        <div className="mt-auto flex items-end justify-between gap-3 pt-1 sm:border-t-2 sm:border-foreground sm:pt-3">
          <div className="min-w-0">
            <p className="flex items-center gap-1.5 text-[13px] font-semibold sm:text-[14px]">
              <MapPin className="h-3.5 w-3.5 flex-shrink-0" strokeWidth={2.5} />
              <span className="truncate">{event.lugar || event.direccion || 'Madrid'}</span>
            </p>
            <p className="label-caps mt-1.5 truncate !text-[10.5px] text-muted-foreground">
              {event.primaryCategory} · {event.sourceLabel}
              {relatedCount > 0 ? ` +${relatedCount}` : ''}
              {showMatch ? <span className="text-foreground"> · {matchScore} % afín</span> : null}
            </p>
          </div>

          <button
            type="button"
            onClick={onToggleAgenda}
            aria-pressed={inAgenda}
            aria-label={inAgenda ? 'Quitar de mi agenda' : 'Guardar en mi agenda'}
            className="icon-btn"
          >
            {inAgenda ? <BookmarkCheck className="h-4 w-4" strokeWidth={2.5} /> : <Bookmark className="h-4 w-4" strokeWidth={2.25} />}
          </button>
        </div>
      </div>
    </article>
  );
}
