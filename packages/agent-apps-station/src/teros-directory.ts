/**
 * Installations and Workspaces of the Teros Station, read from Teros.
 *
 * An Installation is a Teros app (`apps`) whose catalog entry (`mcaId`) is an
 * App this Station serves; its id is the Teros `appId` (the id the backend
 * sends at `session_open`), its Workspace the app's owner. The Workspaces are
 * those of the Teros `workspaces` collection. The Station never creates,
 * changes or removes either: Teros does.
 *
 * `@agentapps/station` 0.3.0 reads Installations and Workspaces synchronously
 * (`InstallationStore.list()`, `WorkspaceStore.list()`), so they cannot be read
 * from MongoDB at the moment it asks. The directory answers from what it last
 * read, and reads again: before every listing of Installations (through the
 * Station's `discoverApps` hook, which runs first) and on an interval.
 */

import type { StationInstallation, WorkspaceStore } from '@agentapps/station';
import type { Db } from 'mongodb';

/**
 * What the Teros Station knows of Teros's apps and workspaces.
 *
 * @spec AASTN-REQ-4
 */
export class TerosDirectory {
  private installations: StationInstallation[] = [];
  private workspaceIds: string[] = [];
  private volumeRoots = new Map<string, string>();
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly db: Db,
    /** The Station's home Workspace, which the Station lists on its own. */
    private readonly homeWorkspaceId: string,
    /** The ids of the Apps this Station serves. */
    private readonly servedAppIds: () => string[],
    /** The Permissions an App's manifest declares, by App id. */
    private readonly declaredPermissions: (appId: string) => Record<string, unknown> | undefined = () =>
      undefined,
  ) {}

  /** Read the installations, workspaces and their volume directories from Teros. */
  async refresh(): Promise<void> {
    const served = this.servedAppIds();
    const apps =
      served.length === 0
        ? []
        : await this.db
            .collection('apps')
            .find({ mcaId: { $in: served } })
            .toArray();
    const workspaces = await this.db
      .collection('workspaces')
      .find({}, { projection: { _id: 0, workspaceId: 1, volumeId: 1 } })
      .toArray();
    const volumeIds = workspaces.map((w) => w.volumeId).filter(Boolean);
    const volumes = await this.db
      .collection('volumes')
      .find({ volumeId: { $in: volumeIds } }, { projection: { _id: 0, volumeId: 1, hostPath: 1 } })
      .toArray();
    const hostPathOf = new Map(volumes.map((v) => [v.volumeId as string, v.hostPath as string]));

    this.installations = apps.map((app) => ({
      installationId: app.appId as string,
      alias: app.name as string,
      appId: app.mcaId as string,
      workspaceId: app.ownerId as string,
      installedAt: app.createdAt as string,
      // Installing the App in Teros approves what its manifest declares
      // (AASTN-REQ-11): without them every Request gated by a Permission, such
      // as an intent, is refused.
      permissions: this.declaredPermissions(app.mcaId as string) ?? {},
    }));
    this.workspaceIds = workspaces.map((w) => w.workspaceId as string);
    this.volumeRoots = new Map(
      workspaces
        .filter((w) => hostPathOf.has(w.volumeId))
        .map((w) => [w.workspaceId as string, hostPathOf.get(w.volumeId) as string]),
    );
  }

  /** Read again every `intervalMs` until `stop()`. */
  start(intervalMs: number): void {
    this.stop();
    this.timer = setInterval(() => {
      this.refresh().catch((err) => {
        console.error('[TerosStation] reading installations from Teros failed:', err);
      });
    }, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** The Station's `installations` option. */
  listInstallations = (): StationInstallation[] => this.installations.map((i) => ({ ...i }));

  /** The Station's `workspaces` option: Teros's workspaces; only Teros creates one. */
  readonly workspaces: WorkspaceStore = {
    list: () => this.workspaceIds.filter((id) => id !== this.homeWorkspaceId),
    add: () => {
      throw new Error('Workspaces are created in Teros, not in the Teros Station');
    },
  };

  /** Every Teros workspace as last read, the Station's home one included. */
  listWorkspaceIds = (): string[] => [...this.workspaceIds];

  /** The Workspace's volume directory as last read, for mount mode. */
  mountRoot = (workspaceId: string): string | null => this.volumeRoots.get(workspaceId) ?? null;
}
