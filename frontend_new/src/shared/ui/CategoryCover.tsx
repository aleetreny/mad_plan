import { useEffect, useRef, useState } from 'react';
import { categoryMeta } from '../../domain/madplan/constants';
import { cn } from '../lib/cn';

interface CategoryCoverProps {
  src?: string | null;
  alt: string;
  category?: string | null;
  /** Seed (event id) so each cover gets a stable, slightly different look. */
  seed?: string;
  className?: string;
  priority?: boolean;
  /** Icon size in px for the fallback cover. */
  iconSize?: number;
  showLabel?: boolean;
}

/** How long a remote image may stay pending before we swap in the cover. */
const IMAGE_LOAD_TIMEOUT_MS = 8000;

function hashSeed(seed: string): number {
  let hash = 0;
  for (let index = 0; index < seed.length; index += 1) {
    hash = (hash * 31 + seed.charCodeAt(index)) | 0;
  }
  return Math.abs(hash);
}

/**
 * Portada para planes sin foto: un bloque de color, un cuadrado de otro
 * primario con sombra dura (el motivo del logo) y la palabra de la categoría.
 * La posición del cuadrado cambia con el plan para que dos portadas seguidas
 * de la misma categoría no se lean como una sola.
 */
export function GeneratedCover({
  category,
  seed = '',
  className,
  showLabel = true,
}: Pick<CategoryCoverProps, 'category' | 'seed' | 'className' | 'iconSize' | 'showLabel'>) {
  const meta = categoryMeta(category);
  const variant = hashSeed(seed || category || 'madplan') % 3;
  const squarePosition = ['right-[12%] top-[16%]', 'left-[46%] top-[22%]', 'right-[22%] top-[10%]'][variant];

  return (
    <div
      aria-hidden="true"
      className={cn('generated-cover relative h-full w-full overflow-hidden text-left', className)}
      style={{ backgroundColor: meta.tile, color: meta.ink }}
    >
      <span
        className={cn('generated-cover-square absolute', squarePosition)}
        style={{ backgroundColor: meta.shape, boxShadow: `7px 7px 0 ${meta.shadow}` }}
      />
      {showLabel ? (
        <span className="generated-cover-word display-caps absolute bottom-[9%] left-[7%]">{meta.short}</span>
      ) : null}
    </div>
  );
}

export function CategoryCover({
  src,
  alt,
  category,
  seed,
  className,
  priority = false,
  iconSize,
  showLabel,
}: CategoryCoverProps) {
  // Tracking the failed URL (instead of a boolean) makes the flag reset
  // automatically when `src` changes, without extra state writes in effects.
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const failed = failedSrc !== null && failedSrc === src;

  useEffect(() => {
    if (!src) return;
    const node = imgRef.current;
    if (!node) return;

    // Lazy images outside the viewport never load until scrolled into view,
    // so the stall timer must only start once the image is actually visible.
    let timer: number | undefined;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      // Catch images that already errored before the observer attached (e.g. fast cache 404/403).
      if (node.complete && node.naturalWidth === 0) {
        setFailedSrc(src);
        return;
      }
      timer = window.setTimeout(() => {
        const current = imgRef.current;
        if (current && (!current.complete || current.naturalWidth === 0)) setFailedSrc(src);
      }, IMAGE_LOAD_TIMEOUT_MS);
    });
    observer.observe(node);

    return () => {
      observer.disconnect();
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [src]);

  if (!src || failed) {
    return (
      <GeneratedCover
        category={category}
        seed={seed || alt}
        className={className}
        iconSize={iconSize}
        showLabel={showLabel}
      />
    );
  }

  return (
    <img
      ref={imgRef}
      src={src}
      alt={alt}
      className={cn('h-full w-full object-cover', className)}
      loading={priority ? 'eager' : 'lazy'}
      fetchPriority={priority ? 'high' : 'auto'}
      referrerPolicy="no-referrer"
      onError={() => setFailedSrc(src)}
    />
  );
}
