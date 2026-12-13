import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { extname, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import WebSocket, { WebSocketServer } from 'ws'
import type { Deck } from '../src/domain/decks.ts'
import { compactDuelReplay } from '../src/domain/replays.ts'
import { AccountError, AccountStore, type Account } from './accounts.ts'
import { OnlineRooms } from './rooms.ts'
import { SupabaseIntegration } from './supabase.ts'

interface ServerOptions {
  staticRoot?: string | null
  resolveDeck?: (deck: Deck) => Promise<Deck>
  turnDurationMs?: number
  databasePath?: string
}

interface DuelServer {
  httpServer: Server
  websocketServer: WebSocketServer
  rooms: OnlineRooms
  listen: (port?: number, host?: string) => Promise<number>
  close: () => Promise<void>
}

const mimeTypes: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
}

class HttpApiError extends Error {
  readonly statusCode: number

  constructor(
    message: string,
    statusCode: number,
  ) {
    super(message)
    this.statusCode = statusCode
  }
}

function consumeAuthAttempt(
  request: import('node:http').IncomingMessage,
  authRateLimit: Map<string, { count: number; resetAt: number }>,
): void {
  const now = Date.now()
  const key = request.socket.remoteAddress ?? 'unknown'
  let entry = authRateLimit.get(key)
  if (!entry || entry.resetAt <= now) {
    entry = { count: 0, resetAt: now + 15 * 60 * 1000 }
    authRateLimit.set(key, entry)
  }
  if (entry.count >= 10) {
    throw new HttpApiError('Too many account attempts. Try again in 15 minutes.', 429)
  }
  entry.count += 1
  if (authRateLimit.size > 10_000) {
    for (const [address, attempt] of authRateLimit) {
      if (attempt.resetAt <= now) authRateLimit.delete(address)
    }
    if (authRateLimit.size > 10_000) {
      const oldest = authRateLimit.keys().next().value
      if (oldest) authRateLimit.delete(oldest)
    }
  }
}

function sendJson(
  response: import('node:http').ServerResponse,
  statusCode: number,
  value: unknown,
): void {
  response.writeHead(statusCode, {
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
  })
  response.end(JSON.stringify(value))
}

async function readJsonBody(
  request: import('node:http').IncomingMessage,
  maxBytes = 8 * 1024,
): Promise<Record<string, unknown>> {
  if (!request.headers['content-type']?.toLowerCase().startsWith('application/json')) {
    throw new HttpApiError('Send a JSON request body.', 415)
  }
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > maxBytes) throw new HttpApiError('The request body is too large.', 413)
    chunks.push(buffer)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new HttpApiError('The request body contains invalid JSON.', 400)
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpApiError('The request body must be a JSON object.', 400)
  }
  return parsed as Record<string, unknown>
}

function getSessionToken(request: import('node:http').IncomingMessage): string | null {
  const cookie = request.headers.cookie
  if (!cookie) return null
  const match = /(?:^|;\s*)aegis_session=([A-Za-z0-9_-]{43})(?:;|$)/.exec(cookie)
  return match?.[1] ?? null
}

function getSupabaseAccessToken(request: import('node:http').IncomingMessage): string | null {
  const authorization = request.headers.authorization
  if (authorization?.startsWith('Bearer ')) return authorization.slice(7)
  try {
    const url = new URL(request.url ?? '/', 'http://localhost')
    const queryToken = url.searchParams.get('access_token')
    if (queryToken) return queryToken
  } catch {
    return null
  }
  const protocols = request.headers['sec-websocket-protocol']
  if (typeof protocols === 'string') {
    const match = protocols
      .split(',')
      .map((protocol) => protocol.trim())
      .find((protocol) => protocol.startsWith('supabase.'))
    if (match) return match.slice('supabase.'.length)
  }
  return null
}

function setSessionCookie(
  response: import('node:http').ServerResponse,
  token: string | null,
): void {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : ''
  const value = token
    ? `aegis_session=${token}; Path=/; Max-Age=2592000; HttpOnly; SameSite=Lax${secure}`
    : `aegis_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure}`
  response.setHeader('Set-Cookie', value)
}

function verifyRequestOrigin(request: import('node:http').IncomingMessage): void {
  const origin = request.headers.origin
  if (!origin) return
  try {
    const parsed = new URL(origin)
    if (
      (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
      parsed.host !== request.headers.host
    ) {
      throw new HttpApiError('Cross-origin account requests are not allowed.', 403)
    }
  } catch (error) {
    if (error instanceof HttpApiError) throw error
    throw new HttpApiError('The request origin is invalid.', 403)
  }
}

async function handleAccountRequest(
  request: import('node:http').IncomingMessage,
  response: import('node:http').ServerResponse,
  accounts: AccountStore,
  authRateLimit: Map<string, { count: number; resetAt: number }>,
): Promise<void> {
  const pathname = new URL(request.url ?? '/', 'http://localhost').pathname
  try {
    if (pathname === '/api/leaderboard' && request.method === 'GET') {
      sendJson(response, 200, { entries: accounts.listLeaderboard() })
      return
    }

    if (pathname === '/api/account/register' && request.method === 'POST') {
      verifyRequestOrigin(request)
      consumeAuthAttempt(request, authRateLimit)
      const body = await readJsonBody(request)
      try {
        const { account, token } = await accounts.register(body.username, body.password)
        setSessionCookie(response, token)
        sendJson(response, 201, { account })
      } catch (error) {
        if (error instanceof AccountError) throw new HttpApiError(error.message, error.statusCode)
        throw error
      }
      return
    }

    if (pathname === '/api/account/login' && request.method === 'POST') {
      verifyRequestOrigin(request)
      consumeAuthAttempt(request, authRateLimit)
      const body = await readJsonBody(request)
      try {
        const { account, token } = await accounts.login(body.username, body.password)
        setSessionCookie(response, token)
        sendJson(response, 200, { account })
      } catch (error) {
        if (error instanceof AccountError) throw new HttpApiError(error.message, error.statusCode)
        throw error
      }
      return
    }

    if (pathname === '/api/account/me' && request.method === 'GET') {
      const account: Account | null = accounts.getAccount(getSessionToken(request))
      sendJson(response, account ? 200 : 401, account ? { account } : { message: 'Not signed in.' })
      return
    }

    if (pathname === '/api/account/decks' && request.method === 'GET') {
      const account = accounts.getAccount(getSessionToken(request))
      if (!account) throw new HttpApiError('Sign in before syncing decks.', 401)
      sendJson(response, 200, { decks: accounts.listDecks(account.id) })
      return
    }

    if (pathname === '/api/account/decks' && request.method === 'POST') {
      verifyRequestOrigin(request)
      const account = accounts.getAccount(getSessionToken(request))
      if (!account) throw new HttpApiError('Sign in before syncing decks.', 401)
      const body = await readJsonBody(request, 256 * 1024)
      sendJson(response, 200, { decks: accounts.saveDecks(account.id, body.decks) })
      return
    }

    if (pathname === '/api/account/matches' && request.method === 'GET') {
      const account = accounts.getAccount(getSessionToken(request))
      if (!account) throw new HttpApiError('Sign in before syncing match history.', 401)
      sendJson(response, 200, { matches: accounts.listMatches(account.id) })
      return
    }

    if (pathname === '/api/account/matches' && request.method === 'POST') {
      verifyRequestOrigin(request)
      const account = accounts.getAccount(getSessionToken(request))
      if (!account) throw new HttpApiError('Sign in before syncing match history.', 401)
      const body = await readJsonBody(request, 32 * 1024)
      sendJson(response, 200, { matches: accounts.saveMatches(account.id, body.matches) })
      return
    }

    if (pathname === '/api/account/replays' && request.method === 'GET') {
      const account = accounts.getAccount(getSessionToken(request))
      if (!account) throw new HttpApiError('Sign in before syncing replays.', 401)
      const replays = accounts.listReplays(account.id).map(compactDuelReplay)
      sendJson(response, 200, { replays })
      return
    }

    if (pathname === '/api/account/replays' && request.method === 'POST') {
      verifyRequestOrigin(request)
      const account = accounts.getAccount(getSessionToken(request))
      if (!account) throw new HttpApiError('Sign in before syncing replays.', 401)
      const body = await readJsonBody(request, 1024 * 1024)
      try {
        const replays = accounts.saveReplays(account.id, body.replays).map(compactDuelReplay)
        sendJson(response, 200, { replays })
      } catch (error) {
        if (error instanceof AccountError) throw new HttpApiError(error.message, error.statusCode)
        throw error
      }
      return
    }

    if (pathname === '/api/account/logout' && request.method === 'POST') {
      verifyRequestOrigin(request)
      accounts.logout(getSessionToken(request))
      setSessionCookie(response, null)
      response.writeHead(204, { 'Cache-Control': 'no-store' }).end()
      return
    }

    sendJson(response, 404, { message: 'Account endpoint not found.' })
  } catch (error) {
    const statusCode = error instanceof HttpApiError ? error.statusCode : 500
    const message = error instanceof Error ? error.message : 'The account request failed.'
    if (statusCode === 500) console.error('Account API request failed:', error)
    sendJson(response, statusCode, { message })
  }
}

async function serveStatic(
  root: string | null,
  requestPath: string,
  response: import('node:http').ServerResponse,
): Promise<void> {
  if (!root) {
    response.writeHead(404).end('Not found')
    return
  }

  let pathname: string
  try {
    pathname = decodeURIComponent(new URL(requestPath, 'http://localhost').pathname)
  } catch {
    response.writeHead(400).end('Invalid URL')
    return
  }

  const requestedPath = resolve(root, `.${pathname}`)
  const relativePath = relative(root, requestedPath)
  if (relativePath.startsWith('..') || relativePath.startsWith('/')) {
    response.writeHead(403).end('Forbidden')
    return
  }

  let filePath = requestedPath
  try {
    const fileInfo = await stat(filePath)
    if (fileInfo.isDirectory()) filePath = resolve(filePath, 'index.html')
  } catch {
    if (extname(pathname)) {
      response.writeHead(404).end('Not found')
      return
    }
    filePath = resolve(root, 'index.html')
  }

  try {
    const fileInfo = await stat(filePath)
    if (!fileInfo.isFile()) {
      response.writeHead(404).end('Not found')
      return
    }
  } catch {
    response.writeHead(404).end('Not found')
    return
  }

  response.writeHead(200, {
    'Content-Length': (await stat(filePath)).size,
    'Content-Type': mimeTypes[extname(filePath)] ?? 'application/octet-stream',
    'X-Content-Type-Options': 'nosniff',
  })
  const stream = createReadStream(filePath)
  stream.on('error', () => {
    if (!response.headersSent) response.writeHead(500)
    response.end('Could not read the requested file.')
  })
  stream.pipe(response)
}

export function createDuelServer(options: ServerOptions = {}): DuelServer {
  const staticRoot = options.staticRoot === undefined
    ? resolve(process.cwd(), 'dist')
    : options.staticRoot
  const supabase = new SupabaseIntegration()
  const accounts = new AccountStore(
    options.databasePath ?? process.env.AEGIS_DATABASE_PATH ?? resolve(process.cwd(), 'data/aegis.sqlite'),
  )
  const authRateLimit = new Map<string, { count: number; resetAt: number }>()
  const rooms = new OnlineRooms(
    options.resolveDeck,
    options.turnDurationMs,
    (accountId, match) => {
      if (supabase.configured) {
        void supabase.recordVerifiedMatch(accountId, match).catch((error) => {
          console.error('Could not persist the verified Supabase match:', error)
        })
      } else {
        accounts.recordOnlineMatch(accountId, match)
      }
    },
  )
  const websocketServer = new WebSocketServer({ noServer: true, maxPayload: 512 * 1024 })
  const httpServer = createServer((request, response) => {
    if (
      request.url?.startsWith('/api/account/') ||
      request.url === '/api/leaderboard'
    ) {
      void handleAccountRequest(request, response, accounts, authRateLimit)
      return
    }
    if (request.method === 'GET' && request.url === '/healthz') {
      response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      response.end(JSON.stringify({ status: 'ok' }))
      return
    }
    if (request.method !== 'GET' || !request.url) {
      response.writeHead(405).end('Method not allowed')
      return
    }
    void serveStatic(staticRoot, request.url, response)
  })

  httpServer.on('upgrade', (request, socket, head) => {
    let pathname: string
    try {
      pathname = new URL(request.url ?? '/', 'http://localhost').pathname
    } catch {
      socket.destroy()
      return
    }
    if (pathname !== '/ws') {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n')
      socket.destroy()
      return
    }

    const allowedOrigins = (process.env.ALLOWED_ORIGINS ?? '')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean)
    const origin = request.headers.origin
    if (origin && allowedOrigins.length > 0 && !allowedOrigins.includes(origin)) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
      socket.destroy()
      return
    }

    websocketServer.handleUpgrade(request, socket, head, (client) => {
      websocketServer.emit('connection', client, request)
    })
  })

  websocketServer.on('connection', (client: WebSocket, request) => {
    void (async () => {
      try {
        const supabaseIdentity = await supabase.verifyAccessToken(getSupabaseAccessToken(request))
        const account = supabaseIdentity ?? accounts.getAccount(getSessionToken(request))
        rooms.setSocketIdentity(
          client,
          account ? {
            id: account.id,
            username: account.username,
            ...('rating' in account ? { rating: account.rating } : {}),
          } : null,
        )
        client.on('message', (message) => {
          void rooms.handleMessage(client, message)
        })
        client.on('close', () => rooms.handleDisconnect(client))
      } catch (error) {
        console.error('Could not authenticate the online session:', error)
        client.close(1011, 'Could not authenticate this connection.')
      }
    })()
  })

  return {
    httpServer,
    websocketServer,
    rooms,
    listen(port = Number(process.env.PORT ?? 3001), host = process.env.HOST ?? '0.0.0.0') {
      return new Promise<number>((resolveListen, rejectListen) => {
        httpServer.once('error', rejectListen)
        httpServer.listen(port, host, () => {
          httpServer.off('error', rejectListen)
          const address = httpServer.address()
          if (!address || typeof address === 'string') {
            rejectListen(new Error('The duel server did not bind to a TCP port.'))
            return
          }
          resolveListen(address.port)
        })
      })
    },
    async close() {
      rooms.dispose()
      accounts.close()
      for (const client of websocketServer.clients) client.terminate()
      await new Promise<void>((resolveClose) => websocketServer.close(() => resolveClose()))
      await new Promise<void>((resolveClose, rejectClose) => {
        httpServer.close((error) => error ? rejectClose(error) : resolveClose())
      })
    },
  }
}

function isMainModule(): boolean {
  return process.argv[1] !== undefined &&
    fileURLToPath(import.meta.url) === resolve(process.argv[1])
}

if (isMainModule()) {
  const server = createDuelServer()
  const port = await server.listen()
  console.info(`Aegis Arena server listening on port ${port}.`)
}
