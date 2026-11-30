import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join, relative } from "node:path"
import ts from "typescript"
import { describe, expect, it } from "vitest"
import enUS from "./locales/en-US.json"
import esES from "./locales/es-ES.json"

const APP = join(__dirname, "../..")
const REPO = join(APP, "../..")
const ROOTS = ["src", "app"]
const SKIP_DIRS = new Set(["node_modules", "__tests__", "__harness__", "test", "tests", "pins", "dist", "build"])
const SKIP_FILES = new Set(["src/data/academyCatalog.ts", "app/+html.tsx"])
const ALLOWED_TEXT = new Set(["Español"])
const ENGLISH_TOO = new Set(["dice", "repos", "timeout", "opera", "todo", "mode", "network", "request", "authentication", "oauth", "accessible", "local", "final", "total", "normal", "general", "global", "error", "real", "plan", "radio", "media", "idea", "area", "via"])

type Dict = Record<string, unknown>
const values = (o: unknown, out: string[] = []): string[] => {
  if (typeof o === "string") out.push(o)
  else if (o && typeof o === "object") for (const v of Object.values(o as Dict)) values(v, out)
  return out
}
const words = (s: string) => s.toLowerCase().match(/[a-záéíóúñü]+/g) ?? []
const englishWords = new Set(values(enUS).flatMap(words))
const SPANISH_ONLY = new Set(values(esES).flatMap(words).filter((w) => w.length >= 3 && !englishWords.has(w) && !ENGLISH_TOO.has(w)))
for (const w of ["de", "la", "el", "los", "las", "una", "que", "con", "por", "para", "sin", "del", "tus", "sus", "cada", "horas", "abrir", "nuevo"]) SPANISH_ONLY.add(w)

export function looksSpanish(text: string): boolean {
  const s = text.trim()
  if (!/[a-zA-ZáéíóúñÁÉÍÓÚÑ]/.test(s) || ALLOWED_TEXT.has(s)) return false
  if (/^#[0-9a-f]{3,8}$/i.test(s) || /^[A-Z0-9_]+$/.test(s)) return false
  if (!/\s/.test(s) && /[-.:_/@$]/.test(s)) return false
  if (/^[a-z0-9]+$/.test(s)) return false
  if (/[{};]/.test(s) && /[:;]\s*\S/.test(s) && /\b(function|var|return|syntax|px)\b/.test(s)) return false
  if (/[áéíóúñ¿¡]/i.test(s)) return true
  const all = words(s)
  const es = all.filter((w) => SPANISH_ONLY.has(w))
  return es.length >= 2 || (es.length >= 1 && es.length / all.length >= 0.3)
}

const lookup = (dict: unknown, key: string) =>
  key.split(".").reduce<unknown>((o, p) => (o && typeof o === "object" ? (o as Dict)[p] : undefined), dict)
const englishFor = (key: string) => {
  const v = lookup(enUS, key)
  return typeof v === "string" && !looksSpanish(v)
}

function globToRegex(glob: string) {
  let out = ""
  for (const ch of glob.replace(/\*\*/g, "*")) out += ch === "*" ? ".*" : ch === "?" ? "." : ch.replace(/[.+^${}()|[\]\\]/g, "\\$&")
  return new RegExp(`^${out}(/.*)?$`)
}

function privateOnly(): (path: string) => boolean {
  const file = join(REPO, "publish.allowlist")
  if (!existsSync(file)) return () => false
  const rules: Array<{ keep: boolean; re: RegExp }> = []
  let section = ""
  for (const raw of readFileSync(file, "utf8").split("\n")) {
    const line = raw.replace(/#.*/, "").trim()
    if (!line) continue
    if (line.startsWith("[")) {
      section = line
      continue
    }
    if (section !== "[exclude]") continue
    rules.push(line.startsWith("!") ? { keep: true, re: globToRegex(line.slice(1)) } : { keep: false, re: globToRegex(line) })
  }
  return (path) => {
    let last: { keep: boolean } | null = null
    for (const r of rules) if (r.re.test(path)) last = r
    return !!last && !last.keep
  }
}

function sourceFiles(): string[] {
  const isPrivate = privateOnly()
  const out: string[] = []
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name)
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) walk(p)
      } else if (/\.(tsx?|jsx?)$/.test(e.name) && !/\.(test|spec)\.|\.d\.ts$|\.stories\.|Bundle\.ts$/.test(e.name)) {
        const rel = relative(APP, p)
        if (!SKIP_FILES.has(rel) && !isPrivate(relative(REPO, p))) out.push(p)
      }
    }
  }
  for (const r of ROOTS) walk(join(APP, r))
  return out
}

const calleeName = (call: ts.CallExpression) => {
  const e = call.expression
  return ts.isIdentifier(e) ? e.text : ts.isPropertyAccessExpression(e) ? e.name.text : ""
}
const MATCHERS = new Set(["includes", "startsWith", "endsWith", "match", "test", "replace", "indexOf", "split"])

function exempt(node: ts.Node): boolean {
  const p = node.parent
  if (!p) return false
  if (ts.isImportDeclaration(p) || ts.isExportDeclaration(p) || ts.isLiteralTypeNode(p) || ts.isElementAccessExpression(p)) return true
  if (ts.isPropertyAssignment(p) && p.name === node) return true
  if (ts.isBinaryExpression(p) && [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken].includes(p.operatorToken.kind)) return true
  if (ts.isCallExpression(p) && MATCHERS.has(calleeName(p))) return true
  for (let a: ts.Node | undefined = p, i = 0; a && i < 8; a = a.parent, i++) {
    if (ts.isCallExpression(a) && ts.isPropertyAccessExpression(a.expression) && ts.isIdentifier(a.expression.expression) && a.expression.expression.text === "console") return true
    if (ts.isIfStatement(a) && /locale\s*===\s*["']es["']/.test(a.expression.getText())) return true
  }
  let call: ts.Node | undefined = p
  if (ts.isPropertyAssignment(p) && p.name.getText() === "defaultValue") call = p.parent?.parent
  if (call && ts.isCallExpression(call) && calleeName(call) === "t") {
    const first = call.arguments[0]
    if (first === node) return true
    if (first && ts.isStringLiteral(first)) return englishFor(first.text)
  }
  if (ts.isPropertyAssignment(p) && ts.isObjectLiteralExpression(p.parent)) {
    for (const prop of p.parent.properties) {
      if (prop !== p && ts.isPropertyAssignment(prop) && /Key$/.test(prop.name.getText()) && ts.isStringLiteral(prop.initializer) && englishFor(prop.initializer.text)) return true
    }
  }
  return false
}

function hardCodedSpanish(): string[] {
  const hits: string[] = []
  for (const file of sourceFiles()) {
    const src = readFileSync(file, "utf8")
    const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
    const visit = (node: ts.Node) => {
      let text: string | null = null
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) text = node.text
      else if (ts.isJsxText(node)) text = node.text
      else if (ts.isTemplateExpression(node)) text = [node.head.text, ...node.templateSpans.map((s) => s.literal.text)].join(" ")
      if (text && looksSpanish(text) && !exempt(node)) {
        const { line } = sf.getLineAndCharacterOfPosition(node.getStart())
        hits.push(`${relative(APP, file)}:${line + 1}: ${text.trim().replace(/\s+/g, " ").slice(0, 80)}`)
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }
  return hits
}

const USER_FACING_MANIFEST_FIELDS = new Set(["name", "description", "instructions", "label", "placeholder", "hint", "title"])

describe("one language: no hard-coded Spanish in the app", () => {
  it("every Spanish string of the shipped app goes through i18n, with the Spanish in es-ES", () => {
    expect(hardCodedSpanish()).toEqual([])
  })

  it("the English locale holds no Spanish text", () => {
    const hits: string[] = []
    const walk = (o: unknown, path: string) => {
      if (typeof o === "string") {
        if (/[áéíóúñ¿¡]/i.test(o) || words(o).filter((w) => ["de", "la", "los", "las", "una", "que", "con", "para", "del", "tus"].includes(w)).length >= 2) hits.push(`${path} = ${o.slice(0, 60)}`)
      } else if (o && typeof o === "object") for (const [k, v] of Object.entries(o as Dict)) walk(v, path ? `${path}.${k}` : k)
    }
    walk(enUS, "")
    expect(hits.filter((h) => !h.startsWith("profile.languagePlaceholder"))).toEqual([])
  })

  it("the apps' manifests show English to a person", () => {
    const mcas = join(REPO, "mcas")
    const hits: string[] = []
    if (existsSync(mcas)) {
      for (const dir of readdirSync(mcas)) {
        const file = join(mcas, dir, "manifest.json")
        if (!existsSync(file) || privateOnly()(relative(REPO, file))) continue
        const walk = (o: unknown, path: string, field: string) => {
          if (typeof o === "string") {
            if (USER_FACING_MANIFEST_FIELDS.has(field) && looksSpanish(o)) hits.push(`${dir}${path}`)
          } else if (Array.isArray(o)) o.forEach((v, i) => walk(v, `${path}[${i}]`, field))
          else if (o && typeof o === "object") for (const [k, v] of Object.entries(o as Dict)) walk(v, `${path}.${k}`, k)
        }
        walk(JSON.parse(readFileSync(file, "utf8")), "", "")
      }
    }
    expect(hits).toEqual([])
  })

  it("the detector tells Spanish from English", () => {
    expect(looksSpanish("¿Qué abrimos?")).toBe(true)
    expect(looksSpanish("Abrir launcher")).toBe(true)
    expect(looksSpanish("Nuevo desktop")).toBe(true)
    expect(looksSpanish("Chat con Iria")).toBe(true)
    expect(looksSpanish("cada 2 horas")).toBe(true)
    expect(looksSpanish("Open launcher")).toBe(false)
    expect(looksSpanish("New desktop")).toBe(false)
    expect(looksSpanish("#6358DE")).toBe(false)
    expect(looksSpanish("todo.drop.")).toBe(false)
  })
})
