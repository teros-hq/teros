/**
 * mca.postiz — posts sub-renderers (list-posts, get-post, create-post,
 * delete-post, change-post-status, find-slot)
 */

import type React from 'react';
import { Text, XStack, YStack } from 'tamagui';
import { Badge, ErrorBlock, KeyValueGrid, type KeyValueRow, ResourceCard, useColors } from '../../primitives';
import type { ToolCallRendererProps } from '../../types';
import {
  type FindSlotOutput,
  type PostizPost,
  LIST_RENDER_CAP,
  PostizToolShell,
  channelOf,
  dayOf,
  postStateProps,
  postTitle,
  postizErrorProps,
  timeOf,
  unwrap,
} from './shared';

function errorOr<T>(props: ToolCallRendererProps): { data: T | null; displayError: string | undefined } {
  const isFailed = props.status === 'failed';
  return {
    data: isFailed ? null : unwrap<T>(props.output),
    displayError: props.error || (isFailed ? props.output : undefined),
  };
}

function PostRow({ post }: { post: PostizPost }): React.ReactNode {
  const c = useColors();
  const chip = postStateProps(post.state ?? post.type);
  const time = timeOf(post.date);
  return (
    <XStack alignItems="center" gap={8} padding={8} borderRadius={8} backgroundColor={c.bgStep}>
      <Text color={c.text3} fontSize={10} fontFamily="$mono">
        {time ?? dayOf(post.date) ?? '—'}
      </Text>
      <Text color={c.text} fontSize={12} flex={1} numberOfLines={1}>
        {postTitle(post)}
      </Text>
      {channelOf(post) ? (
        <Text color={c.text3} fontSize={10}>
          {channelOf(post)}
        </Text>
      ) : null}
      {chip ? <Badge text={chip.text} variant={chip.variant} /> : null}
    </XStack>
  );
}

export function ListPostsRenderer(props: ToolCallRendererProps): React.ReactNode {
  const { toolName, status, appIcon } = props;
  const c = useColors();
  const { data, displayError } = errorOr<{ posts?: PostizPost[] }>(props);
  const posts = data?.posts ?? [];

  // Calendario: agrupar por día, orden cronológico.
  const byDay = new Map<string, PostizPost[]>();
  for (const p of posts) {
    const day = dayOf(p.date) ?? 'unknown';
    const list = byDay.get(day) ?? [];
    list.push(p);
    byDay.set(day, list);
  }
  const days = [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b));

  return (
    <PostizToolShell
      toolName={toolName}
      status={status}
      appIcon={appIcon}
      description={data ? `Posts (${posts.length})` : 'List posts'}
    >
      {displayError ? (
        <ErrorBlock {...postizErrorProps(displayError)} />
      ) : data ? (
        days.length === 0 ? (
          <YStack padding={4}>
            <Text color={c.text2} fontSize={11}>
              No posts in this range.
            </Text>
          </YStack>
        ) : (
          <YStack gap={8}>
            {days.slice(0, LIST_RENDER_CAP).map(([day, dayPosts]) => (
              <YStack key={day} gap={4}>
                <Text color={c.text3} fontSize={9} fontFamily="$mono" textTransform="uppercase">
                  {day} · {dayPosts.length}
                </Text>
                {dayPosts.slice(0, 10).map((p, i) => (
                  <PostRow key={p.id ?? p._id ?? `${day}-${i}`} post={p} />
                ))}
              </YStack>
            ))}
          </YStack>
        )
      ) : null}
    </PostizToolShell>
  );
}

export function GetPostRenderer(props: ToolCallRendererProps): React.ReactNode {
  const c = useColors();
  const { toolName, status, appIcon } = props;
  const { data, displayError } = errorOr<{ post?: unknown }>(props);
  const post = data?.post;
  const isRecord = post !== null && typeof post === 'object' && !Array.isArray(post);
  const p = isRecord ? (post as PostizPost) : null;
  const chip = p ? postStateProps(p.state ?? p.type) : null;

  const rows: KeyValueRow[] = [];
  if (p?.id || p?._id) rows.push({ key: 'id', value: String(p.id ?? p._id) });
  if (p?.date) rows.push({ key: 'date', value: p.date });
  if (rows.length === 0 && p) {
    // Post sin shape conocido → mostrar el JSON crudo en una fila compacta.
    rows.push({ key: 'raw', value: JSON.stringify(p).slice(0, 120) });
  }

  const copies = Array.isArray(p?.posts) ? p!.posts! : [];

  return (
    <PostizToolShell
      toolName={toolName}
      status={status}
      appIcon={appIcon}
      description={p ? `Post · ${postTitle(p, 40)}` : 'Get post'}
      badge={chip ? <Badge text={chip.text} variant={chip.variant} /> : undefined}
    >
      {displayError ? (
        <ErrorBlock {...postizErrorProps(displayError)} />
      ) : p ? (
        <YStack gap={8}>
          <KeyValueGrid rows={rows} />
          <ResourceCard title={postTitle(p, 80)} subtitle={channelOf(p) ?? undefined}>
            <Text color={c.text} fontSize={11}>
              {p.content ?? p.value ?? ''}
            </Text>
          </ResourceCard>
          {copies.length > 0 && (
            <YStack gap={4}>
              <Text color={c.text3} fontSize={9} fontFamily="$mono" textTransform="uppercase">
                channel copies ({copies.length})
              </Text>
              {copies.slice(0, 8).map((copy, i) => (
                <XStack
                  key={copy.id ?? copy._id ?? i}
                  alignItems="center"
                  gap={8}
                  padding={6}
                  borderRadius={8}
                  backgroundColor={c.bgStep}
                >
                  <Text color={c.text} fontSize={11} flex={1} numberOfLines={1}>
                    {channelOf(copy) ?? 'channel'}
                  </Text>
                  <Text color={c.text3} fontSize={10}>
                    {(copy.content ?? copy.value ?? '').length} chars
                  </Text>
                  {Array.isArray(copy.image) && copy.image.length > 0 ? (
                    <Badge text={`${copy.image.length} 📎`} variant="gray" />
                  ) : null}
                </XStack>
              ))}
            </YStack>
          )}
        </YStack>
      ) : null}
    </PostizToolShell>
  );
}

export function CreatePostRenderer(props: ToolCallRendererProps): React.ReactNode {
  const c = useColors();
  const { toolName, status, appIcon } = props;
  const { data, displayError } = errorOr<{ created?: boolean; post?: unknown; id?: string }>(props);
  const p =
    data?.post !== null && typeof data?.post === 'object' && !Array.isArray(data?.post)
      ? (data!.post as PostizPost)
      : null;
  const chip = p ? postStateProps(p.state ?? p.type) : null;

  return (
    <PostizToolShell
      toolName={toolName}
      status={status}
      appIcon={appIcon}
      description={data?.created || data?.id ? `Created ${p ? `· ${postTitle(p, 40)}` : 'post'}` : 'Create post'}
      badge={<Badge text="created" variant="success" />}
    >
      {displayError ? (
        <ErrorBlock {...postizErrorProps(displayError)} />
      ) : p ? (
        <YStack gap={6}>
          <KeyValueGrid
            rows={[
              ...(p.id || p._id ? [{ key: 'id', value: String(p.id ?? p._id) }] : []),
              ...(p.date ? [{ key: 'date', value: p.date }] : []),
            ]}
          />
          <Text color={c.text} fontSize={11} numberOfLines={3}>
            {postTitle(p, 160)}
          </Text>
        </YStack>
      ) : data?.id ? (
        <KeyValueGrid rows={[{ key: 'id', value: String(data.id) }]} />
      ) : null}
    </PostizToolShell>
  );
}

export function DeletePostRenderer(props: ToolCallRendererProps): React.ReactNode {
  const { toolName, input, status, appIcon } = props;
  const { displayError } = errorOr<unknown>(props);
  const target = input?.id ? `post ${String(input.id)}` : input?.group ? `group ${String(input.group)}` : 'post';

  return (
    <PostizToolShell
      toolName={toolName}
      status={status}
      appIcon={appIcon}
      description={`Deleted ${target}`}
      badge={status === 'completed' ? <Badge text="deleted" variant="error" /> : undefined}
    >
      {displayError ? <ErrorBlock {...postizErrorProps(displayError)} /> : null}
    </PostizToolShell>
  );
}

export function ChangePostStatusRenderer(props: ToolCallRendererProps): React.ReactNode {
  const { toolName, input, status, appIcon } = props;
  const { data, displayError } = errorOr<{ ok?: boolean; result?: unknown }>(props);
  const target = input?.id ? String(input.id) : 'post';

  return (
    <PostizToolShell
      toolName={toolName}
      status={status}
      appIcon={appIcon}
      description={`Status changed · ${target}`}
      badge={data?.ok || status === 'completed' ? <Badge text="updated" variant="success" /> : undefined}
    >
      {displayError ? (
        <ErrorBlock {...postizErrorProps(displayError)} />
      ) : data?.result !== undefined && data.result !== null ? (
        <KeyValueGrid rows={[{ key: 'result', value: JSON.stringify(data.result).slice(0, 120) }]} />
      ) : null}
    </PostizToolShell>
  );
}

export function FindSlotRenderer(props: ToolCallRendererProps): React.ReactNode {
  const c = useColors();
  const { toolName, status, appIcon } = props;
  const { data, displayError } = errorOr<FindSlotOutput>(props);
  const date = data?.date ?? null;

  return (
    <PostizToolShell
      toolName={toolName}
      status={status}
      appIcon={appIcon}
      description="Next free slot"
      badge={date ? <Badge text="free" variant="success" /> : undefined}
    >
      {displayError ? (
        <ErrorBlock {...postizErrorProps(displayError)} />
      ) : date ? (
        <KeyValueGrid rows={[{ key: 'slot', value: date }]} />
      ) : (
        <Text color={c.text2} fontSize={11}>
          Nothing queued on this channel.
        </Text>
      )}
    </PostizToolShell>
  );
}
