import { z } from 'zod';
import { isValidCalendarDate, isValidIsoTimestampWithOffset, isValidTimezone } from './time.js';
import type { HandoverRequest } from './types.js';

const HotelSchema = z
  .object({
    id: z.string().trim().min(1, 'hotel.id must be a non-empty string'),
    name: z.string().trim().min(1, 'hotel.name must be a non-empty string'),
    timezone: z
      .string()
      .trim()
      .min(1, 'hotel.timezone is required')
      .refine(isValidTimezone, {
        message: 'hotel.timezone must be a valid UTC offset (e.g. "+08:00", "Z") or IANA timezone',
      }),
    rooms: z.number().int().positive().optional(),
  })
  .passthrough();

const EventSchema = z
  .object({
    id: z.string().trim().min(1, 'event.id must be a non-empty string'),
    timestamp: z
      .string()
      .trim()
      .refine(isValidIsoTimestampWithOffset, {
        message: 'event.timestamp must be a valid ISO-8601 timestamp with timezone offset (e.g. 2026-05-30T00:45:00+08:00)',
      }),
    type: z.string().nullable().optional(),
    room: z.string().nullable().optional(),
    guest: z.string().nullable().optional(),
    description: z.string(),
    status: z.string().nullable().optional(),
  })
  .passthrough();

export const HandoverRequestSchema = z.object({
  hotel: HotelSchema,
  events: z.array(EventSchema),
  proseText: z.string({
    required_error: 'proseText is required (use "" when empty)',
    invalid_type_error: 'proseText must be a string',
  }),
  morningDate: z
    .string()
    .trim()
    .refine(isValidCalendarDate, {
      message: 'morningDate must be a valid calendar date in YYYY-MM-DD format',
    }),
});

export interface ValidationFailure {
  ok: false;
  message: string;
  issues: Array<{ path: string; message: string }>;
}

export interface ValidationSuccess {
  ok: true;
  data: HandoverRequest;
}

export function validateHandoverRequest(payload: unknown): ValidationSuccess | ValidationFailure {
  const result = HandoverRequestSchema.safeParse(payload);
  if (!result.success) {
    const issues = result.error.issues.map((issue) => ({
      path: issue.path.join('.') || 'body',
      message: issue.message,
    }));
    return {
      ok: false,
      message: `Invalid handover request: ${issues.map((i) => `${i.path}: ${i.message}`).join('; ')}`,
      issues,
    };
  }
  return {
    ok: true,
    data: result.data as HandoverRequest,
  };
}
