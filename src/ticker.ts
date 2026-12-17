// Relógio da simulação num Web Worker: continua batendo mesmo com a aba do anfitrião em segundo plano
// (o requestAnimationFrame para quando a aba some; aí a física de todos pararia).
export function criaTicker(hz: number, cb: () => void): () => void {
  const codigo = `setInterval(() => postMessage(0), ${Math.floor(1000 / hz)});`;
  try {
    const url = URL.createObjectURL(new Blob([codigo], { type: 'text/javascript' }));
    const w = new Worker(url);
    w.onmessage = cb;
    return () => w.terminate();
  } catch {
    const id = setInterval(cb, 1000 / hz);
    return () => clearInterval(id);
  }
}
