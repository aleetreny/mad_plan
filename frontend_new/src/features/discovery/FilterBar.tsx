import { ChevronDown, RotateCcw } from 'lucide-react';
import { categoryMeta, DATE_FILTER_LABELS, SOURCE_LABELS, ZONES } from '../../domain/madplan/constants';
import type { DiscoveryDateFilter } from '../../domain/madplan/types';
import { cn } from '../../shared/lib/cn';

interface FilterBarProps {
  categories: string[];
  sources: string[];
  activeCategory: string | null;
  activeSource: string | null;
  dateFilter: DiscoveryDateFilter;
  freeOnly: boolean;
  activeZone: string | null;
  onCategoryChange: (value: string | null) => void;
  onSourceChange: (value: string | null) => void;
  onDateFilterChange: (value: DiscoveryDateFilter) => void;
  onFreeOnlyChange: (value: boolean) => void;
  onZoneChange: (value: string | null) => void;
  onClear: () => void;
  hasActiveFilters: boolean;
  /** `compact` va en el panel lateral del mapa. */
  tone?: 'card' | 'compact';
}

function SelectField({
  value,
  placeholder,
  label,
  options,
  onChange,
  labelMap,
  className,
}: {
  value: string | null;
  placeholder: string;
  label: string;
  options: string[];
  onChange: (value: string | null) => void;
  labelMap?: Record<string, string>;
  className?: string;
}) {
  return (
    <label className={cn('relative block min-w-0', className)}>
      <span className="sr-only">{label}</span>
      <select
        value={value || ''}
        onChange={(event) => onChange(event.target.value || null)}
        className={cn(
          'field !h-10 cursor-pointer appearance-none truncate pl-3 pr-9 text-[14px] font-semibold uppercase tracking-[0.05em]',
          value && '!bg-sun !text-ink',
        )}
      >
        <option value="">{placeholder}</option>
        {options.map((option) => (
          <option key={option} value={option}>
            {labelMap?.[option] || option}
          </option>
        ))}
      </select>
      <ChevronDown
        className={cn('pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2', value && 'text-ink')}
        strokeWidth={2.5}
      />
    </label>
  );
}

export function FilterBar({
  categories,
  sources,
  activeCategory,
  activeSource,
  dateFilter,
  freeOnly,
  activeZone,
  onCategoryChange,
  onSourceChange,
  onDateFilterChange,
  onFreeOnlyChange,
  onZoneChange,
  onClear,
  hasActiveFilters,
  tone = 'card',
}: FilterBarProps) {
  const dateKeys = Object.keys(DATE_FILTER_LABELS) as DiscoveryDateFilter[];

  const freeButton = (
    <button
      type="button"
      onClick={() => onFreeOnlyChange(!freeOnly)}
      aria-pressed={freeOnly}
      className={cn('chip !min-h-10', freeOnly && '!border-hot !bg-hot !text-hot-foreground')}
    >
      Gratis
    </button>
  );

  const clearButton = hasActiveFilters ? (
    <button type="button" onClick={onClear} className="text-link inline-flex items-center gap-1.5 text-[14px] uppercase tracking-[0.06em]">
      <RotateCcw className="h-3.5 w-3.5" strokeWidth={2.5} />
      Quitar filtros
    </button>
  ) : null;

  if (tone === 'compact') {
    return (
      <div className="space-y-4">
        <div>
          <p className="label-caps mb-2">Cuándo</p>
          <div className="flex flex-wrap gap-2">
            {dateKeys.map((value) => (
              <button
                key={value}
                type="button"
                onClick={() => onDateFilterChange(value)}
                aria-pressed={dateFilter === value}
                className="chip"
              >
                {DATE_FILTER_LABELS[value]}
              </button>
            ))}
            {freeButton}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <SelectField
            value={activeZone}
            placeholder="Toda la ciudad"
            label="Barrio"
            options={ZONES.map((zone) => zone.name)}
            onChange={onZoneChange}
          />
          <SelectField
            value={activeCategory}
            placeholder="Cualquier tema"
            label="Tema"
            options={categories}
            onChange={onCategoryChange}
          />
        </div>
        {clearButton}
      </div>
    );
  }

  return (
    <div className="border-y-[3px] border-foreground">
      <div className="flex flex-col gap-3 py-3 lg:flex-row lg:items-center">
        <div className="scrollbar-none -mx-4 flex items-center gap-2 overflow-x-auto px-4 sm:mx-0 sm:px-0">
          <div className="segmented flex-shrink-0" role="group" aria-label="Cuándo">
            {dateKeys.map((value) => (
              <button
                key={value}
                type="button"
                onClick={() => onDateFilterChange(value)}
                aria-pressed={dateFilter === value}
              >
                {DATE_FILTER_LABELS[value]}
              </button>
            ))}
          </div>
          {freeButton}
        </div>

        <div className="grid grid-cols-2 gap-2 lg:ml-auto lg:flex lg:items-center">
          <SelectField
            value={activeZone}
            placeholder="Toda la ciudad"
            label="Barrio"
            options={ZONES.map((zone) => zone.name)}
            onChange={onZoneChange}
            className="lg:w-[190px]"
          />
          <SelectField
            value={activeSource}
            placeholder="Todas las fuentes"
            label="Fuente"
            options={sources}
            labelMap={SOURCE_LABELS}
            onChange={onSourceChange}
            className="lg:w-[210px]"
          />
          {clearButton ? <div className="col-span-2 lg:col-span-1 lg:ml-2">{clearButton}</div> : null}
        </div>
      </div>

      <div
        className="scrollbar-none -mx-4 flex gap-2 overflow-x-auto border-t-2 border-foreground px-4 py-3 sm:mx-0 sm:px-0"
        role="group"
        aria-label="Tema"
      >
        <button type="button" onClick={() => onCategoryChange(null)} aria-pressed={activeCategory == null} className="chip">
          Todos los temas
        </button>
        {categories.map((category) => {
          const Icon = categoryMeta(category).icon;
          return (
            <button
              key={category}
              type="button"
              onClick={() => onCategoryChange(activeCategory === category ? null : category)}
              aria-pressed={activeCategory === category}
              className="chip"
            >
              <Icon className="h-4 w-4" strokeWidth={2.25} />
              {category}
            </button>
          );
        })}
      </div>
    </div>
  );
}
