import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createApp } from '../src/app.js';
import type { HandoverModelClient } from '../src/types.js';

async function startTestServer(modelClient: HandoverModelClient) {
  const app = createApp({ modelClient });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return {
    baseUrl,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

describe('HTTP API POST /handover and security guarantees', () => {
  const okModelClient: HandoverModelClient = {
    async generateHandover({ events }) {
      return {
        items: events.map((e) => ({
          text: `Grounded summary for ${e.id}`,
          priority: 'pending' as const,
          state: 'new_tonight' as const,
          refs: [e.id],
        })),
        warnings: [],
      };
    },
  };

  let serverHandle: Awaited<ReturnType<typeof startTestServer>>;

  before(async () => {
    serverHandle = await startTestServer(okModelClient);
  });

  after(async () => {
    await serverHandle.close();
  });

  it('GET /health returns 200 and security headers', async () => {
    const res = await fetch(`${serverHandle.baseUrl}/health`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.ok(res.headers.get('content-security-policy'));
    assert.equal(res.headers.get('x-powered-by'), null);
  });

  it('rejects malformed JSON with 400 Bad Request', async () => {
    const res = await fetch(`${serverHandle.baseUrl}/handover`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"hotel": { broken json',
    });
    assert.equal(res.status, 400);
    const body = (await res.json()) as { error: string };
    assert.equal(body.error, 'Bad Request');
  });

  it('rejects invalid morningDate and invalid field types with 400', async () => {
    const res = await fetch(`${serverHandle.baseUrl}/handover`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        hotel: { id: 'h1', name: 'Hotel', timezone: '+08:00' },
        events: [],
        proseText: '',
        morningDate: '2026-02-31',
      }),
    });
    assert.equal(res.status, 400);
  });

  it('returns 200 with empty items and warning for empty feed', async () => {
    const res = await fetch(`${serverHandle.baseUrl}/handover`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        hotel: { id: 'lumen-sg', name: 'Lumen Boutique Hotel', timezone: '+08:00' },
        events: [],
        proseText: '',
        morningDate: '2026-05-30',
      }),
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      morningDate: string;
      items: unknown[];
      sources: Record<string, unknown>;
      warnings: string[];
    };
    assert.equal(body.morningDate, '2026-05-30');
    assert.deepEqual(body.items, []);
    assert.deepEqual(body.sources, {});
    assert.ok(body.warnings.length >= 1);
  });

  it('preserves HTML/XSS payloads verbatim in sources while browser JS avoids innerHTML', async () => {
    const xssPayload = '<img src=x onerror=alert("xss")><script>alert(1)</script>';
    const res = await fetch(`${serverHandle.baseUrl}/handover`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        hotel: { id: 'h1', name: 'Hotel', timezone: '+08:00' },
        events: [
          {
            id: 'evt_xss',
            timestamp: '2026-05-30T01:00:00+08:00',
            description: xssPayload,
          },
        ],
        proseText: '',
        morningDate: '2026-05-30',
      }),
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      sources: Record<string, { text: string }>;
    };
    assert.equal(body.sources.evt_xss.text, xssPayload);

    // Static check: browser view must never access innerHTML/outerHTML/insertAdjacentHTML
    const appJs = await fs.readFile(path.resolve(process.cwd(), 'public/app.js'), 'utf8');
    assert.equal(/\.\s*innerHTML\b/.test(appJs), false);
    assert.equal(/\.\s*outerHTML\b/.test(appJs), false);
    assert.equal(/\.\s*insertAdjacentHTML\b/.test(appJs), false);
  });

  it('returns 502 error (not empty 200) when AI generation fails', async () => {
    const failingServer = await startTestServer({
      async generateHandover() {
        throw new Error('Secret API key should never leak in response');
      },
    });
    try {
      const res = await fetch(`${failingServer.baseUrl}/handover`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          hotel: { id: 'h1', name: 'Hotel', timezone: '+08:00' },
          events: [
            {
              id: 'evt_1',
              timestamp: '2026-05-30T01:00:00+08:00',
              description: 'Real event',
            },
          ],
          proseText: '',
          morningDate: '2026-05-30',
        }),
      });
      assert.equal(res.status, 502);
      const text = await res.text();
      assert.equal(text.includes('Secret API key'), false);
    } finally {
      await failingServer.close();
    }
  });
});
