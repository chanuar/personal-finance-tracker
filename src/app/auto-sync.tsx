'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';

export default function AutoSync({ onSync }: { onSync?: () => void }) {
  const router = useRouter();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let stopped = false;
    async function refresh() {
      try {
        const response = await fetch('/callback', {
          method: 'POST',
          body: new URLSearchParams({ action: 'sync' }),
        });
        if (stopped) return;
        if (response.status === 200) {
          if (onSync) onSync();
          else router.refresh();
        }
        if (!response.ok) setFailed(true);
        else if (response.status === 200) setFailed(false);
      } catch {
        if (!stopped) setFailed(true);
      }
    }
    void refresh();
    const interval = setInterval(refresh, 10 * 60000);
    return () => {
      stopped = true;
      clearInterval(interval);
    };
  }, [router, onSync]);
  return failed ? (
    <p role="alert">No se pudo completar la sincronización. Se reintentará automáticamente.</p>
  ) : null;
}
