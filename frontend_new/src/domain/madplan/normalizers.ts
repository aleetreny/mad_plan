import {
  formatEventSchedule,
  formatLocationLabel,
  formatRelativeDay,
  formatTime,
  getEndOfToday,
  getEndOfTomorrow,
  getSearchBlob,
  getStartOfToday,
  isUpcomingEvent,
  isWithinMadrid,
  normalizePriceLabel,
  parseMadPlanDate,
  resolveEventDates,
  sourceLabel,
} from './formatters';
import type { MadPlanEvent, MadPlanNews, RawMadPlanEvent, RawMadPlanNews, SourceLink } from './types';

function sanitizeText(value?: string | null): string | undefined {
  if (!value) return undefined;
  return value.replace(/\s+/g, ' ').trim() || undefined;
}

const HTTPS_UPGRADE_HOSTS = new Set(['www.madrid.es', 'madrid.es', 'datos.madrid.es']);

function isWebUrl(url?: string | null): url is string {
  return Boolean(url && /^https?:\/\//i.test(url.trim()));
}

export function normalizeWebUrl(url?: string | null): string | undefined {
  const cleaned = sanitizeText(url);
  if (!isWebUrl(cleaned)) return undefined;
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol === 'http:' && HTTPS_UPGRADE_HOSTS.has(parsed.hostname.toLowerCase())) {
      parsed.protocol = 'https:';
      return parsed.toString();
    }
    return cleaned;
  } catch {
    return cleaned;
  }
}

function canonicalLinkKey(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.hostname.toLowerCase()}${parsed.pathname.replace(/\/$/, '')}${parsed.search}`;
  } catch {
    return url.replace(/^https?:\/\//i, '').replace(/\/$/, '').toLowerCase();
  }
}

function normalizeSourceLinks(event: RawMadPlanEvent): SourceLink[] {
  const candidates: SourceLink[] = [];
  const compraUrl = normalizeWebUrl(event.url_compra);
  const detailUrl = normalizeWebUrl(event.url);

  if (compraUrl) {
    candidates.push({ fuente: event.fuente, url: compraUrl, kind: 'compra' });
  }
  for (const link of event.source_links || []) {
    const cleaned = normalizeWebUrl(link?.url);
    if (cleaned) {
      candidates.push({ ...link, url: cleaned });
    }
  }
  if (detailUrl) {
    candidates.push({ fuente: event.fuente, url: detailUrl, kind: 'detalle' });
  }

  const deduped: SourceLink[] = [];
  const byUrl = new Map<string, number>();
  for (const link of candidates) {
    const key = canonicalLinkKey(link.url);
    const existingIdx = byUrl.get(key);
    if (existingIdx === undefined) {
      byUrl.set(key, deduped.length);
      deduped.push(link);
    } else {
      const existing = deduped[existingIdx];
      if (existing.kind !== 'compra' && link.kind === 'compra') existing.kind = 'compra';
      if (existing.precio == null && link.precio != null) existing.precio = link.precio;
      if (existing.es_gratis == null && link.es_gratis != null) existing.es_gratis = link.es_gratis;
    }
  }
  return deduped;
}

export function normalizeEvent(event: RawMadPlanEvent, now = new Date()): MadPlanEvent {
  const dates = resolveEventDates(event, now);
  const primaryCategory =
    sanitizeText(event.categoria_principal_norm) ||
    sanitizeText(event.categorias_normalizadas?.[0]) ||
    'Ocio y Entretenimiento';
  const categoriesList = event.categorias_normalizadas?.length
    ? Array.from(new Set(event.categorias_normalizadas))
    : [primaryCategory];

  const titulo = sanitizeText(event.titulo) || 'Plan sin título';
  const resumen = sanitizeText(event.resumen);
  const descripcion = sanitizeText(event.descripcion);

  const searchBlob = getSearchBlob([
    titulo,
    event.subtitulo,
    resumen,
    descripcion,
    event.lugar,
    event.direccion,
    categoriesList,
  ]);

  const todayStart = getStartOfToday(now);
  const todayEnd = getEndOfToday(now);
  const tomorrowEnd = getEndOfTomorrow(now);
  // Upcoming weekend: next Saturday 00:00 (or today if already Sat/Sun) to Sunday 23:59.
  const weekendEnd = new Date(todayEnd);
  weekendEnd.setDate(weekendEnd.getDate() + ((7 - weekendEnd.getDay()) % 7));
  weekendEnd.setHours(23, 59, 59, 999);
  const weekendStart = new Date(weekendEnd);
  weekendStart.setDate(weekendStart.getDate() - 1);
  weekendStart.setHours(0, 0, 0, 0);
  const effectiveWeekendStart = weekendStart < todayStart ? todayStart : weekendStart;
  const weekEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 7, 23, 59, 59, 999);
  const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, now.getDate(), 23, 59, 59, 999);

  const primaryDate = dates.primary;
  // Multi-session events should match every day/window in which they have an upcoming session.
  const candidateDates: Date[] = [];
  if (primaryDate) candidateDates.push(primaryDate);
  if (event.sesiones?.length) {
    for (const session of event.sesiones) {
      const parsed = parseMadPlanDate(session.datetime || session.fecha);
      if (parsed && parsed >= todayStart) candidateDates.push(parsed);
    }
  }

  const anyInRange = (min: Date, max: Date) =>
    candidateDates.some((date) => date >= min && date <= max);

  const isToday = anyInRange(todayStart, todayEnd);
  const isTomorrow = Boolean(
    candidateDates.some((date) => date > todayEnd && date <= tomorrowEnd) ||
    (dates.isOngoing && (!dates.end || dates.end > todayEnd)),
  );
  const isThisWeekend = Boolean(
    anyInRange(effectiveWeekendStart, weekendEnd) ||
    (dates.isOngoing && (!dates.end || dates.end >= effectiveWeekendStart)),
  );
  const isThisWeek = anyInRange(todayStart, weekEnd);
  const isThisMonth = anyInRange(todayStart, monthEnd);

  return {
    ...event,
    titulo,
    subtitulo: sanitizeText(event.subtitulo),
    resumen,
    descripcion,
    lugar: sanitizeText(event.lugar),
    direccion: sanitizeText(event.direccion),
    imagen: normalizeWebUrl(event.imagen),
    url: normalizeWebUrl(event.url),
    url_compra: normalizeWebUrl(event.url_compra),
    primaryDate,
    endDate: dates.end,
    isOngoing: dates.isOngoing,
    startTime: dates.isOngoing ? null : formatTime(dates.timeSource) || null,
    scheduleLabel: formatEventSchedule(event, dates, now),
    relativeLabel: dates.isOngoing
      ? 'En curso'
      : primaryDate
        ? formatRelativeDay(primaryDate, now)
        : event.modo_fecha === 'sin_fecha'
          ? 'Cuando quieras'
          : 'Fecha por confirmar',
    priceLabel: normalizePriceLabel(event.precio, event.es_gratis, event.fuente),
    locationLabel: formatLocationLabel(event),
    primaryCategory,
    categoriesList,
    searchBlob,
    isFree: Boolean(event.es_gratis || event.precio === 0 || event.precio === '0'),
    hasCoordinates: isWithinMadrid(event.latitud, event.longitud),
    isToday,
    isTomorrow,
    isThisWeek,
    isThisWeekend,
    isThisMonth,
    sourceLabel: sourceLabel(event.fuente),
    sourceLinks: normalizeSourceLinks(event),
  };
}

export function normalizeNewsItem(news: RawMadPlanNews): MadPlanNews {
  return {
    ...news,
    titulo: sanitizeText(news.titulo) || 'Noticia sin título',
    resumen: sanitizeText(news.resumen),
    imagen: isWebUrl(news.imagen) ? sanitizeText(news.imagen) : undefined,
    url: isWebUrl(news.url) ? sanitizeText(news.url) : undefined,
    publishedDate: parseMadPlanDate(news.sort_datetime || news.publicado_en),
    primaryCategory: sanitizeText(news.categoria_principal_norm) || 'Actualidad',
    sourceLabel: sourceLabel(news.fuente),
  };
}

export function normalizeEvents(events: RawMadPlanEvent[], now = new Date()): MadPlanEvent[] {
  return events
    .filter((event) => Boolean(event?.id && event?.titulo) && isUpcomingEvent(event, now))
    .map((event) => normalizeEvent(event, now))
    .sort((left, right) => {
      const leftValue = left.primaryDate?.getTime() || Number.MAX_SAFE_INTEGER;
      const rightValue = right.primaryDate?.getTime() || Number.MAX_SAFE_INTEGER;
      return leftValue - rightValue;
    });
}

export function normalizeNews(news: RawMadPlanNews[]): MadPlanNews[] {
  return news
    .filter((item) => Boolean(item?.id && item?.titulo))
    .map(normalizeNewsItem)
    .sort((left, right) => (right.publishedDate?.getTime() || 0) - (left.publishedDate?.getTime() || 0));
}
