import { bitbucket, bitbucketPage, getSecrets, intArg, slim } from '../lib/index.js';
import { PAGE_PARAMS, READ, defineTool } from './_define.js';

export const getUser = defineTool({
  description:
    'Get the connected Bitbucket account (GET /user): uuid (the id other tools take for reviewers), account_id, display_name, nickname. Bitbucket no longer exposes usernames; the email needs the `email` scope and is not requested.',
  annotations: READ,
  workspace: false,
  handler: async (_a, ctx) => slim(await bitbucket(ctx, '/user')),
});

export const getWorkspaceContext = defineTool({
  description:
    'Describe who is connected and which workspace calls will use (replaces GitHub\'s get-installation-context: Bitbucket has no app installation). Returns {user, default_workspace (the pinned BITBUCKET_WORKSPACE or null), workspaces[] the account belongs to (GET /user/workspaces), has_next_page}. Call this first when you do not know the workspace slug.',
  annotations: READ,
  workspace: false,
  properties: PAGE_PARAMS,
  handler: async (a, ctx) => {
    const user = slim(await bitbucket(ctx, '/user'));
    const secrets = await getSecrets(ctx);
    const page = (await bitbucketPage(ctx, '/user/workspaces', { page: intArg(a, 'page'), pagelen: intArg(a, 'pagelen') })) as Record<string, unknown>;
    return { user, default_workspace: secrets.BITBUCKET_WORKSPACE?.trim() || null, workspaces: page.values, has_next_page: page.has_next_page };
  },
});
