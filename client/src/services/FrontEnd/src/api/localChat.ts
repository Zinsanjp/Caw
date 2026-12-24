export const LOCAL_CHAT_ENABLED =
  import.meta.env.VITE_LOCAL_CHAT_ENABLED === 'true'

export const LOCAL_CHAT_API_BASE = (
  (import.meta.env.VITE_LOCAL_CHAT_API_BASE as string | undefined)?.trim() ||
  '/api/local-chat'
).replace(/\/+$/, '')

export interface LocalChatRoom {
  id: string
  slug: string
  name: string
  description: string
  isReadOnly: boolean
  slowModeSeconds: number
  visibility: 'PUBLIC' | 'APPROVAL' | 'INVITE_ONLY' | 'TOKEN_GATED'
  createdByTokenId: number
  createdByUsername: string
  createdAt: string
  updatedAt: string
  deletedAt: string | null
  lastMessageAt?: string | null
}

export interface LocalChatMessage {
  id: string
  roomId: string
  authorTokenId: number
  authorUsername: string
  authorDisplayName: string | null
  authorAvatar: string | null
  body: string
  replyToId: string | null
  originNodeId: string
  originSeq: number
  createdAt: string
  deletedAt: string | null
}

export interface LocalChatUser {
  tokenId: number
  username: string
  displayName: string | null
  avatar: string | null
  isAdmin: boolean
}

export interface LocalChatBan {
  id: string
  roomId: string | null
  targetTokenId: number
  reason: string
  expiresAt: string | null
  createdByTokenId: number
  createdAt: string
  revokedAt: string | null
}

export type LocalChatWsEvent =
  | { type: 'subscribed'; roomId: string }
  | { type: 'authenticated'; tokenId: number }
  | { type: 'room_upsert'; room: LocalChatRoom }
  | { type: 'room_delete'; roomId: string; deletedAt: string }
  | { type: 'message_create'; message: LocalChatMessage }
  | { type: 'message_delete'; roomId: string; messageId: string; deletedAt: string }
  | { type: 'banned'; roomId: string | null; reason: string; expiresAt: string | null }
  | { type: 'error'; message: string }
  | { type: 'pong' }

function authHeaders(sessionToken: string | null, activeTokenId?: number | null): HeadersInit {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  }
  if (sessionToken) {
    headers['x-session-token'] = sessionToken
  }
  if (typeof activeTokenId === 'number' && Number.isInteger(activeTokenId) && activeTokenId > 0) {
    headers['x-caw-token-id'] = String(activeTokenId)
  }
  return headers
}

async function parseJsonOrThrow<T>(res: Response): Promise<T> {
  let body: any = null
  try {
    body = await res.json()
  } catch {
    body = null
  }
  if (!res.ok) {
    const err = new Error(body?.error || `Request failed (${res.status})`) as Error & { status?: number }
    err.status = res.status
    throw err
  }
  return body as T
}

export async function fetchLocalChatHealth(): Promise<{ peerOrigins: string[] }> {
  const res = await fetch(`${LOCAL_CHAT_API_BASE}/health`, {
    credentials: 'include',
    cache: 'no-store',
  })
  const data = await parseJsonOrThrow<{ peerOrigins?: unknown }>(res)
  const peerOrigins = Array.isArray(data?.peerOrigins)
    ? data.peerOrigins.filter((v): v is string => typeof v === 'string' && v.trim() !== '')
    : []
  return { peerOrigins }
}

export async function fetchLocalChatMe(
  sessionToken: string | null,
  activeTokenId?: number | null,
): Promise<LocalChatUser | null> {
  const res = await fetch(`${LOCAL_CHAT_API_BASE}/me`, {
    credentials: 'include',
    cache: 'no-store',
    headers: authHeaders(sessionToken, activeTokenId),
  })
  if (res.status === 401 || res.status === 403) return null
  const data = await parseJsonOrThrow<{ authenticated?: boolean; user?: LocalChatUser }>(res)
  if (data.authenticated === false || !data.user) return null
  return data.user
}

export async function fetchLocalChatRooms(
  sessionToken: string | null = null,
  activeTokenId?: number | null,
): Promise<LocalChatRoom[]> {
  const res = await fetch(`${LOCAL_CHAT_API_BASE}/rooms`, {
    credentials: 'include',
    cache: 'no-store',
    headers: authHeaders(sessionToken, activeTokenId),
  })
  const data = await parseJsonOrThrow<{ rooms: LocalChatRoom[] }>(res)
  return data.rooms
}

export async function createLocalChatRoom(
  sessionToken: string | null,
  input: {
    slug?: string
    name: string
    description?: string
    isReadOnly?: boolean
    slowModeSeconds?: number
  },
  activeTokenId?: number | null,
): Promise<LocalChatRoom> {
  const res = await fetch(`${LOCAL_CHAT_API_BASE}/rooms`, {
    method: 'POST',
    credentials: 'include',
    headers: authHeaders(sessionToken, activeTokenId),
    body: JSON.stringify(input),
  })
  const data = await parseJsonOrThrow<{ room: LocalChatRoom }>(res)
  return data.room
}

export async function deleteLocalChatRoom(
  sessionToken: string | null,
  roomId: string,
  reason = '',
  activeTokenId?: number | null,
): Promise<void> {
  const res = await fetch(`${LOCAL_CHAT_API_BASE}/rooms/${encodeURIComponent(roomId)}`, {
    method: 'DELETE',
    credentials: 'include',
    headers: authHeaders(sessionToken, activeTokenId),
    body: JSON.stringify({ reason }),
  })
  await parseJsonOrThrow<{ ok: true }>(res)
}

export async function fetchLocalChatMessages(
  roomId: string,
  options: { before?: string; limit?: number } = {},
  sessionToken: string | null = null,
  activeTokenId?: number | null,
): Promise<LocalChatMessage[]> {
  const q = new URLSearchParams()
  if (options.before) q.set('before', options.before)
  q.set('limit', String(options.limit ?? 50))
  const res = await fetch(
    `${LOCAL_CHAT_API_BASE}/rooms/${encodeURIComponent(roomId)}/messages?${q.toString()}`,
    {
      credentials: 'include',
      cache: 'no-store',
      headers: authHeaders(sessionToken, activeTokenId),
    },
  )
  const data = await parseJsonOrThrow<{ messages: LocalChatMessage[] }>(res)
  return data.messages
}

export async function postLocalChatMessage(
  sessionToken: string | null,
  roomId: string,
  body: string,
  replyToId: string | null = null,
  activeTokenId?: number | null,
): Promise<LocalChatMessage> {
  const res = await fetch(`${LOCAL_CHAT_API_BASE}/rooms/${encodeURIComponent(roomId)}/messages`, {
    method: 'POST',
    credentials: 'include',
    headers: authHeaders(sessionToken, activeTokenId),
    body: JSON.stringify({ body, replyToId }),
  })
  const data = await parseJsonOrThrow<{ message: LocalChatMessage }>(res)
  return data.message
}

export async function deleteLocalChatMessage(
  sessionToken: string | null,
  roomId: string,
  messageId: string,
  reason = '',
  activeTokenId?: number | null,
): Promise<void> {
  const res = await fetch(
    `${LOCAL_CHAT_API_BASE}/rooms/${encodeURIComponent(roomId)}/messages/${encodeURIComponent(messageId)}`,
    {
      method: 'DELETE',
      credentials: 'include',
      headers: authHeaders(sessionToken, activeTokenId),
      body: JSON.stringify({ reason }),
    },
  )
  await parseJsonOrThrow<{ ok: true }>(res)
}

export async function fetchLocalChatBans(
  sessionToken: string | null,
  activeTokenId?: number | null,
): Promise<LocalChatBan[]> {
  const res = await fetch(`${LOCAL_CHAT_API_BASE}/mod/bans`, {
    credentials: 'include',
    cache: 'no-store',
    headers: authHeaders(sessionToken, activeTokenId),
  })
  const data = await parseJsonOrThrow<{ bans: LocalChatBan[] }>(res)
  return data.bans
}

export async function revokeLocalChatBan(
  sessionToken: string | null,
  banId: string,
  reason = '',
  activeTokenId?: number | null,
): Promise<void> {
  const res = await fetch(`${LOCAL_CHAT_API_BASE}/mod/bans/${encodeURIComponent(banId)}`, {
    method: 'DELETE',
    credentials: 'include',
    headers: authHeaders(sessionToken, activeTokenId),
    body: JSON.stringify({ reason }),
  })
  await parseJsonOrThrow<{ ok: true }>(res)
}

export async function moderateLocalChatBan(
  sessionToken: string | null,
  input: {
    targetTokenId: number
    roomId?: string | null
    reason?: string
    durationSeconds?: number | null
    action?: 'BAN' | 'KICK'
  },
  activeTokenId?: number | null,
): Promise<void> {
  const res = await fetch(`${LOCAL_CHAT_API_BASE}/mod/bans`, {
    method: 'POST',
    credentials: 'include',
    headers: authHeaders(sessionToken, activeTokenId),
    body: JSON.stringify(input),
  })
  await parseJsonOrThrow<unknown>(res)
}

export function buildLocalChatWsUrl(activeTokenId?: number | null): string {
  const hasTokenId =
    typeof activeTokenId === 'number' && Number.isInteger(activeTokenId) && activeTokenId > 0
  if (/^https?:\/\//i.test(LOCAL_CHAT_API_BASE)) {
    const u = new URL(LOCAL_CHAT_API_BASE)
    u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:'
    u.pathname = `${u.pathname.replace(/\/+$/, '')}/ws`
    u.search = hasTokenId ? `?tokenId=${encodeURIComponent(String(activeTokenId))}` : ''
    return u.toString()
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  const query = hasTokenId ? `?tokenId=${encodeURIComponent(String(activeTokenId))}` : ''
  return `${proto}//${window.location.host}${LOCAL_CHAT_API_BASE}/ws${query}`
}
