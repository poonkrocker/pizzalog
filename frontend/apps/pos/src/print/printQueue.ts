/**
 * Utilidades puras de transporte TCP 9100 y cola FIFO de impresión ESC/POS.
 * Separadas de printer.ts para ser 100% testeables en Node sin dependencias Capacitor.
 */

/** Parsea una dirección de impresora de red: "tcp://192.168.1.50:9100" o "192.168.1.50:9100". */
export function parseTcpAddress(raw: string): { host: string; port: number } | null {
  const trimmed = raw.trim();
  const tcpMatch = /^tcp:\/\/([^:\s/]+)(?::(\d+))?$/i.exec(trimmed);
  if (tcpMatch) {
    return {
      host: tcpMatch[1]!,
      port: tcpMatch[2] ? Math.min(65535, Math.max(1, Number(tcpMatch[2]))) : 9100,
    };
  }
  const ipPortMatch = /^(\d{1,3}(?:\.\d{1,3}){3}):(\d+)$/.exec(trimmed);
  if (ipPortMatch) {
    return {
      host: ipPortMatch[1]!,
      port: Math.min(65535, Math.max(1, Number(ipPortMatch[2]))),
    };
  }
  return null;
}

// Cola FIFO global para serializar todos los envíos físicos (evita colisiones Bluetooth RFCOMM / TCP)
let printQueueChain: Promise<unknown> = Promise.resolve();

export function enqueuePrintJob<T>(job: () => Promise<T>): Promise<T> {
  const next = printQueueChain.then(job, job);
  printQueueChain = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}
