/**
 * Agent Apps Adapter — Catalog Sync
 *
 * Discovers available apps from all stations and returns
 * structured data that the host platform can persist however it wants.
 *
 * This module does NOT access any database or host-specific service.
 * The caller is responsible for persisting the results.
 *
 * ZERO external dependencies.
 */

import type {
  AppPresentation,
  DiscoveredApp,
  RawToolDefinition,
  Logger,
  AdapterEventHandler,
} from './types';
import { consoleLogger } from './types';
import type { StationRegistry } from './station-registry';
import * as protocol from './protocol-client';
import { manifestIconPath, safeSvgIcon } from './app-icon';

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

export interface CatalogSyncConfig {
  registry: StationRegistry;
  logger?: Logger;
  onEvent?: AdapterEventHandler;
  /** Timeout for each station discovery (ms, default: 30_000) */
  perStationTimeoutMs?: number;
  perStationDeadlineMs?: number;
}

const ERROR_TEXT_MAX = 300;

// ---------------------------------------------------------------------------
// Discovery
// ---------------------------------------------------------------------------

/**
 * The Apps a Station serves: every App its `GET /apps` catalog lists or, for
 * a single-App Station with no catalog route, the App `initialize` names.
 *
 * @spec AAHOST-REQ-7
 */
async function discoverStation(
  stationId: string,
  stationUrl: string,
  token: string | undefined,
  timeoutMs: number,
  deadlineMs: number,
  logger: Logger,
): Promise<StationDiscovery> {
  const deadline = Date.now() + deadlineMs;
  const initResp = await protocol.initialize(
    stationUrl,
    { name: 'catalog-sync', version: '1.0.0' },
    { directConnection: false, multiUser: true },
    token,
    { timeoutMs },
    logger,
  );

  if (initResp.type === 'error') {
    throw new Error(`initialize failed: ${errorText(initResp)}`);
  }

  const listed = await protocol.listStationApps(stationUrl, token, { timeoutMs });
  const apps = listed ?? [
    {
      id: (initResp as any).app?.id ?? stationId,
      version: (initResp as any).app?.version ?? '0.0.0',
    },
  ];

  const discovered: DiscoveredApp[] = [];
  const failed: Array<{ appId: string; error: string }> = [];
  let stopped: string | undefined;
  for (const app of apps) {
    const left = deadline - Date.now();
    if (!stopped && left <= 0) stopped = `Station discovery deadline of ${deadlineMs}ms passed`;
    if (stopped) {
      failed.push({ appId: app.id, error: `not attempted: ${stopped}` });
      continue;
    }
    try {
      discovered.push(
        await discoverApp(stationId, stationUrl, token, Math.min(timeoutMs, left), logger, app),
      );
    } catch (error: any) {
      const message = clip(error?.message ?? String(error));
      logger.warn('App discovery failed during sync', { stationId, appId: app.id, error: message });
      failed.push({ appId: app.id, error: message });
      if (Date.now() >= deadline) stopped = `Station discovery deadline of ${deadlineMs}ms passed`;
      else if (stationStoppedAnswering(error)) stopped = `Station stopped answering (${message})`;
    }
  }
  return { discovered, failed };
}

interface StationDiscovery {
  discovered: DiscoveredApp[];
  failed: Array<{ appId: string; error: string }>;
}

function errorText(resp: unknown): string {
  const r = resp as { error?: { code?: string; message?: string }; message?: string; code?: string };
  return clip(r.error?.message ?? r.message ?? r.error?.code ?? r.code ?? 'protocol error');
}

function clip(text: string): string {
  return text.length > ERROR_TEXT_MAX ? `${text.slice(0, ERROR_TEXT_MAX)}…` : text;
}

function stationStoppedAnswering(error: unknown): boolean {
  return error instanceof protocol.ProtocolError && error.details?.httpStatus === undefined;
}

/**
 * One App's tools, listed through a temporary catalog-sync Session opened for
 * that App and closed afterwards.
 *
 * @spec AAHOST-REQ-7
 */
async function discoverApp(
  stationId: string,
  stationUrl: string,
  token: string | undefined,
  timeoutMs: number,
  logger: Logger,
  app: { id: string; version: string },
): Promise<DiscoveredApp> {
  const appId = app.id;
  const appName = appId.replace(/^app\./, '').replace(/\./g, '-');

  const sessionResp = await protocol.sessionOpen(
    stationUrl,
    `catalog-sync-${appId}`,
    { userId: 'system', workspaceId: 'system' },
    token,
    { timeoutMs },
    logger,
    undefined,
    appId,
  );

  if (sessionResp.type === 'error') {
    throw new Error(`session_open failed: ${errorText(sessionResp)}`);
  }

  const sessionId = (sessionResp as any).sessionId as string;

  try {
    const toolsResp = await protocol.listTools(stationUrl, sessionId, token, { timeoutMs }, logger);

    if (toolsResp.type === 'error') {
      throw new Error(`list_tools failed: ${errorText(toolsResp)}`);
    }
    const listedTools = (toolsResp as any).tools;
    if (!Array.isArray(listedTools)) {
      throw new Error('list_tools answered without a tools list');
    }
    const tools: RawToolDefinition[] = listedTools.map((t: any) => ({
      name: t.name,
      description: t.description,
      parameters: t.parameters,
      annotations: t.annotations,
      ...(t.ui ? { ui: t.ui } : {}),
    }));

    logger.info('Discovered app', { stationId, appId, toolCount: tools.length });

    const presentation = await readPresentation(stationUrl, appId, token, timeoutMs).catch((error: any) => {
      logger.warn('App manifest unreadable during sync', { stationId, appId, error: clip(error?.message ?? String(error)) });
      return undefined;
    });

    return {
      appId,
      name: appName,
      version: app.version,
      tools,
      stationId,
      stationUrl,
      ...(presentation ? { presentation } : {}),
    };
  } finally {
    // Close the temporary session (best-effort)
    await protocol
      .sessionClose(stationUrl, sessionId, 'catalog-sync-complete', token, { timeoutMs: Math.min(5_000, timeoutMs) }, logger)
      .catch(() => {});
  }
}

async function readPresentation(
  stationUrl: string,
  appId: string,
  token: string | undefined,
  timeoutMs: number,
): Promise<AppPresentation | undefined> {
  const text = await protocol.getStationAppFile(stationUrl, appId, 'manifest', token, { timeoutMs });
  if (!text) return undefined;
  const body = JSON.parse(text) as { manifest?: Record<string, unknown> } & Record<string, unknown>;
  const manifest = body.manifest ?? body;
  const iconPath = manifestIconPath(manifest);
  const iconSvg = iconPath
    ? await protocol.getStationAppFile(stationUrl, appId, `bundles/${iconPath}`, token, { timeoutMs }).catch(() => null)
    : null;
  const icon = iconSvg ? safeSvgIcon(iconSvg) : null;
  const keywords = Array.isArray(manifest.keywords)
    ? manifest.keywords.filter((k): k is string => typeof k === 'string' && k.trim() !== '')
    : [];
  const presentation: AppPresentation = {
    ...textField(manifest, 'name'),
    ...textField(manifest, 'description'),
    ...textField(manifest, 'tagline'),
    ...textField(manifest, 'category'),
    ...(keywords.length ? { keywords } : {}),
    ...(icon ? { icon } : {}),
  };
  return Object.keys(presentation).length ? presentation : undefined;
}

function textField(manifest: Record<string, unknown>, key: keyof AppPresentation): Partial<AppPresentation> {
  const value = manifest[key];
  return typeof value === 'string' && value.trim() !== '' ? { [key]: value.trim() } : {};
}

// ---------------------------------------------------------------------------
// Full sync
// ---------------------------------------------------------------------------

export interface SyncError {
  stationId: string;
  appId?: string;
  error: string;
}

export interface SyncResult {
  discovered: DiscoveredApp[];
  errors: SyncError[];
}

/**
 * Discover apps from ALL registered stations.
 *
 * Returns raw data — the caller decides how to persist it.
 * This keeps the module completely decoupled from any database.
 */
export async function discoverAll(config: CatalogSyncConfig): Promise<SyncResult> {
  const { registry, logger = consoleLogger, onEvent } = config;
  const timeoutMs = config.perStationTimeoutMs ?? 30_000;
  const deadlineMs = config.perStationDeadlineMs ?? timeoutMs * 4;

  const statuses = registry.getStatuses();
  const discovered: DiscoveredApp[] = [];
  const errors: SyncError[] = [];

  // Discover from all stations in parallel
  const promises = statuses.map(async (status) => {
    const stationInfo = registry.get(status.id);
    if (!stationInfo) return;

    try {
      const apps = await discoverStation(
        status.id,
        status.url,
        stationInfo.token,
        timeoutMs,
        deadlineMs,
        logger,
      );

      discovered.push(...apps.discovered);
      for (const failure of apps.failed) errors.push({ stationId: status.id, ...failure });
      onEvent?.({ type: 'catalog:synced', discovered: apps.discovered.length, stationId: status.id });
    } catch (error: any) {
      const message = clip(error?.message ?? String(error));
      logger.error('Discovery failed for station', { stationId: status.id, error: message });
      errors.push({ stationId: status.id, error: message });
    }
  });

  await Promise.allSettled(promises);

  logger.info('Catalog sync complete', {
    discovered: discovered.length,
    errors: errors.length,
  });

  return { discovered, errors };
}
