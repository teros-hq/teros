import type { McaMove } from './types';
import { relayMove } from './relay';

/**
 * The connectors: every MCA outside `mca.teros.*` that its manifest enables.
 * All `relay`: the Station fronts them, and each call runs in the MCA app
 * that holds the connection (its credentials stay in the kernel vault, OAuth
 * and token refresh stay the kernel's). Each installed app gets its own
 * replacement (AASTN-REQ-20). The test `aastn-moved-installs` derives this
 * list from the manifests.
 *
 * @spec AASTN-REQ-18
 * @spec AASTN-REQ-20
 */
export const CONNECTOR_MCA_IDS = [
  'mca.activecampaign',
  'mca.atlassian.bitbucket',
  'mca.atlassian.confluence',
  'mca.atlassian.jira',
  'mca.brevo',
  'mca.browserbase',
  'mca.canva',
  'mca.clickup',
  'mca.context7',
  'mca.discord',
  'mca.elevenlabs',
  'mca.excalidraw',
  'mca.factorial',
  'mca.figma',
  'mca.github',
  'mca.google.analytics',
  'mca.google.calendar',
  'mca.google.contacts',
  'mca.google.docs',
  'mca.google.drive',
  'mca.google.forms',
  'mca.google.gmail',
  'mca.google.sheets',
  'mca.google.slides',
  'mca.granola',
  'mca.higgsfield',
  'mca.holded',
  'mca.homey',
  'mca.hubspot',
  'mca.hunter',
  'mca.intercom',
  'mca.intuit.quickbooks',
  'mca.kelify',
  'mca.linear',
  'mca.make',
  'mca.microsoft.excel',
  'mca.microsoft.onedrive',
  'mca.microsoft.onenote',
  'mca.microsoft.outlook',
  'mca.microsoft.word',
  'mca.netlify',
  'mca.notion',
  'mca.odoo',
  'mca.onepassword',
  'mca.penpot',
  'mca.perplexity',
  'mca.plaud',
  'mca.postiz',
  'mca.railway',
  'mca.render',
  'mca.rentahuman',
  'mca.replicate',
  'mca.runn',
  'mca.sancho',
  'mca.slack',
  'mca.splitwise',
  'mca.telegram',
  'mca.trello',
  'mca.twilio',
  'mca.whatsapp',
  'mca.zendesk',
] as const;

export const CONNECTOR_MOVES: readonly McaMove[] = CONNECTOR_MCA_IDS.map(relayMove);
