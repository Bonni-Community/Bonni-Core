export type RuntimeConfig = Readonly<{ host: string; port: number }>;

export function readRuntimeConfig(env: NodeJS.ProcessEnv = process.env): RuntimeConfig {
  const host = env.BONNI_X_HOST ?? '127.0.0.1';
  // Entwicklungsstandard: Zugriff über lokale Oberfläche oder vorgeschalteten Proxy.
  if (!['127.0.0.1', '::1'].includes(host)) {
    throw new Error('BONNI_X_HOST muss in diesem Entwicklungsstand eine Loopback-Adresse sein.');
  }
  const value = env.BONNI_X_PORT ?? '3110';
  if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 65535) {
    throw new Error('BONNI_X_PORT muss eine ganze Zahl zwischen 1 und 65535 sein.');
  }
  return Object.freeze({ host, port: Number(value) });
}
