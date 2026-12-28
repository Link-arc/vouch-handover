export type LogLevel = 'info' | 'warn' | 'error';

export interface StructuredLogEntry {
  level: LogLevel;
  event: string;
  hotel?: string | null;
  morningDate?: string | null;
  reason: string;
  details?: Record<string, unknown>;
}

/**
 * Emits single-line structured JSON logs designed for production debugging by
 * engineers or AI agents: always includes `hotel`, `morningDate`, and `reason`.
 */
export function logStructured(entry: StructuredLogEntry): void {
  const payload = {
    timestamp: new Date().toISOString(),
    level: entry.level,
    event: entry.event,
    hotel: entry.hotel ?? 'unknown',
    morningDate: entry.morningDate ?? 'unknown',
    reason: entry.reason,
    ...(entry.details ? { details: entry.details } : {}),
  };

  const line = JSON.stringify(payload);
  if (entry.level === 'error') {
    console.error(line);
  } else if (entry.level === 'warn') {
    console.warn(line);
  } else {
    console.log(line);
  }
}
