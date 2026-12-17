import type { ToolConfig } from '@teros/mca-sdk';

export const appInstall: ToolConfig = {
  // @todo pablo - 2026.09.30 : re-add alwaysAsk: true once the reason for
  // unlocking is resolved — self-install is a privilege-escalation vector;
  // an agent with allow-all can currently install new apps autonomously.
  annotations: { readOnlyHint: false },
  description:
    "Install an MCA from the catalog as an app. The installed app is auto-granted to the user's superagents. Apps are scoped to a workspace: their tools are only available in conversations of that workspace. If the workspace already has this app, it is granted to you instead of installed twice; give a name to install another one on purpose.",
  parameters: {
    type: 'object',
    properties: {
      mcaId: {
        type: 'string',
        description: "The MCA ID to install (e.g., 'mca.teros.bash')",
      },
      name: {
        type: 'string',
        description: 'Optional: Custom name for the app (lower-kebab-case). Auto-generated if not provided. Giving one installs a new app even when the workspace already has one.',
      },
      workspaceId: {
        type: 'string',
        description:
          "Optional: Workspace ID to install the app in. Defaults to the user's Private Workspace. To use the app's tools in the current conversation, install it in the conversation's workspace.",
      },
    },
    required: ['mcaId'],
  },
  handler: async (args, context) => {
    return context.appInstall(
      args.mcaId as string,
      args.name as string | undefined,
      args.workspaceId as string | undefined,
    );
  },
};
