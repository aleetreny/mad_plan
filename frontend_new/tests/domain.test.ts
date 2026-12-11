import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { filterAndRankEvents, matchesZone, scoreEvent } from '../src/domain/madplan/filters';
import {
  formatEventSchedule,
  formatTime,
  isUpcomingEvent,
  madridDayNumber,
  resolveEventDates,
} from '../src/domain/madplan/formatters';
import { normalizeEvent, normalizeWebUrl } from '../src/domain/madplan/normalizers';
import type { DiscoveryState, RawMadPlanEvent, UserProfile } from '../src/domain/madplan/types';

const EMPTY_PROFILE: UserProfile = {
  interests: [],
  answeredQuiz: false,
  agenda: [],
  vibe: null,
  budget: null,
  companion: null,
  zones: [],
};

const BASE_STATE: DiscoveryState = {
  query: '',
  source: null,
  category: null,
  dateFilter: 'all',
  freeOnly: false,
  zone: null,
  view: 'list',
  showCount: 12,
};

describe('URL normalization and source link deduplication', () => {
  it('upgrades http://www.madrid.es municipal links to https://', () => {
    const raw = 'http://www.madrid.es/sites/v/index.jsp?vgnextchannel=abc&vgnextoid=123';
    assert.equal(
      normalizeWebUrl(raw),
      'https://www.madrid.es/sites/v/index.jsp?vgnextchannel=abc&vgnextoid=123',
    );
    assert.equal(normalizeWebUrl('mailto:info@madrid.es'), undefined);
    assert.equal(normalizeWebUrl('javascript:alert(1)'), undefined);
  });

  it('deduplicates identical source_links across sources and prefers compra', () => {
    const raw: RawMadPlanEvent = {
      id: 'plan:merged:1',
      titulo: 'Obra de teatro',
      fuente: 'teatros_canal',
      url: 'https://entradas.teatroscanal.com/evento/1/',
      url_compra: 'https://entradas.teatroscanal.com/evento/1',
      source_links: [
        { fuente: 'teatros_canal', url: 'https://entradas.teatroscanal.com/evento/1', kind: 'compra', precio: 20 },
        { fuente: 'esmadrid', url: 'https://entradas.teatroscanal.com/evento/1/', kind: 'detalle' },
        { fuente: 'datos_madrid', url: 'http://www.madrid.es/sites/v/index.jsp?vgnextoid=999', kind: 'detalle' },
      ],
    };
    const event = normalizeEvent(raw, new Date('2026-12-11T12:00:00+01:00'));
    assert.equal(event.sourceLinks.length, 2);
    assert.equal(event.sourceLinks[0].kind, 'compra');
    assert.equal(event.sourceLinks[0].precio, 20);
    assert.equal(event.sourceLinks[1].url, 'https://www.madrid.es/sites/v/index.jsp?vgnextoid=999');
  });
});

describe('Dates, multi-session windows, and Madrid timezone handling', () => {
  it('skips an earlier ended session today and selects the next session today', () => {
    const now = new Date('2026-12-11T16:00:00+01:00');
    const raw: RawMadPlanEvent = {
      id: 'plan:test:multi-today',
      titulo: 'Dos pases hoy',
      fuente: 'matadero',
      modo_fecha: 'multiple',
      fecha_inicio: '2026-12-11',
      fecha_fin: '2026-12-12',
      sesiones: [
        { fecha: '2026-12-11', datetime: '2026-12-11T10:00:00+01:00', tiene_hora: true },
        { fecha: '2026-12-11', datetime: '2026-12-11T20:00:00+01:00', tiene_hora: true },
        { fecha: '2026-12-12', datetime: '2026-12-12T19:00:00+01:00', tiene_hora: true },
      ],
    };
    const dates = resolveEventDates(raw, now);
    assert.equal(formatTime(dates.timeSource), '20:00');
    assert.equal(formatEventSchedule(raw, dates, now), 'Hoy · 20:00');
  });

  it('marks multi-session events as matching today, tomorrow, and weekend across sessions', () => {
    // Friday Dec 11, 2026
    const now = new Date('2026-12-11T12:00:00+01:00');
    const raw: RawMadPlanEvent = {
      id: 'plan:test:weekend-run',
      titulo: 'Función de viernes a domingo',
      fuente: 'teatros_canal',
      modo_fecha: 'multiple',
      fecha_inicio: '2026-12-11',
      fecha_fin: '2026-12-13',
      sesiones: [
        { fecha: '2026-12-11', datetime: '2026-12-11T20:00:00+01:00', tiene_hora: true },
        { fecha: '2026-12-12', datetime: '2026-12-12T20:00:00+01:00', tiene_hora: true },
        { fecha: '2026-12-13', datetime: '2026-12-13T18:00:00+01:00', tiene_hora: true },
      ],
    };
    const event = normalizeEvent(raw, now);
    assert.equal(event.isToday, true);
    assert.equal(event.isTomorrow, true);
    assert.equal(event.isThisWeekend, true);
    assert.equal(event.isThisWeek, true);
  });

  it('keeps explicit 23:59:00 concerts upcoming during grace period and distinguishes 23:59:59 sentinel', () => {
    const concert: RawMadPlanEvent = {
      id: 'plan:sala_el_sol:1',
      titulo: 'Sesión nocturna',
      fuente: 'sala_el_sol',
      fecha_inicio: '2026-12-11',
      vigente_hasta: '2026-12-11T23:59:00+01:00',
    };
    // 1 hour after 23:59 start (Dec 12 01:00): still within 3h grace period
    assert.equal(isUpcomingEvent(concert, new Date('2026-12-12T01:00:00+01:00')), true);
    // 4 hours after 23:59 start (Dec 12 04:00): expired
    assert.equal(isUpcomingEvent(concert, new Date('2026-12-12T04:00:00+01:00')), false);
  });

  it('sorts early-morning Madrid events (00:30 CET) into their real Madrid day', () => {
    const lateNight = new Date('2026-12-12T00:30:00+01:00'); // 23:30 UTC Dec 11
    assert.equal(madridDayNumber(lateNight), 20261212);

    const now = new Date('2026-12-11T12:00:00+01:00');
    const e1 = normalizeEvent(
      {
        id: 'plan:test:friday',
        titulo: 'Viernes tarde',
        fuente: 'fever',
        fecha_inicio: '2026-12-11',
        datetime_inicio: '2026-12-11T19:00:00+01:00',
      },
      now,
    );
    const e2 = normalizeEvent(
      {
        id: 'plan:test:saturday-early',
        titulo: 'Madrugada del sábado',
        fuente: 'sala_el_sol',
        fecha_inicio: '2026-12-12',
        datetime_inicio: '2026-12-12T00:30:00+01:00',
      },
      now,
    );
    const ranked = filterAndRankEvents([e2, e1], BASE_STATE, EMPTY_PROFILE);
    assert.equal(ranked[0].event.id, 'plan:test:friday');
    assert.equal(ranked[1].event.id, 'plan:test:saturday-early');
  });
});

describe('Personalization scoring and accent-insensitive zone matching', () => {
  it('matches accented vibes and quiz interest labels against folded searchBlob', () => {
    const now = new Date('2026-12-11T12:00:00+01:00');
    const gastro = normalizeEvent(
      {
        id: 'plan:test:gastro',
        titulo: 'Cata de vinos y tapas en Chamberí',
        fuente: 'fever',
        categoria_principal_norm: 'Gastronomía',
        fecha_inicio: '2026-12-11',
        precio: 18,
      },
      now,
    );
    const running = normalizeEvent(
      {
        id: 'plan:test:run',
        titulo: 'Carrera popular por el Retiro',
        fuente: 'rockthesport',
        categoria_principal_norm: 'Deportes y Aventura',
        fecha_inicio: '2026-12-11',
        precio: 12,
      },
      now,
    );

    const gastroProfile: UserProfile = {
      ...EMPTY_PROFILE,
      answeredQuiz: true,
      vibe: 'foodie',
      interests: ['Gastronomía'],
      budget: 'moderate',
    };
    const runnerProfile: UserProfile = {
      ...EMPTY_PROFILE,
      answeredQuiz: true,
      vibe: 'aventura',
      interests: ['Running y outdoor'],
    };

    assert.ok(scoreEvent(gastro, gastroProfile) > scoreEvent(running, gastroProfile));
    assert.ok(scoreEvent(gastro, gastroProfile) >= 35);
    assert.ok(scoreEvent(running, runnerProfile) > scoreEvent(gastro, runnerProfile));
    assert.ok(scoreEvent(running, runnerProfile) >= 30);
  });

  it('matches zones without accents when event has no coordinates', () => {
    const now = new Date('2026-12-11T12:00:00+01:00');
    const event = normalizeEvent(
      {
        id: 'plan:test:chamberi',
        titulo: 'Exposición en galería',
        fuente: 'datos_madrid',
        lugar: 'Sala de arte Chamberi',
        fecha_inicio: '2026-12-11',
      },
      now,
    );
    assert.equal(matchesZone(event, 'Chamberí'), true);
    assert.equal(matchesZone(event, 'Vallecas'), false);
  });
});
