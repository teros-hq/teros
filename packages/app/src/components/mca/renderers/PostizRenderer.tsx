/**
 * mca.postiz — Tool Call Renderer
 *
 * Cobertura 17/17: cada tool del MCA Postiz tiene un sub-renderer dedicado que
 * compone primitivos globales (patrón TER-281). El `FallbackRenderer` es
 * dev-only — su aparición señala un bug (tool sin sub-renderer).
 *
 * Tools cubiertas:
 *   - list-channels          → filas de canal con avatar + identificador
 *   - list-groups            → grupos de cliente
 *   - list-media             → biblioteca de media
 *   - upload-media           → media subido (KeyValueGrid)
 *   - upload-media-from-url  → media subido (KeyValueGrid)
 *   - media-status           → estado de procesado con badge semántico
 *   - create-post            → post creado (id + contenido)
 *   - list-posts             → calendario: posts agrupados por día
 *   - get-post               → detalle + copias por canal
 *   - delete-post            → confirmación destructiva (badge rojo)
 *   - change-post-status     → confirmación de cambio de estado
 *   - find-slot              → próximo hueco libre del canal
 *   - get-notifications      → lista de notificaciones
 *   - get-analytics          → métricas planas
 *   - get-integration-settings → reglas + límites del canal
 *   - trigger-integration-tool → salida del provider tool
 *   - -health-check          → estado del contenedor (header colapsado)
 */

import type React from 'react';
import { Badge, getShortToolName, ToolCallCard } from '../primitives';
import type { ToolCallRendererProps } from '../types';
import { withPermissionSupport } from '../withPermissionSupport';
import { ListChannelsRenderer, ListGroupsRenderer } from './postiz/channels';
import { ListMediaRenderer, MediaStatusRenderer, UploadMediaRenderer } from './postiz/media';
import {
  ChangePostStatusRenderer,
  CreatePostRenderer,
  DeletePostRenderer,
  FindSlotRenderer,
  GetPostRenderer,
  ListPostsRenderer,
} from './postiz/posts';
import {
  GetAnalyticsRenderer,
  GetIntegrationSettingsRenderer,
  GetNotificationsRenderer,
  HealthCheckRenderer,
  TriggerIntegrationToolRenderer,
} from './postiz/misc';
import { statusType, TOOL_VERBS } from './postiz/shared';

/** tool shortName → sub-renderer. Exportado para el test de cobertura 17/17. */
export const RENDERERS: Record<string, React.ComponentType<ToolCallRendererProps>> = {
  'list-channels': ListChannelsRenderer,
  'list-groups': ListGroupsRenderer,
  'list-media': ListMediaRenderer,
  'upload-media': UploadMediaRenderer,
  'upload-media-from-url': UploadMediaRenderer,
  'media-status': MediaStatusRenderer,
  'create-post': CreatePostRenderer,
  'list-posts': ListPostsRenderer,
  'get-post': GetPostRenderer,
  'delete-post': DeletePostRenderer,
  'change-post-status': ChangePostStatusRenderer,
  'find-slot': FindSlotRenderer,
  'get-notifications': GetNotificationsRenderer,
  'get-analytics': GetAnalyticsRenderer,
  'get-integration-settings': GetIntegrationSettingsRenderer,
  'trigger-integration-tool': TriggerIntegrationToolRenderer,
  '-health-check': HealthCheckRenderer,
};

/** Dev-only — should never render for a known tool. */
function FallbackRenderer({ toolName, status, appIcon }: ToolCallRendererProps) {
  const short = getShortToolName(toolName);
  const badge =
    status === 'completed' ? (
      <Badge text="done" variant="success" />
    ) : status === 'failed' ? (
      <Badge text="failed" variant="error" />
    ) : null;
  return (
    <ToolCallCard
      status={statusType(status)}
      description={TOOL_VERBS[short] ?? short.replace(/-/g, ' ')}
      badge={badge}
      iconUri={appIcon}
    />
  );
}

function PostizRendererBase(props: ToolCallRendererProps) {
  const short = getShortToolName(props.toolName);
  const Renderer = RENDERERS[short] || FallbackRenderer;
  return <Renderer {...props} />;
}

export const PostizToolCallRenderer = withPermissionSupport(PostizRendererBase);
export default PostizToolCallRenderer;
