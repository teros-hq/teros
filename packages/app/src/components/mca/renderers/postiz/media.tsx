/**
 * mca.postiz — media sub-renderers (list-media, upload-*, media-status)
 */

import type React from 'react';
import { Text, XStack, YStack } from 'tamagui';
import { Badge, ErrorBlock, IconTile, KeyValueGrid, type KeyValueRow, useColors } from '../../primitives';
import type { ToolCallRendererProps } from '../../types';
import {
  type ListMediaOutput,
  type MediaItem,
  LIST_RENDER_CAP,
  PostizToolShell,
  dayOf,
  mediaStatusProps,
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

export function ListMediaRenderer(props: ToolCallRendererProps): React.ReactNode {
  const { toolName, status, appIcon } = props;
  const c = useColors();
  const { data, displayError } = errorOr<ListMediaOutput>(props);
  const media = data?.media ?? [];

  return (
    <PostizToolShell
      toolName={toolName}
      status={status}
      appIcon={appIcon}
      description={data ? `Media library (${media.length})` : 'List media library'}
    >
      {displayError ? (
        <ErrorBlock {...postizErrorProps(displayError)} />
      ) : data ? (
        media.length === 0 ? (
          <YStack padding={4}>
            <Text color={c.text2} fontSize={11}>
              Media library is empty — upload something first.
            </Text>
          </YStack>
        ) : (
          <YStack gap={4}>
            {media.slice(0, LIST_RENDER_CAP).map((m) => (
              <XStack key={m.id} alignItems="center" gap={8} padding={6} borderRadius={8} backgroundColor={c.bgStep}>
                <IconTile accent={c.text3} icon={<Text fontSize={11}>🖼️</Text>} size={22} />
                <YStack flex={1} gap={1}>
                  <Text color={c.text} fontSize={12}>
                    {m.name}
                  </Text>
                  {m.originalName && m.originalName !== m.name ? (
                    <Text color={c.text3} fontSize={10}>
                      {m.originalName}
                    </Text>
                  ) : null}
                </YStack>
                {dayOf(m.createdAt) ? (
                  <Text color={c.text3} fontSize={10} fontFamily="$mono">
                    {dayOf(m.createdAt)}
                  </Text>
                ) : null}
              </XStack>
            ))}
            {media.length > LIST_RENDER_CAP && (
              <Text color={c.text3} fontSize={9}>
                +{media.length - LIST_RENDER_CAP} more
              </Text>
            )}
          </YStack>
        )
      ) : null}
    </PostizToolShell>
  );
}

function uploadedRows(media: unknown): KeyValueRow[] {
  if (media !== null && typeof media === 'object' && !Array.isArray(media)) {
    const m = media as Record<string, unknown>;
    const rows: KeyValueRow[] = [];
    if (typeof m.id === 'string' && m.id) rows.push({ key: 'id', value: m.id });
    if (typeof m.name === 'string' && m.name) rows.push({ key: 'name', value: m.name });
    if (typeof m.path === 'string' && m.path) rows.push({ key: 'path', value: m.path });
    return rows;
  }
  if (typeof media === 'string' && media) {
    return [{ key: 'id', value: media }];
  }
  return [];
}

export function UploadMediaRenderer(props: ToolCallRendererProps): React.ReactNode {
  const { toolName, status, appIcon } = props;
  const c = useColors();
  const { data, displayError } = errorOr<{ media: unknown }>(props);
  const rows = data ? uploadedRows(data.media) : [];

  return (
    <PostizToolShell
      toolName={toolName}
      status={status}
      appIcon={appIcon}
      description={rows.length > 0 ? `Uploaded ${rows.find((r) => r.key === 'name')?.value ?? 'media'}` : 'Upload media'}
      badge={status === 'completed' ? <Badge text="uploaded" variant="success" /> : undefined}
    >
      {displayError ? (
        <ErrorBlock {...postizErrorProps(displayError)} />
      ) : rows.length > 0 ? (
        <KeyValueGrid rows={rows} />
      ) : data && rows.length === 0 ? (
        <Text color={c.text2} fontSize={11}>
          Upload accepted — poll media-status until the media is ready.
        </Text>
      ) : null}
    </PostizToolShell>
  );
}

export function MediaStatusRenderer(props: ToolCallRendererProps): React.ReactNode {
  const { toolName, input, status, appIcon } = props;
  const { data, displayError } = errorOr<{ status: unknown }>(props);
  const raw = data?.status;
  const state =
    raw !== null && typeof raw === 'object' && !Array.isArray(raw)
      ? String((raw as Record<string, unknown>).status ?? '')
      : typeof raw === 'string'
        ? raw
        : '';
  const chip = mediaStatusProps(state || undefined);

  return (
    <PostizToolShell
      toolName={toolName}
      status={status}
      appIcon={appIcon}
      description={input?.id ? `Media status · ${String(input.id)}` : 'Check media status'}
      badge={chip ? <Badge text={chip.text} variant={chip.variant} /> : undefined}
    >
      {displayError ? <ErrorBlock {...postizErrorProps(displayError)} /> : null}
    </PostizToolShell>
  );
}
