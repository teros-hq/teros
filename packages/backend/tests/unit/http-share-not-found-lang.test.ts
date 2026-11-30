import { describe, expect, it } from "bun:test"
import { notFoundPage, sharePageLang } from "../../src/handlers/http-share-handler"

describe("share link 404 page language", () => {
  it("follows the browser's first language: Spanish for es, English otherwise", () => {
    expect(sharePageLang("es-ES,es;q=0.9,en;q=0.8")).toBe("es")
    expect(sharePageLang("en-US,en;q=0.9,es;q=0.8")).toBe("en")
    expect(sharePageLang(undefined)).toBe("en")
  })

  it("keeps the Spanish page as it was and has an English one", () => {
    expect(notFoundPage("es")).toContain("Este enlace ya no está disponible")
    expect(notFoundPage("es")).toContain('<html lang="es">')
    const en = notFoundPage("en")
    expect(en).toContain("This link is no longer available")
    expect(en).toContain('<html lang="en">')
    expect(en).not.toMatch(/[áéíóúñ¿¡]/)
  })
})
