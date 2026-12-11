import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, X } from 'lucide-react';
import { BUDGET_LABELS, COMPANION_LABELS, VIBE_META, ZONES } from '../../domain/madplan/constants';
import type { BudgetPreference, CompanionMode, UserProfile, VibeMode } from '../../domain/madplan/types';
import { useBodyScrollLock } from '../../shared/hooks/useBodyScrollLock';
import { cn } from '../../shared/lib/cn';

interface QuizPayload {
  interests: string[];
  vibe: VibeMode;
  budget: BudgetPreference;
  companion: CompanionMode;
  zones: string[];
}

interface QuizModalProps {
  open: boolean;
  initialProfile?: Pick<UserProfile, 'interests' | 'vibe' | 'budget' | 'companion' | 'zones'>;
  onClose: () => void;
  onFinish: (payload: QuizPayload) => void;
}

const INTEREST_OPTIONS = [
  'Arte y exposiciones',
  'Conciertos',
  'Gastronomía',
  'Cine y escena',
  'Running y outdoor',
  'Familia',
] as const;

const STEPS = [
  { title: '¿Qué te apetece de verdad?', hint: 'Elige todo lo que quieras.' },
  { title: '¿Qué energía buscas hoy?', hint: 'Una sola: la que más te pida el cuerpo.' },
  { title: '¿Cómo va el presupuesto?', hint: 'Lo usamos para ordenar, no para esconder planes.' },
  { title: '¿Con quién sales?', hint: 'Cambia qué planes suben arriba.' },
  { title: '¿Qué zonas te vienen mejor?', hint: 'Una o varias. Los planes cerca suben.' },
];

/** Respuesta del cuestionario: celda enmarcada; elegida = bloque azul. */
function Answer({
  selected,
  onClick,
  title,
  description,
  multiple = false,
}: {
  selected: boolean;
  onClick: () => void;
  title: string;
  description?: string;
  multiple?: boolean;
}) {
  return (
    <button
      type="button"
      role={multiple ? 'checkbox' : 'radio'}
      aria-checked={selected}
      onClick={onClick}
      className={cn(
        'relative flex min-h-[80px] min-w-0 flex-col border-2 border-foreground p-4 pr-11 text-left transition-colors duration-120',
        selected ? 'bg-azul text-cream' : 'bg-card text-foreground hover:bg-muted',
      )}
    >
      <span className="display-caps break-words text-[16px] !leading-[1.05] sm:text-[17px]">{title}</span>
      {description ? (
        <span className={cn('mt-2 text-[14px] leading-snug', selected ? 'text-cream/85' : 'text-muted-foreground')}>
          {description}
        </span>
      ) : null}
      <span
        aria-hidden="true"
        className={cn(
          'absolute right-3.5 top-3.5 grid h-6 w-6 place-items-center border-2',
          multiple ? '' : 'rounded-full',
          selected ? 'border-cream bg-amarillo text-ink' : 'border-foreground',
        )}
      >
        {selected ? <Check className="h-3.5 w-3.5" strokeWidth={3} /> : null}
      </span>
    </button>
  );
}

export function QuizModal({ open, initialProfile, onClose, onFinish }: QuizModalProps) {
  useBodyScrollLock(open);
  if (!open) return null;
  return <QuizModalDialog initialProfile={initialProfile} onClose={onClose} onFinish={onFinish} />;
}

function QuizModalDialog({
  initialProfile,
  onClose,
  onFinish,
}: Omit<QuizModalProps, 'open'>) {
  const [step, setStep] = useState(0);
  const [interests, setInterests] = useState<string[]>(() =>
    initialProfile?.interests ? [...initialProfile.interests] : [],
  );
  const [vibe, setVibe] = useState<VibeMode>(() => initialProfile?.vibe ?? null);
  const [budget, setBudget] = useState<BudgetPreference>(() => initialProfile?.budget ?? null);
  const [companion, setCompanion] = useState<CompanionMode>(() => initialProfile?.companion ?? null);
  const [zones, setZones] = useState<string[]>(() =>
    initialProfile?.zones ? [...initialProfile.zones] : [],
  );
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    previousFocusRef.current = document.activeElement as HTMLElement | null;

    function onKeyDown(keyEvent: KeyboardEvent) {
      if (keyEvent.key === 'Escape') {
        onClose();
        return;
      }
      if (keyEvent.key === 'Tab' && dialogRef.current) {
        const focusables = dialogRef.current.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])',
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;
        if (keyEvent.shiftKey && (active === first || active === dialogRef.current)) {
          keyEvent.preventDefault();
          last.focus();
        } else if (!keyEvent.shiftKey && active === last) {
          keyEvent.preventDefault();
          first.focus();
        } else if (active && !dialogRef.current.contains(active)) {
          keyEvent.preventDefault();
          first.focus();
        }
      }
    }
    window.addEventListener('keydown', onKeyDown);
    dialogRef.current?.focus({ preventScroll: true });
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      previousFocusRef.current?.focus?.({ preventScroll: true });
    };
  }, [onClose]);

  function close() {
    onClose();
  }

  function finish() {
    onFinish({ interests, vibe, budget, companion, zones });
  }

  const canContinue = [
    interests.length > 0,
    Boolean(vibe),
    Boolean(budget),
    Boolean(companion),
    zones.length > 0,
  ][step];
  const last = step === STEPS.length - 1;

  return (
    <div className="anim-fade-in fixed inset-0 z-[1200] flex items-end justify-center bg-ink/60 sm:items-center sm:p-6" onClick={close}>
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="anim-sheet relative flex max-h-[94dvh] w-full max-w-[880px] flex-col overflow-hidden border-t-[3px] border-foreground bg-background text-foreground outline-none sm:border-[3px] sm:shadow-[10px_10px_0_var(--foreground)]"
        onClick={(event) => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="quiz-title"
      >
        <div className="flex items-center justify-between gap-4 bg-foreground px-5 py-3.5 text-background sm:px-8">
          <p className="display-caps text-[17px]">Tu Madrid ideal</p>
          <button
            type="button"
            onClick={close}
            className="grid h-10 w-10 place-items-center border-2 border-background hover:bg-background hover:text-foreground"
            aria-label="Cerrar cuestionario"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 pb-6 pt-6 sm:px-8 sm:pt-7">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <p className="tag-box tabular">
              Pregunta {step + 1} de {STEPS.length}
            </p>
            <div className="flex gap-2" aria-hidden="true">
              {STEPS.map((_, index) => (
                <span
                  key={index}
                  className={cn(
                    'h-3.5 w-3.5 border-2 border-foreground transition-colors duration-150',
                    index === step ? 'bg-hot !border-hot' : index < step ? 'bg-foreground' : 'bg-transparent',
                  )}
                />
              ))}
            </div>
          </div>

          <h2 id="quiz-title" className="display-caps mt-5 text-[32px] sm:text-[44px]">
            {STEPS[step].title}
          </h2>
          <p className="mt-3 text-[16px] text-muted-foreground">{STEPS[step].hint}</p>

          <div className="mt-6">
            {step === 0 ? (
              <div role="group" aria-labelledby="quiz-title" className="grid gap-3 sm:grid-cols-2 md:grid-cols-3">
                {INTEREST_OPTIONS.map((option) => {
                  const selected = interests.includes(option);
                  return (
                    <Answer
                      key={option}
                      multiple
                      selected={selected}
                      title={option}
                      onClick={() =>
                        setInterests((current) =>
                          selected ? current.filter((item) => item !== option) : [...current, option],
                        )
                      }
                    />
                  );
                })}
              </div>
            ) : null}

            {step === 1 ? (
              <div role="radiogroup" aria-labelledby="quiz-title" className="grid gap-3 sm:grid-cols-2 md:grid-cols-3">
                {(Object.entries(VIBE_META) as Array<[Exclude<VibeMode, null>, (typeof VIBE_META)[keyof typeof VIBE_META]]>).map(
                  ([key, meta]) => (
                    <Answer
                      key={key}
                      selected={vibe === key}
                      title={meta.label}
                      description={meta.description}
                      onClick={() => setVibe(key)}
                    />
                  ),
                )}
              </div>
            ) : null}

            {step === 2 ? (
              <div role="radiogroup" aria-labelledby="quiz-title" className="grid gap-3 sm:grid-cols-2 md:grid-cols-3">
                {(Object.entries(BUDGET_LABELS) as Array<[Exclude<BudgetPreference, null>, string]>).map(([key, label]) => (
                  <Answer key={key} selected={budget === key} title={label} onClick={() => setBudget(key)} />
                ))}
              </div>
            ) : null}

            {step === 3 ? (
              <div role="radiogroup" aria-labelledby="quiz-title" className="grid gap-3 sm:grid-cols-2">
                {(Object.entries(COMPANION_LABELS) as Array<[Exclude<CompanionMode, null>, string]>).map(([key, label]) => (
                  <Answer key={key} selected={companion === key} title={label} onClick={() => setCompanion(key)} />
                ))}
              </div>
            ) : null}

            {step === 4 ? (
              <div role="group" aria-labelledby="quiz-title" className="flex flex-wrap gap-2">
                {ZONES.map((zone) => {
                  const selected = zones.includes(zone.name);
                  return (
                    <button
                      key={zone.name}
                      type="button"
                      onClick={() =>
                        setZones((current) =>
                          selected ? current.filter((item) => item !== zone.name) : [...current, zone.name],
                        )
                      }
                      aria-pressed={selected}
                      className="chip !min-h-[44px] !px-4"
                    >
                      {zone.name}
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>
        </div>

        <div className="flex items-center gap-3 border-t-[3px] border-foreground px-5 py-4 sm:px-8">
          {step > 0 ? (
            <button type="button" onClick={() => setStep((current) => current - 1)} className="btn btn-outline">
              <ArrowLeft className="h-5 w-5" />
              Atrás
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => (last ? finish() : setStep((current) => current + 1))}
            disabled={!canContinue}
            className="btn btn-ink ml-auto min-w-[200px]"
          >
            {last ? 'Ver mis planes' : 'Siguiente'}
            <ArrowRight className="h-5 w-5" />
          </button>
        </div>
      </div>
    </div>
  );
}
