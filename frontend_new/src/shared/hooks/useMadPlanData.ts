import { useCallback, useEffect, useState } from 'react';
import { normalizeEvents, normalizeNews } from '../../domain/madplan/normalizers';
import type {
  MadPlanEvent,
  MadPlanNews,
  PipelineManifest,
  RawMadPlanEvent,
  RawMadPlanNews,
} from '../../domain/madplan/types';

interface MadPlanState {
  events: MadPlanEvent[];
  news: MadPlanNews[];
  updatedAt: Date | null;
  loading: boolean;
  error: string | null;
}

const INITIAL_STATE: MadPlanState = {
  events: [],
  news: [],
  updatedAt: null,
  loading: true,
  error: null,
};

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const id = window.setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        window.clearTimeout(id);
        resolve();
      },
      { once: true },
    );
  });
}

async function fetchJson<T>(url: string, signal: AbortSignal, retries = 1): Promise<T | null> {
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const response = await fetch(url, { signal });
      if (response.ok) {
        return (await response.json()) as T;
      }
      if (response.status >= 400 && response.status < 500 && response.status !== 429) {
        return null;
      }
    } catch {
      if (signal.aborted) return null;
    }
    if (attempt < retries) {
      await delay(600 * (attempt + 1), signal);
      if (signal.aborted) return null;
    }
  }
  return null;
}

export function useMadPlanData() {
  const [state, setState] = useState<MadPlanState>(INITIAL_STATE);
  const [reloadNonce, setReloadNonce] = useState(0);

  const retry = useCallback(() => {
    setState((current) => ({ ...current, loading: true, error: null }));
    setReloadNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    const controller = new AbortController();

    async function load() {
      // Relative URLs so the app works both at the domain root and under a
      // subpath like GitHub Pages' /mad_plan/.
      const [rawEvents, rawNews, manifest] = await Promise.all([
        fetchJson<RawMadPlanEvent[]>('outputs/eventos_web.json', controller.signal, 1),
        fetchJson<RawMadPlanNews[]>('outputs/noticias_web.json', controller.signal, 1),
        fetchJson<PipelineManifest>('outputs/pipeline_diario.json', controller.signal, 0),
      ]);

      if (controller.signal.aborted) return;

      const eventsLoaded = Array.isArray(rawEvents);
      const events = eventsLoaded ? normalizeEvents(rawEvents) : [];
      const news = Array.isArray(rawNews) ? normalizeNews(rawNews) : [];
      const updatedAtRaw = manifest?.finished_at;
      const updatedAt = updatedAtRaw ? new Date(updatedAtRaw) : null;

      if (!eventsLoaded || (events.length === 0 && news.length === 0)) {
        setState({
          events,
          news,
          updatedAt: updatedAt && !Number.isNaN(updatedAt.getTime()) ? updatedAt : null,
          loading: false,
          error: 'No hemos podido descargar la agenda ahora mismo. Comprueba tu conexión y vuelve a intentarlo.',
        });
        return;
      }

      setState({
        events,
        news,
        updatedAt: updatedAt && !Number.isNaN(updatedAt.getTime()) ? updatedAt : null,
        loading: false,
        error: null,
      });
    }

    load();

    return () => {
      controller.abort();
    };
  }, [reloadNonce]);

  return { ...state, retry };
}
