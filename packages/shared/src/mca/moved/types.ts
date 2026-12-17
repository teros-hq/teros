/**
 * One MCA served as an Agent App by the Teros Station (AASTN-REQ-18).
 *
 * - `handlers`: the Station runs the MCA's own handlers (its `TOOL_REGISTRY`).
 *   Only for MCAs whose handlers touch nothing outside their arguments.
 * - `relay`: the Station serves the MCA's tool list (its `tools.json`) and each
 *   call runs in the MCA's own container, through the kernel's MCA manager,
 *   over `POST /api/agent-apps/mca-relay`.
 *
 * @spec AASTN-REQ-18
 */
export type McaMoveMode = 'handlers' | 'relay';

export interface McaMove {
  /** The MCA that moves (`mca.teros.x`). */
  mcaId: string;
  /** Its replacement on the Station (`app.teros.x`). */
  appId: string;
  mode: McaMoveMode;
  /**
   * `handlers` mode: the path, inside the MCAs directory (`mcas/` at the
   * repository or image root), of the module that exports the MCA's
   * `TOOL_REGISTRY`. A path, not a package name, so an image that carries
   * `mcas/` serves the handlers without the MCA installed as a package.
   */
  handlers?: string;
  /**
   * The vendored agentapps package of the app's native code (same id, tools
   * and answers). The Station serves it in place of the MCA's handlers where
   * its setting `AGENT_APPS_STATION_NATIVE_APPS` lists the MCA (AASTN-REQ-22).
   */
  native?: string;
  /** An older per-MCA boolean flag that also moves it (datetime's, AASTN-REQ-17). */
  flag?: string;
  /**
   * The replacement is also an app of its own, installed for itself
   * (`app.teros.core`). These are its own tools: every installation keeps
   * them as before. The MCA's tools are served only on the installation the
   * move made (its `movedFrom` is the MCA id), and a call there carrying a
   * relay id runs in the MCA, these tools included.
   */
  ownTools?: readonly string[];
}
