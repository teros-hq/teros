/**
 * OAuth scopes invariant (lint-as-test) — least privilege.
 *
 * Original bug: the manifest asked for ~160 scopes from ALL the hubs (CMS, Marketing,
 * Social, HubDB, e-commerce, accounting, settings…) even though the tools only touch
 * CRM + conversations. HubSpot rejects the OAuth if scopes from products
 * the portal does not have marked as required are requested, or on a URL↔config mismatch.
 *
 * This guard makes the error impossible by construction: it fails the build if anyone
 * (a) reintroduces a scope from a hub the MCA does not use, (b) adds a scope not
 * justified by any tool, (c) puts something non-universal in `required` (it would break
 * Free portals), or (d) re-inflates the list. Keep JUSTIFIED in sync with src/tools.
 */

import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const manifest = JSON.parse(
  readFileSync(join(import.meta.dir, '../../manifest.json'), 'utf8'),
) as { layers: { auth: { scopes: string[]; optionalScopes: string[] } } };

// Second source of truth: what `hs project upload` pushes to the developer portal.
// It MUST stay symmetric with the manifest (see the sync test below). TER-613.
const hsmeta = JSON.parse(
  readFileSync(join(import.meta.dir, '../../src/app/Teros-hsmeta.json'), 'utf8'),
) as { config: { auth: { requiredScopes: string[]; optionalScopes: string[] } } };

const required = manifest.layers.auth.scopes;
const optional = manifest.layers.auth.optionalScopes;
const all = [...required, ...optional];

// The universal core: each one is "Any account" in the HubSpot docs (verified),
// so as `required` (scope=) no portal rejects them.
const UNIVERSAL_REQUIRED = [
  'oauth',
  'crm.objects.contacts.read',
  'crm.objects.contacts.write',
  'crm.objects.companies.read',
  'crm.objects.companies.write',
  'crm.objects.deals.read',
  'crm.objects.deals.write',
  'crm.objects.owners.read',
];

// Every manifest scope → justified by a family of MCA tools.
// NOTE engagements (note/call/task/email/meeting): they do NOT take a granular scope.
// HubSpot does not expose `crm.objects.{notes,tasks,emails,calls,meetings}.*` for
// marketplace public apps → `hs project upload` rejects them with "scope could
// not be recognized". The engagement tools access the Engagements API
// (/crm/v3/objects/{type}) with the standard object scopes of
// UNIVERSAL_REQUIRED — the same as meetings, which already worked without a scope of its own.
// See INVALID_HUBSPOT_SCOPES below. Incident: TER-613.
const JUSTIFIED = new Set([
  ...UNIVERSAL_REQUIRED, // contacts/companies/deals CRUD + owners — engagements/meetings/pipelines/associations use these same scopes (without a granular scope of their own)
  'tickets', // tickets CRUD + ticket pipelines
  'crm.lists.read',
  'crm.lists.write', // lists (v3)
  'conversations.read',
  'conversations.write', // conversations inbox
]);

// Scopes HubSpot does NOT recognize for a marketplace public app (granular
// per engagement type). Requesting them breaks `hs project upload` with "scope could
// not be recognized". Negative list to prevent reintroduction. TER-613.
const INVALID_HUBSPOT_SCOPES = [
  'crm.objects.notes.read',
  'crm.objects.notes.write',
  'crm.objects.tasks.read',
  'crm.objects.tasks.write',
  'crm.objects.emails.read',
  'crm.objects.emails.write',
  'crm.objects.calls.read',
  'crm.objects.calls.write',
  'crm.objects.meetings.read',
  'crm.objects.meetings.write',
];

// Hubs / scopes the MCA does NOT use (its tools do not touch them) or that are deprecated.
// Requesting them was the root of the failure on portals without those products.
const FORBIDDEN = [
  /^cms\./,
  /^marketing/,
  /^social$/,
  /^hubdb$/,
  /^business-intelligence$/,
  /^e-commerce$/,
  /^accounting$/,
  /^content$/,
  /^automation/,
  /^files/,
  /^forms/,
  /^settings\./,
  /^sales-email/,
  /^communication_preferences/,
  /^account-info/,
  /^analytics/,
  /^behavioral_events/,
  /^collector\./,
  /^ctas\./,
  /^data_integration/,
  /^external_integrations/,
  /^integration/,
  /^media_bridge/,
  /^record_images/,
  /^scheduler\./,
  /^tax_rates/,
  /^timeline$/,
  /^transactional-email$/,
  /^crm\.export$/,
  /^crm\.import$/,
  /^crm\.dealsplits/,
  /^crm\.schemas\./,
  /\.custom\./,
  /\.sensitive\./,
  /\.highly_sensitive\./,
  /^contacts$/, // monolithic legacy (sunsetting)
];

describe('mca.hubspot OAuth scopes — mínimo privilegio', () => {
  it('oauth es required (scope base del flujo)', () => {
    expect(required).toContain('oauth');
  });

  it('cada scope (required + optional) está justificado por una tool', () => {
    const unjustified = all.filter((s) => !JUSTIFIED.has(s));
    expect(unjustified).toEqual([]);
  });

  it('ningún scope de un hub que el MCA no usa ni deprecado', () => {
    const offenders = all.filter((s) => FORBIDDEN.some((re) => re.test(s)));
    expect(offenders).toEqual([]);
  });

  it('no pide scopes de engagement granular (HubSpot no los reconoce — TER-613)', () => {
    const offenders = all.filter((s) => INVALID_HUBSPOT_SCOPES.includes(s));
    expect(offenders).toEqual([]);
  });

  it('manifest y Teros-hsmeta declaran los MISMOS scopes (sync estructural — TER-613)', () => {
    // Two parallel contracts: manifest.json is read by the Teros backend for the
    // runtime OAuth; Teros-hsmeta.json is uploaded to the portal by `hs project upload`.
    // If they diverge, the real OAuth and the portal app fall out of sync → it fails at
    // runtime or on deploy. The guard above only looks at the manifest; this test
    // makes it impossible by construction for the hsmeta to end up out of sync.
    expect(new Set(hsmeta.config.auth.requiredScopes)).toEqual(new Set(required));
    expect(new Set(hsmeta.config.auth.optionalScopes)).toEqual(new Set(optional));
  });

  it('required = SOLO el núcleo universal (no rompe portales Free)', () => {
    expect(new Set(required)).toEqual(new Set(UNIVERSAL_REQUIRED));
  });

  it('todo lo dependiente de portal va en optional (HubSpot lo auto-omite)', () => {
    // tickets / lists / conversations are not universal → optional.
    for (const s of ['tickets', 'crm.lists.read', 'crm.lists.write', 'conversations.read', 'conversations.write']) {
      expect(optional).toContain(s);
      expect(required).not.toContain(s);
    }
  });

  it('sin duplicados ni solapamiento required/optional', () => {
    expect(new Set(all).size).toBe(all.length);
    expect(required.filter((s) => optional.includes(s))).toEqual([]);
  });

  it('el set total es pequeño (no los ~160 de todos los hubs)', () => {
    expect(all.length).toBeLessThanOrEqual(25);
  });
});
