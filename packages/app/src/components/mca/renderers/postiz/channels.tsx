/**
 * mca.postiz — channels + groups sub-renderers
 */

import type React from 'react';
import { Text, XStack, YStack } from 'tamagui';
import { Avatar, Badge, ErrorBlock, IconTile, useColors } from '../../primitives';
import type { ToolCallRendererProps } from '../../types';
import {
  type ListChannelsOutput,
  type ListGroupsOutput,
  type PostizChannel,
  LIST_RENDER_CAP,
  PostizToolShell,
  postizErrorProps,
  unwrap,
} from './shared';

function errorOr<T>(props: ToolCallRendererProps): { data: T | null; displayError: string | undefined } {
  const isFailed = props.status === 'failed';
  return {
    data: isFailed ? null : unwrap<T>(props.output),
    displayError: props.error || (isFailed ? props.output : undefined),
  };
}

export function ListChannelsRenderer(props: ToolCallRendererProps): React.ReactNode {
  const { toolName, status, appIcon } = props;
  const c = useColors();
  const { data, displayError } = errorOr<ListChannelsOutput>(props);
  const channels = data?.channels ?? [];

  return (
    <PostizToolShell
      toolName={toolName}
      status={status}
      appIcon={appIcon}
      description={data ? `Connected channels (${data.total})` : 'List channels'}
    >
      {displayError ? (
        <ErrorBlock {...postizErrorProps(displayError)} />
      ) : data ? (
        channels.length === 0 ? (
          <YStack padding={4}>
            <Text color={c.text2} fontSize={11}>
              No channels connected yet.
            </Text>
          </YStack>
        ) : (
          <YStack gap={6}>
            {channels.slice(0, LIST_RENDER_CAP).map((ch) => (
              <ChannelRow key={ch.id} channel={ch} />
            ))}
            {channels.length > LIST_RENDER_CAP && (
              <Text color={c.text3} fontSize={9}>
                +{channels.length - LIST_RENDER_CAP} more
              </Text>
            )}
          </YStack>
        )
      ) : null}
    </PostizToolShell>
  );
}

function ChannelRow({ channel }: { channel: PostizChannel }): React.ReactNode {
  const c = useColors();
  return (
    <XStack alignItems="center" gap={10} padding={8} borderRadius={8} backgroundColor={c.bgStep}>
      <Avatar src={channel.picture ?? undefined} name={channel.name} size={26} />
      <YStack flex={1} gap={1}>
        <XStack alignItems="center" gap={6}>
          <Text color={c.text} fontSize={12} fontWeight="600">
            {channel.name}
          </Text>
          {channel.disabled ? <Badge text="disabled" variant="gray" /> : null}
        </XStack>
        <Text color={c.text3} fontSize={10} fontFamily="$mono">
          {channel.identifier}
          {channel.group ? ` · ${channel.group.name}` : ''}
        </Text>
      </YStack>
    </XStack>
  );
}

export function ListGroupsRenderer(props: ToolCallRendererProps): React.ReactNode {
  const { toolName, status, appIcon } = props;
  const c = useColors();
  const { data, displayError } = errorOr<ListGroupsOutput>(props);
  const groups = data?.groups ?? [];

  return (
    <PostizToolShell
      toolName={toolName}
      status={status}
      appIcon={appIcon}
      description={data ? `Customer groups (${groups.length})` : 'List customer groups'}
    >
      {displayError ? (
        <ErrorBlock {...postizErrorProps(displayError)} />
      ) : data ? (
        groups.length === 0 ? (
          <YStack padding={4}>
            <Text color={c.text2} fontSize={11}>
              No customer groups defined.
            </Text>
          </YStack>
        ) : (
          <YStack gap={4}>
            {groups.slice(0, LIST_RENDER_CAP).map((g) => (
              <XStack key={g.id} alignItems="center" gap={8} padding={6} borderRadius={8} backgroundColor={c.bgStep}>
                <IconTile accent={c.text3} icon={<Text fontSize={11}>👥</Text>} size={22} />
                <Text color={c.text} fontSize={12}>
                  {g.name}
                </Text>
                <Text color={c.text3} fontSize={10} fontFamily="$mono">
                  {g.id}
                </Text>
              </XStack>
            ))}
          </YStack>
        )
      ) : null}
    </PostizToolShell>
  );
}
