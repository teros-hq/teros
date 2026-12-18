import { describe, expect, it } from 'bun:test';
import { resolve } from 'node:path';

const root = resolve(import.meta.dir, '../../..');

function runShellTest(name: string): { code: number; out: string } {
  const run = Bun.spawnSync(['bash', resolve(root, 'docker/tests', name)], { cwd: root });
  return { code: run.exitCode ?? 1, out: `${run.stdout}${run.stderr}` };
}

describe('update.sh switches the app runtimes only once the new backend answers', () => {
  it('pull-runtimes.sh --pull leaves the local runtime names alone and --switch moves them', () => {
    const { code, out } = runShellTest('pull-runtimes.test.sh');
    expect(out).toContain('pull-runtimes: all passed');
    expect(code).toBe(0);
  });

  it('an update whose backend never answers keeps the runtimes the running Teros uses', () => {
    const { code, out } = runShellTest('update-image-tag.test.sh');
    expect(out).toContain('ok - an update whose backend never answers keeps the running runtimes');
    expect(out).toContain('update-image-tag: all passed');
    expect(code).toBe(0);
  }, 60_000);
});

describe('an update switches only to the app runtimes it downloaded, and takes one copy of the databases', () => {
  it('[UPD-AC-47] cached images of the same tag, a partial download or images replaced after it build the runtimes instead of switching', () => {
    const { code, out } = runShellTest('pull-runtimes.test.sh');
    expect(out).toContain('ok - [UPD-AC-47] cached latest images are not taken for a download that failed');
    expect(out).toContain('ok - [UPD-AC-47] a partial download builds the runtimes at the switch');
    expect(out).toContain('ok - [UPD-AC-47] images replaced after the download are not switched to');
    expect(out).toContain('ok - [UPD-AC-47] the record of a download is used by one switch only');
    expect(code).toBe(0);
  });

  it('[UPD-AC-46] the update container copies the Station database the install names and hands its copy to the installer', () => {
    const { code, out } = runShellTest('updater-run.test.sh');
    expect(out).toContain('ok   [UPD-AC-46] dumps teros and the Station database the install names, not agentapps');
    expect(out).toContain("ok   [UPD-AC-46] the installer is told where this run's copy is");
    expect(out).toContain('ok   [UPD-AC-46] with the retention full, one update leaves three copies, the new one and the two newest older ones');
    expect(out).toMatch(/\d+ passed, 0 failed/);
    expect(code).toBe(0);
  }, 60_000);
});

describe('the first update from an older version, and the role grant on a custom Station database', () => {
  it("[UPD-AC-48] v1.6.2's own update.sh downloads 1.7.0, switches no runtime and asks for a second run that finishes the update", () => {
    const { code, out } = runShellTest('update-from-old-launchers.test.sh');
    expect(out).toContain("ok - [UPD-AC-48] v1.6.2's own update.sh downloads 1.7.0, switches no runtime, restarts nothing and says to run it again");
    expect(out).toContain('ok - [UPD-AC-48] run again on an authenticated Mongo, it grants the roles, restarts and switches once the backend answers');
    expect(out).toContain('update-from-old-launchers: all passed');
    expect(code).toBe(0);
  }, 60_000);

  it('[UPD-AC-48] an image ID that cannot be read after the download defers the build to the switch', () => {
    const { code, out } = runShellTest('pull-runtimes.test.sh');
    expect(out).toContain('ok - [UPD-AC-48] an image ID that cannot be read after the download defers the build to the switch');
    expect(out).toContain('ok - [UPD-AC-48] called by an older update.sh, it downloads, switches nothing and stops that update.sh');
    expect(code).toBe(0);
  });

  it('[AASTN-AC-50] the grant goes to the Station database the install names, not the one the running mongodb was started with', () => {
    const { code, out } = runShellTest('mongo-create-users.test.sh');
    expect(out).toContain('ok - [AASTN-AC-50] the grant goes to the Station database the install names, whatever the running mongodb container was started with');
    expect(out).toContain('mongo-create-users: all passed');
    expect(code).toBe(0);
  });
});

describe('update.sh moves to a release, and a half-finished update is finished by update.sh only', () => {
  it('[UPD-AC-49] an rc beside or above the release is not taken unless TEROS_VERSION names it, and a newer rc is not moved back', () => {
    const { code, out } = runShellTest('update-image-tag.test.sh');
    expect(out).toContain('ok - [UPD-AC-49] an update takes the latest release, not an rc beside it or an rc newer than it');
    expect(out).toContain('ok - [UPD-AC-49] TEROS_VERSION naming a pre-release moves to it');
    expect(out).toContain('ok - [UPD-AC-49] an install on a pre-release newer than the latest release is not moved back');
    expect(out).toContain('ok - [UPD-AC-49] TEROS_VERSION naming no tag changes nothing');
    expect(code).toBe(0);
  }, 60_000);

  it('[UPD-AC-48] start.sh refuses while the update is pending, and v1.4.9 launchers are stopped too', () => {
    const { code, out } = runShellTest('update-from-old-launchers.test.sh');
    expect(out).toContain('ok - [UPD-AC-48] start.sh refuses to start 1.7.0 while its update is not finished, and names update.sh');
    expect(out).toContain("ok - [UPD-AC-48] v1.4.9's update.sh, which sets no TEROS_DB_PORTS_DONE, is stopped the same way before it restarts");
    expect(code).toBe(0);
  }, 60_000);

  it('[UPD-AC-50] the switch takes each runtime from the image ID it checked', () => {
    const { code, out } = runShellTest('pull-runtimes.test.sh');
    expect(out).toContain('ok - [UPD-AC-50] the switch takes each runtime from the image ID it checked, not from the tag again');
    expect(code).toBe(0);
  });
});

describe('an older update.sh that takes a release candidate', () => {
  it('[UPD-AC-51] leaves 1.6.2 working unless the rc is named, finishes a named rc, and start.sh refuses an rc folder over a 1.6.2 backend', () => {
    const { code, out } = runShellTest('update-from-old-launchers.test.sh');
    expect(out).toContain("ok - [UPD-AC-51] v1.6.2's update.sh with only v1.6.2 and v1.7.0-rc.1 on origin and no TEROS_VERSION leaves Teros on v1.6.2, working, and says how to opt in");
    expect(out).toContain('ok - [UPD-AC-51] with TEROS_VERSION=1.7.0-rc.1 the old launcher stops and the next run, without TEROS_VERSION, finishes the rc');
    expect(out).toContain('ok - [UPD-AC-51] a pull that fails before the runtime helper: start.sh refuses to start the rc over 1.6.2');
    expect(out).toContain('ok - [UPD-AC-51] then update.sh puts the folder back on v1.6.2, the release that runs');
    expect(code).toBe(0);
  }, 60_000);

  it('[UPD-AC-53] a Developer Mode branch an old update.sh moved, and a v1.4.9 branch install on latest, never start or finish as the move', () => {
    const { code, out } = runShellTest('update-from-old-launchers.test.sh');
    expect(out).toContain("ok - [UPD-AC-53] Developer Mode, stopped, v1.6.2's update.sh moves the branch onto an rc and its pull fails: start.sh refuses, update.sh puts the branch back on v1.6.2 with its scripts");
    expect(out).toContain('ok - [UPD-AC-53] Developer Mode, only an rc above v1.6.2: the helper puts the working branch back on v1.6.2 with its scripts');
    expect(out).toContain('ok - [UPD-AC-53] Developer Mode with v1.7.0 beside its rc: the working branch goes to 1.7.0 pending, and the next run finishes it on the branch');
    expect(out).toContain('ok - [UPD-AC-53] a v1.4.9 branch install on latest whose pull fails early: start.sh refuses by the branch move, not the tag, and the next update.sh finishes it');
    expect(code).toBe(0);
  }, 90_000);

  it('[UPD-AC-52] never keeps an rc a named final or a newer final replaces, and a stopped install is not taken as the rc', () => {
    const { code, out } = runShellTest('update-from-old-launchers.test.sh');
    expect(out).toContain('ok - [UPD-AC-52] stopped with stop.sh and a pull that fails before the helper: start.sh refuses the rc and update.sh puts the folder back on v1.6.2');
    expect(out).toContain("ok - [UPD-AC-52] TEROS_VERSION=1.7.0 with v1.7.0-rc.1 beside it: v1.6.2's update.sh ends on the final, never the rc");
    expect(out).toContain("ok - [UPD-AC-52] no TEROS_VERSION with v1.7.0-rc.1 beside v1.7.0: v1.6.2's update.sh reaches 1.7.0 in two runs");
    expect(code).toBe(0);
  }, 60_000);

  it('[UPD-AC-48] a 1.7.0 update.sh whose pull fails leaves the update pending, so start.sh refuses', () => {
    const { code, out } = runShellTest('update-image-tag.test.sh');
    expect(out).toContain('ok - [UPD-AC-48] update.sh records the update before it moves the folder, so start.sh refuses after a pull that fails');
    expect(code).toBe(0);
  }, 60_000);
});
