import { ArrowUpRight } from 'lucide-react';
import { formatShortDate } from '../../domain/madplan/formatters';
import type { MadPlanNews } from '../../domain/madplan/types';
import { cn } from '../lib/cn';
import { CategoryCover } from './CategoryCover';

interface NewsCardProps {
  news: MadPlanNews;
  variant?: 'compact' | 'featured' | 'lead';
}

function Meta({ news }: { news: MadPlanNews }) {
  return (
    <p className="label-caps !text-[11px] !font-semibold">
      {news.sourceLabel} <span className="text-muted-foreground">· {formatShortDate(news.publishedDate)}</span>
    </p>
  );
}

export function NewsCard({ news, variant = 'compact' }: NewsCardProps) {
  const href = news.url || undefined;
  if (variant === 'lead' || variant === 'featured') {
    const lead = variant === 'lead';
    const cardClass = cn('card lift group flex overflow-hidden', lead ? 'flex-col md:col-span-2 md:flex-row' : 'flex-col');
    const content = (
      <>
        <div
          className={cn(
            'relative overflow-hidden border-foreground bg-muted',
            lead ? 'aspect-[16/9] border-b-2 md:aspect-auto md:w-[56%] md:border-b-0 md:border-r-2' : 'aspect-[16/9] border-b-2',
          )}
        >
          <CategoryCover src={news.imagen} alt="" category={news.primaryCategory} seed={news.id} className="absolute inset-0" />
        </div>
        <div className={cn('flex min-w-0 flex-1 flex-col gap-2.5', lead ? 'p-5 md:p-7' : 'p-4')}>
          <Meta news={news} />
          <h3
            className={cn(
              'break-words decoration-2 underline-offset-[4px] group-hover:underline',
              lead ? 'title-plan line-clamp-5 text-[27px] !leading-[1.1] md:text-[34px]' : 'title-plan line-clamp-3 text-[20px]',
            )}
          >
            {news.titulo}
          </h3>
          {news.resumen ? (
            <p className={cn('text-muted-foreground', lead ? 'line-clamp-4 text-[16px] leading-[1.6]' : 'line-clamp-3 text-[14.5px] leading-[1.55]')}>
              {news.resumen}
            </p>
          ) : null}
          {href ? (
            <span className="mt-auto inline-flex items-center gap-1.5 pt-2 font-display text-[12.5px] font-extrabold uppercase tracking-[0.12em] [font-stretch:110%]">
              Leer en {news.sourceLabel}
              <ArrowUpRight className="h-4 w-4" strokeWidth={2.5} />
            </span>
          ) : null}
        </div>
      </>
    );
    return href ? (
      <a href={href} target="_blank" rel="noopener noreferrer" className={cardClass}>
        {content}
      </a>
    ) : (
      <article className={cardClass}>{content}</article>
    );
  }

  const compactContent = (
    <>
      <div className="relative h-[88px] w-[104px] flex-shrink-0 overflow-hidden border-2 border-foreground bg-muted">
        <CategoryCover
          src={news.imagen}
          alt=""
          category={news.primaryCategory}
          seed={news.id}
          showLabel={false}
          className="absolute inset-0"
        />
      </div>
      <div className="min-w-0 flex-1">
        <Meta news={news} />
        <h3 className="title-plan mt-1.5 line-clamp-3 break-words text-[16.5px] decoration-2 underline-offset-[3px] group-hover:underline">
          {news.titulo}
        </h3>
      </div>
    </>
  );
  return href ? (
    <a href={href} target="_blank" rel="noopener noreferrer" className="card lift group flex min-w-0 gap-3 p-3">
      {compactContent}
    </a>
  ) : (
    <article className="card lift group flex min-w-0 gap-3 p-3">{compactContent}</article>
  );
}
