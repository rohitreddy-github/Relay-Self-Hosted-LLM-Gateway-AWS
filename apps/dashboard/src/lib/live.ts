import type { LiveCircuit, LiveRequest } from '@relay/shared';
import { useEffect, useState } from 'react';

const KEPT = 50;

/** The latest finished requests, newest first. The browser reconnects by itself. */
export function useLive(onCircuit: (change: LiveCircuit) => void) {
  const [requests, setRequests] = useState<LiveRequest[]>([]);
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    const source = new EventSource('/admin/live');
    source.onopen = () => setConnected(true);
    source.onerror = () => setConnected(false);
    source.addEventListener('request', (event: MessageEvent<string>) => {
      const request = JSON.parse(event.data) as LiveRequest;
      setRequests((current) => [request, ...current].slice(0, KEPT));
    });
    source.addEventListener('circuit', (event: MessageEvent<string>) => {
      onCircuit(JSON.parse(event.data) as LiveCircuit);
    });
    return () => source.close();
  }, [onCircuit]);
  return { requests, connected };
}
