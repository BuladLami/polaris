const PREFIX = "[POLARIS]";
const origin = performance.now();
let sequence = 0;

function formatElapsed(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const seconds = ms / 1000;
  return seconds < 60 ? `${seconds.toFixed(2)}s` : `${(seconds / 60).toFixed(2)}m`;
}

function stamp(scope: string, message: string): string {
  sequence += 1;
  const elapsed = formatElapsed(performance.now() - origin);
  return `${PREFIX} [${elapsed}] #${String(sequence).padStart(2, "0")} ${scope} · ${message}`;
}

export function logFlow(scope: string, message: string, data?: unknown): void {
  if (data === undefined) console.log(stamp(scope, message));
  else console.log(stamp(scope, message), data);
}

export function logWarn(scope: string, message: string, data?: unknown): void {
  if (data === undefined) console.warn(stamp(scope, message));
  else console.warn(stamp(scope, message), data);
}

export function logError(scope: string, message: string, data?: unknown): void {
  if (data === undefined) console.error(stamp(scope, message));
  else console.error(stamp(scope, message), data);
}
