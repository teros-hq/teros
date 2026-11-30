import { describe, expect, it } from "bun:test"
import { providerUrlProblem } from "../../src/services/provider-url-guard"

const resolveTo = (...addresses: string[]) => async () => addresses

describe("provider URL guard", () => {
  it("self-hosted keeps localhost, LAN and Compose names working", async () => {
    expect(await providerUrlProblem("http://localhost:11434", false, resolveTo("127.0.0.1"))).toBeNull()
    expect(await providerUrlProblem("http://192.168.1.20:8000/v1", false)).toBeNull()
    expect(await providerUrlProblem("http://host.docker.internal:11434", false, resolveTo("172.17.0.1"))).toBeNull()
    expect(await providerUrlProblem("https://api.example.com/v1", false, resolveTo("93.184.216.34"))).toBeNull()
  })

  it("self-hosted refuses cloud metadata addresses", async () => {
    expect(await providerUrlProblem("http://169.254.169.254/latest", false)).toContain("link-local")
    expect(await providerUrlProblem("http://metadata.example/", false, resolveTo("169.254.169.254"))).toContain("link-local")
    expect(await providerUrlProblem("http://[fd00:ec2::254]/", false)).toContain("link-local")
  })

  it("cloud refuses private, loopback and internal names, keeps public ones", async () => {
    expect(await providerUrlProblem("http://127.0.0.1:27017", true)).toContain("private or internal")
    expect(await providerUrlProblem("http://mongodb:27017", true, resolveTo("172.18.0.2"))).toContain("private or internal")
    expect(await providerUrlProblem("http://10.0.0.5/v1", true)).toContain("private or internal")
    expect(await providerUrlProblem("http://[::ffff:127.0.0.1]/", true)).toContain("private or internal")
    expect(await providerUrlProblem("http://[::1]/", true)).toContain("private or internal")
    expect(await providerUrlProblem("http://100.100.1.1/", true)).toContain("private or internal")
    expect(await providerUrlProblem("https://api.example.com/v1", true, resolveTo("93.184.216.34"))).toBeNull()
  })

  it("refuses non-HTTP schemes in every edition", async () => {
    expect(await providerUrlProblem("file:///etc/passwd", false)).toContain("http://")
    expect(await providerUrlProblem("ftp://example.com/", true)).toContain("http://")
  })
})
