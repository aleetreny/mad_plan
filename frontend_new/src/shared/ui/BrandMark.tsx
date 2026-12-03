import { cn } from '../lib/cn';

/**
 * Símbolo de MadPlan: una semana de calendario hecha de cuadrados. Tres días
 * tienen plan, uno por primario, y cada cuadrado deja su sombra dura.
 */
export function BrandMark({ className, size = 36 }: { className?: string; size?: number }) {
  return (
    <svg
      viewBox="0 0 64 64"
      width={size}
      height={size}
      aria-hidden="true"
      focusable="false"
      className={cn('flex-shrink-0', className)}
    >
      <rect x="10" y="10" width="22" height="22" fill="currentColor" />
      <rect x="6" y="6" width="22" height="22" fill="#cc3a2c" />
      <rect x="38" y="10" width="22" height="22" fill="currentColor" />
      <rect x="34" y="6" width="22" height="22" fill="#f1b91e" />
      <rect x="10" y="38" width="22" height="22" fill="currentColor" />
      <rect x="6" y="34" width="22" height="22" fill="#2362ab" />
      <rect x="35.5" y="35.5" width="19" height="19" fill="none" stroke="currentColor" strokeWidth="3" />
    </svg>
  );
}

/** Marca completa: símbolo y «MADPLAN» en Archivo negra. */
export function BrandLockup({ className, size = 34 }: { className?: string; size?: number }) {
  return (
    <span className={cn('inline-flex items-center gap-2.5', className)}>
      <BrandMark size={size} />
      <span className="display-caps text-[23px] leading-none tracking-[-0.01em]">Madplan</span>
    </span>
  );
}
