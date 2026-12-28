import type { NormalizedEvent, RawEvent } from './types.js';

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const OFFSET_RE = /^([+-])(\d{2}):(\d{2})$/;
const ISO_TS_WITH_OFFSET_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})$/;

export function isValidCalendarDate(value: string): boolean {
  const match = DATE_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

export function parseUtcOffsetMinutes(tz: string): number | null {
  if (tz === 'Z' || tz === 'UTC') return 0;
  const match = OFFSET_RE.exec(tz);
  if (!match) return null;
  const sign = match[1] === '+' ? 1 : -1;
  const hours = Number(match[2]);
  const minutes = Number(match[3]);
  if (hours > 14 || minutes > 59) return null;
  if (hours === 14 && minutes > 0) return null;
  return sign * (hours * 60 + minutes);
}

export function isValidTimezone(tz: string): boolean {
  if (parseUtcOffsetMinutes(tz) !== null) return true;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

export function isValidIsoTimestampWithOffset(value: string): boolean {
  const match = ISO_TS_WITH_OFFSET_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] ? Number(match[6]) : 0;
  const offset = match[8];

  if (!isValidCalendarDate(`${match[1]}-${match[2]}-${match[3]}`)) return false;
  if (hour > 23 || minute > 59 || second > 59) return false;
  if (offset !== 'Z' && parseUtcOffsetMinutes(offset) === null) return false;

  const ms = Date.parse(value);
  return Number.isFinite(ms);
}

/**
 * Computes the UTC epoch milliseconds for `YYYY-MM-DD 07:00:00` in the hotel's timezone.
 * Supports fixed UTC offsets ("+08:00", "-05:00", "Z") and IANA timezone names ("Asia/Singapore").
 */
export function getMorningCutoffMs(morningDate: string, timezone: string): number {
  const match = DATE_RE.exec(morningDate);
  if (!match) {
    throw new Error(`Invalid morningDate: ${morningDate}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  const fixedOffsetMinutes = parseUtcOffsetMinutes(timezone);
  if (fixedOffsetMinutes !== null) {
    const localAsUtc = Date.UTC(year, month - 1, day, 7, 0, 0, 0);
    return localAsUtc - fixedOffsetMinutes * 60 * 1000;
  }

  // IANA timezone resolution using Intl.DateTimeFormat (handles DST transitions accurately).
  const targetLocalUtc = Date.UTC(year, month - 1, day, 7, 0, 0, 0);
  let guess = targetLocalUtc;
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });

  for (let i = 0; i < 3; i++) {
    const parts = formatter.formatToParts(new Date(guess));
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
    const renderedLocalUtc = Date.UTC(
      get('year'),
      get('month') - 1,
      get('day'),
      get('hour'),
      get('minute'),
      get('second'),
      0,
    );
    const diff = targetLocalUtc - renderedLocalUtc;
    if (diff === 0) break;
    guess += diff;
  }
  return guess;
}

export function formatCutoffIso(morningDate: string, timezone: string, epochMs: number): string {
  const fixedOffsetMinutes = parseUtcOffsetMinutes(timezone);
  if (fixedOffsetMinutes !== null) {
    const suffix = timezone === 'UTC' ? 'Z' : timezone;
    return `${morningDate}T07:00:00${suffix}`;
  }
  return new Date(epochMs).toISOString();
}

export interface CutoffFilterResult {
  cutoffMs: number;
  cutoffIso: string;
  previousCutoffMs: number;
  previousCutoffIso: string;
  included: NormalizedEvent[];
  excludedCount: number;
  excludedIds: string[];
  duplicateIds: string[];
}

/**
 * Filters events to those at or before `morningDate 07:00:00` in `timezone`,
 * sorts them chronologically, and tags each event as belonging to the most recent
 * 24-hour cycle (`current_shift`) vs earlier nights (`prior_history`).
 */
export function filterAndNormalizeEvents(
  events: RawEvent[],
  morningDate: string,
  timezone: string,
): CutoffFilterResult {
  const cutoffMs = getMorningCutoffMs(morningDate, timezone);
  const previousCutoffMs = cutoffMs - 24 * 60 * 60 * 1000;
  const cutoffIso = formatCutoffIso(morningDate, timezone, cutoffMs);
  const previousCutoffIso = new Date(previousCutoffMs).toISOString();

  const included: NormalizedEvent[] = [];
  const excludedIds: string[] = [];
  const seenIds = new Set<string>();
  const duplicateIds: string[] = [];

  for (const evt of events) {
    const timestampMs = Date.parse(evt.timestamp);
    if (timestampMs > cutoffMs) {
      excludedIds.push(evt.id);
      continue;
    }

    if (seenIds.has(evt.id)) {
      duplicateIds.push(evt.id);
    }
    seenIds.add(evt.id);

    included.push({
      id: evt.id,
      timestamp: evt.timestamp,
      timestampMs,
      shiftBucket: timestampMs > previousCutoffMs ? 'current_shift' : 'prior_history',
      type: evt.type ?? null,
      room: evt.room ?? null,
      guest: evt.guest ?? null,
      description: evt.description,
      status: evt.status ?? null,
    });
  }

  included.sort((a, b) => {
    if (a.timestampMs !== b.timestampMs) return a.timestampMs - b.timestampMs;
    return a.id.localeCompare(b.id);
  });

  return {
    cutoffMs,
    cutoffIso,
    previousCutoffMs,
    previousCutoffIso,
    included,
    excludedCount: excludedIds.length,
    excludedIds,
    duplicateIds,
  };
}
