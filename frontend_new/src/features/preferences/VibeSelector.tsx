import { VIBE_META } from '../../domain/madplan/constants';
import type { VibeMode } from '../../domain/madplan/types';

interface VibeSelectorProps {
  current: VibeMode;
  onSelect: (vibe: VibeMode) => void;
}

export function VibeSelector({ current, onSelect }: VibeSelectorProps) {
  return (
    <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:gap-5">
      <p className="label-caps flex-shrink-0">Me apetece algo…</p>
      <div className="scrollbar-none -mx-4 flex gap-2 overflow-x-auto px-4 py-0.5 sm:mx-0 sm:px-0">
        {Object.entries(VIBE_META).map(([key, meta]) => {
          const active = current === key;
          return (
            <button
              key={key}
              type="button"
              onClick={() => onSelect(active ? null : (key as Exclude<VibeMode, null>))}
              aria-pressed={active}
              title={meta.description}
              className="chip"
            >
              {meta.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}
