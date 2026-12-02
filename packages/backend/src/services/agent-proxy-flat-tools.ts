/**
 * Flat tool-call format — TRIAL to avoid nested-JSON corruption.
 *
 * Instead of the LLM calling execute-tool with input as a nested object:
 *   execute-tool({ app: "remote-napoli", tool: "bash", input: { command: "ls" } })
 *
 * We generate flat virtual tools:
 *   remote_napoli_bash({ command: "ls", description: "list files" })
 *
 * Advantages:
 * - No JSON inside JSON → no triple escaping
 * - Flat schema → fast GLM/LLMs do not get confused
 * - Each virtual tool has its own specific schema
 *
 * This is a TRIAL — it can be reverted easily.
 */

import type { ToolDefinition } from "./mca-manager.types"

/**
 * Sanitizes a name so it can be used as a valid tool name.
 * Replaces dashes with underscores and removes invalid characters.
 */
function sanitizeToolName(name: string): string {
  return name.replace(/-/g, "_").replace(/[^a-zA-Z0-9_]/g, "")
}

/**
 * Generates the flat virtual tool name.
 * Format: {appName}_{toolName} (sanitized)
 */
// @fixme nira - 2026.10.22 : buildFlatToolName does not detect collisions — if the flat
// name collides with a real name (app 'bash' + tool 'bash' → 'bash_bash' ===
// namespaced 'bash_bash'), today the mca-tool-executor guard degrades the call to the
// normal path; the robust thing would be to rename (e.g. 'bash_bash_flat') or reject the
// registration with a warning log, so the flat format is predictable.
// Incident: docs/incidents/20261022_bash-flat-toolcalls-recursion.md
export function buildFlatToolName(appName: string, toolName: string): string {
  const app = sanitizeToolName(appName)
  const tool = sanitizeToolName(toolName)
  return `${app}_${tool}`
}

/**
 * Information about an app to generate its flat tools.
 */
export interface FlatAppInfo {
  appId: string
  appName: string
  mcaId: string
  tools: Array<{
    name: string
    description: string
    inputSchema: { type: "object"; properties: Record<string, any>; required?: string[] }
  }>
}

/**
 * Generates flat virtual tools for an app.
 *
 * Each tool of the app becomes a virtual tool with:
 * - Name: {appName}_{toolName}
 * - Schema: flat (the original input fields are promoted to the top level)
 * - Description: includes a reference to the original app
 */
export function buildFlatToolDefinitions(appInfo: FlatAppInfo): ToolDefinition[] {
  const flatTools: ToolDefinition[] = []

  for (const tool of appInfo.tools) {
    const flatName = buildFlatToolName(appInfo.appName, tool.name)
    
    // Extract the properties of the original input schema
    const originalProps = tool.inputSchema?.properties || {}
    const originalRequired = tool.inputSchema?.required || []
    
    // Construir schema plano
    const flatSchema: { type: "object"; properties: Record<string, any>; required?: string[] } = {
      type: "object",
      properties: {
        // Copy all original properties to the top level
        ...originalProps,
      },
      required: [...originalRequired],
    }
    
    // Add description with the app context
    const flatDescription = 
      `[${appInfo.appName}] ${tool.description}\n\n` +
      `Esta es una tool plana de la app '${appInfo.appName}'. ` +
      `Los parámetros van directamente, sin objeto 'input' anidado.`
    
    flatTools.push({
      name: flatName,
      description: flatDescription,
      input_schema: flatSchema,
      annotations: { readOnlyHint: false },
    })
  }

  return flatTools
}

/**
 * Parses a flat tool name to extract the original app and tool.
 * Expected format: {appName}_{toolName}
 *
 * Returns null if it is not a valid flat tool.
 */
export function parseFlatToolName(flatName: string): { appName: string; toolName: string } | null {
  // Find the first underscore separating app from tool
  // This is ambiguous if appName contains underscores, so we use
  // a convention: the appName is everything up to the LAST segment that
  // matches a known appName. To simplify, we assume that
  // the format is app_tool where app contains no underscores after
  // sanitization (dashes become underscores).
  
  // Better approach: keep a registry of the generated flat tools
  // For now, we return null and use an external registry
  return null
}

/**
 * Registry of flat tools for the inverse mapping.
 * It is built when the tools are generated and used on execution.
 */
export class FlatToolRegistry {
  private flatToOriginal: Map<string, { appId: string; appName: string; toolName: string }> = new Map()
  
  register(flatName: string, appId: string, appName: string, toolName: string): void {
    this.flatToOriginal.set(flatName, { appId, appName, toolName })
  }
  
  resolve(flatName: string): { appId: string; appName: string; toolName: string } | null {
    return this.flatToOriginal.get(flatName) || null
  }
  
  has(flatName: string): boolean {
    return this.flatToOriginal.has(flatName)
  }
  
  clear(): void {
    this.flatToOriginal.clear()
  }
}
