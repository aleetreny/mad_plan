import { Bookmark, Clock, Map, Moon, Newspaper, Sun, Ticket, type LucideIcon } from 'lucide-react';
import { THEME_MODES } from '../../domain/madplan/constants';
import type { DiscoveryView, ThemeMode } from '../../domain/madplan/types';
import { useTheme } from '../../features/theme/context/useTheme';
import { cn } from '../lib/cn';
import { BrandLockup } from './BrandMark';

interface NavbarProps {
  view: DiscoveryView;
  onViewChange: (view: DiscoveryView) => void;
  agendaCount: number;
  onOpenAgenda: () => void;
}

const MODE_META: Partial<Record<ThemeMode, { label: string; icon: LucideIcon }>> = {
  auto: { label: 'Auto', icon: Clock },
  morning: { label: 'Día', icon: Sun },
  night: { label: 'Noche', icon: Moon },
};

const VIEW_TABS: Array<{ key: DiscoveryView; label: string; icon: LucideIcon }> = [
  { key: 'list', label: 'Planes', icon: Ticket },
  { key: 'map', label: 'Mapa', icon: Map },
  { key: 'news', label: 'Noticias', icon: Newspaper },
];

function ThemeSwitch({ compact = false }: { compact?: boolean }) {
  const { mode, setMode } = useTheme();
  // Mañana, tarde y atardecer comparten paleta: cuentan como «Día».
  const current = mode === 'afternoon' || mode === 'evening' ? 'morning' : mode;
  return (
    <div className="segmented" role="group" aria-label="Apariencia">
      {THEME_MODES.map((key) => {
        const meta = MODE_META[key];
        if (!meta) return null;
        const Icon = meta.icon;
        return (
          <button
            key={key}
            type="button"
            onClick={() => setMode(key)}
            aria-pressed={current === key}
            aria-label={`Apariencia: ${meta.label}`}
            title={key === 'auto' ? 'Auto: día o noche según la hora' : meta.label}
            className={compact ? '!min-h-[34px] !px-2' : '!min-h-[34px] !px-2.5'}
          >
            <Icon className="h-3.5 w-3.5" />
            {compact ? null : <span className="hidden xl:inline">{meta.label}</span>}
          </button>
        );
      })}
    </div>
  );
}

export function Navbar({ view, onViewChange, agendaCount, onOpenAgenda }: NavbarProps) {
  return (
    <>
      <header className="sticky top-0 z-40 bg-background">
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:bg-foreground focus:px-4 focus:py-2 focus:text-background"
        >
          Saltar al contenido
        </a>
        <div className="flex h-16 items-stretch justify-between gap-3 border-b-[3px] border-foreground px-4 sm:px-5 md:h-[72px] lg:gap-4 lg:px-8">
          <div className="flex min-w-0 items-stretch gap-5 lg:gap-8">
            <button
              type="button"
              onClick={() => onViewChange('list')}
              className="flex items-center"
              aria-label="Ir a la portada de MadPlan"
            >
              <h1 className="sr-only">MadPlan, qué hacer en Madrid</h1>
              <BrandLockup />
            </button>

            <nav aria-label="Secciones" className="hidden items-stretch gap-5 md:flex lg:gap-7">
              {VIEW_TABS.map(({ key, label }) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => onViewChange(key)}
                  aria-current={view === key ? 'page' : undefined}
                  className={cn(
                    'label-caps relative flex items-center !text-[13px] !font-semibold transition-colors',
                    view === key
                      ? 'text-foreground after:absolute after:inset-x-0 after:-bottom-[3px] after:h-[6px] after:bg-hot'
                      : 'text-foreground/70 hover:text-foreground',
                  )}
                >
                  {label}
                </button>
              ))}
            </nav>
          </div>

          <div className="flex flex-shrink-0 items-center gap-2 lg:gap-3">
            <div className="hidden md:block">
              <ThemeSwitch />
            </div>
            <div className="md:hidden">
              <ThemeSwitch compact />
            </div>
            <button
              type="button"
              onClick={onOpenAgenda}
              data-testid="open-agenda"
              className="btn btn-ink relative hidden !min-h-[40px] !px-3.5 md:inline-flex lg:!px-4"
            >
              <Bookmark className="h-4 w-4" />
              Mi agenda
              {agendaCount > 0 ? (
                <span className="tabular grid h-5 min-w-5 place-items-center bg-hot px-1 text-[11px] text-hot-foreground">
                  {agendaCount}
                </span>
              ) : null}
            </button>
          </div>
        </div>
      </header>

      {/* Móvil: barra inferior fija. */}
      <nav
        aria-label="Navegación móvil"
        className="fixed inset-x-0 bottom-0 z-40 border-t-[3px] border-foreground bg-background pb-[env(safe-area-inset-bottom)] md:hidden"
      >
        <ul className="grid grid-cols-4">
          {VIEW_TABS.map(({ key, label, icon: Icon }) => (
            <li key={key} className="border-r-2 border-foreground last:border-r-0">
              <button
                type="button"
                onClick={() => onViewChange(key)}
                aria-current={view === key ? 'page' : undefined}
                className={cn(
                  'flex h-14 w-full flex-col items-center justify-center gap-1 text-[11px] font-semibold uppercase tracking-[0.08em]',
                  view === key ? 'bg-foreground text-background' : 'text-foreground',
                )}
              >
                <Icon className="h-5 w-5" />
                {label}
              </button>
            </li>
          ))}
          <li>
            <button
              type="button"
              onClick={onOpenAgenda}
              data-testid="open-agenda-mobile"
              className="relative flex h-14 w-full flex-col items-center justify-center gap-1 text-[11px] font-semibold uppercase tracking-[0.08em] text-foreground"
            >
              <Bookmark className="h-5 w-5" />
              Agenda
              {agendaCount > 0 ? (
                <span className="tabular absolute left-[calc(50%+6px)] top-1.5 grid h-[18px] min-w-[18px] place-items-center bg-hot px-1 text-[11px] font-bold text-hot-foreground">
                  {agendaCount}
                </span>
              ) : null}
            </button>
          </li>
        </ul>
      </nav>
    </>
  );
}
