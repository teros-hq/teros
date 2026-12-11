import { afterEach, describe, expect, it } from 'bun:test';
import { requireWorkspacePath } from '../src/workspace-scope';

const PREVIOUS = process.env.MCA_WORKSPACE_PATH;

afterEach(() => {
  if (PREVIOUS === undefined) delete process.env.MCA_WORKSPACE_PATH;
  else process.env.MCA_WORKSPACE_PATH = PREVIOUS;
});

describe('requireWorkspacePath', () => {
  it('[WPATH-AC-1] refuses a missing or blank workspace path', () => {
    delete process.env.MCA_WORKSPACE_PATH;
    expect(() => requireWorkspacePath()).toThrow(/MCA_WORKSPACE_PATH/);
    process.env.MCA_WORKSPACE_PATH = '   ';
    expect(() => requireWorkspacePath()).toThrow(/does not substitute \/workspace or MCA_CWD/);
  });

  it('[WPATH-AC-1] returns the path spawn set', () => {
    process.env.MCA_WORKSPACE_PATH = ' /srv/volumes/vol_1 ';
    expect(requireWorkspacePath()).toBe('/srv/volumes/vol_1');
  });
});
