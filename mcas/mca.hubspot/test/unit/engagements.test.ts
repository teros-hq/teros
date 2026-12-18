/**
 * Engagement tools — task fields + owner/status filter guard.
 *
 * Original bug (report by Álvaro, 2026-09): "mis tareas" came back with subject /
 * body / status / priority / dueDate as null. Cause: list-engagements mapped
 * EVERYTHING with formatEngagement, which never reads hs_task_* (it only looks for hs_email_* /
 * hs_call_* / hs_meeting_* / hs_note_*). The correct formatTask existed but
 * was not used. Second bug found live: create-engagement generated invalid keys
 * (hs_task_text, hs_task_direction…) that HubSpot rejects with HTTP 400
 * PROPERTY_DOESNT_EXIST.
 *
 * These tests pin the contract: (a) type=task uses formatTask and returns the
 * populated fields, (b) ownerId/status switch to the search endpoint with
 * filterGroup (the GET list does not support server-side filtering), (c) the create
 * payload only contains real HubSpot properties.
 *
 * Faithful boundary mock: globalThis.fetch (what hubspotRequest ends up calling).
 */

import { afterAll, afterEach, beforeAll, describe, expect, it, mock } from 'bun:test';
import { clock } from '../../src/lib';
import { listEngagements } from '../../src/tools/list-engagements';
import { getEngagement } from '../../src/tools/get-engagement';
import { createEngagement } from '../../src/tools/create-engagement';
import { hubspotRequest } from '../../src/lib';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const realSleep = clock.sleep;
beforeAll(() => {
  clock.sleep = async () => {};
});
afterAll(() => {
  clock.sleep = realSleep;
});

function mockFetch(json: any): { url?: string; method?: string; body?: any } {
  const captured: { url?: string; method?: string; body?: any } = {};
  globalThis.fetch = mock(async (url: any, init: any) => {
    captured.url = String(url);
    captured.method = init?.method ?? 'GET';
    captured.body = init?.body ? JSON.parse(init.body) : undefined;
    return new Response(JSON.stringify(json), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as any;
  return captured;
}

/** Mock that returns a 400 with HubSpot's validationResults shape. */
function mockErrorFetch(status: number, errorBody: any): void {
  globalThis.fetch = mock(async () => {
    return new Response(JSON.stringify(errorBody), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  }) as any;
}

const ctx = {
  getUserSecrets: async () => ({ ACCESS_TOKEN: 'tok', REFRESH_TOKEN: 'refresh' }),
} as any;

// API v3 returns properties as plain values (not {value: ...}).
const taskRow = {
  id: '517681599730',
  properties: {
    hs_task_subject: '(Ejemplo de tarea) Seguimiento con Brian',
    hs_task_body: 'Llamar para revisar la propuesta',
    hs_task_status: 'NOT_STARTED',
    hs_task_priority: 'HIGH',
    hs_task_type: 'TODO',
    hs_timestamp: '2026-09-28T06:00:00Z',
    hubspot_owner_id: '98710162',
    hs_createdate: '2026-09-08T09:58:28.899Z',
    hs_lastmodifieddate: '2026-09-08T09:58:28.899Z',
  },
};

describe('list-engagements (task fields + owner filter)', () => {
  it('type=task uses formatTask — subject/body/status/priority/dueDate populated, not null', async () => {
    const cap = mockFetch({ results: [taskRow], paging: { next: { after: '1' } } });

    const res = (await listEngagements.handler({ type: 'task', limit: 10 }, ctx)) as any;

    expect(cap.url).toContain('/crm/v3/objects/tasks');
    expect(cap.url).not.toContain('/search'); // no filters → plain GET list
    expect(cap.method).toBe('GET');
    // It must request hubspot_owner_id or the owner filter would have no data.
    expect(cap.url).toContain('hubspot_owner_id');

    const t = res.engagements[0];
    expect(t).toMatchObject({
      id: '517681599730',
      subject: '(Ejemplo de tarea) Seguimiento con Brian',
      body: 'Llamar para revisar la propuesta',
      status: 'NOT_STARTED',
      priority: 'HIGH',
      type: 'TODO',
      dueDate: '2026-09-28T06:00:00Z',
      ownerId: '98710162',
    });
    // The list endpoint has no total: null, not the page size (HSENG-REQ-15).
    expect(res).toMatchObject({ total: null, hasMore: true, nextCursor: '1' });
  });

  it('ownerId switches to the search endpoint with a hubspot_owner_id filterGroup', async () => {
    const cap = mockFetch({ results: [], total: 0 });

    await listEngagements.handler({ type: 'task', ownerId: '98710162' }, ctx);

    expect(cap.url).toContain('/crm/v3/objects/tasks/search');
    expect(cap.method).toBe('POST');
    expect(cap.body.filterGroups).toEqual([
      { filters: [{ propertyName: 'hubspot_owner_id', operator: 'EQ', value: '98710162' }] },
    ]);
    // The search needs the properties as an array in the body.
    expect(cap.body.properties).toContain('hs_task_subject');
    expect(cap.body.properties).toContain('hubspot_owner_id');
  });

  it('status maps to the type\'s status property (hs_task_status for tasks)', async () => {
    const cap = mockFetch({ results: [], total: 0 });

    await listEngagements.handler({ type: 'task', status: 'NOT_STARTED' }, ctx);

    expect(cap.url).toContain('/crm/v3/objects/tasks/search');
    expect(cap.body.filterGroups).toEqual([
      { filters: [{ propertyName: 'hs_task_status', operator: 'EQ', value: 'NOT_STARTED' }] },
    ]);
  });

  it('ownerId + status combine into one filterGroup (AND semantics)', async () => {
    const cap = mockFetch({ results: [], total: 0 });

    await listEngagements.handler({ type: 'task', ownerId: '98710162', status: 'NOT_STARTED' }, ctx);

    expect(cap.body.filterGroups).toHaveLength(1);
    expect(cap.body.filterGroups[0].filters).toHaveLength(2);
    expect(cap.body.filterGroups[0].filters).toContainEqual({
      propertyName: 'hubspot_owner_id',
      operator: 'EQ',
      value: '98710162',
    });
    expect(cap.body.filterGroups[0].filters).toContainEqual({
      propertyName: 'hs_task_status',
      operator: 'EQ',
      value: 'NOT_STARTED',
    });
  });

  it('status on notes is ignored (notes have no status property) → plain GET list', async () => {
    const cap = mockFetch({ results: [] });

    await listEngagements.handler({ type: 'note', status: 'NOT_STARTED' }, ctx);

    expect(cap.url).toContain('/crm/v3/objects/notes');
    expect(cap.url).not.toContain('/search');
    expect(cap.method).toBe('GET');
  });

  it('emails keep formatEngagement (hs_email_* fields, not task fields)', async () => {
    const cap = mockFetch({
      results: [
        {
          id: 'E1',
          properties: {
            hs_email_subject: 'Welcome email',
            hs_email_text: 'Hello there',
            hs_email_status: 'SENT',
            hubspot_owner_id: '37657012',
            hs_createdate: '2026-09-01T00:00:00Z',
            hs_lastmodifieddate: '2026-09-01T00:00:00Z',
          },
        },
      ],
    });

    const res = (await listEngagements.handler({ type: 'email' }, ctx)) as any;

    expect(cap.url).toContain('/crm/v3/objects/emails');
    expect(cap.method).toBe('GET');
    expect(res.engagements[0]).toMatchObject({
      subject: 'Welcome email',
      body: 'Hello there',
      status: 'SENT',
      ownerId: '37657012',
    });
  });
});

describe('get-engagement (task fields)', () => {
  it('type=task returns the task with populated fields via formatTask', async () => {
    const cap = mockFetch(taskRow);

    const res = (await getEngagement.handler({ type: 'task', engagementId: '517681599730' }, ctx)) as any;

    expect(cap.url).toContain('/crm/v3/objects/tasks/517681599730');
    expect(cap.url).toContain('hubspot_owner_id');
    expect(res).toMatchObject({
      id: '517681599730',
      subject: '(Ejemplo de tarea) Seguimiento con Brian',
      body: 'Llamar para revisar la propuesta',
      status: 'NOT_STARTED',
      priority: 'HIGH',
      ownerId: '98710162',
    });
  });
});

describe('create-engagement (task payload)', () => {
  it('type=task builds only real HubSpot task properties — no hs_task_text/hs_task_direction', async () => {
    const cap = mockFetch(taskRow);

    const res = (await createEngagement.handler(
      {
        type: 'task',
        subject: 'Enviar propuesta',
        body: 'Preparar y enviar',
        status: 'NOT_STARTED',
        startTime: '2026-10-01T10:00:00Z',
      },
      ctx,
    )) as any;

    expect(cap.url).toContain('/crm/v3/objects/tasks');
    expect(cap.method).toBe('POST');
    // Only real properties: the previous generic block generated keys
    // that the API rejects with PROPERTY_DOESNT_EXIST (verified live).
    expect(Object.keys(cap.body.properties).sort()).toEqual(
      ['hs_task_body', 'hs_task_status', 'hs_task_subject', 'hs_timestamp'].sort(),
    );
    expect(cap.body.properties.hs_timestamp).toBe(String(new Date('2026-10-01T10:00:00Z').getTime()));
    // The response is formatted with formatTask → populated fields.
    expect(res).toMatchObject({
      subject: '(Ejemplo de tarea) Seguimiento con Brian',
      status: 'NOT_STARTED',
      priority: 'HIGH',
    });
  });

  // Bug fb_7e877154a68782de (2026-10-26): HubSpot started requiring hs_timestamp
  // on ALL engagement types. Without startTime the payload went out without
  // hs_timestamp and the API answered 400 "Some required properties were not
  // set" — note and task (and call/email/meeting) failed whenever the caller
  // did not pass startTime, which is the almost universal case.
  it('hs_timestamp defaults to now when startTime is omitted (HubSpot requires it on every type)', async () => {
    const before = Date.now();
    const cap = mockFetch(taskRow);

    await createEngagement.handler(
      { type: 'note', body: 'Nota sin startTime' },
      ctx,
    );

    const after = Date.now();
    expect(cap.url).toContain('/crm/v3/objects/notes');
    expect(cap.body.properties.hs_note_body).toBe('Nota sin startTime');
    // hs_timestamp present and with a "now" value (Unix ms).
    expect(cap.body.properties.hs_timestamp).toBeDefined();
    const ts = Number(cap.body.properties.hs_timestamp);
    expect(ts).toBeGreaterThanOrEqual(before);
    expect(ts).toBeLessThanOrEqual(after);
  });

  it('every engagement type carries hs_timestamp even without startTime', async () => {
    for (const type of ['call', 'email', 'meeting', 'note', 'task'] as const) {
      const cap = mockFetch(taskRow);
      await createEngagement.handler({ type, subject: 'S', body: 'B' }, ctx);
      expect(cap.body.properties.hs_timestamp, `type=${type}`).toBeDefined();
      expect(Number(cap.body.properties.hs_timestamp)).toBeGreaterThan(0);
    }
  });

  // hs_email_direction changed its options on HubSpot's side (verified
  // live 2026-10-27): OUTBOUND/INBOUND → INVALID_OPTION. The legacy ones are mapped.
  it('email direction maps legacy OUTBOUND/INBOUND to the new allowed options', async () => {
    const cap = mockFetch({ id: 'E3', properties: {} });

    await createEngagement.handler(
      { type: 'email', subject: 'Hi', body: 'Body', direction: 'OUTBOUND' },
      ctx,
    );

    expect(cap.body.properties.hs_email_direction).toBe('EMAIL');

    const cap2 = mockFetch({ id: 'E4', properties: {} });
    await createEngagement.handler(
      { type: 'email', subject: 'Hi', body: 'Body', direction: 'inbound' },
      ctx,
    );
    expect(cap2.body.properties.hs_email_direction).toBe('INCOMING_EMAIL');

    // The new values pass through untouched.
    const cap3 = mockFetch({ id: 'E5', properties: {} });
    await createEngagement.handler(
      { type: 'email', subject: 'Hi', body: 'Body', direction: 'FORWARDED_EMAIL' },
      ctx,
    );
    expect(cap3.body.properties.hs_email_direction).toBe('FORWARDED_EMAIL');
  });

  // call direction did NOT change: OUTBOUND is still valid (verified live).
  it('call direction passes through unchanged (OUTBOUND still valid for calls)', async () => {
    const cap = mockFetch({ id: 'C1', properties: {} });

    await createEngagement.handler(
      { type: 'call', subject: 'Llamada', body: 'B', direction: 'OUTBOUND' },
      ctx,
    );

    expect(cap.body.properties.hs_call_direction).toBe('OUTBOUND');
  });

  it('type=email builds only real email properties', async () => {
    const cap = mockFetch({ id: 'E2', properties: {} });

    await createEngagement.handler(
      { type: 'email', subject: 'Hi', body: 'Body', direction: 'OUTBOUND' },
      ctx,
    );

    expect(Object.keys(cap.body.properties).sort()).toEqual(
      ['hs_email_direction', 'hs_email_subject', 'hs_email_text', 'hs_timestamp'].sort(),
    );
  });
});

describe('hubspotRequest 400 error surfacing (validationResults)', () => {
  // Secondary bug from fb_7e877154a68782de: the client only extracted
  // errorJson.message and dropped validationResults, where HubSpot says
  // exactly which property fails and why. Without that, a 400 "Some required
  // properties were not set" gave no hint at all as to the cause.
  it('surfaces validationResults details in 400 errors', async () => {
    mockErrorFetch(400, {
      status: 'error',
      message: 'Property values were not valid',
      validationResults: [
        {
          isValid: false,
          message: 'OUTBOUND was not one of the allowed options: [FORWARDED_EMAIL, INCOMING_EMAIL, EMAIL, DRAFT_EMAIL]',
          error: 'INVALID_OPTION',
          name: 'hs_email_direction',
        },
      ],
    });

    let thrown: any;
    try {
      await hubspotRequest(ctx as any, '/crm/v3/objects/emails', {
        method: 'POST',
        body: { properties: { hs_email_direction: 'OUTBOUND' } },
        skipRateLimit: true,
      });
    } catch (e) {
      thrown = e;
    }

    expect(thrown).toBeDefined();
    expect(thrown.message).toContain('400');
    expect(thrown.message).toContain('Property values were not valid');
    // The per-property detail must travel in the message.
    expect(thrown.message).toContain('hs_email_direction');
    expect(thrown.message).toContain('OUTBOUND was not one of the allowed options');
  });

  it('keeps the plain message when validationResults is absent', async () => {
    mockErrorFetch(400, {
      status: 'error',
      message: 'Error creating NOTE. Some required properties were not set.',
    });

    let thrown: any;
    try {
      await hubspotRequest(ctx as any, '/crm/v3/objects/notes', {
        method: 'POST',
        body: { properties: {} },
        skipRateLimit: true,
      });
    } catch (e) {
      thrown = e;
    }

    expect(thrown).toBeDefined();
    expect(thrown.message).toBe(
      'HubSpot API error 400: Error creating NOTE. Some required properties were not set.',
    );
  });
});

// ---------------------------------------------------------------------------
// HSENG — filters, date range and paging (docs/specs/20261217_hubspot-list-engagements.md)
// ---------------------------------------------------------------------------

/** Like mockFetch, but also counts calls so a test can assert HubSpot was never reached. */
function mockFetchCounting(json: any) {
  const captured: { url?: string; method?: string; body?: any; calls: number } = { calls: 0 };
  globalThis.fetch = mock(async (url: any, init: any) => {
    captured.calls++;
    captured.url = String(url);
    captured.method = init?.method ?? 'GET';
    captured.body = init?.body ? JSON.parse(init.body) : undefined;
    return new Response(JSON.stringify(json), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as any;
  return captured;
}

const DAY_10 = 1796860800000; // 2026-12-10T00:00:00.000Z
const DAY_11 = 1796947200000; // 2026-12-11T00:00:00.000Z

const COMMON_PROPS = ['hs_createdate', 'hs_lastmodifieddate', 'hubspot_owner_id'];
const PROPS_BY_TYPE: Record<string, string[]> = {
  call: ['hs_call_title', 'hs_call_body', 'hs_call_status', 'hs_call_direction', 'hs_call_duration', 'hs_timestamp'],
  email: ['hs_email_subject', 'hs_email_text', 'hs_email_status', 'hs_email_direction', 'hs_timestamp'],
  meeting: ['hs_meeting_title', 'hs_meeting_body', 'hs_meeting_status', 'hs_meeting_start_time', 'hs_timestamp'],
  note: ['hs_note_body', 'hs_timestamp'],
  task: ['hs_task_subject', 'hs_task_body', 'hs_task_status', 'hs_task_priority', 'hs_task_type', 'hs_timestamp'],
};
const OBJECTS: Record<string, string> = { call: 'calls', email: 'emails', meeting: 'meetings', note: 'notes', task: 'tasks' };

/** The hs_timestamp filters of the last search body. */
const tsFilters = (body: any) =>
  body.filterGroups[0].filters.filter((f: any) => f.propertyName === 'hs_timestamp');

describe('HSENG list-engagements', () => {
  it('[HSENG-AC-1] type maps to its object; limit defaults to 50, clamps to 1..100, non-numbers fail', async () => {
    let cap = mockFetchCounting({ results: [] });
    await listEngagements.handler({ type: 'call', limit: 500 }, ctx);
    expect(cap.url).toContain('/crm/v3/objects/calls?');
    expect(new URL(cap.url!).searchParams.get('limit')).toBe('100');

    cap = mockFetchCounting({ results: [] });
    await listEngagements.handler({ type: 'call' }, ctx);
    expect(new URL(cap.url!).searchParams.get('limit')).toBe('50');

    cap = mockFetchCounting({ results: [] });
    await listEngagements.handler({ type: 'call', limit: 0 }, ctx);
    expect(new URL(cap.url!).searchParams.get('limit')).toBe('1');

    cap = mockFetchCounting({ results: [] });
    await expect(listEngagements.handler({ type: 'call', limit: 'abc' }, ctx)).rejects.toThrow(/limit/);
    expect(cap.calls).toBe(0);
  });

  it('[HSENG-AC-2] every type requests the common + its own properties once; task/email formatters', async () => {
    for (const type of Object.keys(PROPS_BY_TYPE)) {
      const cap = mockFetchCounting({ results: [] });
      await listEngagements.handler({ type, properties: ['hs_timestamp', 'hs_extra'] }, ctx);
      expect(cap.url).toContain(`/crm/v3/objects/${OBJECTS[type]}?`);
      const requested = new URL(cap.url!).searchParams.get('properties')!.split(',');
      expect(requested).toEqual([...COMMON_PROPS, ...PROPS_BY_TYPE[type], 'hs_extra']);
    }

    mockFetchCounting({ results: [taskRow] });
    const task = (await listEngagements.handler({ type: 'task' }, ctx)) as any;
    expect(task.engagements[0]).toMatchObject({ subject: taskRow.properties.hs_task_subject, dueDate: '2026-09-28T06:00:00Z' });

    mockFetchCounting({ results: [{ id: 'E1', properties: { hs_email_subject: 'Hi', hs_email_text: 'Body' } }] });
    const email = (await listEngagements.handler({ type: 'email' }, ctx)) as any;
    expect(email.engagements[0]).toMatchObject({ subject: 'Hi', body: 'Body' });
    expect(email.engagements[0]).not.toHaveProperty('dueDate');
  });

  it('[HSENG-AC-3] hasMore/nextCursor follow HubSpot paging; no results give an empty list', async () => {
    mockFetchCounting({ results: [taskRow], paging: { next: { after: '42' } } });
    let res = (await listEngagements.handler({ type: 'task' }, ctx)) as any;
    expect(res).toMatchObject({ hasMore: true, nextCursor: '42' });

    mockFetchCounting({ results: [taskRow] });
    res = (await listEngagements.handler({ type: 'task' }, ctx)) as any;
    expect(res).toMatchObject({ hasMore: false, nextCursor: null });

    mockFetchCounting({});
    res = (await listEngagements.handler({ type: 'task' }, ctx)) as any;
    expect(res.engagements).toEqual([]);
  });

  it('[HSENG-AC-4] owner + status go to search in one group; no filter and status on notes use the list', async () => {
    let cap = mockFetchCounting({ results: [], total: 0 });
    await listEngagements.handler({ type: 'call', ownerId: '7', status: 'NO_ANSWER' }, ctx);
    expect(cap.url).toContain('/crm/v3/objects/calls/search');
    expect(cap.body.filterGroups).toEqual([
      {
        filters: [
          { propertyName: 'hubspot_owner_id', operator: 'EQ', value: '7' },
          { propertyName: 'hs_call_status', operator: 'EQ', value: 'NO_ANSWER' },
        ],
      },
    ]);

    cap = mockFetchCounting({ results: [] });
    await listEngagements.handler({ type: 'call' }, ctx);
    expect(cap.method).toBe('GET');

    cap = mockFetchCounting({ results: [] });
    await listEngagements.handler({ type: 'note', status: 'COMPLETED' }, ctx);
    expect(cap.method).toBe('GET');
    expect(cap.url).not.toContain('/search');
  });

  it('[HSENG-AC-5] the tool is annotated read-only', () => {
    expect(listEngagements.annotations).toEqual({ readOnlyHint: true });
  });

  it('[HSENG-AC-6] a date range sends GTE/LT epoch ms on hs_timestamp and sorts by it ascending', async () => {
    const cap = mockFetchCounting({ results: [], total: 0 });
    await listEngagements.handler({ type: 'call', fromDate: '2026-12-10', toDate: '2026-12-11' }, ctx);
    expect(cap.url).toContain('/crm/v3/objects/calls/search');
    expect(tsFilters(cap.body)).toEqual([
      { propertyName: 'hs_timestamp', operator: 'GTE', value: String(DAY_10) },
      { propertyName: 'hs_timestamp', operator: 'LT', value: String(DAY_11) },
    ]);
    expect(cap.body.sorts).toEqual([{ propertyName: 'hs_timestamp', direction: 'ASCENDING' }]);
  });

  it('[HSENG-AC-7] offsets are honoured, no offset is UTC whatever TZ, fractions are kept', async () => {
    let cap = mockFetchCounting({ results: [], total: 0 });
    await listEngagements.handler({ type: 'call', fromDate: '2026-12-10T00:00:00+01:00' }, ctx);
    expect(tsFilters(cap.body)[0].value).toBe('1796857200000');

    const realTz = process.env.TZ;
    process.env.TZ = 'America/New_York';
    try {
      cap = mockFetchCounting({ results: [], total: 0 });
      await listEngagements.handler({ type: 'call', fromDate: '2026-12-10T09:00:00' }, ctx);
      const noOffset = tsFilters(cap.body)[0].value;
      cap = mockFetchCounting({ results: [], total: 0 });
      await listEngagements.handler({ type: 'call', fromDate: '2026-12-10T09:00:00Z' }, ctx);
      expect(noOffset).toBe(tsFilters(cap.body)[0].value);
      expect(noOffset).toBe(String(DAY_10 + 9 * 3_600_000));
    } finally {
      if (realTz === undefined) delete process.env.TZ;
      else process.env.TZ = realTz;
    }

    cap = mockFetchCounting({ results: [], total: 0 });
    await listEngagements.handler({ type: 'call', fromDate: '2026-12-10T09:00:00.500Z' }, ctx);
    expect(tsFilters(cap.body)[0].value).toBe(String(DAY_10 + 9 * 3_600_000 + 500));
  });

  it('[HSENG-AC-8] fromDate alone sends only GTE; toDate alone only LT', async () => {
    let cap = mockFetchCounting({ results: [], total: 0 });
    await listEngagements.handler({ type: 'call', fromDate: '2026-12-10' }, ctx);
    expect(tsFilters(cap.body)).toEqual([{ propertyName: 'hs_timestamp', operator: 'GTE', value: String(DAY_10) }]);

    cap = mockFetchCounting({ results: [], total: 0 });
    await listEngagements.handler({ type: 'call', toDate: '2026-12-11' }, ctx);
    expect(tsFilters(cap.body)).toEqual([{ propertyName: 'hs_timestamp', operator: 'LT', value: String(DAY_11) }]);
  });

  it('[HSENG-AC-9] a date range plus status is one filter group with three filters', async () => {
    const cap = mockFetchCounting({ results: [], total: 0 });
    await listEngagements.handler(
      { type: 'call', status: 'NO_ANSWER', fromDate: '2026-12-10', toDate: '2026-12-11' },
      ctx,
    );
    expect(cap.body.filterGroups).toHaveLength(1);
    expect(cap.body.filterGroups[0].filters).toHaveLength(3);
  });

  it('[HSENG-AC-10] the applied range is echoed in ISO UTC, to exclusive', async () => {
    mockFetchCounting({ results: [], total: 0 });
    let res = (await listEngagements.handler({ type: 'call', fromDate: '2026-12-10', toDate: '2026-12-11' }, ctx)) as any;
    expect(res.range).toEqual({ from: '2026-12-10T00:00:00.000Z', to: '2026-12-11T00:00:00.000Z' });

    mockFetchCounting({ results: [], total: 0 });
    res = (await listEngagements.handler({ type: 'call', fromDate: '2026-12-10' }, ctx)) as any;
    expect(res.range).toEqual({ from: '2026-12-10T00:00:00.000Z', to: null });

    mockFetchCounting({ results: [] });
    res = (await listEngagements.handler({ type: 'call' }, ctx)) as any;
    expect(res).not.toHaveProperty('range');
  });

  it('[HSENG-AC-11] bad dates and empty ranges fail naming the parameter and formats, without calling HubSpot', async () => {
    const cases: Array<[Record<string, string>, RegExp]> = [
      [{ fromDate: '2026-13-45' }, /fromDate/],
      [{ fromDate: '2026-02-30' }, /fromDate/],
      [{ toDate: '10/12/2026' }, /toDate/],
      [{ fromDate: '2026-12-11', toDate: '2026-12-10' }, /fromDate.*toDate/],
      [{ fromDate: '2026-12-10', toDate: '2026-12-10' }, /fromDate.*toDate/],
      [{ fromDate: '2026-12-10T09:00:00Z', toDate: '2026-12-10T09:00:00Z' }, /fromDate.*toDate/],
    ];
    for (const [input, name] of cases) {
      const cap = mockFetchCounting({ results: [], total: 0 });
      let err: Error | null = null;
      try {
        await listEngagements.handler({ type: 'call', ...input }, ctx);
      } catch (e) {
        err = e as Error;
      }
      expect(err).not.toBeNull();
      expect(err!.message).toMatch(name);
      expect(err!.message).toContain('YYYY-MM-DD');
      expect(cap.calls).toBe(0);
    }
  });

  it('[HSENG-AC-12] total: null on the list endpoint; HubSpot\'s total on search, 0 kept, null if absent', async () => {
    mockFetchCounting({ results: [taskRow] });
    let res = (await listEngagements.handler({ type: 'task' }, ctx)) as any;
    expect(res.total).toBeNull();

    mockFetchCounting({ results: [], total: 37 });
    res = (await listEngagements.handler({ type: 'task', ownerId: '1' }, ctx)) as any;
    expect(res.total).toBe(37);

    mockFetchCounting({ results: [], total: 0 });
    res = (await listEngagements.handler({ type: 'task', ownerId: '1' }, ctx)) as any;
    expect(res.total).toBe(0);

    mockFetchCounting({ results: [] });
    res = (await listEngagements.handler({ type: 'task', ownerId: '1' }, ctx)) as any;
    expect(res.total).toBeNull();
  });

  it('[HSENG-AC-13] search cursors must be integers; list cursors pass unchanged', async () => {
    for (const bad of ['abc', '-1']) {
      const cap = mockFetchCounting({ results: [], total: 0 });
      await expect(
        listEngagements.handler({ type: 'call', fromDate: '2026-12-10', after: bad }, ctx),
      ).rejects.toThrow(/nextCursor of a previous list-engagements call with the same filters/);
      expect(cap.calls).toBe(0);
    }

    let cap = mockFetchCounting({ results: [], total: 0 });
    await listEngagements.handler({ type: 'call', fromDate: '2026-12-10', after: '100' }, ctx);
    expect(cap.body.after).toBe(100);

    cap = mockFetchCounting({ results: [] });
    await listEngagements.handler({ type: 'call', after: 'AbC123' }, ctx);
    expect(new URL(cap.url!).searchParams.get('after')).toBe('AbC123');
  });

  it('[HSENG-AC-14] a search total above 10,000 carries a notice', async () => {
    mockFetchCounting({ results: [], total: 12_000 });
    let res = (await listEngagements.handler({ type: 'call', fromDate: '2026-01-01' }, ctx)) as any;
    expect(res.notice).toContain('10000');

    mockFetchCounting({ results: [], total: 9_000 });
    res = (await listEngagements.handler({ type: 'call', fromDate: '2026-01-01' }, ctx)) as any;
    expect(res).not.toHaveProperty('notice');
  });

  it('[HSENG-AC-15] the description and date parameters tell the agent how to use them', () => {
    const d = listEngagements.description;
    for (const needle of [
      'fromDate', 'toDate', 'UTC', 'exclusive', 'toDate=2026-12-11', 'toDate=2026-12-12', 'due date', 'oldest first',
      'total is null', '10,000', 'hasMore', 'same filters', '/crm/v3/owners', 'notes',
    ]) {
      expect(d).toContain(needle);
    }
    const props = (listEngagements.parameters as any).properties;
    expect(props.fromDate.description).toContain('inclusive');
    expect(props.toDate.description).toContain('exclusive');
    expect(props.toDate.description).toContain('YYYY-MM-DD');
    expect(props.toDate.description).toContain('2026-12-12');
  });

  it('[HSENG-AC-16] 250 matches in the window, 10,000 outside: 3 calls with limit 100', async () => {
    // A fake HubSpot search over 10,250 calls: honours hs_timestamp GTE/LT, the sort and the offset.
    const records = Array.from({ length: 10_250 }, (_, i) => {
      const inWindow = i < 250;
      const ts = inWindow ? DAY_10 + i * 60_000 : DAY_11 + i * 60_000;
      return { id: String(i), properties: { hs_timestamp: new Date(ts).toISOString() } };
    });
    let calls = 0;
    globalThis.fetch = mock(async (_url: any, init: any) => {
      calls++;
      const body = JSON.parse(init.body);
      const [gte, lt] = tsFilters(body).map((f: any) => Number(f.value));
      const hits = records.filter((r) => {
        const t = Date.parse(r.properties.hs_timestamp);
        return t >= gte && t < lt;
      });
      const start = body.after ?? 0;
      const page = hits.slice(start, start + body.limit);
      const next = start + body.limit < hits.length ? { next: { after: String(start + body.limit) } } : undefined;
      return new Response(JSON.stringify({ results: page, total: hits.length, paging: next }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as any;

    const seen: string[] = [];
    let after: string | undefined;
    do {
      const res = (await listEngagements.handler(
        { type: 'call', limit: 100, fromDate: '2026-12-10', toDate: '2026-12-11', ...(after ? { after } : {}) },
        ctx,
      )) as any;
      seen.push(...res.engagements.map((e: any) => e.id));
      after = res.hasMore ? res.nextCursor : undefined;
    } while (after);

    expect(seen).toHaveLength(250);
    expect(new Set(seen).size).toBe(250);
    expect(calls).toBe(3);
  });
});
