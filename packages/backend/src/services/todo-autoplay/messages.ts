/**
 * Kick-off, re-wake, and review messages (TODOAP-REQ-6, TODOAP-REQ-7,
 * TODOAP-REQ-27, APO-REQ-6).
 *
 * Moved out of TodoAutoplayService. The strings are unchanged.
 */

import { HANDED_BACK } from '@teros/shared';
import type { NodeIO, OutputFileType, OutputFormat, TodoNode } from '../../mca-actions/todo';

/** The tool prefix an agent sees for the todo-list app (TODOAP-REQ-6). */
const TOOL = 'todo-list_';

// ============================================================================
// MESSAGES
// ============================================================================

/** What the kick-off message needs beyond the node: its ancestors' titles, root first. */
export interface TodoInitialMessageContext {
  path: string[];
  /**
   * The task's project, when the kick-off itself must carry the project's
   * context: the Claude Code runner has no conversation prompt to receive it
   * (UTT-REQ-5). A conversation gets it in its system prompt instead.
   */
  project?: { name: string; context: string } | null;
  /** Tool name prefix in the message (default `todo-list_`; the Claude Code runner passes its MCP prefix, CCR-REQ-2). */
  toolPrefix?: string;
}

function describeInput(input: NodeIO | null | undefined, slot: 'input' | 'output' = 'input'): string[] {
  if (!input) return [`This task has no ${slot}.`];
  if (input.format === 'markdown') return [input.markdown];
  if (input.format === 'form') {
    return [
      'A form. Its data (fields and values) as JSON:',
      '```json',
      JSON.stringify({ fields: input.fields, values: input.values }, null, 2),
      '```',
    ];
  }
  return [
    `A file: **${input.name}** (${input.mime}, ${input.size} bytes).`,
    `Fetch it through \`${TOOL}get-node\`: the node's \`${slot}\` carries its \`url\`.`,
  ];
}

const OUTPUT_SHAPES: Record<OutputFormat, string> = {
  markdown: '{ format: "markdown", markdown }',
  form: '{ format: "form", fields, values }',
  // Prefer path when the file already exists in the workspace volume — the
  // backend reads and uploads it, so no base64 is generated inside the tool
  // call (large base64 payloads truncate mid-generation — roadmap incident).
  file: '{ format: "file", path: "/workspace/..." } (file in the workspace volume — the backend reads and uploads it) or { format: "file", name, mime, data: base64 } (in-memory files only)',
};

/** Human names of the expected file types (TODOAP-REQ-14). */
const FILE_TYPE_NAMES: Record<OutputFileType, string> = {
  pdf: 'PDF (.pdf)',
  docx: 'Word document (.docx)',
  xlsx: 'Excel spreadsheet (.xlsx)',
  csv: 'CSV (.csv)',
  png: 'PNG image (.png)',
  jpg: 'JPEG image (.jpg)',
  json: 'JSON (.json)',
  md: 'Markdown file (.md)',
  txt: 'plain text (.txt)',
  html: 'HTML page (.html)',
  other: 'any file type',
};

/**
 * The "Expected output" section, rendered from the task's `expectedOutput`:
 * format and description, the field list of a form (`name · type ·
 * required`), the exact type of a file, how to deliver it, and the
 * "instructions win" line; without a definition, the markdown default.
 * @spec TODOAP-REQ-6, TODOAP-REQ-14
 */
function describeExpectedOutput(node: TodoNode, tool: string = TOOL): string[] {
  const instructionsWin = 'If the instructions state a different format, the instructions win.';
  // Pablo's rule (2026-10-30): the output is the final document itself, never a
  // pointer to it. Applies to every agent on every task start.
  const finalDocument =
    'The output IS the final document itself — never a document that references or links to it: an HTML deliverable is the actual `.html` file, a report is the full report content. Only when no final document is requested (code changes, fixes, audits) is a concise summary with references the right output.';
  const expected = node.expectedOutput;
  if (!expected) {
    return [
      'No expected output defined: deliver markdown unless the instructions say otherwise.',
      `Deliver it with \`${tool}set-output\` (nodeId \`${node.nodeId}\`, output ${OUTPUT_SHAPES.markdown}).`,
      finalDocument,
      instructionsWin,
    ];
  }
  const lines = [`**Format:** ${expected.format}`];
  if (expected.description?.trim()) lines.push(`**Description:** ${expected.description.trim()}`);
  if (expected.format === 'file' && expected.fileType) {
    lines.push(`**File type:** ${FILE_TYPE_NAMES[expected.fileType]}`);
  }
  if (expected.format === 'form' && expected.fields?.length) {
    lines.push('**Fields** (name · type · required):');
    for (const f of expected.fields) {
      lines.push(`- \`${f.id}\` · ${f.type} · ${f.required === true ? 'required' : 'optional'}`);
    }
  }
  lines.push(
    `Deliver it with \`${tool}set-output\` (nodeId \`${node.nodeId}\`, output ${OUTPUT_SHAPES[expected.format]}); an output that does not match this definition is rejected.`,
    finalDocument,
    instructionsWin,
  );
  return lines;
}

/** What the person said on giving the task back to its agent. @spec WAIT-REQ-5 */
function handedBack(node: TodoNode): string[] {
  const said = (node.log ?? []).filter((e) => e.text.startsWith(HANDED_BACK)).at(-1);
  if (!said) return [];
  return [
    `- You gave this task to a person, who gave it back and said: "${said.text.slice(HANDED_BACK.length)}". Do it as they say.`,
  ];
}

/**
 * The kick-off message an agent receives when one of its To Do tasks starts:
 * headline, task (title, id, path, planned day/time), description,
 * instructions, input, expected output and how to work. Every tool it names
 * uses the app's real prefix (`todo-list_`) and exists in the todo-list
 * tools.json. A task that was already `working` (an orphaned start,
 * TODOAP-REQ-27) gets one extra line pointing at its log, where a send-back
 * note or an unblock reply lives when the task has no conversation.
 * @spec TODOAP-REQ-6
 * @spec TODOAP-REQ-27
 */
export function buildTodoInitialMessage(node: TodoNode, ctx: TodoInitialMessageContext): string {
  const T = ctx.toolPrefix ?? TOOL;
  const planned = node.plannedFor
    ? `${node.plannedFor}${node.plannedTime ? ` at ${node.plannedTime}` : ''}`
    : null;
  return [
    `You have been assigned a task. Execute it autonomously.`,
    ``,
    `## Task: ${node.text}`,
    `**Id:** \`${node.nodeId}\``,
    `**Path:** ${ctx.path.length > 0 ? ctx.path.join(' › ') : '(root)'}`,
    ...(planned ? [`**Planned:** ${planned}`] : []),
    ``,
    `## Description`,
    node.description?.trim() || 'No description provided.',
    ``,
    ...(ctx.project && ctx.project.context.trim() !== ''
      ? [`## Project: ${ctx.project.name}`, ctx.project.context.trim(), ``]
      : []),
    `## Instructions`,
    node.instructions?.trim() || 'No instructions provided.',
    ``,
    `## Input`,
    ...describeInput(node.input),
    ``,
    `## Expected output`,
    ...describeExpectedOutput(node, T),
    ``,
    `## How to work`,
    `- Read the task at any time with \`${T}get-node\` (nodeId \`${node.nodeId}\`).`,
    ...(node.state === 'working'
      ? [
          `- This task was already in progress without a conversation. Read its log with \`${T}get-node\` — a send-back note or an unblock reply from the operator may be waiting there.`,
        ]
      : []),
    ...handedBack(node),
    `- Treat the instruction checklist as your plan. After finishing each item, tick it with \`${T}toggle-instruction-item\` and set the progress with \`${T}set-progress\` to the share of items done (3 of 7 items → 43 %), with a note in plain language through \`${T}add-log-entry\`.`,
    `- If there is no checklist, the operator appreciates being kept informed of progress — update the percentage with \`${T}set-progress\` from your own plan after each significant step, with a note through \`${T}add-log-entry\`.`,
    `- When you finish, deliver the output with \`${T}set-output\`, then set the state to \`review\` with \`${T}set-state\`.`,
    `- If you are stuck or need something from the operator, set the state to \`blocked\` with \`${T}set-state\` and your question as the reason. The operator's answer arrives in this conversation.`,
    `- Never send to review what you could not finish. When something you need is missing — a tool permission denied in this headless conversation, access you lack, a decision or data only the operator has — set the state to \`blocked\` with \`${T}set-state\` and a reason that names exactly what is needed (for example: "Permission needed: assign the task to a user"), instead of \`review\` with a note. \`review\` means the deliverable is complete.`,
    `- If you hit the execution limit (tool calls blocked), add a progress note with \`${T}add-log-entry\` summarising what is done and what remains — this resets your execution counter so you can continue working.`,
    `- Never delegate: do not hand this task to another agent or use any delegation tool. Do all the work in this conversation.`,
  ].join('\n');
}

/** @spec TODOAP-REQ-7 */
export function buildTodoRewakeMessage(node: Pick<TodoNode, 'text' | 'nodeId'>): string {
  return `Task "${node.text}" (id ${node.nodeId}) is still in progress. Continue where you left off. The operator appreciates being kept informed of progress — update the percentage with set-progress after each significant step. If you are blocked or need help, set the state to blocked with your question. If something you need is missing (a denied permission, access, a decision), set the state to blocked with the exact need as the reason — never send to review what you could not finish. If you hit the execution limit, add a progress note summarising what is done and what remains — this resets your execution counter so you can continue.`;
}

/**
 * The first message of a review conversation: the task, its instructions, its
 * delivered output and what to do — accept it, or send it back with a note.
 * Every tool it names exists in the todo-list tools.json.
 * @spec APO-REQ-6
 */
export function buildTodoReviewMessage(node: TodoNode, ctx: Pick<TodoInitialMessageContext, 'path'>): string {
  return [
    `You are the reviewer of a task. Review the output it delivered.`,
    ``,
    `## Task: ${node.text}`,
    `**Id:** \`${node.nodeId}\``,
    `**Path:** ${ctx.path.length > 0 ? ctx.path.join(' › ') : '(root)'}`,
    ``,
    `## Description`,
    node.description?.trim() || 'No description provided.',
    ``,
    `## Instructions`,
    node.instructions?.trim() || 'No instructions provided.',
    ``,
    `## Output`,
    ...describeInput(node.output, 'output'),
    ``,
    ...reviewSteps(node),
  ].join('\n');
}

/**
 * The message that wakes an existing review conversation when the task comes
 * back to review after being sent back: the new round and its output.
 * @spec APO-REQ-6
 */
export function buildTodoReviewRoundMessage(node: TodoNode): string {
  return [
    `Task "${node.text}" is back in review after being sent back. Review the new output.`,
    ``,
    `## Output`,
    ...describeInput(node.output, 'output'),
    ``,
    ...reviewSteps(node),
  ].join('\n');
}

/** What a reviewer does: read, then accept or send back with a note (APO-REQ-6). */
function reviewSteps(node: TodoNode): string[] {
  return [
    `## What to do`,
    `- Read the task at any time with \`${TOOL}get-node\` (nodeId \`${node.nodeId}\`): it carries the output and the log.`,
    `- Accept it: set the state to \`done\` with \`${TOOL}set-state\`.`,
    `- Or send it back: set the state to \`working\` with \`${TOOL}set-state\` and a \`reply\` saying what is missing or wrong.`,
  ];
}
