import { PAGE_SIZE, ZONES } from './constants';
import { distanceKm, foldSearchText, madridDayNumber } from './formatters';
import type {
  DiscoveryDateFilter,
  DiscoveryState,
  MadPlanEvent,
  MadPlanNews,
  UserProfile,
  VibeMode,
} from './types';

// All keywords are pre-folded (accent-free lowercase) to match `event.searchBlob`.
const VIBE_KEYWORDS: Record<Exclude<VibeMode, null>, string[]> = {
  cultural: ['arte', 'exposicion', 'museo', 'cine', 'teatro', 'danza', 'literatura', 'patrimonio'],
  fiesta: ['concierto', 'festival', 'dj', 'noche', 'club', 'musica', 'directo'],
  relax: ['bienestar', 'paseo', 'retiro', 'jardin', 'mindfulness', 'spa', 'relax'],
  foodie: ['gastronomia', 'tapa', 'mercado', 'cata', 'vino', 'brunch', 'comida'],
  aventura: ['deporte', 'running', 'trail', 'bici', 'outdoor', 'aventura', 'aire libre'],
  familiar: ['familia', 'infantil', 'ninos', 'peques', 'taller', 'cuento', 'marionetas'],
};

const INTEREST_KEYWORDS: Record<string, string[]> = {
  'arte y exposiciones': ['arte', 'exposicion', 'exposiciones', 'museo', 'galeria', 'pintura', 'escultura', 'fotografia'],
  conciertos: ['concierto', 'musica', 'festival', 'directo', 'jazz', 'flamenco', 'sinfonic'],
  gastronomia: ['gastronomia', 'tapa', 'cata', 'vino', 'brunch', 'cocina', 'restaurante', 'degustacion'],
  'cine y escena': ['cine', 'pelicula', 'teatro', 'danza', 'monologo', 'musical', 'opera', 'comedia'],
  'running y outdoor': ['running', 'carrera', 'trail', 'deporte', 'outdoor', 'aire libre', 'senderismo', 'bici', 'naturaleza'],
  familia: ['familia', 'infantil', 'ninos', 'peques', 'cuentacuentos', 'titeres', 'marionetas'],
};

const FAMILY_HINTS = ['familia', 'ninos', 'infantil', 'peques'];
const FRIENDS_HINTS = ['concierto', 'festival', 'afterwork', 'grupo', 'dj', 'beer', 'brunch'];
const PAIR_HINTS = ['romantico', 'cena', 'pareja', 'cocktail', 'velada'];
const SOLO_HINTS = ['lectura', 'cine', 'museo', 'visita guiada', 'exposicion'];

function includesAny(text: string, needles: string[]): number {
  return needles.reduce((hits, needle) => hits + (text.includes(needle) ? 1 : 0), 0);
}

export function scoreEvent(event: MadPlanEvent, profile: UserProfile): number {
  let score = 0;

  if (profile.vibe) {
    const vibeHits = includesAny(event.searchBlob, VIBE_KEYWORDS[profile.vibe]);
    score += Math.min(38, vibeHits * 9);
  }

  if (profile.interests.length > 0) {
    const interestNeedles = new Set<string>();
    for (const rawInterest of profile.interests) {
      const folded = foldSearchText(rawInterest);
      const mapped = INTEREST_KEYWORDS[folded];
      if (mapped) {
        mapped.forEach((word) => interestNeedles.add(word));
      } else if (folded) {
        interestNeedles.add(folded);
      }
    }
    score += Math.min(28, includesAny(event.searchBlob, Array.from(interestNeedles)) * 7);
  }

  if (profile.budget === 'free' && event.isFree) score += 18;
  if (profile.budget === 'moderate') {
    const numericPrice = typeof event.precio === 'number' ? event.precio : null;
    if (event.isFree || (numericPrice !== null && numericPrice <= 25)) score += 12;
  }
  if (profile.budget === 'flexible') score += 4;

  if (profile.companion === 'family') score += includesAny(event.searchBlob, FAMILY_HINTS) * 8;
  if (profile.companion === 'friends') score += includesAny(event.searchBlob, FRIENDS_HINTS) * 7;
  if (profile.companion === 'pair') score += includesAny(event.searchBlob, PAIR_HINTS) * 7;
  if (profile.companion === 'solo') score += includesAny(event.searchBlob, SOLO_HINTS) * 7;

  if (profile.zones.length > 0 && profile.zones.some((zone) => matchesZone(event, zone))) {
    score += 10;
  }

  if (event.isToday) score += 8;
  if (event.isFree) score += 3;
  if (event.imagen) score += 2;

  return Math.max(0, Math.min(99, score));
}

export function matchesDateFilter(event: MadPlanEvent, filter: DiscoveryDateFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'today') return event.isToday || event.isOngoing;
  if (filter === 'tomorrow') return event.isTomorrow;
  if (filter === 'weekend') return event.isThisWeekend;
  if (filter === 'week') return event.isThisWeek || event.isOngoing;
  return event.isThisMonth || event.isOngoing;
}

/**
 * Zone match by real distance when the event has coordinates, with a
 * text-match fallback for events that mention the barrio in their venue
 * or address.
 */
export function matchesZone(event: MadPlanEvent, zoneName: string): boolean {
  const zone = ZONES.find((item) => item.name === zoneName);
  if (!zone) return true;

  if (event.hasCoordinates && event.latitud != null && event.longitud != null) {
    return distanceKm(event.latitud, event.longitud, zone.lat, zone.lon) <= zone.radiusKm;
  }

  return foldSearchText(event.locationLabel).includes(foldSearchText(zoneName));
}

/**
 * Avoid monotonous walls of near-identical plans: caps consecutive cards of
 * the same category at two, deferring the excess a little further down.
 */
function diversifyByCategory<T extends { event: MadPlanEvent }>(entries: T[]): T[] {
  const result: T[] = [];
  const pending: T[] = [];

  const lastTwoAre = (category: string) =>
    result.length >= 2 &&
    result[result.length - 1].event.primaryCategory === category &&
    result[result.length - 2].event.primaryCategory === category;

  const drainPending = () => {
    for (let index = 0; index < pending.length; index += 1) {
      if (!lastTwoAre(pending[index].event.primaryCategory)) {
        result.push(pending.splice(index, 1)[0]);
        index = -1; // rescan from the start after each successful insert
      }
    }
  };

  for (const entry of entries) {
    if (lastTwoAre(entry.event.primaryCategory)) {
      pending.push(entry);
    } else {
      result.push(entry);
      drainPending();
    }
  }
  return result.concat(pending);
}

export function filterAndRankEvents(events: MadPlanEvent[], state: DiscoveryState, profile: UserProfile) {
  // Word-level AND matching: "jazz retiro" finds plans mentioning both
  // words anywhere, in any order.
  const queryTokens = foldSearchText(state.query.trim()).split(/\s+/).filter(Boolean);
  const personalized = profile.answeredQuiz || Boolean(profile.vibe);

  const ranked = events
    .filter((event) => {
      if (state.source && event.fuente !== state.source && !(event.fuentes_relacionadas || []).includes(state.source)) return false;
      if (state.category && !event.categoriesList.includes(state.category)) return false;
      if (state.freeOnly && !event.isFree) return false;
      if (state.zone && !matchesZone(event, state.zone)) return false;
      if (queryTokens.length > 0 && !queryTokens.every((token) => event.searchBlob.includes(token))) return false;
      return matchesDateFilter(event, state.dateFilter);
    })
    .map((event) => ({ event, score: scoreEvent(event, profile) }))
    .sort((left, right) => {
      if (personalized && right.score !== left.score) return right.score - left.score;
      const leftDay = left.event.primaryDate ? madridDayNumber(left.event.primaryDate) : Number.MAX_SAFE_INTEGER;
      const rightDay = right.event.primaryDate ? madridDayNumber(right.event.primaryDate) : Number.MAX_SAFE_INTEGER;
      if (leftDay !== rightDay) return leftDay - rightDay;
      // Same day: one-off events with a real date beat long-running "en curso"
      // exhibitions, so the front page feels alive instead of static.
      if (left.event.isOngoing !== right.event.isOngoing) return left.event.isOngoing ? 1 : -1;
      const leftTime = left.event.primaryDate?.getTime() || 0;
      const rightTime = right.event.primaryDate?.getTime() || 0;
      if (leftTime !== rightTime) return leftTime - rightTime;
      return left.event.titulo.localeCompare(right.event.titulo, 'es-ES');
    });

  // Only the neutral browse view gets diversified; explicit filters or a
  // personal profile mean the user already chose what they want to see.
  if (!personalized && !state.category && queryTokens.length === 0) {
    return diversifyByCategory(ranked);
  }
  return ranked;
}

export function deriveFacetOptions(events: MadPlanEvent[]) {
  const categories = new Map<string, number>();
  const sources = new Map<string, number>();

  events.forEach((event) => {
    sources.set(event.fuente, (sources.get(event.fuente) || 0) + 1);
    event.categoriesList.forEach((category) => {
      categories.set(category, (categories.get(category) || 0) + 1);
    });
  });

  return {
    categories: Array.from(categories.entries())
      .sort((left, right) => right[1] - left[1])
      .map(([category]) => category),
    sources: Array.from(sources.entries())
      .sort((left, right) => right[1] - left[1])
      .map(([source]) => source),
  };
}

export function deriveFeaturedEvents(events: MadPlanEvent[], profile: UserProfile) {
  if (!profile.answeredQuiz && !profile.vibe) return [];
  return events
    // Featured picks must be concrete, dated plans — undated editorial
    // guides score high on keywords but are not something you can attend.
    .filter((event) => event.modo_fecha !== 'sin_fecha' && event.primaryDate)
    .map((event) => ({ event, score: scoreEvent(event, profile) }))
    .filter((entry) => entry.score > 20)
    .sort((left, right) => {
      if (right.score !== left.score) return right.score - left.score;
      return (left.event.primaryDate?.getTime() || 0) - (right.event.primaryDate?.getTime() || 0);
    })
    .slice(0, 6);
}

export interface CityStats {
  total: number;
  freeToday: number;
  today: number;
  withCoordinates: number;
  news: number;
}

export function deriveCityStats(events: MadPlanEvent[], news: MadPlanNews[]): CityStats {
  return {
    total: events.length,
    freeToday: events.filter((event) => (event.isToday || event.isOngoing) && event.isFree).length,
    today: events.filter((event) => event.isToday || event.isOngoing).length,
    withCoordinates: events.filter((event) => event.hasCoordinates).length,
    news: news.length,
  };
}

export function deriveVisibleEvents(scoredEvents: Array<{ event: MadPlanEvent; score: number }>, showCount: number) {
  return scoredEvents.slice(0, showCount);
}

export function hasActiveFilters(state: DiscoveryState): boolean {
  return Boolean(state.query || state.source || state.category || state.zone || state.freeOnly || state.dateFilter !== 'all');
}

export function nextShowCount(current: number): number {
  return current + PAGE_SIZE;
}

/**
 * Próximos planes con hora que empiezan a partir de `now` (hoy y, si no
 * quedan suficientes, mañana), para el panel «Empieza pronto».
 */
export function deriveStartingSoon(events: MadPlanEvent[], now = new Date(), limit = 7): MadPlanEvent[] {
  const horizon = now.getTime() + 30 * 3600000;
  const seenTitles = new Set<string>();
  const perSlot = new Map<string, number>();
  return events
    .filter((event) => {
      if (event.isOngoing || !event.startTime || !event.primaryDate) return false;
      const start = event.primaryDate.getTime();
      return start >= now.getTime() - 10 * 60000 && start <= horizon;
    })
    .sort((left, right) => (left.primaryDate?.getTime() ?? 0) - (right.primaryDate?.getTime() ?? 0))
    .filter((event) => {
      // Un mismo ciclo con varias salas a la misma hora ocuparía todo el panel,
      // y a las en punto empiezan decenas: máximo dos por franja horaria.
      const key = event.titulo.toLocaleLowerCase('es-ES').slice(0, 40);
      const slot = event.startTime ?? '';
      if (seenTitles.has(key) || (perSlot.get(slot) ?? 0) >= 2) return false;
      seenTitles.add(key);
      perSlot.set(slot, (perSlot.get(slot) ?? 0) + 1);
      return true;
    })
    .slice(0, limit);
}
