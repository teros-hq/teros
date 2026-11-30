export interface HandOverStep {
  kind: "outside" | "secret"
  prompt: string
  links: string[]
  codes: string[]
}

const squash = (text: string) => text.replace(/\s+/g, " ").trim()

export function handOverStillShown(lines: string[], step: HandOverStep, bottomRows = 12): boolean {
  const rows = lines.map((l) => l.replace(/\s+$/, "")).filter((l) => l.trim() !== "").slice(-bottomRows)
  const joined = rows.join("")
  const spaced = squash(rows.join(" "))
  if (step.codes.some((code) => code && spaced.includes(code))) return true
  if (step.links.some((link) => link && joined.includes(link))) return true
  const prompt = squash(step.prompt)
  return !!prompt && spaced.includes(prompt)
}
