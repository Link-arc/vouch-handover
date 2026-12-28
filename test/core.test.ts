import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, it } from 'node:test';
import { generateHandoverReport, HandoverGenerationError } from '../src/handover.js';
import { parseProseExcerpts } from '../src/prose.js';
import { filterAndNormalizeEvents, getMorningCutoffMs } from '../src/time.js';
import type { HandoverModelClient, HandoverRequest, RawEvent } from '../src/types.js';
import { validateHandoverRequest } from '../src/validation.js';

describe('validation', () => {
  const baseRequest = {
    hotel: { id: 'h1', name: 'Test Hotel', timezone: '+08:00' },
    events: [],
    proseText: '',
    morningDate: '2026-05-30',
  };

  it('accepts valid empty feed request', () => {
    const res = validateHandoverRequest(baseRequest);
    assert.equal(res.ok, true);
  });

  it('rejects impossible calendar dates like 2026-02-30', () => {
    const res = validateHandoverRequest({ ...baseRequest, morningDate: '2026-02-30' });
    assert.equal(res.ok, false);
  });

  it('rejects timestamps missing timezone offsets', () => {
    const res = validateHandoverRequest({
      ...baseRequest,
      events: [
        {
          id: 'evt_1',
          timestamp: '2026-05-30T00:45:00',
          description: 'No offset',
        },
      ],
    });
    assert.equal(res.ok, false);
  });

  it('rejects invalid timezone strings', () => {
    const res = validateHandoverRequest({
      ...baseRequest,
      hotel: { id: 'h1', name: 'Test Hotel', timezone: 'Mars/Olympus' },
    });
    assert.equal(res.ok, false);
  });

  it('rejects non-string proseText', () => {
    const res = validateHandoverRequest({
      ...baseRequest,
      proseText: 12345,
    });
    assert.equal(res.ok, false);
  });
});

describe('time cutoff & chronological sorting', () => {
  it('includes events at exactly 07:00:00 and excludes 07:00:01 in hotel timezone', () => {
    const events: RawEvent[] = [
      { id: 'at_cutoff', timestamp: '2026-05-29T07:00:00+08:00', description: 'Exact cutoff' },
      { id: 'after_cutoff', timestamp: '2026-05-29T07:00:01+08:00', description: 'After cutoff' },
    ];
    const result = filterAndNormalizeEvents(events, '2026-05-29', '+08:00');
    assert.deepEqual(
      result.included.map((e) => e.id),
      ['at_cutoff'],
    );
    assert.deepEqual(result.excludedIds, ['after_cutoff']);
  });

  it('excludes out-of-order future events from sample events.json on 2026-05-29', async () => {
    const raw = await fs.readFile(path.resolve(process.cwd(), 'data/events.json'), 'utf8');
    const parsed = JSON.parse(raw) as {
      hotel: { timezone: string };
      events: RawEvent[];
    };

    const may29 = filterAndNormalizeEvents(parsed.events, '2026-05-29', parsed.hotel.timezone);
    const includedIds = new Set(may29.included.map((e) => e.id));

    // evt_0014 is timestamped 2026-05-30T00:45:00+08:00 even though it appears mid-array
    assert.equal(includedIds.has('evt_0014'), false);
    assert.equal(includedIds.has('evt_0018'), false);
    assert.equal(includedIds.has('evt_0026'), false);
    assert.equal(includedIds.has('evt_0012'), true);
    assert.equal(includedIds.has('evt_0013'), true);
    assert.equal(includedIds.has('evt_0017'), true);

    // Must be sorted chronologically
    for (let i = 1; i < may29.included.length; i++) {
      assert.ok(may29.included[i - 1].timestampMs <= may29.included[i].timestampMs);
    }

    const may30 = filterAndNormalizeEvents(parsed.events, '2026-05-30', parsed.hotel.timezone);
    assert.equal(may30.excludedCount, 0);
    assert.equal(may30.included.length, parsed.events.length);
  });

  it('supports IANA timezones accurately', () => {
    const sgMs = getMorningCutoffMs('2026-05-30', 'Asia/Singapore');
    const offsetMs = getMorningCutoffMs('2026-05-30', '+08:00');
    assert.equal(sgMs, offsetMs);
  });
});

describe('prose parser', () => {
  it('splits sample night-logs.md into verbatim excerpts preserving section header and Mandarin text', async () => {
    const md = await fs.readFile(path.resolve(process.cwd(), 'data/night-logs.md'), 'utf8');
    const excerpts = parseProseExcerpts(md);

    assert.ok(excerpts.length >= 8);
    assert.equal(excerpts[0].id, 'prose_1');

    const safeExcerpt = excerpts.find((e) => e.text.includes('208') && e.text.includes('保险箱'));
    assert.ok(safeExcerpt, 'Should preserve Mandarin safe excerpt verbatim');
    assert.match(safeExcerpt.sectionContext ?? '', /Wed 27 May.*Thu 28 May/);

    const noShowExcerpt = excerpts.find((e) => e.text.includes('312') && e.text.includes('no-show'));
    assert.ok(noShowExcerpt, 'Should preserve Mandarin no-show excerpt verbatim');
  });

  it('returns empty array for blank proseText', () => {
    assert.deepEqual(parseProseExcerpts('   \n\t  '), []);
  });
});

describe('handover pipeline & 100% grounding post-validation', () => {
  it('returns 200-equivalent empty handover with warning without calling model on empty feed', async () => {
    let modelCalled = false;
    const mockClient: HandoverModelClient = {
      async generateHandover() {
        modelCalled = true;
        return { items: [], warnings: [] };
      },
    };

    const req: HandoverRequest = {
      hotel: { id: 'lumen-sg', name: 'Lumen Boutique Hotel', timezone: '+08:00' },
      events: [],
      proseText: '',
      morningDate: '2026-05-30',
    };

    const result = await generateHandoverReport(req, mockClient);
    assert.equal(modelCalled, false);
    assert.deepEqual(result.items, []);
    assert.deepEqual(result.sources, {});
    assert.ok(result.warnings.length >= 1);
  });

  it('strips hallucinated refs, drops ungrounded items, orders by priority, and preserves verbatim sources', async () => {
    const mockClient: HandoverModelClient = {
      async generateHandover() {
        return {
          items: [
            {
              text: 'FYI parcel waiting at front desk.',
              priority: 'fyi',
              state: 'new_tonight',
              refs: ['evt_002'],
            },
            {
              text: 'Completely fabricated issue with no real source.',
              priority: 'act',
              state: 'new_tonight',
              refs: ['evt_999'],
            },
            {
              text: 'Urgent water leak needs follow-up.',
              priority: 'act',
              state: 'still_open',
              refs: ['evt_001', 'prose_1', 'hallucinated_ref'],
            },
          ],
          warnings: ['Missing room number on one complaint.'],
        };
      },
    };

    const req: HandoverRequest = {
      hotel: { id: 'test-hotel', name: 'Test Hotel', timezone: '+08:00' },
      events: [
        {
          id: 'evt_001',
          timestamp: '2026-05-29T01:00:00+08:00',
          description: 'Corridor leak reported.',
          status: 'unresolved',
        },
        {
          id: 'evt_002',
          timestamp: '2026-05-30T05:00:00+08:00',
          description: 'Holding parcel for guest.',
          status: 'resolved',
        },
      ],
      proseText: '## Night of 28 May\n\n- Leak got worse overnight.',
      morningDate: '2026-05-30',
    };

    const result = await generateHandoverReport(req, mockClient);

    // Fabricated item must be dropped; remaining 2 ordered act -> fyi
    assert.equal(result.items.length, 2);
    assert.equal(result.items[0].priority, 'act');
    assert.deepEqual(result.items[0].refs, ['evt_001', 'prose_1']);
    assert.equal(result.items[1].priority, 'fyi');
    assert.deepEqual(result.items[1].refs, ['evt_002']);

    // Every ref in every item MUST exist in sources with verbatim text
    for (const item of result.items) {
      for (const ref of item.refs) {
        assert.ok(result.sources[ref], `Missing source entry for ${ref}`);
      }
    }
    assert.equal(result.sources.evt_001.text, 'Corridor leak reported.');
    assert.equal(result.sources.prose_1.text, '- Leak got worse overnight.');

    // Warnings should include both model warning and server grounding correction warnings
    assert.ok(result.warnings.some((w) => w.includes('hallucinated_ref')));
    assert.ok(result.warnings.some((w) => w.includes('Dropped 1 ungrounded')));
  });

  it('downgrades newly_resolved to resolved_earlier when resolving event is in prior_history', async () => {
    const mockClient: HandoverModelClient = {
      async generateHandover() {
        return {
          items: [
            {
              text: 'Corridor leak was resolved previously.',
              priority: 'fyi',
              state: 'newly_resolved',
              refs: ['evt_old_open', 'evt_old_resolved'],
            },
          ],
          warnings: [],
        };
      },
    };

    const req: HandoverRequest = {
      hotel: { id: 'test-hotel', name: 'Test Hotel', timezone: '+08:00' },
      events: [
        {
          id: 'evt_old_open',
          timestamp: '2026-05-27T01:40:00+08:00',
          description: 'Corridor leak started.',
          status: 'unresolved',
        },
        {
          id: 'evt_old_resolved',
          timestamp: '2026-05-29T00:10:00+08:00',
          description: 'Corridor leak stopped and dried.',
          status: 'resolved',
        },
      ],
      proseText: '',
      morningDate: '2026-05-30',
    };

    const result = await generateHandoverReport(req, mockClient);
    assert.equal(result.items.length, 1);
    assert.equal(result.items[0].state, 'resolved_earlier');
  });

  it('recovers open prior-night unresolved/pending events dropped by the model (recall guard)', async () => {
    const mockClient: HandoverModelClient = {
      async generateHandover() {
        return {
          items: [
            {
              text: 'Room 117 parcel held at front desk.',
              priority: 'fyi',
              state: 'new_tonight',
              refs: ['evt_parcel'],
            },
          ],
          warnings: [],
        };
      },
    };

    const req: HandoverRequest = {
      hotel: { id: 'test-hotel', name: 'Test Hotel', timezone: '+08:00' },
      events: [
        {
          id: 'evt_unwell',
          timestamp: '2026-05-29T03:05:00+08:00',
          room: '301',
          guest: 'Mei Lin Chua',
          description: 'Guest felt unwell, asked for medication.',
          status: 'pending',
        },
        {
          id: 'evt_breakfast',
          timestamp: '2026-05-29T02:15:00+08:00',
          room: null,
          guest: null,
          description: 'Guest angry about breakfast opening time.',
          status: 'unresolved',
        },
        {
          id: 'evt_parcel',
          timestamp: '2026-05-30T05:15:00+08:00',
          room: '117',
          description: 'Holding a parcel at front desk.',
          status: 'resolved',
        },
      ],
      proseText: '',
      morningDate: '2026-05-30',
    };

    const result = await generateHandoverReport(req, mockClient);
    const allRefs = new Set(result.items.flatMap((i) => i.refs));

    assert.equal(allRefs.has('evt_unwell'), true);
    assert.equal(allRefs.has('evt_breakfast'), true);
    assert.equal(allRefs.has('evt_parcel'), true);

    const recoveredUnwell = result.items.find((i) => i.refs.includes('evt_unwell'));
    assert.equal(recoveredUnwell?.state, 'still_open');
    assert.equal(recoveredUnwell?.priority, 'pending');
    assert.equal(result.sources.evt_unwell.text, 'Guest felt unwell, asked for medication.');
  });

  it('throws HandoverGenerationError when model fails', async () => {
    const failingClient: HandoverModelClient = {
      async generateHandover() {
        throw new Error('Upstream Gemini timeout');
      },
    };

    const req: HandoverRequest = {
      hotel: { id: 'test-hotel', name: 'Test Hotel', timezone: '+08:00' },
      events: [
        {
          id: 'evt_001',
          timestamp: '2026-05-30T01:00:00+08:00',
          description: 'Test event',
        },
      ],
      proseText: '',
      morningDate: '2026-05-30',
    };

    await assert.rejects(
      () => generateHandoverReport(req, failingClient),
      (err: unknown) => err instanceof HandoverGenerationError && err.statusCode === 502,
    );
  });
});
