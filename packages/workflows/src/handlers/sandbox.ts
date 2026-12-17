/**
 * Function Node Sandbox
 *
 * Runs the JavaScript of a function node in the code engine (`../code-engine`),
 * where it reaches nothing of this process.
 *
 * - The code sees `input`, `tools`, `utils` and `console`, and can use `await`.
 * - Tool calls go through the ToolExecutor interface.
 * - Configurable timeout (default: 30s, max: 120s).
 *
 * Usage in function node code:
 * ```js
 * // Access input data from gates
 * const lead = input.lead;  // if gate is named "lead"
 *
 * // Call MCA tools
 * const result = await tools.notion_create_page({
 *   parentId: 'abc123',
 *   title: lead.name,
 *   content: lead.notes,
 * });
 *
 * // Return output data (mapped to output gates)
 * return { page_id: result.output };
 * ```
 */

import { runProgram } from '../code-engine/index';
import type { ToolExecutor, ToolCallContext, ToolCallResult } from './tool-executor';

// ============================================================================
// TYPES
// ============================================================================

export interface SandboxOptions {
  /** The JavaScript code to execute */
  code: string;
  /** Input data keyed by gate ID (e.g., { lead: {...}, email: {...} }) */
  inputData: Record<string, unknown>;
  /** Tool executor for calling MCA tools */
  toolExecutor: ToolExecutor;
  /** Context for tool calls (user, workspace, agent) */
  toolCallContext: ToolCallContext;
  /** Available tool names (to populate the `tools` object) */
  availableTools: string[];
  /** Timeout in milliseconds (default: 30_000, max: 120_000) */
  timeoutMs?: number;
}

export interface SandboxResult {
  /** Whether execution succeeded */
  success: boolean;
  /** The return value of the user code (mapped to output gates) */
  output?: unknown;
  /** Error message if execution failed */
  error?: string;
  /** Console output captured during execution */
  logs: string[];
}

// ============================================================================
// SANDBOX EXECUTION
// ============================================================================

const MAX_TIMEOUT_MS = 120_000;
const DEFAULT_TIMEOUT_MS = 30_000;

const PRELUDE = `
  globalThis.utils = {
    parse: (str) => JSON.parse(str),
    stringify: (value, indent) => JSON.stringify(value, null, indent ?? 0),
    now: () => new Date().toISOString(),
    trim: (s) => String(s).trim(),
    lower: (s) => String(s).toLowerCase(),
    upper: (s) => String(s).toUpperCase(),
  };
  globalThis.tools = Object.fromEntries(given.tools.map((name) => [name, (args) => host(name, args)]));
  globalThis.input = given.input;`;

/**
 * Execute the JavaScript of a function node.
 *
 * The code runs inside an async function wrapper, so it can use `await`.
 * The `tools` object exposes each available MCA tool as an async function.
 * The returned value is what JSON keeps of it (a `Date` arrives as its ISO text).
 *
 * @returns SandboxResult with output or error
 */
export async function executeSandbox(opts: SandboxOptions): Promise<SandboxResult> {
  const { code, inputData, toolExecutor, toolCallContext, availableTools } = opts;
  const timeoutMs = Math.min(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS);
  const result = await runProgram({
    code,
    prelude: PRELUDE,
    given: { input: inputData, tools: availableTools },
    call: async (name, args) => {
      if (!availableTools.includes(name)) throw new Error(`Unknown tool '${name}'`);
      return toolExecutor.call(name, args, toolCallContext);
    },
    timeoutMs,
  });
  if (result.ok) return { success: true, output: result.value, logs: result.logs };
  let error = result.message;
  if (result.why === 'timeout') {
    error = `Function node timed out after ${timeoutMs}ms. Check for infinite loops or long-running operations.`;
  } else if (result.name === 'SyntaxError') {
    error = `SyntaxError: ${error}${result.line ? ` (line ${result.line})` : ''}`;
  }
  return { success: false, error, logs: result.logs };
}
