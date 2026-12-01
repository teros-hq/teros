/**
 * mca.postiz — misc sub-renderers (get-notifications, get-analytics,
 * get-integration-settings, trigger-integration-tool, -health-check)
 */

import type React from 'react';
import { CheckCircle2, XCircle } from '../../primitives';
import { Text, XStack, YStack } from 'tamagui';
import {
  colors as globalColors,
  Badge,
  ErrorBlock,
  IconChip,
  IconTile,
  KeyValueGrid,
  type KeyValueRow,
  ResourceCard,
  SuccessBlock,
  useColors,
} from '../../primitives';
import type { ToolCallRendererProps } from '../../types';
import {
  type HealthCheckOutput,
  type IntegrationSettingsOutput,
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

export function GetNotificationsRenderer(props: ToolCallRendererProps): React.ReactNode {
  const { toolName, status, appIcon } = props;
  const c = useColors();
  const { data, displayError } = errorOr<{ notifications?: unknown[] }>(props);
  const list = data?.notifications ?? [];

  return (
    <PostizToolShell
      toolName={toolName}
      status={status}
      appIcon={appIcon}
      description={data ? `Notifications (${list.length})` : 'List notifications'}
    >
      {displayError ? (
        <ErrorBlock {...postizErrorProps(displayError)} />
      ) : data ? (
        list.length === 0 ? (
          <YStack padding={4}>
            <Text color={c.text2} fontSize={11}>
              No notifications.
            </Text>
          </YStack>
        ) : (
          <YStack gap={4}>
            {list.slice(0, LIST_RENDER_CAP).map((n, i) => {
              const text =
                n !== null && typeof n === 'object' && !Array.isArray(n)
                  ? String((n as Record<string, unknown>).text ?? (n as Record<string, unknown>).content ?? JSON.stringify(n).slice(0, 140))
                  : String(n);
              return (
                <Text key={i} color={c.text} fontSize={11} numberOfLines={2}>
                  • {text}
                </Text>
              );
            })}
          </YStack>
        )
      ) : null}
    </PostizToolShell>
  );
}

export function GetAnalyticsRenderer(props: ToolCallRendererProps): React.ReactNode {
  const c = useColors();
  const { toolName, status, appIcon } = props;
  const { data, displayError } = errorOr<{ analytics?: unknown }>(props);
  const a = data?.analytics;
  let rows: KeyValueRow[] = [];
  if (a !== null && typeof a === 'object' && !Array.isArray(a)) {
    rows = Object.entries(a as Record<string, unknown>)
      .filter(([, v]) => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')
      .slice(0, 8)
      .map(([k, v]) => ({ key: k, value: String(v) }));
  }

  return (
    <PostizToolShell
      toolName={toolName}
      status={status}
      appIcon={appIcon}
      description={data ? 'Analytics' : 'Get analytics'}
    >
      {displayError ? (
        <ErrorBlock {...postizErrorProps(displayError)} />
      ) : rows.length > 0 ? (
        <KeyValueGrid rows={rows} />
      ) : data ? (
        <Text color={c.text2} fontSize={11}>
          No analytics data for this range yet.
        </Text>
      ) : null}
    </PostizToolShell>
  );
}

export function GetIntegrationSettingsRenderer(props: ToolCallRendererProps): React.ReactNode {
  const { toolName, input, status, appIcon } = props;
  const c = useColors();
  const { data, displayError } = errorOr<IntegrationSettingsOutput>(props);

  const rows: KeyValueRow[] = [];
  if (data?.maxLength) rows.push({ key: 'max length', value: String(data.maxLength) });
  if (data?.tools?.length) rows.push({ key: 'provider tools', value: String(data.tools.length) });

  return (
    <PostizToolShell
      toolName={toolName}
      status={status}
      appIcon={appIcon}
      description={input?.integrationId ? `Channel settings · ${String(input.integrationId).slice(0, 18)}…` : 'Channel settings'}
    >
      {displayError ? (
        <ErrorBlock {...postizErrorProps(displayError)} />
      ) : data ? (
        <YStack gap={8}>
          {rows.length > 0 && <KeyValueGrid rows={rows} />}
          {data.rules ? (
            <ResourceCard title="Content rules">
              <Text color={c.text} fontSize={11}>
                {data.rules}
              </Text>
            </ResourceCard>
          ) : null}
        </YStack>
      ) : null}
    </PostizToolShell>
  );
}

export function TriggerIntegrationToolRenderer(props: ToolCallRendererProps): React.ReactNode {
  const { toolName, input, status, appIcon } = props;
  const { data, displayError } = errorOr<{ output?: unknown }>(props);
  const method = input?.methodName ? String(input.methodName) : 'tool';
  const raw = data?.output;
  const rows: KeyValueRow[] =
    raw !== undefined && raw !== null
      ? [{ key: 'output', value: typeof raw === 'string' ? raw.slice(0, 120) : JSON.stringify(raw).slice(0, 120) }]
      : [];

  return (
    <PostizToolShell
      toolName={toolName}
      status={status}
      appIcon={appIcon}
      description={`Provider tool · ${method}`}
      badge={status === 'completed' ? <Badge text="done" variant="success" /> : undefined}
    >
      {displayError ? (
        <ErrorBlock {...postizErrorProps(displayError)} />
      ) : rows.length > 0 ? (
        <KeyValueGrid rows={rows} />
      ) : null}
    </PostizToolShell>
  );
}

// ────────────────────────────────────────────────────────────────────────────
// -health-check (contrato SDK común a toda MCA)
// ────────────────────────────────────────────────────────────────────────────

const STATUS_ACCENT: Record<string, string> = {
  ready: globalColors.green,
  degraded: globalColors.amber,
  not_ready: globalColors.red,
};

const STATUS_TITLE: Record<string, string> = {
  ready: 'Healthy',
  degraded: 'Degraded',
  not_ready: 'Not ready',
};

function formatUptime(seconds: number | undefined): string | null {
  if (seconds == null || !Number.isFinite(seconds)) return null;
  if (seconds < 60) return `${Math.round(seconds)}s`;
  if (seconds < 3600) return `${Math.round(seconds / 60)}m`;
  if (seconds < 86400) return `${(seconds / 3600).toFixed(1)}h`;
  return `${(seconds / 86400).toFixed(1)}d`;
}

export function HealthCheckRenderer({ toolName, status, output, error, appIcon }: ToolCallRendererProps): React.ReactNode {
  const c = useColors();
  const parsed = output ? unwrap<HealthCheckOutput>(output) : null;
  const result =
    parsed && typeof parsed === 'object' && !Array.isArray(parsed) && 'status' in (parsed as object)
      ? parsed
      : null;

  const healthStatus: string = result?.status ?? 'ready';
  const issues = result?.issues ?? [];
  const healthy = healthStatus === 'ready' && issues.length === 0;
  const accent = STATUS_ACCENT[healthStatus] ?? c.text3;
  const title = STATUS_TITLE[healthStatus] ?? healthStatus;

  const rows: KeyValueRow[] = [];
  if (result?.version) rows.push({ key: 'version', value: result.version });
  const uptime = formatUptime(result?.uptime);
  if (uptime) rows.push({ key: 'uptime', value: uptime });

  return (
    <PostizToolShell toolName={toolName} status={status} appIcon={appIcon} description="Health check" defaultExpanded={false}>
      {error && <ErrorBlock {...postizErrorProps(error)} />}
      {!error && status === 'completed' && (
        <ResourceCard
          leading={
            <IconTile
              accent={accent}
              icon={healthy ? <CheckCircle2 size={16} color={accent} /> : <XCircle size={16} color={accent} />}
              size={28}
            />
          }
          title={title}
          subtitle={result?.version ? `Postiz MCA v${result.version}` : undefined}
          meta={<IconChip text={healthStatus.toUpperCase()} accent={accent} />}
        >
          {rows.length > 0 && <KeyValueGrid rows={rows} />}
          {healthy && <SuccessBlock message="All checks passed." />}
        </ResourceCard>
      )}
    </PostizToolShell>
  );
}
