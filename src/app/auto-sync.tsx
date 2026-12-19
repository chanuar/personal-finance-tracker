'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';

export default function AutoSync({
  enabled = true,
  onSync,
}: {
  enabled?: boolean;
  onSync?: () => void;
}) {
  const router = useRouter();
  const [failed, setFailed] = useState<string[]>([]);
  const [unavailable, setUnavailable] = useState(false);
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    let stopped = false;
    async function refresh() {
      setOffline(!navigator.onLine);
      if (!navigator.onLine || !enabled) return;
      try {
        const response = await fetch('/callback', {
          method: 'POST',
          body: new URLSearchParams({ action: 'sync' }),
        });
        if (stopped) return;
        if (response.status === 204) {
          setUnavailable(false);
          return;
        }
        const result: { failed: string[]; updated: string[] } = await response.json();
        if (stopped) return;
        if (!Array.isArray(result.failed) || !Array.isArray(result.updated)) {
          setUnavailable(true);
          return;
        }
        setUnavailable(false);
        setFailed((prior) =>
          [...new Set([...prior, ...result.failed])].filter(
            (bank) => !result.updated.includes(bank),
          ),
        );
        if (result.updated.length) {
          if (onSync) onSync();
          else router.refresh();
        }
      } catch {
        if (!stopped) setUnavailable(true);
      }
    }
    void refresh();
    window.addEventListener('offline', refresh);
    window.addEventListener('online', refresh);
    const interval = setInterval(refresh, 10 * 60000);
    return () => {
      stopped = true;
      window.removeEventListener('offline', refresh);
      window.removeEventListener('online', refresh);
      clearInterval(interval);
    };
  }, [router, onSync, enabled]);
  if (offline)
    return (
      <p role="status" className="offline">
        Sin conexión a Internet. Puedes consultar el historial guardado en este equipo.
      </p>
    );
  return unavailable || failed.length ? (
    <p role="alert">
      No se pudo sincronizar{!unavailable && ' ' + failed.join(', ')}. Se reintentará
      automáticamente.
    </p>
  ) : null;
}
