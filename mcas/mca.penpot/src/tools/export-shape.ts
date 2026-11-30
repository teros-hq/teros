/**
 * penpot-export-shape — wrapper of `export_shape`.
 *
 * The upstream tool answers with an MCP `image` content item (base64 PNG) or, for
 * SVG, the SVG source as text. Neither is usable as-is by an agent — and a local
 * filesystem path would be meaningless (the MCA runs in a container, and the
 * hosted Penpot server has no filesystem access at all). So we persist the asset
 * into the platform object store and hand back the permanent URL plus an
 * attachment, which is the platform rule for media output.
 */

import type { ToolConfig, ToolContext } from "@teros/mca-sdk"
import { PenpotError } from "../lib/errors"
import {
  assertToolAvailable,
  callMcpTool,
  requireMcpCredentials,
  requireString,
} from "./_mcp-helpers"

const VERSION = "1.0.0"

/** Arguments for penpot-export-shape. */
export interface PenpotExportShapeArgs {
  shapeId: string
  format?: "png" | "svg"
  mode?: "shape" | "fill"
}

export const penpotExportShapeTool: ToolConfig<PenpotExportShapeArgs, unknown> = {
  description:
    "Render a shape from the open Penpot file to a PNG or SVG image and return it as a permanent URL plus an attachment, so you can look at what the design actually looks like. " +
    '`shapeId` accepts a real shape id, or the special values "page" (the whole current page) and "selection" (the shape the user has selected — handy when you do not know ids yet). ' +
    '`format` is "png" (default) or "svg"; `mode` is "shape" (the shape as drawn, default) or "fill" (the raw image used as the shape fill, PNG only). ' +
    "Only works while the user has the file open in Penpot with the MCP plugin connected — otherwise it fails with PLUGIN_NOT_CONNECTED. " +
    "Note: the hosted server cannot write to a local path (no filesystem access); the asset always comes back through the object store.",
  parameters: {
    type: "object",
    properties: {
      shapeId: {
        type: "string",
        description:
          'Shape id, or the special values "page" (entire current page) and "selection" (first selected shape).',
      },
      format: {
        type: "string",
        enum: ["png", "svg"],
        description: 'Output format. Defaults to "png".',
      },
      mode: {
        type: "string",
        enum: ["shape", "fill"],
        description:
          'Export the shape as drawn ("shape", default) or its raw image fill ("fill", PNG only).',
      },
    },
    required: ["shapeId"],
  },
  annotations: {
    version: VERSION,
    stability: "stable",
    readOnlyHint: true,
    openWorldHint: true,
    summary: "Export a shape from the open Penpot file as PNG or SVG.",
    group: "Design reading",
  },
  handler: async (args: PenpotExportShapeArgs, context: ToolContext) => {
    const shapeId = requireString("shapeId", args.shapeId)
    const format = args.format === "svg" ? "svg" : "png"
    const mode = args.mode === "fill" ? "fill" : "shape"
    if (mode === "fill" && format === "svg") {
      throw new PenpotError(
        "BAD_REQUEST",
        'mode "fill" only supports format "png" — Penpot cannot export an image fill as SVG.',
      )
    }

    const creds = await requireMcpCredentials(context)
    await assertToolAvailable(creds, "export_shape")

    const result = await callMcpTool(creds, "export_shape", { shapeId, format, mode })
    const filename = sanitizeFilename(`penpot-${shapeId}-${mode}.${format}`)

    // PNG — the server answers with an `image` content item carrying base64 data.
    const imageItem = result.content.find(
      (c) => c.type === "image" && typeof c.data === "string" && (c.data as string).length > 0,
    )
    if (imageItem) {
      const bytes = Buffer.from(imageItem.data as string, "base64")
      const mime = typeof imageItem.mimeType === "string" ? imageItem.mimeType : "image/png"
      return await persistAndDescribe(context, bytes, mime, filename, {
        shapeId,
        format,
        mode,
      })
    }

    // SVG — the server answers with the SVG source as text.
    const svgSource = result.text.trim()
    if (format === "svg" && svgSource.length > 0) {
      return await persistAndDescribe(
        context,
        Buffer.from(svgSource, "utf8"),
        "image/svg+xml",
        filename,
        {
          shapeId,
          format,
          mode,
          svgSource,
        },
      )
    }

    throw new PenpotError(
      "UPSTREAM_ERROR",
      `export_shape returned no image payload for shape "${shapeId}" (format ${format}).`,
      'Check the shape id — use penpot-execute-code to list shape ids on the current page, or pass "page".',
    )
  },
}

/**
 * Store the exported bytes in the platform object store and build the tool
 * result. The URL is permanent (unlike the upstream payload), and the
 * attachment lets the UI show the image inline.
 */
async function persistAndDescribe(
  context: ToolContext,
  bytes: Buffer,
  mime: string,
  filename: string,
  meta: Record<string, unknown> & { shapeId: string; format: string; mode: string },
): Promise<unknown> {
  const put = await context.objects.put(bytes, mime, {
    source: "penpot",
    shapeId: meta.shapeId,
    format: meta.format,
    mode: meta.mode,
    bytes: String(bytes.length),
  })

  if (!put.success) {
    // The export itself worked — do not throw the pixels away because the object
    // store hiccuped. Report the failure and hand back what we have.
    console.error(
      `[mca.penpot] object store put failed for ${filename}: ${put.error ?? "unknown error"}`,
    )
    return {
      shapeId: meta.shapeId,
      format: meta.format,
      mode: meta.mode,
      persisted: false,
      warning: `Export succeeded (${bytes.length} bytes) but storing it failed: ${put.error ?? "unknown error"}`,
      ...(meta.format === "svg" && typeof meta.svgSource === "string"
        ? { svg: meta.svgSource }
        : {}),
    }
  }

  return {
    shapeId: meta.shapeId,
    format: meta.format,
    mode: meta.mode,
    persisted: true,
    url: put.url,
    objectId: put.objectId,
    bytes: bytes.length,
    ...(meta.format === "svg" && typeof meta.svgSource === "string" ? { svg: meta.svgSource } : {}),
    attachments: [{ url: put.url, mime, filename }],
  }
}

/** Keep generated filenames filesystem/URL safe. */
function sanitizeFilename(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 120)
}
