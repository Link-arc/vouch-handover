import { logStructured } from './logger.js';
import { parseProseExcerpts } from './prose.js';
import { filterAndNormalizeEvents } from './time.js';
import type {
  HandoverItem,
  HandoverItemState,
  HandoverModelClient,
  HandoverPriority,
  HandoverRequest,
  HandoverResponse,
  SourceEntry,
} from './types.js';

export class HandoverGenerationError extends Error {
  public readonly statusCode: number;

  constructor(message: string, statusCode = 502) {
    super(message);
    this.name = 'HandoverGenerationError';
    this.statusCode = statusCode;
  }
}

const PRIORITY_ORDER: Record<HandoverPriority, number> = {
  act: 0,
  pending: 1,
  fyi: 2,
};

const STATE_ORDER: Record<HandoverItemState, number> = {
  still_open: 0,
  new_tonight: 1,
  newly_resolved: 2,
  resolved_earlier: 3,
};

export async function generateHandoverReport(
  request: HandoverRequest,
  modelClient: HandoverModelClient,
): Promise<HandoverResponse> {
  const hotelLabel = `${request.hotel.id} (${request.hotel.name})`;
  const { morningDate } = request;

  const cutoffResult = filterAndNormalizeEvents(
    request.events,
    morningDate,
    request.hotel.timezone,
  );
  const proseExcerpts = parseProseExcerpts(request.proseText);

  // Empty feed handling: never claim "all clear", return 200 with explicit warning.
  if (cutoffResult.included.length === 0 && proseExcerpts.length === 0) {
    const warnings = [
      cutoffResult.excludedCount > 0
        ? `No input events or prose logs occurred at or before the ${cutoffResult.cutoffIso} cutoff (${cutoffResult.excludedCount} later event(s) excluded); verify the feed and selected morningDate.`
        : 'No input events or prose logs received; verify the feed rather than assuming all clear.',
    ];

    logStructured({
      level: 'warn',
      event: 'handover_empty_feed',
      hotel: hotelLabel,
      morningDate,
      reason:
        cutoffResult.excludedCount > 0
          ? 'all_events_after_cutoff_and_empty_prose'
          : 'no_events_and_empty_prose',
      details: {
        excludedCount: cutoffResult.excludedCount,
        cutoff: cutoffResult.cutoffIso,
      },
    });

    return {
      morningDate,
      hotel: {
        id: request.hotel.id,
        name: request.hotel.name,
        timezone: request.hotel.timezone,
      },
      cutoff: cutoffResult.cutoffIso,
      items: [],
      sources: {},
      warnings,
    };
  }

  // Build authoritative server-side source catalog (100% verbatim from input).
  const sourceCatalog = new Map<string, SourceEntry>();
  const eventShiftBucket = new Map<string, 'current_shift' | 'prior_history'>();
  for (const evt of cutoffResult.included) {
    eventShiftBucket.set(evt.id, evt.shiftBucket);
    sourceCatalog.set(evt.id, {
      kind: 'event',
      text: evt.description,
      timestamp: evt.timestamp,
      type: evt.type,
      room: evt.room,
      guest: evt.guest,
      status: evt.status,
    });
  }
  for (const excerpt of proseExcerpts) {
    sourceCatalog.set(excerpt.id, {
      kind: 'prose',
      text: excerpt.text,
      sectionContext: excerpt.sectionContext,
    });
  }

  let modelOutput;
  try {
    modelOutput = await modelClient.generateHandover({
      hotel: request.hotel,
      morningDate,
      cutoffIso: cutoffResult.cutoffIso,
      previousCutoffIso: cutoffResult.previousCutoffIso,
      events: cutoffResult.included,
      proseExcerpts,
    });
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);
    logStructured({
      level: 'error',
      event: 'handover_generation_failed',
      hotel: hotelLabel,
      morningDate,
      reason: 'model_generation_error',
      details: {
        error: errorMessage,
        includedEvents: cutoffResult.included.length,
        proseExcerpts: proseExcerpts.length,
      },
    });
    throw new HandoverGenerationError(
      'Failed to generate handover from AI model. Please retry.',
      502,
    );
  }

  // Server-side 100% grounding post-validation.
  const warnings: string[] = [...modelOutput.warnings];
  const groundedItems: HandoverItem[] = [];
  const referencedSources: Record<string, SourceEntry> = {};
  let droppedUngroundedItems = 0;
  let strippedInvalidRefs = 0;

  if (cutoffResult.duplicateIds.length > 0) {
    warnings.push(
      `Duplicate event IDs detected in input (${[...new Set(cutoffResult.duplicateIds)].join(', ')}); latest entry was used in source lookup.`,
    );
  }

  for (const item of modelOutput.items) {
    const uniqueValidRefs: string[] = [];
    const seen = new Set<string>();
    const invalidRefs: string[] = [];

    for (const ref of item.refs) {
      if (seen.has(ref)) continue;
      seen.add(ref);
      if (sourceCatalog.has(ref)) {
        uniqueValidRefs.push(ref);
      } else {
        invalidRefs.push(ref);
      }
    }

    if (invalidRefs.length > 0) {
      strippedInvalidRefs += invalidRefs.length;
      warnings.push(
        `Removed ungrounded source reference(s) [${invalidRefs.join(', ')}] emitted by the model.`,
      );
    }

    if (uniqueValidRefs.length === 0) {
      droppedUngroundedItems += 1;
      continue;
    }

    for (const ref of uniqueValidRefs) {
      const entry = sourceCatalog.get(ref);
      if (entry) {
        referencedSources[ref] = entry;
      }
    }

    // Deterministic state guard: if an item is marked `newly_resolved` and cites
    // structured events with at least one resolved event, yet NONE of its cited events
    // belong to `current_shift`, downgrade it to `resolved_earlier`.
    let normalizedState: HandoverItemState = item.state;
    if (normalizedState === 'newly_resolved') {
      const citedEvents = uniqueValidRefs
        .map((ref) => ({ ref, bucket: eventShiftBucket.get(ref), entry: sourceCatalog.get(ref) }))
        .filter((e) => e.bucket !== undefined);
      const hasCurrentShiftEvent = citedEvents.some((e) => e.bucket === 'current_shift');
      const hasPriorResolvedEvent = citedEvents.some(
        (e) => e.bucket === 'prior_history' && e.entry?.status === 'resolved',
      );
      if (citedEvents.length > 0 && !hasCurrentShiftEvent && hasPriorResolvedEvent) {
        normalizedState = 'resolved_earlier';
      }
    }

    groundedItems.push({
      text: item.text,
      priority: item.priority,
      state: normalizedState,
      refs: uniqueValidRefs,
    });
  }

  if (droppedUngroundedItems > 0) {
    warnings.push(
      `Dropped ${droppedUngroundedItems} ungrounded item(s) that lacked valid source references.`,
    );
  }

  // Deterministic recall guard: ensure no unresolved/pending structured event is
  // silently dropped across nights by the LLM.
  const coveredRefs = new Set<string>();
  for (const item of groundedItems) {
    for (const ref of item.refs) {
      coveredRefs.add(ref);
    }
  }

  let recoveredMissingOpenEvents = 0;
  for (const evt of cutoffResult.included) {
    const status = (evt.status ?? '').trim().toLowerCase();
    const isOpenStatus = status === 'unresolved' || status === 'pending';
    if (!isOpenStatus || coveredRefs.has(evt.id)) continue;

    const entry = sourceCatalog.get(evt.id);
    if (!entry) continue;

    const prefixParts: string[] = [];
    if (evt.room) prefixParts.push(`Room ${evt.room}`);
    if (evt.guest) prefixParts.push(evt.guest);
    const prefix = prefixParts.length > 0 ? `${prefixParts.join(' — ')}: ` : '';
    const suffix =
      evt.shiftBucket === 'prior_history' ? ' (Carried over; no subsequent resolution logged.)' : '';

    groundedItems.push({
      text: `${prefix}${evt.description}${suffix}`,
      priority: 'pending',
      state: evt.shiftBucket === 'current_shift' ? 'new_tonight' : 'still_open',
      refs: [evt.id],
    });
    referencedSources[evt.id] = entry;
    coveredRefs.add(evt.id);
    recoveredMissingOpenEvents += 1;
  }

  // Deterministic action-first ordering: act -> pending -> fyi, then state priority.
  groundedItems.sort((a, b) => {
    const pDiff = PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority];
    if (pDiff !== 0) return pDiff;
    return STATE_ORDER[a.state] - STATE_ORDER[b.state];
  });

  const dedupedWarnings = deduplicateWarnings(warnings);

  logStructured({
    level:
      droppedUngroundedItems > 0 || strippedInvalidRefs > 0 || recoveredMissingOpenEvents > 0
        ? 'warn'
        : 'info',
    event: 'handover_generated',
    hotel: hotelLabel,
    morningDate,
    reason:
      droppedUngroundedItems > 0 || strippedInvalidRefs > 0 || recoveredMissingOpenEvents > 0
        ? 'handover_generated_with_grounding_corrections'
        : 'handover_generated_ok',
    details: {
      cutoff: cutoffResult.cutoffIso,
      includedEvents: cutoffResult.included.length,
      excludedEvents: cutoffResult.excludedCount,
      proseExcerpts: proseExcerpts.length,
      itemsReturned: groundedItems.length,
      sourcesReferenced: Object.keys(referencedSources).length,
      warningsCount: dedupedWarnings.length,
      droppedUngroundedItems,
      strippedInvalidRefs,
      recoveredMissingOpenEvents,
    },
  });

  return {
    morningDate,
    hotel: {
      id: request.hotel.id,
      name: request.hotel.name,
      timezone: request.hotel.timezone,
    },
    cutoff: cutoffResult.cutoffIso,
    items: groundedItems,
    sources: referencedSources,
    warnings: dedupedWarnings,
  };
}

function deduplicateWarnings(warnings: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const w of warnings) {
    const trimmed = w.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}
