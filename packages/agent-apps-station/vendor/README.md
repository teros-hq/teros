`agentapps-protocol-0.4.0-teros.1.tgz` and `agentapps-station-0.4.0-teros.1.tgz` are
`@agentapps/protocol` and `@agentapps/station` 0.4.0 (agentapps tag `v0.4.0` and later) built and
packed (`pnpm pack`) from the `agentapps` repository, branch `feat/company-os`, commit `4c492e42`;
the `-teros.N` suffix counts Teros vendorings of that line. That branch carries everything Teros
needs: HOSTAPPR (delegated Principals, Host-answered Approvals; its Rules name Installations, as
POLICY-REQ-3 and -18 require), IFACE 2.3.0 (the manifest `ui` section and `GET /apps/:id/ui/*`
that [AAUI](../../../docs/specs/agent-apps/20261211_agent-app-ui.md) needs, and the kit 1.1 theme
tokens: extended colour roles, type steps, `scheme` and `fontFaces`) and INTENT (the Station routes
an Instance's `intent_call` to the Installation its Binding names, strictly), which AASTN-REQ-5..7,
-12 and -13 need. Build them from that branch only. (The earlier `0.3.0-hostappr.N` names were
wrong: those builds were already 0.4.0.)

`agentapps-ui-runtime-web-0.1.0.tgz` is `@agentapps/ui-runtime-web` of agentapps `feat/company-os`
(`53639f5e`), built and packed: the surface document, integrity check and host side of the UI
Bridge the app (`packages/app`) mounts Agent App windows with (AAUI-REQ-4, AAUI-REQ-5). They
carry agentapps HOSTAPPR (delegated Principals, Rules on an Installation, Host-answered Approvals),
which the npm release 0.3.0 does not have and which AASTN-REQ-5..7 need.

The `overrides` of the root `pnpm-workspace.yaml` pin `@agentapps/protocol` to the vendored tarball
everywhere, so the station's own dependency on it resolves to the same build.

To be replaced by the npm release of `@agentapps/protocol` and `@agentapps/station` that contains
HOSTAPPR: point both dependencies at that exact version, drop the `@agentapps/protocol` override,
delete this directory and run `pnpm install`.

`agentapps-app.company-os-1.4.8.tgz` is `apps/company-os` of agentapps branch `feat/company-os`, commit `800e967a`
(app 1.4.8: a start-up checklist every company keeps until done, the morning cycle woken by the host and the daily report by email, agentapps spec COSU; questions asked before delivering and answers kept with what they move, COSR 2.2.0; questions asked before delivering and answers kept with what they move, COSR 2.2.0; Company HQ in three screens with the work and decisions of Teros, agentapps spec COSH; guided start and worklog, COSR; Structure decides the stack and processes ask for functions, agentapps spec COSF; the HQ drawn with kit 1.1 and the Teros design system; people by avatar, name and role
through the `agents` requirement), bundled into one ESM file with esbuild (its only imports are Node
builtins) with its `agentapp.json`, the Flowing seed, its assets and its built UI (`ui/`). Not published
to npm either.

`agentapps-app.hello-1.0.2.tgz` is `apps/hello` of commit `4e1f285f`, built (`tsc`) and packed: the
first App the Teros Station serves (AASTN-REQ-10, `src/served-apps.ts`). It is not published to npm
(`private: true` upstream); its `@agentapps/sdk` dependency is the npm release 0.3.0, which HOSTAPPR
does not change. Replace it with the published package once the catalog apps are on npm.

`agentapps-app.teros.datetime-1.0.0.tgz` and `agentapps-app.teros.guide-1.0.0.tgz` are `apps/teros-datetime` and
`apps/teros-guide` of agentapps branch `feat/teros-native-apps`, commit `ab6b3814`: the native apps of
`mca.teros.datetime` and `mca.teros.guide` (AASTN-REQ-22, agentapps spec TNA). Each is built with its own
`build` script (esbuild: one ESM file with the SDK inside; datetime keeps `luxon` as a dependency) and packed
with `pnpm pack`. Not published to npm (`agentapps.publish: false`). The Station serves them only for the
MCAs `AGENT_APPS_STATION_NATIVE_APPS` lists. Rebuild: `pnpm --filter @agentapps/app.teros.<name> build`, then
`pnpm pack` in `apps/teros-<name>`, and copy the tarball here.

`agentapps-app.teros.guide-1.0.1.tgz` carries the GUIDE topics of release/v1.7.0's `mca.teros.guide` (agentapps
spec TNA 0.19.0): agentapps branch `feat/teros-native-apps`, commit `eb3465a5`, built with its `build` script and
packed with `pnpm pack`; guide 1.0.0 is kept.
