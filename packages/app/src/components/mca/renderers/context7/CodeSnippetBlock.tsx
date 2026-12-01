/**
 * CodeSnippetBlock — render of a single Context7 docs snippet.
 *
 * Header (title + lang badge + source link + description) + code body
 * via the global `<CodeBlock>` (vs2015 syntax highlighting, nested vertical and
 * horizontal scroll, cross-platform automatic language detection).
 *
 * It lives in `renderers/context7/` (not in `primitives/`) because today only
 * `mca.context7` consumes it. It gets promoted to a global primitive when a second
 * docs MCA (Brave Docs, GitHub Docs, etc.) needs it with the same
 * `{ title, source, description, code?, language? }` shape.
 */

import { ExternalLink } from '../../primitives';
import type React from 'react';
import { Text, XStack, YStack } from 'tamagui';

import { CodeBlock } from '../../CodeBlock';
import { Badge, truncate, useColors } from '../../primitives';
import type { DocSnippet } from './shared';

const CODE_BLOCK_MAX_HEIGHT = 240;
const DESCRIPTION_TRUNCATE = 280;

export function CodeSnippetBlock({ snippet }: { snippet: DocSnippet }): React.ReactNode {
  const c = useColors();
  return (
    <YStack
      backgroundColor={c.bgInner}
      borderRadius={6}
      borderWidth={1}
      borderColor={c.border}
      overflow="hidden"
    >
      <YStack padding={8} gap={4}>
        <XStack alignItems="center" gap={6}>
          <Text color={c.text} fontSize={11} fontWeight="600" flex={1} numberOfLines={1}>
            {snippet.title}
          </Text>
          {snippet.language && <Badge text={snippet.language} variant="info" />}
        </XStack>
        {snippet.source && (
          <XStack alignItems="center" gap={4}>
            <ExternalLink size={9} color={c.text3} />
            <Text color={c.text3} fontSize={9} fontFamily="$mono" numberOfLines={1} flex={1}>
              {snippet.source}
            </Text>
          </XStack>
        )}
        {snippet.description && (
          <Text color={c.text2} fontSize={10} lineHeight={14}>
            {truncate(snippet.description, DESCRIPTION_TRUNCATE)}
          </Text>
        )}
      </YStack>
      {snippet.code && (
        <CodeBlock
          code={snippet.code}
          language={snippet.language}
          maxHeight={CODE_BLOCK_MAX_HEIGHT}
        />
      )}
    </YStack>
  );
}
