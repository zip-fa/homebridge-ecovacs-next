/**
 * The plugin's logging: what each layer logs through, and the detailed mode
 * that shows the debug lines without Homebridge's own debug mode.
 */

export interface Log {
  info(message: string): void;
  warn(message: string): void;
  debug(message: string): void;
}

/** Longest value written into one log line */
const MAX_LENGTH = 600;

/**
 * Show this log's debug lines at info level, so detailed logging needs no
 * Homebridge restart in debug mode, which would make every plugin verbose
 */
export function detailed<T extends Log>(log: T): T {
  return new Proxy(log, {
    get(target, key, receiver) {
      return key === 'debug'
        ? (message: string) => target.info(`[debug] ${message}`)
        : Reflect.get(target, key, receiver);
    },
  });
}

/** A value as short JSON for a log line */
export function brief(value: unknown): string {
  let text: string;

  try {
    text =
      JSON.stringify(value, (_, v: unknown) =>
        typeof v === 'bigint' ? v.toString() : v,
      ) ?? String(value);
  } catch {
    text = String(value);
  }

  return text.length > MAX_LENGTH ? `${text.slice(0, MAX_LENGTH)}…` : text;
}

/** What changed between two versions of an object, for a log line */
export function changes(before: object, after: object): string {
  const was = before as Record<string, unknown>;
  const now = after as Record<string, unknown>;
  const keys = new Set([...Object.keys(was), ...Object.keys(now)]);
  const lines: string[] = [];

  for (const key of keys) {
    const a = brief(was[key]);
    const b = brief(now[key]);

    if (a !== b) {
      lines.push(
        a.length + b.length < 60 ? `${key} ${a} → ${b}` : `${key} changed`,
      );
    }
  }

  return lines.join(', ');
}
