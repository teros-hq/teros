/**
 * Agent Apps Routes
 *
 * HTTP endpoints for Agent Apps station → host communication.
 */

import type { IncomingMessage, ServerResponse } from 'http';
import type { Db } from 'mongodb';
import type { AgentAppsBridge } from '../services/agent-apps-bridge';
import { createLogger } from '../lib/logger';
import { timingSafeStringEqual } from '../lib/http-security';
import { listWorkspaceAgents } from './agent-apps-directory';
import { handleMcaRelay, MCA_RELAY_PATH } from './agent-apps-mca-relay';
import type { DecisionService } from '../services/decisions/decision-service';
import { readLiveWork } from '../services/live-work';

const log = createLogger('AgentAppsRoutes');

export interface AgentAppsRoutesConfig {
  db: Db;
  bridge: AgentAppsBridge;
  /** Token the Teros Station sends on its calls; with none configured nobody may call. */
  announceToken?: string;
  /** The register of decisions, for the live work; asked at each call, since it starts after the routes. */
  decisions?: () => DecisionService;
  /** Where people open Teros, for the links of the live work. */
  appUrl?: string;
}

export function createAgentAppsRoutes(config: AgentAppsRoutesConfig) {
  const { db, bridge, announceToken } = config;

  return async function handleAgentAppsRoutes(
    req: IncomingMessage,
    res: ServerResponse,
    url: string,
  ): Promise<boolean> {
    // GET /api/agent-apps/stations
    if (url === '/api/agent-apps/stations' && req.method === 'GET') {
      await handleListStations(req, res);
      return true;
    }

    // POST /api/agent-apps/directory/agents — the Teros Station, for app.teros.core
    if (url === '/api/agent-apps/directory/agents' && req.method === 'POST') {
      await handleDirectoryAgents(req, res);
      return true;
    }

    // POST /api/agent-apps/work — the Teros Station, for app.teros.core
    if (url === '/api/agent-apps/work' && req.method === 'POST') {
      await handleWork(req, res);
      return true;
    }

    // POST /api/agent-apps/mca-relay — the Teros Station, for a moved MCA's relay app (AASTN-REQ-18)
    if (url === MCA_RELAY_PATH && req.method === 'POST') {
      await handleMcaRelay(req, res, bridge, announceToken);
      return true;
    }

    return false;
  };

  // ---------------------------------------------------------------------------
  // POST /api/agent-apps/directory/agents
  // ---------------------------------------------------------------------------

  function reply(res: ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  }

  function hasStationToken(req: IncomingMessage): boolean {
    const authHeader = req.headers['authorization'];
    return !!announceToken && !!authHeader && timingSafeStringEqual(authHeader, `Bearer ${announceToken}`);
  }

  /**
   * The body of a call about one Workspace that only the Teros Station may
   * make, with the Station token; with no token configured nobody may. Null
   * when it was refused, already answered.
   *
   * @spec AAHOST-REQ-8
   */
  async function stationCall(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<(Record<string, unknown> & { workspaceId: string }) | null> {
    if (!hasStationToken(req)) {
      log.warn({ url: req.url }, 'Unauthorized Station request');
      reply(res, 401, { error: 'Unauthorized: Invalid or missing token' });
      return null;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
    } catch {
      reply(res, 400, { error: 'Invalid JSON' });
      return null;
    }
    const { workspaceId } = body;
    if (typeof workspaceId !== 'string' || !workspaceId) {
      reply(res, 400, { error: 'Missing required field: workspaceId' });
      return null;
    }
    return { ...body, workspaceId };
  }

  /**
   * The live work of a Workspace, as `userId` sees it when a person looks.
   *
   * @spec AAWORK-REQ-1
   */
  async function handleWork(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await stationCall(req, res);
    if (!body) return;
    const { workspaceId, userId, closedSince } = body;
    if (userId !== undefined && typeof userId !== 'string') {
      reply(res, 400, { error: 'userId must be a string' });
      return;
    }
    if (closedSince !== undefined && !Number.isFinite(closedSince)) {
      reply(res, 400, { error: 'closedSince must be a time in milliseconds' });
      return;
    }
    if (!config.decisions || !config.appUrl) {
      reply(res, 503, { error: 'This Teros does not serve its live work' });
      return;
    }
    try {
      const work = await readLiveWork(
        { db, decisions: config.decisions(), appUrl: config.appUrl },
        { workspaceId, viewerId: userId || null, closedSince: closedSince as number | undefined },
      );
      if (work) reply(res, 200, work);
      else reply(res, 404, { error: `Unknown workspace ${workspaceId}` });
    } catch (err) {
      log.error({ err }, 'Live work request failed');
      reply(res, 500, { error: 'Live work request failed' });
    }
  }

  /**
   * The agents of a Workspace, read live.
   *
   * @spec AAHOST-REQ-8
   */
  async function handleDirectoryAgents(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await stationCall(req, res);
    if (!body) return;
    const ids = body.ids;
    if (ids !== undefined && (!Array.isArray(ids) || ids.some((i) => typeof i !== 'string') || ids.length > 500)) {
      reply(res, 400, { error: 'ids must be an array of at most 500 strings' });
      return;
    }
    try {
      const agents = await listWorkspaceAgents(db, body.workspaceId, ids as string[] | undefined);
      if (!agents) {
        reply(res, 404, { error: `Unknown workspace ${body.workspaceId}` });
        return;
      }
      reply(res, 200, { agents });
    } catch (err) {
      log.error({ err }, 'Directory request failed');
      reply(res, 500, { error: 'Directory request failed' });
    }
  }

  // ---------------------------------------------------------------------------
  // GET /api/agent-apps/stations
  // ---------------------------------------------------------------------------

  async function handleListStations(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    try {
      const statuses = bridge.getStationStatuses();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ stations: statuses }));
    } catch (error: any) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: error.message }));
    }
  }
}
