import { expect, it } from 'bun:test';
import { WsQueryConversationsSchema } from '@teros/shared';
import { McaWebSocketClient } from '../src/websocket-client';

it('[AWSCOPE-AC-4] a conversations query carries the call grant of the tool call that makes it', async () => {
  const client = new McaWebSocketClient({ url: 'ws://localhost:1/mca?appId=app_x' }) as any;
  const sent: any[] = [];
  client.waitUntilConnected = async () => {};
  client.send = (message: unknown) => {
    sent.push(message);
    return false; // not sent: the call ends here
  };
  const ask = (execution?: { callbackUrl?: string }) =>
    client.queryConversations('list_channels', {}, undefined, execution).catch(() => {});

  await ask({ callbackUrl: 'http://backend:3000/mca/callback/call_abc' });
  await ask();
  // Through the schema the backend parses the message with.
  expect(sent.map((m) => WsQueryConversationsSchema.parse(m).callGrant)).toEqual(['call_abc', undefined]);
});
