import type { ToolConfig } from '@teros/mca-sdk';
import { hubspotRequest, formatEngagement, formatTask } from '../lib';

type EngagementType = 'call' | 'email' | 'meeting' | 'note' | 'task';

/** HubSpot object behind each engagement type. @spec HSENG-REQ-1 */
const OBJECT_TYPE: Record<EngagementType, string> = {
  call: 'calls',
  email: 'emails',
  meeting: 'meetings',
  note: 'notes',
  task: 'tasks',
};

// Status property per engagement type. Notes have no status property.
const STATUS_PROP: Record<string, string> = {
  call: 'hs_call_status',
  email: 'hs_email_status',
  meeting: 'hs_meeting_status',
  task: 'hs_task_status',
};

const DEFAULT_PROPS = ['hs_createdate', 'hs_lastmodifieddate', 'hubspot_owner_id'];

const TYPE_PROPS: Record<EngagementType, string[]> = {
  call: ['hs_call_title', 'hs_call_body', 'hs_call_status', 'hs_call_direction', 'hs_call_duration', 'hs_timestamp'],
  email: ['hs_email_subject', 'hs_email_text', 'hs_email_status', 'hs_email_direction', 'hs_timestamp'],
  meeting: ['hs_meeting_title', 'hs_meeting_body', 'hs_meeting_status', 'hs_meeting_start_time', 'hs_timestamp'],
  note: ['hs_note_body', 'hs_timestamp'],
  task: ['hs_task_subject', 'hs_task_body', 'hs_task_status', 'hs_task_priority', 'hs_task_type', 'hs_timestamp'],
};

/** HubSpot search cannot page past this many matches (a 400 beyond it). */
const SEARCH_PAGING_CAP = 10_000;

const DATE_FORMATS =
  'YYYY-MM-DD, or YYYY-MM-DDTHH:mm with optional :ss and .sss and an optional Z or ±HH:mm offset';

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})?$/;

/**
 * Resolves a `fromDate`/`toDate` value to epoch milliseconds.
 *
 * Parsed by hand instead of `Date.parse` on purpose: `Date.parse` reads an offset-less
 * date-time in the time zone of the machine running the MCA, and silently rolls impossible
 * dates over (`2026-02-30` becomes March 2nd). Both would move the window without an error.
 *
 * A date-only value is 00:00 UTC of that day, for both bounds: `toDate` is exclusive, so the
 * calls of one day are `fromDate` that day and `toDate` the next. Agents write ranges that way
 * on their own (seen live), and reading a date `toDate` as inclusive doubled their window.
 *
 * @returns epoch ms, or `null` when the value is not a valid date in the accepted formats.
 * @spec HSENG-REQ-10 HSENG-REQ-11 HSENG-REQ-14
 */
export function resolveDateBound(value: string): number | null {
  const dateOnly = DATE_ONLY_RE.exec(value);
  if (dateOnly) {
    return utcMs(+dateOnly[1], +dateOnly[2], +dateOnly[3], 0, 0, 0, 0);
  }
  const dt = DATE_TIME_RE.exec(value);
  if (!dt) return null;
  const [, y, mo, d, h, mi, s = '0', frac = '0', offset] = dt;
  // ".5" is half a second, not 5 ms: pad the fraction on the right.
  const millis = +frac.padEnd(3, '0');
  const ms = utcMs(+y, +mo, +d, +h, +mi, +s, millis);
  if (ms === null) return null;
  if (!offset || offset === 'Z') return ms;
  const sign = offset[0] === '-' ? -1 : 1;
  const offH = +offset.slice(1, 3);
  const offM = +offset.slice(4, 6);
  if (offH > 23 || offM > 59) return null;
  // Local time minus its offset gives UTC.
  return ms - sign * (offH * 60 + offM) * 60_000;
}

/** Epoch ms of a UTC calendar time, or `null` when any field is out of range. */
function utcMs(y: number, mo: number, d: number, h: number, mi: number, s: number, ms: number): number | null {
  if (mo < 1 || mo > 12 || h > 23 || mi > 59 || s > 59) return null;
  const t = Date.UTC(y, mo - 1, d, h, mi, s, ms);
  const back = new Date(t);
  // Date.UTC rolls 2026-02-30 over to March: a round trip that changes the day means invalid.
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return null;
  return t;
}

/**
 * Lists HubSpot engagements of one type, optionally filtered by owner, status and a date
 * range on the activity date (`hs_timestamp`).
 *
 * @spec HSENG-REQ-1 HSENG-REQ-2 HSENG-REQ-3 HSENG-REQ-4 HSENG-REQ-5 HSENG-REQ-6 HSENG-REQ-7
 * @spec HSENG-REQ-8 HSENG-REQ-9 HSENG-REQ-10 HSENG-REQ-11 HSENG-REQ-12 HSENG-REQ-13 HSENG-REQ-14
 * @spec HSENG-REQ-15 HSENG-REQ-16 HSENG-REQ-17 HSENG-REQ-18 HSENG-REQ-19 HSENG-REQ-20 HSENG-NFR-1
 */
export const listEngagements: ToolConfig = {
  annotations: { readOnlyHint: true },
  description:
    'List HubSpot engagements (calls, emails, meetings, notes, tasks). Params: type (call|email|meeting|note|task), limit?, after?, ownerId?, status?, fromDate?, toDate?, properties?. ' +
    'Use fromDate/toDate for any time-bounded request (e.g. "calls of yesterday", "meetings this week") instead of paging through everything: they filter on the activity date (hs_timestamp; for tasks it is the due date). ' +
    'Dates are UTC unless an offset is given (e.g. 2026-12-10T00:00:00+01:00); fromDate is inclusive and toDate is exclusive (not included). Examples: one day (Dec 10) is fromDate=2026-12-10, toDate=2026-12-11; two days (Dec 10 and 11, or "from the 10th to the 11th") is fromDate=2026-12-10, toDate=2026-12-12. Filtered results come sorted by date, oldest first, and the result echoes the applied range. ' +
    'ownerId filters by HubSpot owner (hubspot_owner_id) — use it for "my tasks/engagements"; owner IDs come from /crm/v3/owners. ' +
    'status filters by the type\'s status property (hs_task_status, hs_call_status, hs_email_status, hs_meeting_status; not supported for notes, where it is ignored). ' +
    'With any filter (ownerId, status, fromDate/toDate) the tool uses the search endpoint and total counts all matches, which may exceed the 10,000 that can be paged (a notice then asks for a narrower range). ' +
    'Without filters results come oldest first in creation order and total is null (unknown). Walk pages with hasMore/nextCursor, never with total; a cursor is only valid with the same filters it came from.',
  parameters: {
    type: 'object',
    properties: {
      type: {
        type: 'string',
        description: 'Engagement type.',
        enum: ['call', 'email', 'meeting', 'note', 'task'],
      },
      limit: { type: 'number', description: 'Results per page. Min 1, max 100, default 50.' },
      after: {
        type: 'string',
        description: 'Pagination cursor: the nextCursor of a previous call with the same filters.',
      },
      ownerId: {
        type: 'string',
        description: 'Filter by HubSpot owner ID (hubspot_owner_id), e.g. for "my tasks". Owner IDs come from /crm/v3/owners.',
      },
      status: {
        type: 'string',
        description:
          'Filter by status, e.g. NOT_STARTED | IN_PROGRESS | WAITING | COMPLETED for tasks. Mapped to the type\'s status property; not supported for notes.',
      },
      fromDate: {
        type: 'string',
        description: `Start of the window on the activity date, inclusive. Formats: ${DATE_FORMATS}. A date means 00:00 UTC of that day; no offset means UTC.`,
      },
      toDate: {
        type: 'string',
        description: `End of the window on the activity date, exclusive: the moment itself is not included. Formats: ${DATE_FORMATS}. A date means 00:00 UTC of that day, so to include Dec 11 send 2026-12-12; no offset means UTC.`,
      },
      properties: {
        type: 'array',
        items: { type: 'string' },
        description: 'Additional properties to include.',
      },
    },
    required: ['type'],
  },
  handler: async (args, context) => {
    const { type, limit: rawLimit, after, ownerId, status, fromDate, toDate, properties } = args as {
      type: EngagementType;
      limit?: unknown;
      after?: string;
      ownerId?: string;
      status?: string;
      fromDate?: string;
      toDate?: string;
      properties?: string[];
    };

    // A non-numeric limit would pass Math.max/Math.min as NaN and reach HubSpot: fail instead.
    const limitNum = rawLimit === undefined ? 50 : Number(rawLimit);
    if (!Number.isFinite(limitNum)) {
      throw new Error(`Invalid limit: ${JSON.stringify(rawLimit)}. Expected a number between 1 and 100.`);
    }
    const limit = Math.min(Math.max(limitNum, 1), 100);

    const objectType = OBJECT_TYPE[type];
    const allProps = [...new Set([...DEFAULT_PROPS, ...(TYPE_PROPS[type] || []), ...(properties ?? [])])];

    // Tasks have their own formatter: formatEngagement never reads hs_task_*
    // properties, so tasks used to come back with subject/body/status null.
    const formatter = type === 'task' ? formatTask : formatEngagement;

    // Resolve the date window before any HubSpot call, so a bad date is an error and never a
    // silently unfiltered list.
    let fromMs: number | null = null;
    let toMs: number | null = null;
    if (fromDate !== undefined) {
      fromMs = resolveDateBound(String(fromDate));
      if (fromMs === null) throw new Error(`Invalid fromDate: ${JSON.stringify(fromDate)}. Accepted formats: ${DATE_FORMATS}.`);
    }
    if (toDate !== undefined) {
      toMs = resolveDateBound(String(toDate));
      if (toMs === null) throw new Error(`Invalid toDate: ${JSON.stringify(toDate)}. Accepted formats: ${DATE_FORMATS}.`);
    }
    if (fromMs !== null && toMs !== null && fromMs >= toMs) {
      throw new Error(
        `Invalid range: fromDate (${fromDate}) must be before toDate (${toDate}). Accepted formats: ${DATE_FORMATS}.`,
      );
    }
    const hasDateFilter = fromMs !== null || toMs !== null;

    // The GET list endpoint has no server-side filtering: any applied filter switches to
    // the search endpoint, which supports filterGroups.
    const filters: Array<{ propertyName: string; operator: 'EQ' | 'GTE' | 'LT'; value: string }> = [];
    if (ownerId) {
      filters.push({ propertyName: 'hubspot_owner_id', operator: 'EQ', value: ownerId });
    }
    if (status && STATUS_PROP[type]) {
      filters.push({ propertyName: STATUS_PROP[type], operator: 'EQ', value: status });
    }
    if (fromMs !== null) filters.push({ propertyName: 'hs_timestamp', operator: 'GTE', value: String(fromMs) });
    if (toMs !== null) filters.push({ propertyName: 'hs_timestamp', operator: 'LT', value: String(toMs) });

    let data: any;
    let total: number | null;

    if (filters.length > 0) {
      const body: Record<string, any> = {
        limit,
        properties: allProps,
        filterGroups: [{ filters }],
      };
      // Offset paging needs a stable order; by date is also what a time window is read in.
      if (hasDateFilter) body.sorts = [{ propertyName: 'hs_timestamp', direction: 'ASCENDING' }];
      // The search endpoint paginates with a numeric offset. A malformed cursor used to be
      // dropped, which silently returned page 1 again and could loop an agent.
      if (after !== undefined && after !== '') {
        if (!/^\d+$/.test(String(after))) {
          throw new Error(
            `Invalid after: ${JSON.stringify(after)}. It must be the nextCursor of a previous list-engagements call with the same filters.`,
          );
        }
        body.after = Number(after);
      }

      data = await hubspotRequest(context, `/crm/v3/objects/${objectType}/search`, {
        method: 'POST',
        body,
      });
      total = typeof data.total === 'number' ? data.total : null;
    } else {
      const params: Record<string, any> = {
        limit,
        properties: allProps.join(','),
      };
      if (after) params.after = after;

      data = await hubspotRequest(context, `/crm/v3/objects/${objectType}`, { params });
      // The list endpoint has no total; the page size is not one.
      total = null;
    }

    const result: Record<string, unknown> = {
      engagements: (data.results ?? []).map(formatter),
      total,
      hasMore: !!data.paging?.next?.after,
      nextCursor: data.paging?.next?.after ?? null,
    };
    if (hasDateFilter) {
      result.range = {
        from: fromMs !== null ? new Date(fromMs).toISOString() : null,
        to: toMs !== null ? new Date(toMs).toISOString() : null,
      };
    }
    if (total !== null && total > SEARCH_PAGING_CAP) {
      result.notice = `${total} matches, but HubSpot only lets the first ${SEARCH_PAGING_CAP} be paged. Narrow fromDate/toDate and list each part.`;
    }
    return result;
  },
};
