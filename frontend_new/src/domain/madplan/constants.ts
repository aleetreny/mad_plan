import type { LucideIcon } from 'lucide-react';
import {
  Baby,
  BookOpen,
  Clapperboard,
  Drama,
  FlaskConical,
  Footprints,
  GraduationCap,
  HeartHandshake,
  HeartPulse,
  Landmark,
  MicVocal,
  MoonStar,
  Music,
  Palette,
  PartyPopper,
  Store,
  TreePine,
  Trophy,
  UtensilsCrossed,
} from 'lucide-react';
import type {
  BudgetPreference,
  DiscoveryDateFilter,
  CompanionMode,
  ThemeMode,
  TimeOfDay,
  VibeMode,
} from './types';

export const PAGE_SIZE = 12;

export const MADRID_CENTER: [number, number] = [40.4168, -3.7038];

export const MADRID_BOUNDS = {
  latMin: 40.25,
  latMax: 40.6,
  lonMin: -3.92,
  lonMax: -3.48,
};

export const SOURCE_LABELS: Record<string, string> = {
  datos_madrid: 'Datos Madrid',
  esmadrid: 'esMadrid',
  fever: 'Fever',
  eventbrite: 'Eventbrite',
  wegow: 'Wegow',
  ticketmaster: 'Ticketmaster',
  madrid_secreto: 'Madrid Secreto',
  timeout: 'Time Out Madrid',
  matadero: 'Matadero',
  teatros_canal: 'Teatros del Canal',
  circulo_bellas_artes: 'Círculo de Bellas Artes',
  ifema_madrid: 'IFEMA Madrid',
  casa_mexico: 'Casa de México',
  espacio_fundacion_telefonica: 'Fundación Telefónica',
  museo_reina_sofia: 'Museo Reina Sofía',
  biblioteca_nacional: 'Biblioteca Nacional',
  fundacion_canal: 'Fundación Canal',
  fundacion_mapfre: 'Fundación MAPFRE',
  sala_el_sol: 'Sala El Sol',
  gacetin_madrid: 'Gacetín Madrid',
  somos_madrid: 'Somos Madrid',
  telemadrid: 'Telemadrid',
  revista_godot: 'Revista Godot',
  madrid_secreto_noticias: 'Madrid Secreto',
  rockthesport: 'RockTheSport',
  meetup: 'Meetup',
};

export interface CategoryTile {
  /** Fondo plano de la portada generada. */
  tile: string;
  /** Color de la palabra corta. */
  ink: string;
  /** Color del cuadrado con sombra dura. */
  shape: string;
  /** Color de la sombra dura del cuadrado. */
  shadow: string;
}

export interface CategoryMeta extends CategoryTile {
  icon: LucideIcon;
  short: string;
}

/**
 * Combinaciones de los tres primarios sobre papel y tinta, como los bloques
 * del cartel: un fondo, un cuadrado de otro color con sombra dura y la palabra.
 */
const TILE = {
  AZUL_AMARILLO: { tile: '#2362ab', ink: '#f1e6c8', shape: '#f1b91e', shadow: '#0e0e0e' },
  AMARILLO_ROJO: { tile: '#f1b91e', ink: '#0e0e0e', shape: '#cc3a2c', shadow: '#0e0e0e' },
  ROJO_CREMA: { tile: '#cc3a2c', ink: '#f1e6c8', shape: '#f1e6c8', shadow: '#0e0e0e' },
  CREMA_AZUL: { tile: '#e6d8b1', ink: '#0e0e0e', shape: '#2362ab', shadow: '#0e0e0e' },
  TINTA_AMARILLO: { tile: '#0e0e0e', ink: '#f1e6c8', shape: '#f1b91e', shadow: '#cc3a2c' },
  CREMA_ROJO: { tile: '#e6d8b1', ink: '#0e0e0e', shape: '#cc3a2c', shadow: '#0e0e0e' },
  AZUL_CREMA: { tile: '#2362ab', ink: '#f1e6c8', shape: '#f1e6c8', shadow: '#0e0e0e' },
  AMARILLO_AZUL: { tile: '#f1b91e', ink: '#0e0e0e', shape: '#2362ab', shadow: '#0e0e0e' },
} satisfies Record<string, CategoryTile>;

/**
 * Visual identity for the 18 canonical categories produced by
 * tools/normalize_categories.py. Every plan without a real photo gets a
 * deterministic cover built from this palette, so the grid stays uniform.
 */
export const CATEGORY_META: Record<string, CategoryMeta> = {
  'Música y Conciertos': { icon: Music, short: 'Música', ...TILE.AZUL_AMARILLO },
  'Arte y Exposiciones': { icon: Palette, short: 'Arte', ...TILE.AMARILLO_ROJO },
  'Teatro y Danza': { icon: Drama, short: 'Teatro', ...TILE.ROJO_CREMA },
  'Cine': { icon: Clapperboard, short: 'Cine', ...TILE.TINTA_AMARILLO },
  'Gastronomía': { icon: UtensilsCrossed, short: 'Gastro', ...TILE.CREMA_ROJO },
  'Deportes y Aventura': { icon: Trophy, short: 'Deporte', ...TILE.AMARILLO_AZUL },
  'Vida Nocturna': { icon: MoonStar, short: 'Noche', ...TILE.TINTA_AMARILLO },
  'Familia e Infantil': { icon: Baby, short: 'Familia', ...TILE.CREMA_AZUL },
  'Talleres y Cursos': { icon: GraduationCap, short: 'Talleres', ...TILE.AZUL_CREMA },
  'Conferencias y Charlas': { icon: MicVocal, short: 'Charlas', ...TILE.CREMA_AZUL },
  'Naturaleza y Aire Libre': { icon: TreePine, short: 'Aire libre', ...TILE.AMARILLO_AZUL },
  'Bienestar y Salud': { icon: HeartPulse, short: 'Bienestar', ...TILE.CREMA_ROJO },
  'Visitas y Rutas': { icon: Footprints, short: 'Rutas', ...TILE.ROJO_CREMA },
  'Ciencia y Tecnología': { icon: FlaskConical, short: 'Ciencia', ...TILE.AZUL_AMARILLO },
  'Mercados y Ferias': { icon: Store, short: 'Mercados', ...TILE.AMARILLO_ROJO },
  'Comunidad y Social': { icon: HeartHandshake, short: 'Comunidad', ...TILE.AZUL_CREMA },
  'Lectura y Literatura': { icon: BookOpen, short: 'Lectura', ...TILE.CREMA_AZUL },
  'Ocio y Entretenimiento': { icon: PartyPopper, short: 'Ocio', ...TILE.ROJO_CREMA },
};

export const FALLBACK_CATEGORY_META: CategoryMeta = {
  icon: Landmark,
  short: 'Madrid',
  ...TILE.TINTA_AMARILLO,
};

export function categoryMeta(category?: string | null): CategoryMeta {
  return (category && CATEGORY_META[category]) || FALLBACK_CATEGORY_META;
}

export interface ZoneMeta {
  name: string;
  lat: number;
  lon: number;
  radiusKm: number;
}

/** Approximate barrio/distrito centers used for the geo-based zone filter. */
export const ZONES: ZoneMeta[] = [
  { name: 'Centro', lat: 40.4155, lon: -3.7074, radiusKm: 1.4 },
  { name: 'Malasaña', lat: 40.4265, lon: -3.7038, radiusKm: 0.9 },
  { name: 'Chueca', lat: 40.4223, lon: -3.6973, radiusKm: 0.8 },
  { name: 'Lavapiés', lat: 40.4087, lon: -3.7003, radiusKm: 0.9 },
  { name: 'La Latina', lat: 40.4103, lon: -3.7133, radiusKm: 0.9 },
  { name: 'Chamberí', lat: 40.434, lon: -3.7043, radiusKm: 1.6 },
  { name: 'Salamanca', lat: 40.43, lon: -3.678, radiusKm: 1.7 },
  { name: 'Retiro', lat: 40.411, lon: -3.676, radiusKm: 1.7 },
  { name: 'Arganzuela', lat: 40.398, lon: -3.695, radiusKm: 1.9 },
  { name: 'Moncloa', lat: 40.435, lon: -3.719, radiusKm: 1.9 },
  { name: 'Chamartín', lat: 40.462, lon: -3.677, radiusKm: 2.1 },
  { name: 'Tetuán', lat: 40.46, lon: -3.698, radiusKm: 1.9 },
  { name: 'Usera', lat: 40.381, lon: -3.706, radiusKm: 1.9 },
  { name: 'Carabanchel', lat: 40.383, lon: -3.744, radiusKm: 2.3 },
  { name: 'Vallecas', lat: 40.398, lon: -3.621, radiusKm: 2.6 },
];

export const VIBE_META: Record<Exclude<VibeMode, null>, { label: string; emoji: string; description: string }> = {
  cultural: {
    label: 'Cultural',
    emoji: '🎨',
    description: 'Museos, exposiciones, cine y escena.',
  },
  fiesta: {
    label: 'Fiesta',
    emoji: '🎶',
    description: 'Conciertos, clubbing y noches con energía.',
  },
  relax: {
    label: 'Relax',
    emoji: '🌿',
    description: 'Paseos, bienestar y planes sin prisas.',
  },
  foodie: {
    label: 'Foodie',
    emoji: '🍷',
    description: 'Mercados, catas y sitios para saborear Madrid.',
  },
  aventura: {
    label: 'Aventura',
    emoji: '🏃',
    description: 'Outdoor, deporte y planes activos.',
  },
  familiar: {
    label: 'Familiar',
    emoji: '👨‍👩‍👧',
    description: 'Actividades cómodas para ir con peques.',
  },
};

export const THEME_META: Record<TimeOfDay, { label: string; accent: string }> = {
  morning: { label: 'Mañana', accent: 'Amanecer castizo' },
  afternoon: { label: 'Tarde', accent: 'Madrid en verde' },
  evening: { label: 'Atardecer', accent: 'Terracota urbana' },
  night: { label: 'Noche', accent: 'Noche de Gran Vía' },
};

/** Modos que ofrece el selector: automático, día y noche (mañana, tarde y atardecer comparten paleta). */
export const THEME_MODES: ThemeMode[] = ['auto', 'morning', 'night'];

export const BUDGET_LABELS: Record<Exclude<BudgetPreference, null>, string> = {
  free: 'Solo gratis',
  moderate: 'Hasta 25 €',
  flexible: 'Sin límite',
};

export const COMPANION_LABELS: Record<Exclude<CompanionMode, null>, string> = {
  solo: 'Voy solo/a',
  pair: 'En pareja',
  friends: 'Con amigos',
  family: 'En familia',
};

export const DATE_FILTER_LABELS: Record<DiscoveryDateFilter, string> = {
  all: 'Cuando sea',
  today: 'Hoy',
  tomorrow: 'Mañana',
  weekend: 'Finde',
  week: '7 días',
  month: 'Este mes',
};
