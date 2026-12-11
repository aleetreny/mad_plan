import { lazy, Suspense, useCallback, useDeferredValue, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ArrowRight, Loader2, Map as MapIcon, RotateCcw, X } from 'lucide-react';
import { SeoHead } from '../../app/seo/SeoHead';
import {
  deriveCityStats,
  deriveFacetOptions,
  deriveFeaturedEvents,
  deriveVisibleEvents,
  filterAndRankEvents,
  hasActiveFilters,
} from '../../domain/madplan/filters';
import { PAGE_SIZE } from '../../domain/madplan/constants';
import { useUser } from '../preferences/context/useUser';
import { useMadPlanData } from '../../shared/hooks/useMadPlanData';
import { BrandLockup } from '../../shared/ui/BrandMark';
import { EventCard } from '../../shared/ui/EventCard';
import { EventModal } from '../../shared/ui/EventModal';
import { Navbar } from '../../shared/ui/Navbar';
import { NewsCard } from '../../shared/ui/NewsCard';
import type { MadPlanEvent, MadPlanNews } from '../../domain/madplan/types';
import { AgendaDrawer } from '../agenda/AgendaDrawer';
import { HeroToday } from './HeroToday';
import { FilterBar } from './FilterBar';
import { QuizModal } from '../preferences/QuizModal';
import { VibeSelector } from '../preferences/VibeSelector';
import { useDiscoveryState } from './useDiscoveryState';

const MapView = lazy(() => import('./MapView').then((module) => ({ default: module.MapView })));

const PAD = 'px-4 sm:px-8 lg:px-10';

function formatUpdatedAt(updatedAt: Date | null): string | null {
  if (!updatedAt) return null;
  const now = new Date();
  const diffHours = Math.max(0, Math.round((now.getTime() - updatedAt.getTime()) / 3600000));
  if (diffHours < 1) return 'hace un momento';
  if (diffHours < 24) return `hace ${diffHours} h`;
  const diffDays = Math.round(diffHours / 24);
  return diffDays === 1 ? 'ayer' : `hace ${diffDays} días`;
}

/**
 * Latest items taking turns between outlets, so one prolific source cannot
 * fill the whole strip. `items` must already be sorted newest first.
 */
function pickAcrossSources(items: MadPlanNews[], count: number): MadPlanNews[] {
  const queues = new Map<string, MadPlanNews[]>();
  items.forEach((item) => {
    const queue = queues.get(item.fuente) ?? [];
    queue.push(item);
    queues.set(item.fuente, queue);
  });
  const picked: MadPlanNews[] = [];
  while (picked.length < count && Array.from(queues.values()).some((queue) => queue.length > 0)) {
    queues.forEach((queue) => {
      const next = queue.shift();
      if (next && picked.length < count) picked.push(next);
    });
  }
  return picked;
}

/**
 * Cabecera de sección del cartel: un bloque de tinta con la cifra real de la
 * sección (cuántos planes, cuántas noticias) y el título entre dos filetes.
 */
function SectionHeading({
  count,
  title,
  lede,
  action,
  id,
}: {
  count: number | string;
  title: string;
  lede?: string;
  action?: ReactNode;
  id?: string;
}) {
  return (
    <div className="border-y-[3px] border-foreground">
      <div className="flex flex-wrap items-stretch">
        <div className="flex min-w-[96px] items-center justify-center bg-foreground px-4 py-4 text-background sm:min-w-[128px] sm:px-5">
          <span className="display-caps tabular text-[30px] sm:text-[42px]">
            {typeof count === 'number' ? count.toLocaleString('es-ES') : count}
          </span>
        </div>
        <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-3 sm:px-6">
          <div className="min-w-0">
            <h2 id={id} className="display-caps text-[22px] sm:text-[27px]">
              {title}
            </h2>
            {lede ? <p className="mt-1.5 text-[14.5px] text-muted-foreground">{lede}</p> : null}
          </div>
          {action}
        </div>
      </div>
    </div>
  );
}

export function Dashboard() {
  const { events, news, updatedAt, loading, error, retry } = useMadPlanData();
  const {
    profile,
    addToAgenda,
    removeFromAgenda,
    isInAgenda,
    setAnsweredQuiz,
    setBudget,
    setCompanion,
    setInterests,
    setVibe,
    setZones,
  } = useUser();
  const [selectedEvent, setSelectedEvent] = useState<MadPlanEvent | null>(null);
  const [agendaOpen, setAgendaOpen] = useState(false);
  const [quizOpen, setQuizOpen] = useState(false);
  const [newsSource, setNewsSource] = useState<string | null>(null);
  const {
    state,
    clearAll,
    loadMore,
    setCategory,
    setDateFilter,
    setFreeOnly,
    setQuery,
    setSource,
    setView,
    setZone,
  } = useDiscoveryState();

  const deferredQuery = useDeferredValue(state.query);
  const effectiveState = useMemo(() => ({ ...state, query: deferredQuery }), [state, deferredQuery]);

  const facets = useMemo(() => deriveFacetOptions(events), [events]);
  const rankedEvents = useMemo(
    () => filterAndRankEvents(events, effectiveState, profile),
    [events, effectiveState, profile],
  );
  const featuredEvents = useMemo(() => deriveFeaturedEvents(events, profile), [events, profile]);
  const stats = useMemo(() => deriveCityStats(events, news), [events, news]);
  const radarNews = useMemo(() => pickAcrossSources(news, 3), [news]);
  const newsBySource = useMemo(() => {
    const counts = new Map<string, { label: string; count: number }>();
    news.forEach((item) => {
      const entry = counts.get(item.fuente) ?? { label: item.sourceLabel, count: 0 };
      entry.count += 1;
      counts.set(item.fuente, entry);
    });
    return Array.from(counts.entries()).sort((left, right) => right[1].count - left[1].count);
  }, [news]);
  const visibleNews = useMemo(
    () => (newsSource ? news.filter((item) => item.fuente === newsSource) : news),
    [news, newsSource],
  );
  const agendaEvents = events.filter((event) => profile.agenda.includes(event.id));
  const filtersActive = hasActiveFilters(state);
  const updatedLabel = formatUpdatedAt(updatedAt);

  // Los destacados no se repiten como primeras tarjetas de la parrilla.
  const featuredShown = useMemo(
    () => (!filtersActive ? featuredEvents.slice(0, 3) : []),
    [featuredEvents, filtersActive],
  );
  const gridEvents = useMemo(() => {
    if (featuredShown.length === 0) return rankedEvents;
    const featuredIds = new Set(featuredShown.map((entry) => entry.event.id));
    return rankedEvents.filter((entry) => !featuredIds.has(entry.event.id));
  }, [rankedEvents, featuredShown]);
  const visibleEvents = deriveVisibleEvents(gridEvents, state.showCount);
  const remaining = gridEvents.length - state.showCount;

  // Deep-link del detalle: abrir un plan escribe ?plan=<id> en la URL, de
  // modo que el enlace se puede compartir y restaurar tal cual.
  const [pendingPlanId, setPendingPlanId] = useState<string | null>(
    () => new URLSearchParams(window.location.search).get('plan'),
  );
  const [dismissedMissingPlan, setDismissedMissingPlan] = useState(false);

  const openEvent = useCallback((event: MadPlanEvent | null) => {
    setPendingPlanId(null);
    setDismissedMissingPlan(true);
    setSelectedEvent(event);
    const params = new URLSearchParams(window.location.search);
    if (event) params.set('plan', event.id);
    else params.delete('plan');
    const query = params.toString();
    window.history.replaceState(null, '', `${window.location.pathname}${query ? `?${query}` : ''}`);
  }, []);

  // Estado derivado, no efecto: hasta la primera interacción, el ?plan= de la
  // URL de llegada abre su detalle en cuanto los datos están disponibles.
  const effectiveSelectedEvent =
    selectedEvent ??
    (pendingPlanId ? events.find((event) => event.id === pendingPlanId) ?? null : null);

  const missingPlanNotice =
    !loading &&
    !dismissedMissingPlan &&
    Boolean(pendingPlanId) &&
    events.length > 0 &&
    !effectiveSelectedEvent;

  // Limpia de la URL un ?plan= caducado o inexistente sin disparar renders extra.
  useEffect(() => {
    if (!missingPlanNotice) return;
    const params = new URLSearchParams(window.location.search);
    if (!params.has('plan')) return;
    params.delete('plan');
    const query = params.toString();
    window.history.replaceState(null, '', `${window.location.pathname}${query ? `?${query}` : ''}`);
  }, [missingPlanNotice]);

  function surpriseMe() {
    const pool = events.filter((event) => event.isToday || event.isThisWeek || event.isOngoing);
    const candidates = pool.length > 0 ? pool : events;
    if (candidates.length === 0) return;
    openEvent(candidates[Math.floor(Math.random() * candidates.length)]);
  }

  function scrollToPlans() {
    document.getElementById('planes')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function changeView(view: typeof state.view) {
    setView(view);
    window.scrollTo({ top: 0 });
  }

  const filterProps = {
    categories: facets.categories,
    sources: facets.sources,
    activeCategory: state.category,
    activeSource: state.source,
    dateFilter: state.dateFilter,
    freeOnly: state.freeOnly,
    activeZone: state.zone,
    onCategoryChange: setCategory,
    onSourceChange: setSource,
    onDateFilterChange: setDateFilter,
    onFreeOnlyChange: setFreeOnly,
    onZoneChange: setZone,
    onClear: clearAll,
    hasActiveFilters: filtersActive,
  };

  // Esqueletos con la forma real de las tarjetas: la página «aparece» en vez
  // de mostrar un spinner vacío mientras baja el feed.
  const loadingBlock = (
    <div aria-busy="true" aria-label="Cargando planes" className="grid gap-4 sm:grid-cols-2 sm:gap-5 lg:grid-cols-3 xl:grid-cols-4">
      {Array.from({ length: 8 }).map((_, index) => (
        <div key={index} className="card flex animate-pulse overflow-hidden sm:flex-col">
          <div className="h-[132px] w-[116px] flex-shrink-0 bg-muted sm:aspect-[16/10] sm:h-auto sm:w-full" />
          <div className="flex-1 space-y-3 p-4">
            <div className="h-5 w-1/3 bg-muted" />
            <div className="h-4 w-5/6 bg-muted" />
            <div className="h-3 w-2/3 bg-muted" />
          </div>
        </div>
      ))}
    </div>
  );

  return (
    // El marco del cartel: una columna con filetes laterales en pantallas anchas.
    <div className="pb-safe-nav">
      <div className="mx-auto min-h-screen w-full max-w-[1320px] md:border-x-[3px] md:border-foreground">
        <SeoHead events={events} news={news} />
        <Navbar
          view={state.view}
          onViewChange={changeView}
          agendaCount={agendaEvents.length}
          onOpenAgenda={() => setAgendaOpen(true)}
        />

        <main id="main-content">
          {missingPlanNotice ? (
            <div
              role="status"
              className={`${PAD} flex items-center justify-between gap-3 border-b-[3px] border-foreground bg-sun py-3 text-[14.5px] font-semibold text-ink`}
            >
              <span>Ese plan ya ha pasado o ya no figura en la agenda de hoy. Aquí tienes los planes vigentes.</span>
              <button
                type="button"
                onClick={() => setDismissedMissingPlan(true)}
                className="grid h-8 w-8 flex-shrink-0 place-items-center border-2 border-ink hover:bg-ink hover:text-cream"
                aria-label="Cerrar aviso"
              >
                <X className="h-4 w-4" strokeWidth={2.5} />
              </button>
            </div>
          ) : null}

          {state.view === 'list' ? (
            <>
              <HeroToday
                events={events}
                loading={loading}
                sourcesCount={facets.sources.length}
                query={state.query}
                dateFilter={state.dateFilter}
                freeOnly={state.freeOnly}
                answeredQuiz={profile.answeredQuiz}
                onQueryChange={setQuery}
                onDateFilterChange={setDateFilter}
                onFreeOnlyChange={setFreeOnly}
                onCategoryPick={setCategory}
                onOpenEvent={openEvent}
                onOpenQuiz={() => setQuizOpen(true)}
                onSurprise={surpriseMe}
                onShowPlans={() => window.setTimeout(scrollToPlans, 60)}
              />

              <section aria-label="Qué te apetece" className={`${PAD} border-b-[3px] border-foreground py-5`}>
                <VibeSelector current={profile.vibe} onSelect={setVibe} />
              </section>

              {featuredShown.length > 0 ? (
                <section className="-mt-[3px]">
                  <SectionHeading
                    count={featuredShown.length}
                    title="Elegidos para ti"
                    lede="Según lo que nos has contado y lo que pasa esta semana."
                    action={
                      <button type="button" onClick={() => setQuizOpen(true)} className="text-link text-[14px] uppercase tracking-[0.06em]">
                        Ajustar
                      </button>
                    }
                  />
                  <div className={`${PAD} grid gap-4 py-7 sm:grid-cols-2 sm:gap-5 xl:grid-cols-3`}>
                    {featuredShown.map(({ event, score }, index) => (
                      <EventCard
                        key={`featured-${event.id}`}
                        event={event}
                        matchScore={score}
                        inAgenda={isInAgenda(event.id)}
                        onOpen={() => openEvent(event)}
                        onToggleAgenda={() =>
                          isInAgenda(event.id) ? removeFromAgenda(event.id) : addToAgenda(event.id)
                        }
                        priority={index === 0}
                      />
                    ))}
                  </div>
                </section>
              ) : null}

              <section id="planes" className="-mt-[3px] scroll-mt-[61px] md:scroll-mt-[69px]">
                <SectionHeading
                  count={loading ? '…' : gridEvents.length}
                  title="Todos los planes"
                  lede={
                    loading
                      ? 'Cargando planes…'
                      : `${filtersActive ? 'Con los filtros actuales' : 'En Madrid y alrededores'}${state.zone ? `, cerca de ${state.zone}` : ''}.`
                  }
                  action={
                    <button type="button" onClick={() => changeView('map')} className="btn btn-outline !min-h-10 !px-4">
                      <MapIcon className="h-4 w-4" strokeWidth={2.5} />
                      Ver en el mapa
                    </button>
                  }
                />

                <div className={`${PAD} space-y-6 pb-12 pt-6`}>
                  <FilterBar {...filterProps} />

                  {loading ? loadingBlock : null}

                  {!loading && error ? (
                    <div role="alert" className="card border-hot p-5 text-[15px] leading-6">
                      <p className="font-bold">No hemos podido cargar la agenda.</p>
                      <p className="mt-1 text-muted-foreground">{error}</p>
                      <button type="button" onClick={retry} className="btn btn-ink mt-4 !min-h-10 !px-4">
                        <RotateCcw className="h-4 w-4" strokeWidth={2.5} />
                        Reintentar
                      </button>
                    </div>
                  ) : null}

                  {!loading && !error && gridEvents.length === 0 ? (
                    <div className="card px-6 py-12 text-center">
                      <h3 className="display-caps text-[28px]">Nada con estos filtros</h3>
                      <p className="mx-auto mt-3 max-w-md text-[15px] leading-6 text-muted-foreground">
                        Quita algún filtro, prueba otro barrio o amplía las fechas.
                      </p>
                      <button type="button" onClick={clearAll} className="btn btn-ink mt-6">
                        Quitar filtros
                      </button>
                    </div>
                  ) : null}

                  {!loading && gridEvents.length > 0 ? (
                    <>
                      <div className="grid gap-4 sm:grid-cols-2 sm:gap-5 lg:grid-cols-3 xl:grid-cols-4">
                        {visibleEvents.map(({ event, score }, index) => (
                          <EventCard
                            key={event.id}
                            event={event}
                            matchScore={profile.answeredQuiz || profile.vibe ? score : undefined}
                            inAgenda={isInAgenda(event.id)}
                            onOpen={() => openEvent(event)}
                            onToggleAgenda={() =>
                              isInAgenda(event.id) ? removeFromAgenda(event.id) : addToAgenda(event.id)
                            }
                            priority={index === 0 && state.showCount === PAGE_SIZE}
                          />
                        ))}
                      </div>

                      {remaining > 0 ? (
                        <div className="flex flex-col items-center gap-2.5 pt-3">
                          <button type="button" onClick={loadMore} className="btn btn-ink min-w-[240px]">
                            Ver más planes
                          </button>
                          <p className="label-caps tabular text-muted-foreground">
                            Quedan {remaining.toLocaleString('es-ES')}
                          </p>
                        </div>
                      ) : null}
                    </>
                  ) : null}
                </div>
              </section>

              {radarNews.length > 0 ? (
                <section className="pb-12">
                  <SectionHeading
                    count={news.length}
                    title="Lo que se cuece en Madrid"
                    lede="Las últimas noticias de cultura, ocio y ciudad."
                    action={
                      <button
                        type="button"
                        onClick={() => changeView('news')}
                        className="text-link inline-flex items-center gap-1.5 text-[14px] uppercase tracking-[0.06em]"
                      >
                        Todas las noticias
                        <ArrowRight className="h-4 w-4" strokeWidth={2.5} />
                      </button>
                    }
                  />
                  <div className={`${PAD} grid gap-4 pt-6 md:grid-cols-2 lg:grid-cols-3 lg:gap-5`}>
                    {radarNews.map((item) => (
                      <NewsCard key={item.id} news={item} />
                    ))}
                  </div>
                </section>
              ) : null}
            </>
          ) : null}

          {state.view === 'map' ? (
            loading ? (
              <div className="grid h-[calc(100dvh-128px)] min-h-[420px] place-items-center bg-muted md:h-[calc(100dvh-72px)]">
                <Loader2 className="h-8 w-8 animate-spin" aria-label="Cargando el mapa" />
              </div>
            ) : (
              <Suspense
                fallback={
                  <div className="grid h-[calc(100dvh-128px)] min-h-[420px] place-items-center bg-muted md:h-[calc(100dvh-72px)]">
                    <Loader2 className="h-8 w-8 animate-spin" aria-label="Cargando el mapa" />
                  </div>
                }
              >
                <MapView
                  events={rankedEvents.map((entry) => entry.event)}
                  totalFiltered={rankedEvents.length}
                  onOpenEvent={openEvent}
                  controls={<FilterBar {...filterProps} tone="compact" />}
                />
              </Suspense>
            )
          ) : null}

          {state.view === 'news' ? (
            <section className="pb-12">
              <div className={`${PAD} border-b-[3px] border-foreground pb-9 pt-10`}>
                <p className="label-caps">Actualidad</p>
                <h2 className="display-caps mt-4 text-[clamp(42px,7vw,84px)]">
                  <span className="block">Lo que pasa</span>{' '}
                  <span className="block text-hot">en Madrid.</span>
                </h2>
                <p className="mt-5 max-w-[62ch] text-[17px] leading-[1.6]">
                  Lo último sobre cultura, ocio y ciudad
                  {newsBySource.length > 3
                    ? ` de ${newsBySource.length} medios`
                    : newsBySource.length > 0
                      ? `, de ${newsBySource.map(([, entry]) => entry.label).join(', ').replace(/, ([^,]*)$/, ' y $1')}`
                      : ''}
                  . Solo noticias de las últimas tres semanas; cada una enlaza a su medio.
                </p>
              </div>

              {newsBySource.length > 1 ? (
                <div className={`${PAD} scrollbar-none overflow-x-auto border-b-[3px] border-foreground py-4`}>
                  <div className="segmented" role="group" aria-label="Medio">
                    <button type="button" onClick={() => setNewsSource(null)} aria-pressed={newsSource === null}>
                      Todos <span className="tabular opacity-70">{news.length}</span>
                    </button>
                    {newsBySource.map(([key, entry]) => (
                      <button key={key} type="button" onClick={() => setNewsSource(key)} aria-pressed={newsSource === key}>
                        {entry.label} <span className="tabular opacity-70">{entry.count}</span>
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}

              <div className={`${PAD} pt-7`}>
                {loading ? loadingBlock : null}
                {!loading && news.length === 0 ? (
                  <div className="card px-6 py-12 text-center">
                    <h3 className="display-caps text-[28px]">Sin noticias recientes</h3>
                    <p className="mx-auto mt-3 max-w-md text-[15px] leading-6 text-muted-foreground">
                      Las noticias se actualizan cada mañana. Mientras tanto, la agenda sigue al día.
                    </p>
                    <button type="button" onClick={() => changeView('list')} className="btn btn-ink mt-6">
                      Ver los planes
                    </button>
                  </div>
                ) : null}

                <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
                  {visibleNews.map((item, index) => (
                    <NewsCard key={item.id} news={item} variant={index === 0 ? 'lead' : 'featured'} />
                  ))}
                </div>
              </div>
            </section>
          ) : null}
        </main>

        {state.view !== 'map' ? (
          <footer className="border-t-[3px] border-foreground bg-ink text-cream">
            <div className="flex h-3" aria-hidden="true">
              <span className="flex-1 bg-rojo" />
              <span className="flex-1 bg-amarillo" />
              <span className="flex-1 bg-azul" />
            </div>
            <div className={`${PAD} grid gap-8 py-10 md:grid-cols-[minmax(0,1fr)_auto] md:items-end`}>
              <div className="max-w-[54ch]">
                <BrandLockup className="text-cream" size={40} />
                <p className="mt-5 text-[15px] leading-[1.6] text-cream/80">
                  Hecho en Madrid para no perderse Madrid. Juntamos las agendas públicas de {facets.sources.length || 'varias'}{' '}
                  fuentes, quitamos los duplicados y lo ordenamos cada mañana.
                </p>
              </div>
              <dl className="grid grid-cols-3 border-2 border-cream text-left md:min-w-[420px]">
                <div className="min-w-0 border-r-2 border-cream px-3 py-3 sm:px-4">
                  <dt className="label-caps text-cream/70">Planes</dt>
                  <dd className="display-caps tabular mt-1.5 text-[20px] sm:text-[24px]">{stats.total.toLocaleString('es-ES')}</dd>
                </div>
                <div className="min-w-0 border-r-2 border-cream px-3 py-3 sm:px-4">
                  <dt className="label-caps text-cream/70">Noticias</dt>
                  <dd className="display-caps tabular mt-1.5 text-[20px] sm:text-[24px]">{stats.news.toLocaleString('es-ES')}</dd>
                </div>
                <div className="min-w-0 px-3 py-3 sm:px-4">
                  <dt className="label-caps text-cream/70">Datos</dt>
                  <dd className="display-caps mt-1.5 break-words text-[14px] leading-tight sm:text-[16px]">{updatedLabel ?? 'Cada mañana'}</dd>
                </div>
              </dl>
            </div>
          </footer>
        ) : null}
      </div>

      <QuizModal
        open={quizOpen}
        initialProfile={profile}
        onClose={() => setQuizOpen(false)}
        onFinish={({ interests, vibe, budget, companion, zones }) => {
          setInterests(interests);
          setVibe(vibe);
          setBudget(budget);
          setCompanion(companion);
          setZones(zones);
          setAnsweredQuiz(true);
          setQuizOpen(false);
        }}
      />
      <EventModal
        event={effectiveSelectedEvent}
        inAgenda={effectiveSelectedEvent ? isInAgenda(effectiveSelectedEvent.id) : false}
        matchScore={effectiveSelectedEvent ? rankedEvents.find((entry) => entry.event.id === effectiveSelectedEvent.id)?.score : undefined}
        onClose={() => openEvent(null)}
        onToggleAgenda={() => {
          if (!effectiveSelectedEvent) return;
          if (isInAgenda(effectiveSelectedEvent.id)) removeFromAgenda(effectiveSelectedEvent.id);
          else addToAgenda(effectiveSelectedEvent.id);
        }}
      />
      <AgendaDrawer
        open={agendaOpen}
        events={agendaEvents}
        onClose={() => setAgendaOpen(false)}
        onRemove={removeFromAgenda}
        onOpenEvent={(event) => {
          setAgendaOpen(false);
          openEvent(event);
        }}
      />
    </div>
  );
}
