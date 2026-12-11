import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { ArrowRight, Search, X } from 'lucide-react';
import { categoryMeta } from '../../domain/madplan/constants';
import { deriveStartingSoon, matchesDateFilter } from '../../domain/madplan/filters';
import type { DiscoveryDateFilter, MadPlanEvent } from '../../domain/madplan/types';
import { cn } from '../../shared/lib/cn';

interface HeroTodayProps {
  events: MadPlanEvent[];
  loading: boolean;
  sourcesCount: number;
  query: string;
  dateFilter: DiscoveryDateFilter;
  freeOnly: boolean;
  answeredQuiz: boolean;
  onQueryChange: (value: string) => void;
  onDateFilterChange: (value: DiscoveryDateFilter) => void;
  onFreeOnlyChange: (value: boolean) => void;
  onCategoryPick: (category: string) => void;
  onOpenEvent: (event: MadPlanEvent) => void;
  onOpenQuiz: () => void;
  onSurprise: () => void;
  onShowPlans: () => void;
}

const DAY_CELLS: Array<{ key: DiscoveryDateFilter; label: string }> = [
  { key: 'today', label: 'Hoy' },
  { key: 'tomorrow', label: 'Mañana' },
  { key: 'weekend', label: 'Este finde' },
  { key: 'week', label: '7 días' },
];

function useClock(intervalMs = 30_000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

function formatClock(date: Date): string {
  // Hora oficial de Madrid (coherente con las horas de los planes).
  return new Intl.DateTimeFormat('es-ES', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'Europe/Madrid',
  }).format(date);
}

/** Color de la categoría para el cuadradito de cada fila (nunca el crema del papel). */
function categoryColor(category: string): string {
  const meta = categoryMeta(category);
  return meta.shape === '#f1e6c8' ? meta.tile : meta.shape;
}

function startsIn(event: MadPlanEvent, now: Date): string {
  if (!event.primaryDate) return '';
  const minutes = Math.round((event.primaryDate.getTime() - now.getTime()) / 60000);
  if (minutes <= 5) return 'Ahora';
  if (!event.isToday) return 'Mañana';
  if (minutes < 60) return `En ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return `En ${hours} h${minutes % 60 >= 30 ? ' y media' : ''}`;
}

/**
 * Portada en cartel: titular en tres colores y buscador a la izquierda, el
 * panel «Empieza pronto» a la derecha, la tira de días con recuentos debajo
 * y una banda amarilla con el cuestionario.
 */
export function HeroToday({
  events,
  loading,
  sourcesCount,
  query,
  dateFilter,
  freeOnly,
  answeredQuiz,
  onQueryChange,
  onDateFilterChange,
  onFreeOnlyChange,
  onCategoryPick,
  onOpenEvent,
  onOpenQuiz,
  onSurprise,
  onShowPlans,
}: HeroTodayProps) {
  const now = useClock();
  const soon = useMemo(() => deriveStartingSoon(events, now), [events, now]);
  const counts = useMemo(() => {
    const pool = freeOnly ? events.filter((event) => event.isFree) : events;
    const byDay = Object.fromEntries(
      DAY_CELLS.map(({ key }) => [key, pool.filter((event) => matchesDateFilter(event, key)).length]),
    ) as Record<DiscoveryDateFilter, number>;
    const free = events.filter((event) => event.isFree && matchesDateFilter(event, dateFilter)).length;
    return { byDay, free, today: events.filter((event) => matchesDateFilter(event, 'today')).length };
  }, [events, freeOnly, dateFilter]);
  // Atajos por tema: los seis temas con más planes hoy.
  const todayTopics = useMemo(() => {
    const tally = new Map<string, number>();
    events.forEach((event) => {
      if (!matchesDateFilter(event, 'today')) return;
      event.categoriesList.forEach((category) => tally.set(category, (tally.get(category) ?? 0) + 1));
    });
    return Array.from(tally.entries())
      .sort((left, right) => right[1] - left[1])
      .slice(0, 6);
  }, [events]);

  function submit(formEvent: FormEvent) {
    formEvent.preventDefault();
    onShowPlans();
  }

  const dateLine = new Intl.DateTimeFormat('es-ES', { weekday: 'long', day: 'numeric', month: 'long' })
    .format(now)
    .replace(/,/g, '')
    .split(' ')
    .filter((word) => word !== 'de')
    .join(' · ');

  return (
    <>
      <section className="border-b-[3px] border-foreground">
        <div className="grid lg:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)]">
          <div className="anim-fade-up flex min-w-0 flex-col px-4 pb-9 pt-8 sm:px-8 sm:pt-10 lg:px-10 lg:pb-10 lg:pt-12">
            <p className="label-caps text-foreground">{dateLine}</p>

            <h2 className="display-caps mt-5 text-[clamp(38px,11.6vw,66px)] lg:text-[clamp(52px,5.5vw,80px)]">
              <span className="block whitespace-nowrap text-foreground">Qué hacer</span>{' '}
              <span className="block whitespace-nowrap text-hot">en Madrid,</span>{' '}
              <span className="block whitespace-nowrap text-primary">resuelto.</span>
            </h2>

            <p className="mt-6 max-w-[46ch] text-[18px] leading-[1.55]">
              {loading ? (
                'Cargando la agenda de hoy…'
              ) : (
                <>
                  <strong className="tabular font-bold">{counts.today.toLocaleString('es-ES')} planes hoy</strong> de{' '}
                  {sourcesCount} agendas de la ciudad, cruzadas y sin duplicados.
                </>
              )}
            </p>

            <form onSubmit={submit} role="search" className="mt-7 flex max-w-[620px]">
              <label className="relative flex min-w-0 flex-1 items-center">
                <span className="sr-only">Buscar planes en Madrid</span>
                <Search className="pointer-events-none absolute left-4 h-5 w-5" aria-hidden="true" />
                <input
                  data-testid="search-input"
                  value={query}
                  onChange={(event) => onQueryChange(event.target.value)}
                  placeholder="Artista, sala o tema"
                  enterKeyHint="search"
                  className="field !h-14 border-r-0 pl-11 pr-9 text-[15.5px] sm:pl-12 sm:pr-10 sm:text-[17px]"
                />
                {query ? (
                  <button
                    type="button"
                    onClick={() => onQueryChange('')}
                    aria-label="Borrar búsqueda"
                    className="absolute right-2 grid h-9 w-9 place-items-center hover:bg-muted"
                  >
                    <X className="h-4 w-4" />
                  </button>
                ) : null}
              </label>
              <button type="submit" className="btn btn-ink !min-h-14 flex-shrink-0 !px-4 sm:!px-[22px]">
                Buscar
              </button>
            </form>

            {/* Atajos por tema, solo en escritorio: rellenan la columna y filtran de un toque. */}
            {!loading && todayTopics.length >= 3 ? (
              <div className="mt-10 hidden max-w-[620px] lg:mt-auto lg:block lg:pt-10">
                <p className="label-caps">Hoy, por temas</p>
                <ul className="mt-3 grid grid-cols-3 border-l-2 border-t-2 border-foreground">
                  {todayTopics.map(([category, count]) => (
                    <li key={category} className="border-b-2 border-r-2 border-foreground">
                      <button
                        type="button"
                        onClick={() => {
                          onDateFilterChange('today');
                          onCategoryPick(category);
                          onShowPlans();
                        }}
                        className="group flex w-full items-center justify-between gap-2 px-3.5 py-3 text-left transition-colors hover:bg-foreground hover:text-background"
                      >
                        <span className="flex min-w-0 items-center gap-2.5">
                          <span
                            aria-hidden="true"
                            className="h-3 w-3 flex-shrink-0"
                            style={{ backgroundColor: categoryColor(category) }}
                          />
                          <span className="truncate text-[14px] font-semibold">{categoryMeta(category).short}</span>
                        </span>
                        <span className="display-caps tabular text-[19px]">{count}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>

          <aside
            aria-labelledby="empieza-pronto"
            className="flex min-w-0 flex-col border-t-[3px] border-foreground lg:border-l-[3px] lg:border-t-0"
          >
            <div className="flex items-center justify-between gap-3 bg-foreground px-5 py-4 text-background">
              <h3 id="empieza-pronto" className="display-caps flex items-center gap-3 text-[20px]">
                <span className="live-square" aria-hidden="true" />
                Empieza pronto
              </h3>
              <span className="display-caps tabular bg-sun px-2 py-1 text-[20px] text-ink" aria-label={`Son las ${formatClock(now)}`}>
                {formatClock(now)}
              </span>
            </div>

            {loading ? (
              <ul aria-busy="true" className="flex-1">
                {Array.from({ length: 5 }).map((_, index) => (
                  <li key={index} className="flex animate-pulse items-center gap-4 border-b-2 border-foreground px-5 py-4">
                    <span className="h-7 w-16 bg-muted" />
                    <span className="h-4 flex-1 bg-muted" />
                  </li>
                ))}
              </ul>
            ) : soon.length === 0 ? (
              <p className="flex-1 px-5 py-8 text-[15px] leading-6">
                No quedan planes con hora para hoy. Los que duran todo el día siguen abiertos: míralos en la agenda.
              </p>
            ) : (
              <ol className="flex-1">
                {soon.map((event) => (
                  <li key={event.id} className="border-b-2 border-foreground">
                    <button
                      type="button"
                      onClick={() => onOpenEvent(event)}
                      className="group grid w-full grid-cols-[78px_minmax(0,1fr)_auto] items-center gap-x-4 px-5 py-3 text-left transition-colors hover:bg-muted"
                    >
                      <span className="flex flex-col">
                        <span className="display-caps tabular text-[25px]">{event.startTime}</span>
                        <span className="label-caps mt-1 !text-[10.5px] !font-semibold">{startsIn(event, now)}</span>
                      </span>
                      <span className="min-w-0">
                        <span className="flex items-start gap-2">
                          <span
                            aria-hidden="true"
                            className="mt-[5px] h-2.5 w-2.5 flex-shrink-0"
                            style={{ backgroundColor: categoryColor(event.primaryCategory) }}
                          />
                          <span className="line-clamp-2 text-[15.5px] font-semibold leading-snug group-hover:underline">
                            {event.titulo}
                          </span>
                        </span>
                        <span className="mt-0.5 block truncate pl-[18px] text-[13px] text-muted-foreground">
                          {event.lugar || event.direccion || 'Madrid'}
                        </span>
                      </span>
                      <span className="text-right">
                        {event.isFree ? (
                          <span className="tag-free">Gratis</span>
                        ) : event.priceLabel ? (
                          <span className="tabular whitespace-nowrap text-[13px] font-semibold">{event.priceLabel}</span>
                        ) : null}
                      </span>
                    </button>
                  </li>
                ))}
              </ol>
            )}

            <button
              type="button"
              onClick={() => {
                onDateFilterChange('today');
                onShowPlans();
              }}
              className="flex items-center justify-between gap-3 px-5 py-4 text-left font-display text-[13.5px] font-extrabold uppercase tracking-[0.12em] [font-stretch:110%] transition-colors hover:bg-foreground hover:text-background"
            >
              Ver los {counts.today.toLocaleString('es-ES')} planes de hoy
              <ArrowRight className="h-5 w-5" />
            </button>
          </aside>
        </div>

        {/* Tira de días: cada celda dice cuántos planes hay y filtra la agenda. */}
        <div
          className="scrollbar-none flex overflow-x-auto border-t-[3px] border-foreground sm:grid sm:grid-cols-5 sm:overflow-visible"
          role="group"
          aria-label="Cuándo"
        >
          {DAY_CELLS.map(({ key, label }) => {
            const active = dateFilter === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => {
                  onDateFilterChange(active ? 'all' : key);
                  if (!active) onShowPlans();
                }}
                aria-pressed={active}
                className={cn(
                  'flex min-w-[118px] flex-1 flex-col items-start border-r-2 border-foreground px-4 pb-4 pt-3.5 text-left transition-colors sm:min-w-0 sm:px-6',
                  active ? 'bg-sun text-ink' : 'hover:bg-muted',
                )}
              >
                <span className="label-caps">{label}</span>
                <span className="display-caps tabular mt-1.5 text-[34px]">
                  {loading ? '–' : counts.byDay[key].toLocaleString('es-ES')}
                </span>
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => onFreeOnlyChange(!freeOnly)}
            aria-pressed={freeOnly}
            className={cn(
              'flex min-w-[118px] flex-1 flex-col items-start px-4 pb-4 pt-3.5 text-left transition-colors sm:min-w-0 sm:px-6',
              freeOnly ? 'bg-hot text-hot-foreground' : 'hover:bg-muted',
            )}
          >
            <span className={cn('label-caps', !freeOnly && 'text-hot')}>Gratis</span>
            <span className="display-caps tabular mt-1.5 text-[34px]">
              {loading ? '–' : counts.free.toLocaleString('es-ES')}
            </span>
          </button>
        </div>
      </section>

      {/* Banda amarilla: el cuestionario y el azar. */}
      <section className="border-b-[3px] border-foreground bg-amarillo text-ink">
        <div className="grid items-center gap-7 px-4 py-9 sm:px-8 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)] lg:px-10 lg:py-11">
          <div>
            <h2 className="display-caps text-[clamp(34px,5.4vw,56px)]">
              <span className="block">¿No sabes qué hacer?</span>{' '}
              <span className="block text-rojo">Te lo decimos.</span>
            </h2>
            <p className="mt-4 max-w-[48ch] text-[16.5px] leading-[1.55]">
              Cinco preguntas sobre lo que te gusta, con quién sales y cuánto quieres gastar, y la agenda se ordena con lo
              que encaja contigo.
            </p>
          </div>
          <div className="grid min-w-0 gap-3">
            <button
              type="button"
              onClick={onOpenQuiz}
              className="btn !min-h-[56px] w-full justify-between border-ink bg-ink !px-4 !text-[13px] !whitespace-normal text-left text-cream hover:border-azul hover:bg-azul sm:!min-h-[60px] sm:!px-6 sm:!text-[15px]"
            >
              <span>{answeredQuiz ? 'Afinar mis respuestas' : 'Dime qué me pega'}</span>
              <ArrowRight className="h-5 w-5 flex-shrink-0" />
            </button>
            <button
              type="button"
              onClick={onSurprise}
              className="btn !min-h-[56px] w-full justify-between border-ink bg-ink !px-4 !text-[13px] !whitespace-normal text-left text-cream hover:border-rojo hover:bg-rojo sm:!min-h-[60px] sm:!px-6 sm:!text-[15px]"
              title="Abre un plan al azar de esta semana"
            >
              <span>Sorpréndeme con un plan</span>
              <ArrowRight className="h-5 w-5 flex-shrink-0" />
            </button>
          </div>
        </div>
      </section>
    </>
  );
}
