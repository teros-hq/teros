#!/usr/bin/env npx tsx

import { McaServer } from '@teros/mca-sdk';
import {
  healthCheck,
  listChannels,
  listGroups,
  listMedia,
  uploadMedia,
  uploadMediaFromUrl,
  mediaStatus,
  createPost,
  listPosts,
  getPost,
  deletePost,
  findSlot,
  changePostStatus,
  getNotifications,
  getAnalytics,
  getIntegrationSettings,
  triggerIntegrationTool,
} from './tools';
import { postCalendar, postDetail, mediaLibrary } from './ui/renderers';

export function createPostizServer(): McaServer {
  const server = new McaServer({
    id: 'mca.postiz',
    name: 'Postiz',
    version: '1.0.0',
  });

  server.tool('-health-check', healthCheck);
  server.tool('list-channels', listChannels);
  server.tool('list-groups', listGroups);
  server.tool('list-media', listMedia);
  server.tool('upload-media', uploadMedia);
  server.tool('upload-media-from-url', uploadMediaFromUrl);
  server.tool('media-status', mediaStatus);
  server.tool('create-post', createPost);
  server.tool('list-posts', listPosts);
  server.tool('get-post', getPost);
  server.tool('delete-post', deletePost);
  server.tool('find-slot', findSlot);
  server.tool('change-post-status', changePostStatus);
  server.tool('get-notifications', getNotifications);
  server.tool('get-analytics', getAnalytics);
  server.tool('get-integration-settings', getIntegrationSettings);
  server.tool('trigger-integration-tool', triggerIntegrationTool);

  // UI renderers (best-effort enhancement of read-only tool results — the host
  // consumes them when the UI layer is wired up; they never break a tool call).
  server.ui('tree', postCalendar);
  server.ui('detail', postDetail);
  server.ui('tree', mediaLibrary);

  return server;
}

const isDirectEntry = import.meta.url === `file://${process.argv[1]}`;
if (isDirectEntry) {
  const server = createPostizServer();
  server
    .start()
    .then(() => {
      console.error('Postiz MCA server running');
    })
    .catch((err) => {
      console.error('Failed to start Postiz MCA:', err);
      process.exit(1);
    });
}
