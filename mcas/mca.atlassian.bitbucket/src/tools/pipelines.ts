import { bitbucket, bitbucketPage, bitbucketRequest, repoPath, strArg, intArg, objArg, slim } from '../lib/index.js';
import type { Args } from '../lib/index.js';
import { PAGE_PARAMS, READ, WRITE_ASK, defineTool, repoProps } from './_define.js';

const uuidParam = (what: string) => ({ type: 'string', description: `${what} UUID, with braces ("{...}") or without; as returned by list-pipelines` });
const UUID_RE = /^\{?[0-9A-Fa-f-]{36}\}?$/;

/** Bitbucket addresses pipelines/steps by `{uuid}`; accept it with or without braces. */
function uuidArg(a: Args, name: string): string {
  const v = strArg(a, name, true);
  if (!UUID_RE.test(v)) throw new Error(`${name} must be a UUID like {xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx}; got ${JSON.stringify(v)}.`);
  return encodeURIComponent(v.startsWith('{') ? v : `{${v}}`);
}

function pipelinePath(workspace: string, a: Args): string {
  return `${repoPath(workspace, strArg(a, 'repo', true))}/pipelines/${uuidArg(a, 'pipeline_uuid')}`;
}

export const listPipelines = defineTool({
  description:
    'List Pipelines runs of a repository (GET .../pipelines), newest first by default. GitHub equivalent: list-workflow-runs. Filter by `branch`, `status` (PENDING, IN_PROGRESS, COMPLETED, ...) or `trigger_type`. Items carry uuid, build_number, state {name, result}, target, creator, created_on, duration_in_seconds.',
  annotations: READ,
  properties: {
    ...repoProps,
    branch: { type: 'string', description: 'Only pipelines for this branch (target.branch)' },
    status: { type: 'string', description: 'Pipeline status filter, e.g. "COMPLETED", "IN_PROGRESS", "PENDING"' },
    trigger_type: { type: 'string', description: 'e.g. "PUSH", "MANUAL", "SCHEDULED"' },
    sort: { type: 'string', description: 'Sort field (default "-created_on")' },
    ...PAGE_PARAMS,
  },
  required: ['repo'],
  handler: async (a, ctx, workspace) =>
    bitbucketPage(ctx, `${repoPath(workspace, strArg(a, 'repo', true))}/pipelines`, { page: intArg(a, 'page'), pagelen: intArg(a, 'pagelen') }, {
      'target.branch': strArg(a, 'branch'),
      status: strArg(a, 'status'),
      trigger_type: strArg(a, 'trigger_type'),
      sort: strArg(a, 'sort') ?? '-created_on',
    }),
});

export const getPipeline = defineTool({
  description: 'Get one Pipelines run (GET .../pipelines/{uuid}): state {name, result, stage}, target (branch/commit/selector), build_number, duration, trigger. GitHub equivalent: get-workflow-run.',
  annotations: READ,
  properties: { ...repoProps, pipeline_uuid: uuidParam('Pipeline') },
  required: ['repo', 'pipeline_uuid'],
  handler: async (a, ctx, workspace) => slim(await bitbucket(ctx, pipelinePath(workspace, a))),
});

export const listPipelineSteps = defineTool({
  description:
    'List the steps of a Pipelines run (GET .../pipelines/{uuid}/steps). GitHub equivalent: list-workflow-run-jobs (a Bitbucket step is the closest thing to a job). Each step has uuid, name, state, started_on, completed_on, duration.',
  annotations: READ,
  properties: { ...repoProps, pipeline_uuid: uuidParam('Pipeline'), ...PAGE_PARAMS },
  required: ['repo', 'pipeline_uuid'],
  handler: async (a, ctx, workspace) => bitbucketPage(ctx, `${pipelinePath(workspace, a)}/steps`, { page: intArg(a, 'page'), pagelen: intArg(a, 'pagelen') }),
});

export const getPipelineStepLog = defineTool({
  description:
    'Get the log of one pipeline step (GET .../steps/{step_uuid}/log) as text. Logs can be huge: only the LAST `tail_chars` characters are returned (default 20000, where failures usually are); `truncated` says whether the head was cut. No GitHub tool does this (GitHub logs are a zip download).',
  annotations: READ,
  properties: {
    ...repoProps,
    pipeline_uuid: uuidParam('Pipeline'),
    step_uuid: uuidParam('Step'),
    tail_chars: { type: 'number', description: 'How many trailing characters to return (default 20000)' },
  },
  required: ['repo', 'pipeline_uuid', 'step_uuid'],
  handler: async (a, ctx, workspace) => {
    const tail = intArg(a, 'tail_chars') ?? 20_000;
    if (tail < 1) throw new Error('tail_chars must be positive.');
    const { data } = await bitbucketRequest(ctx, `${pipelinePath(workspace, a)}/steps/${uuidArg(a, 'step_uuid')}/log`, { raw: true });
    const text = String(data ?? '');
    return { log: text.length > tail ? text.slice(-tail) : text, total_chars: text.length, truncated: text.length > tail };
  },
});

const REF_TYPES = ['branch', 'tag', 'bookmark', 'named_branch'];

export const triggerPipeline = defineTool({
  description:
    'START a Pipelines run (POST .../pipelines). THIS EXECUTES THE REPOSITORY\'S bitbucket-pipelines.yml ON BITBUCKET\'S RUNNERS NOW, consuming build minutes, and a deployment step can change real environments. Runs the default pipeline of `ref_name`, or the custom pipeline named `pipeline` (a `custom:` entry of the YAML). GitHub equivalent: trigger-workflow (there is no workflow_id: Bitbucket has one YAML file per repository). Returns the new pipeline (uuid, build_number, state).',
  annotations: WRITE_ASK,
  properties: {
    ...repoProps,
    ref_name: { type: 'string', description: 'Branch or tag to run on (required: no default is guessed)' },
    ref_type: { type: 'string', enum: REF_TYPES, description: 'Type of ref_name (default branch)' },
    commit: { type: 'string', description: 'Run on this exact commit hash (in the context of ref_name) instead of the head' },
    pipeline: { type: 'string', description: 'Name of a custom pipeline from bitbucket-pipelines.yml (the key under `custom:`). Omit for the branch/tag default.' },
    variables: { type: 'object', description: 'Pipeline variables {NAME: value}. Values are NOT secured (visible in the run); Bitbucket secured variables are configured in repository settings.' },
  },
  required: ['repo', 'ref_name'],
  handler: async (a, ctx, workspace) => {
    const refType = strArg(a, 'ref_type') ?? 'branch';
    if (!REF_TYPES.includes(refType)) throw new Error(`ref_type must be one of ${REF_TYPES.join(', ')}.`);
    const commit = strArg(a, 'commit');
    const pipeline = strArg(a, 'pipeline');
    const vars = objArg(a, 'variables');
    const variables = vars
      ? Object.entries(vars).map(([key, value]) => {
          if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') throw new Error(`variables.${key} must be a string, number or boolean.`);
          return { key, value: String(value) };
        })
      : undefined;
    return slim(
      await bitbucket(ctx, `${repoPath(workspace, strArg(a, 'repo', true))}/pipelines`, {
        method: 'POST',
        body: {
          target: {
            type: 'pipeline_ref_target',
            ref_type: refType,
            ref_name: strArg(a, 'ref_name', true),
            commit: commit ? { type: 'commit', hash: commit } : undefined,
            selector: pipeline ? { type: 'custom', pattern: pipeline } : undefined,
          },
          variables,
        },
      }),
    );
  },
});

export const stopPipeline = defineTool({
  description:
    'STOP a running Pipelines run (POST .../pipelines/{uuid}/stopPipeline). Steps that have not completed are halted and cannot be resumed; a half-finished deployment step may leave an environment in an inconsistent state. GitHub equivalent: cancel-workflow-run.',
  annotations: WRITE_ASK,
  properties: { ...repoProps, pipeline_uuid: uuidParam('Pipeline') },
  required: ['repo', 'pipeline_uuid'],
  handler: async (a, ctx, workspace) => bitbucket(ctx, `${pipelinePath(workspace, a)}/stopPipeline`, { method: 'POST' }),
});
