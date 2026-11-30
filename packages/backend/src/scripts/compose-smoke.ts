import WebSocket from 'ws'

type Frame = Record<string, any>

const url = process.env.SMOKE_WS_URL || 'ws://localhost:3000/ws'
const email = process.env.SMOKE_EMAIL || ''
const password = process.env.SMOKE_PASSWORD || ''
const toolTimeoutMs = Number(process.env.SMOKE_TOOL_TIMEOUT_MS || 180_000)

class Client {
  private ws: WebSocket
  private counter = 0
  private pending = new Map<string, { resolve: (v: any) => void; reject: (e: Error) => void }>()
  private authWaiter?: { resolve: (v: any) => void; reject: (e: Error) => void }

  constructor(ws: WebSocket) {
    this.ws = ws
    ws.on('message', (raw) => this.onFrame(JSON.parse(String(raw)) as Frame))
  }

  static open(target: string): Promise<Client> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(target)
      ws.once('open', () => resolve(new Client(ws)))
      ws.once('error', reject)
    })
  }

  private onFrame(frame: Frame): void {
    if (frame.type === 'auth_success') return this.authWaiter?.resolve(frame)
    if (frame.type === 'auth_error') return this.authWaiter?.reject(new Error(String(frame.error)))
    const waiter = frame.requestId ? this.pending.get(frame.requestId) : undefined
    if (!waiter) return
    this.pending.delete(frame.requestId)
    if (frame.type === 'error') {
      const detail = frame.data ?? { code: frame.code, message: frame.message }
      waiter.reject(new Error(`${detail.code ?? 'ERROR'}: ${detail.message ?? JSON.stringify(detail)}`))
    } else {
      waiter.resolve(frame.data)
    }
  }

  login(user: string, secret: string): Promise<any> {
    return new Promise((resolve, reject) => {
      this.authWaiter = { resolve, reject }
      this.ws.send(JSON.stringify({ type: 'auth', method: 'credentials', email: user, password: secret }))
    })
  }

  request<T = any>(action: string, data: Record<string, unknown>, timeoutMs = 30_000): Promise<T> {
    const requestId = `smoke_${++this.counter}`
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId)
        reject(new Error(`${action} timed out after ${timeoutMs}ms`))
      }, timeoutMs)
      this.pending.set(requestId, {
        resolve: (v) => {
          clearTimeout(timer)
          resolve(v)
        },
        reject: (e) => {
          clearTimeout(timer)
          reject(e)
        },
      })
      this.ws.send(JSON.stringify({ type: 'request', requestId, action, data }))
    })
  }

  close(): void {
    this.ws.close()
  }
}

async function appFor(client: Client, workspaceId: string, mcaId: string): Promise<string> {
  const listed = await client.request<any>('workspace.list-apps', { workspaceId })
  const apps: any[] = listed?.apps ?? listed ?? []
  const found = apps.find((a) => a.mcaId === mcaId)
  if (found) return found.appId
  const installed = await client.request<any>('workspace.install-app', { workspaceId, mcaId })
  return installed?.app?.appId ?? installed?.appId
}

async function runTool(
  client: Client,
  label: string,
  appId: string,
  tool: string,
  input: Record<string, unknown>,
  check: (result: unknown) => boolean,
): Promise<boolean> {
  const started = Date.now()
  try {
    const res = await client.request<any>('app.execute-tool', { appId, tool, input }, toolTimeoutMs)
    const text = typeof res?.result === 'string' ? res.result : JSON.stringify(res?.result)
    const ok = res?.success === true && check(res.result)
    console.log(`${ok ? 'PASS' : 'FAIL'} ${label} (${Date.now() - started} ms): ${String(text).slice(0, 300)}`)
    return ok
  } catch (error: any) {
    console.log(`FAIL ${label} (${Date.now() - started} ms): ${error.message}`)
    return false
  }
}

async function main(): Promise<void> {
  if (!email || !password) throw new Error('SMOKE_EMAIL and SMOKE_PASSWORD are required')
  const client = await Client.open(url)
  await client.login(email, password)
  const listed = await client.request<any>('workspace.list', {})
  const workspaces: any[] = listed?.workspaces ?? listed ?? []
  const workspace = workspaces[0]
  if (!workspace) throw new Error('the user has no workspace')
  const workspaceId: string = workspace.workspaceId ?? workspace.id
  console.log(`workspace ${workspaceId}`)

  const marker = `teros-smoke-${Date.now()}`
  const datetime = await appFor(client, workspaceId, 'mca.teros.datetime')
  const bash = await appFor(client, workspaceId, 'mca.teros.bash')
  const files = await appFor(client, workspaceId, 'mca.teros.filesystem')

  const results = [
    await runTool(client, 'datetime get-current', datetime, 'get-current', { timezone: 'UTC' }, (r) =>
      /\d{4}-\d{2}-\d{2}/.test(JSON.stringify(r)),
    ),
    await runTool(client, 'bash echo', bash, 'bash', { command: `echo ${marker}`, description: 'smoke echo' }, (r) =>
      JSON.stringify(r).includes(marker),
    ),
    await runTool(
      client,
      'filesystem create-file',
      files,
      'create-file',
      { filePath: `/workspace/${marker}.txt`, content: marker },
      () => true,
    ),
    await runTool(client, 'filesystem read-file', files, 'read-file', { filePath: `/workspace/${marker}.txt` }, (r) =>
      JSON.stringify(r).includes(marker),
    ),
  ]
  client.close()
  const passed = results.filter(Boolean).length
  console.log(`${passed}/${results.length} tool calls returned a result`)
  process.exit(passed === results.length ? 0 : 1)
}

main().catch((error) => {
  console.error(`SMOKE ERROR: ${error.message}`)
  process.exit(1)
})
