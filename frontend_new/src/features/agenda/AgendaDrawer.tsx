import { useEffect, useRef } from 'react';
import { Bookmark, ExternalLink, Trash2, X } from 'lucide-react';
import type { MadPlanEvent } from '../../domain/madplan/types';
import { useBodyScrollLock } from '../../shared/hooks/useBodyScrollLock';
import { CategoryCover } from '../../shared/ui/CategoryCover';

interface AgendaDrawerProps {
  open: boolean;
  events: MadPlanEvent[];
  onClose: () => void;
  onRemove: (id: string) => void;
  onOpenEvent: (event: MadPlanEvent) => void;
}

export function AgendaDrawer({ open, events, onClose, onRemove, onOpenEvent }: AgendaDrawerProps) {
  const drawerRef = useRef<HTMLElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useBodyScrollLock(open);

  useEffect(() => {
    if (!open) return undefined;
    previousFocusRef.current = document.activeElement as HTMLElement | null;

    function onKeyDown(keyEvent: KeyboardEvent) {
      if (keyEvent.key === 'Escape') {
        onClose();
        return;
      }
      if (keyEvent.key === 'Tab' && drawerRef.current) {
        const focusables = drawerRef.current.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])',
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;
        if (keyEvent.shiftKey && (active === first || active === drawerRef.current)) {
          keyEvent.preventDefault();
          last.focus();
        } else if (!keyEvent.shiftKey && active === last) {
          keyEvent.preventDefault();
          first.focus();
        } else if (active && !drawerRef.current.contains(active)) {
          keyEvent.preventDefault();
          first.focus();
        }
      }
    }
    window.addEventListener('keydown', onKeyDown);
    drawerRef.current?.focus({ preventScroll: true });
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      previousFocusRef.current?.focus?.({ preventScroll: true });
    };
  }, [open, onClose]);

  if (!open) return null;

  const sorted = [...events].sort((left, right) => {
    const leftDate = left.primaryDate?.getTime() || Number.MAX_SAFE_INTEGER;
    const rightDate = right.primaryDate?.getTime() || Number.MAX_SAFE_INTEGER;
    return leftDate - rightDate;
  });

  return (
    <div className="fixed inset-0 z-[1100] flex justify-end" onClick={onClose}>
      <div className="anim-fade-in absolute inset-0 bg-ink/55" />
      <aside
        ref={drawerRef}
        tabIndex={-1}
        className="anim-slide-in-right relative flex h-full w-full max-w-[460px] flex-col overflow-hidden border-l-[3px] border-foreground bg-background outline-none"
        onClick={(panelEvent) => panelEvent.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Mi agenda"
      >
        <div className="flex items-stretch border-b-[3px] border-foreground">
          <div className="flex min-w-[84px] items-center justify-center bg-foreground px-4 text-background">
            <span className="display-caps tabular text-[36px]">{events.length}</span>
          </div>
          <div className="flex min-w-0 flex-1 items-start justify-between gap-3 px-5 py-4">
            <div>
              <h2 className="display-caps text-[28px]">Mi agenda</h2>
              <p className="mt-1.5 text-[14px] text-muted-foreground">
                {events.length === 1 ? '1 plan guardado' : `${events.length} planes guardados`} en este navegador, por fecha.
              </p>
            </div>
            <button type="button" onClick={onClose} className="icon-btn" aria-label="Cerrar agenda">
              <X className="h-5 w-5" strokeWidth={2.5} />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 sm:p-5">
          {sorted.length === 0 ? (
            <div className="card px-6 py-10 text-center">
              <span className="mx-auto grid h-14 w-14 place-items-center bg-sun text-ink shadow-[5px_5px_0_var(--foreground)]">
                <Bookmark className="h-6 w-6" strokeWidth={2.5} />
              </span>
              <h3 className="display-caps mt-6 text-[24px]">Aún no has guardado nada</h3>
              <p className="mx-auto mt-2 max-w-[34ch] text-[15px] leading-6 text-muted-foreground">
                Toca el marcador de cualquier plan y aparecerá aquí, ordenado por fecha.
              </p>
              <button type="button" onClick={onClose} className="btn btn-ink mt-6">
                Ver planes
              </button>
            </div>
          ) : (
            <ol className="space-y-3">
              {sorted.map((event) => (
                <li key={event.id}>
                  <article className="card flex gap-3 p-3">
                    <button
                      type="button"
                      onClick={() => onOpenEvent(event)}
                      className="relative h-[84px] w-[84px] flex-shrink-0 overflow-hidden border-2 border-foreground"
                      aria-label={`Ver detalle de ${event.titulo}`}
                    >
                      <CategoryCover
                        src={event.imagen}
                        alt=""
                        category={event.primaryCategory}
                        seed={event.id}
                        showLabel={false}
                        className="absolute inset-0"
                      />
                    </button>
                    <div className="min-w-0 flex-1">
                      <p className="tag-box">
                        {event.scheduleLabel}
                      </p>
                      <button type="button" onClick={() => onOpenEvent(event)} className="mt-2 block text-left">
                        <h3 className="title-plan line-clamp-2 text-[15.5px] hover:underline">
                          {event.titulo}
                        </h3>
                      </button>
                      <p className="mt-0.5 truncate text-[13px] text-muted-foreground">
                        {event.lugar || event.direccion || 'Madrid'}
                      </p>
                    </div>
                    <div className="flex flex-col gap-1.5">
                      {(() => {
                        const externalUrl = event.url_compra || event.url || event.sourceLinks[0]?.url;
                        return externalUrl ? (
                          <a
                            href={externalUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="icon-btn"
                            aria-label={`Abrir la web de ${event.titulo}`}
                          >
                            <ExternalLink className="h-4 w-4" />
                          </a>
                        ) : null;
                      })()}
                      <button
                        type="button"
                        onClick={() => onRemove(event.id)}
                        className="icon-btn"
                        aria-label={`Quitar ${event.titulo} de la agenda`}
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </article>
                </li>
              ))}
            </ol>
          )}
        </div>
      </aside>
    </div>
  );
}
