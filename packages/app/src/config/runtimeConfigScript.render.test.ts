import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterAll, describe, expect, it } from "vitest"

const script = resolve(process.cwd(), "docker/20-runtime-config.sh")
const dir = mkdtempSync(join(tmpdir(), "teros-runtime-config-"))

function writeConfig(env: Record<string, string>): Record<string, string> {
  const out = join(dir, "config.js")
  execFileSync("sh", [script], {
    env: { PATH: process.env.PATH ?? "", TEROS_CONFIG_OUT: out, ...env } as unknown as NodeJS.ProcessEnv,
    stdio: "ignore",
  })
  const sandbox: { window: { __TEROS_CONFIG__?: Record<string, string> } } = { window: {} }
  new Function("window", readFileSync(out, "utf8"))(sandbox.window)
  return sandbox.window.__TEROS_CONFIG__ ?? {}
}

afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe("frontend container runtime config", () => {
  it("writes the edition from TEROS_EDITION", () => {
    expect(writeConfig({ TEROS_EDITION: "cloud" }).edition).toBe("cloud")
    expect(writeConfig({ TEROS_EDITION: " Cloud " }).edition).toBe("cloud")
    expect(writeConfig({ TEROS_EDITION: "self-hosted" }).edition).toBe("self-hosted")
    expect(writeConfig({ TEROS_EDITION: "oss" }).edition).toBe("self-hosted")
  })

  it("leaves the edition empty when unset or unknown, and keeps the URLs", () => {
    const config = writeConfig({
      TEROS_BACKEND_URL: "https://b.example",
      TEROS_WS_URL: "wss://b.example/ws",
    })
    expect(config).toEqual({
      backendUrl: "https://b.example",
      wsUrl: "wss://b.example/ws",
      edition: "",
    })
    expect(writeConfig({ TEROS_EDITION: "production" }).edition).toBe("")
  })
})

const HEAD = [
  '<html lang="es">',
  '<script type="application/ld+json">',
  '{"url": "https://os.teros.ai", "aggregateRating": {"ratingValue": "5.0"}}',
  '</script>',
  '<link rel="canonical" href="https://os.teros.ai" />',
  '<meta name="description" content="Teros - Plataforma de asistentes IA personalizables con capacidades avanzadas. Automatiza tareas, gestiona proyectos y potencia tu productividad con IA." />',
  '<meta property="og:url" content="https://os.teros.ai" />',
  '<meta property="og:image" content="https://os.teros.ai/icon-512.png" />',
  '<meta property="og:locale" content="es_ES" />',
].join("\n")

function pageDir(env: Record<string, string>): string {
  const html = mkdtempSync(join(tmpdir(), "teros-html-"))
  mkdirSync(html, { recursive: true })
  writeFileSync(join(html, "index.html"), HEAD)
  writeFileSync(join(html, "robots.txt"), "User-agent: *\nAllow: /\n")
  writeFileSync(join(html, "sitemap.xml"), "<urlset>https://os.teros.ai/</urlset>")
  execFileSync("sh", [script], {
    env: { PATH: process.env.PATH ?? "", TEROS_CONFIG_OUT: join(html, "config.js"), ...env } as unknown as NodeJS.ProcessEnv,
    stdio: "ignore",
  })
  return html
}

describe("frontend container page head", () => {
  it("self-hosted does not claim to be the cloud and asks search engines to stay away", () => {
    const html = pageDir({ TEROS_EDITION: "self-hosted" })
    const index = readFileSync(join(html, "index.html"), "utf8")
    expect(index).not.toContain("os.teros.ai")
    expect(index).not.toContain("Plataforma")
    expect(index).not.toContain("aggregateRating")
    expect(index).toContain('<html lang="en">')
    expect(index).toContain("/icon-512.png")
    expect(index).toContain("en_US")
    expect(readFileSync(join(html, "robots.txt"), "utf8")).toContain("Disallow: /")
    expect(existsSync(join(html, "sitemap.xml"))).toBe(false)
    rmSync(html, { recursive: true, force: true })
  })

  it("the cloud and an unset edition keep every file exactly as built", () => {
    for (const env of [{ TEROS_EDITION: "cloud" }, {}] as Record<string, string>[]) {
      const html = pageDir(env)
      expect(readFileSync(join(html, "index.html"), "utf8")).toBe(HEAD)
      expect(readFileSync(join(html, "robots.txt"), "utf8")).toContain("Allow: /")
      expect(existsSync(join(html, "sitemap.xml"))).toBe(true)
      rmSync(html, { recursive: true, force: true })
    }
  })
})
