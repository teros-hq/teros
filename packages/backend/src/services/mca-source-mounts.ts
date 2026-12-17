/**
 * The bind mounts an MCA container starts with (spec DEP-REQ-21).
 *
 * The container runs the MCA's sources from `<mcaBasePath>/<mcaId>` and the SDK
 * baked into its runtime image, which is built from the same commit as the
 * backend it serves. The host's `packages/` and `node_modules/` are mounted
 * only when `hostSdk` is set (`MCA_HOST_SDK=1`, development): the runtime's
 * entrypoint then replaces the baked SDK with the host's build, which in
 * production would be whatever the checkout last built, not the release's.
 *
 * The deploy's runtime probe (scripts/lib/runtime-probe.mts) imports this
 * file from the release it checks, so it starts the probe container exactly
 * like the agent of that release.
 */
export function mcaSourceMounts(mcaBasePath: string, mcaId: string, hostSdk = false): string[] {
  const mounts = ["-v", `${mcaBasePath}/${mcaId}:/app/mca:ro`]
  if (hostSdk) {
    const packages = `${mcaBasePath}/../packages`
    mounts.push(
      "-v",
      `${packages}:/opt/teros/packages:ro`,
      "-v",
      `${packages}/../node_modules:/opt/teros/node_modules:ro`,
    )
  }
  return mounts
}
