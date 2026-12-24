import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link as RouterLink, useParams } from 'react-router-dom'
import { Link, useNavigate } from '~/utils/localizedRouter'
import { useTheme } from '~/hooks/useTheme'
import { useLocale } from '~/i18n/I18nProvider'
import { useAuthStore } from '~/store/authStore'
import { useTokenDataStore } from '~/store/tokenDataStore'
import { useSignInModalStore } from '~/store/signInModalStore'
import { translateTextDetailed, type TranslationResult } from '~/utils/translate'
import {
  buildLocalChatWsUrl,
  createLocalChatRoom,
  deleteLocalChatMessage,
  deleteLocalChatRoom,
  fetchLocalChatBans,
  fetchLocalChatHealth,
  fetchLocalChatMe,
  fetchLocalChatMessages,
  fetchLocalChatRooms,
  LOCAL_CHAT_ENABLED,
  moderateLocalChatBan,
  postLocalChatMessage,
  revokeLocalChatBan,
  type LocalChatBan,
  type LocalChatMessage,
  type LocalChatRoom,
  type LocalChatUser,
  type LocalChatWsEvent,
} from '~/api/localChat'

const URL_PATTERN = /https?:\/\/[^\s<>]+/gi
const TRAILING_PUNCT_PATTERN = /[.,!?;:'"】」』）》\]、。，．！？…]+$/
const CAW_SHARED_PATH_PATTERN = /^(?:\/[a-z]{2}(?:-[a-z]{2})?)?\/(?:caws|users|hashtags|local-chat)(?:\/|$)/i

function splitTrailingUrlPunctuation(raw: string): { url: string; trailing: string } {
  let url = raw
  let trailing = ''

  while (url.length > 0) {
    const punctMatch = url.match(TRAILING_PUNCT_PATTERN)
    if (punctMatch) {
      trailing = punctMatch[0] + trailing
      url = url.slice(0, -punctMatch[0].length)
      continue
    }
    if (url.endsWith(')')) {
      const opens = (url.match(/\(/g) || []).length
      const closes = (url.match(/\)/g) || []).length
      if (closes > opens) {
        trailing = ')' + trailing
        url = url.slice(0, -1)
        continue
      }
    }
    break
  }

  return { url, trailing }
}

function renderMessageWithLinks(
  text: string,
  peerOrigins: Set<string>,
  linkClassName: string,
  peerLinkTitle: string,
): React.ReactNode {
  const nodes: React.ReactNode[] = []
  let lastIndex = 0
  const regex = new RegExp(URL_PATTERN.source, 'gi')
  let match: RegExpExecArray | null

  while ((match = regex.exec(text)) !== null) {
    const start = match.index
    const raw = match[0]
    if (start > lastIndex) {
      nodes.push(text.slice(lastIndex, start))
    }

    const { url, trailing } = splitTrailingUrlPunctuation(raw)
    let parsed: URL | null = null
    try {
      const u = new URL(url)
      if (u.protocol === 'https:' || u.protocol === 'http:') {
        parsed = u
      }
    } catch {
      parsed = null
    }

    if (!parsed) {
      nodes.push(raw)
    } else {
      const isSameOrigin =
        typeof window !== 'undefined' && parsed.origin === window.location.origin
      const isPeerSharedPath =
        peerOrigins.has(parsed.origin) && CAW_SHARED_PATH_PATTERN.test(parsed.pathname)

      if (isSameOrigin || isPeerSharedPath) {
        const spaTo = `${parsed.pathname}${parsed.search}${parsed.hash}`
        nodes.push(
          <RouterLink
            key={`${start}-${url}`}
            to={spaTo}
            title={isPeerSharedPath ? peerLinkTitle : undefined}
            className={linkClassName}
          >
            {url}
          </RouterLink>,
        )
      } else {
        nodes.push(
          <a
            key={`${start}-${url}`}
            href={parsed.toString()}
            target="_blank"
            rel="noopener noreferrer"
            className={linkClassName}
          >
            {url}
          </a>,
        )
      }
      if (trailing) {
        nodes.push(trailing)
      }
    }

    lastIndex = start + raw.length
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex))
  }
  return nodes.length > 0 ? nodes : text
}

function sortRooms(list: LocalChatRoom[]): LocalChatRoom[] {
  return [...list].sort((a, b) => {
    if (a.isReadOnly !== b.isReadOnly) return a.isReadOnly ? -1 : 1
    const aTime = a.lastMessageAt || a.createdAt
    const bTime = b.lastMessageAt || b.createdAt
    if (aTime !== bTime) return bTime.localeCompare(aTime)
    return b.createdAt.localeCompare(a.createdAt)
  })
}

export const LocalChatPage: React.FC = () => {
  const { roomId: routeRoomId } = useParams<{ roomId?: string }>()
  const navigate = useNavigate()
  const { isDark } = useTheme()
  const locale = useLocale()
  const isJa = locale.startsWith('ja')

  const sessionToken = useAuthStore((s) => s.sessionToken)
  const authorizedTokenIds = useAuthStore((s) => s.authorizedTokenIds)
  const activeTokenId = useTokenDataStore((s) => s.activeTokenId)
  const showSignIn = useSignInModalStore((s) => s.show)

  const [rooms, setRooms] = useState<LocalChatRoom[]>([])
  const [selectedRoomId, setSelectedRoomId] = useState<string | null>(routeRoomId ?? null)
  const [messages, setMessages] = useState<LocalChatMessage[]>([])
  const [loadingRooms, setLoadingRooms] = useState(true)
  const [loadingMessages, setLoadingMessages] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [hasMoreHistory, setHasMoreHistory] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [wsConnected, setWsConnected] = useState(false)
  const [showOffchainDetails, setShowOffchainDetails] = useState(false)

  const [me, setMe] = useState<LocalChatUser | null>(null)
  const [meChecked, setMeChecked] = useState(false)
  const [draft, setDraft] = useState('')
  const [replyTo, setReplyTo] = useState<LocalChatMessage | null>(null)
  const [sending, setSending] = useState(false)

  const [showCreateRoom, setShowCreateRoom] = useState(false)
  const [newRoomName, setNewRoomName] = useState('')
  const [newRoomDesc, setNewRoomDesc] = useState('')
  const [newRoomReadOnly, setNewRoomReadOnly] = useState(false)
  const [creatingRoom, setCreatingRoom] = useState(false)

  // Moderation modals
  const [banTarget, setBanTarget] = useState<LocalChatMessage | null>(null)
  const [banDurationSec, setBanDurationSec] = useState<number | null>(3600)
  const [banScope, setBanScope] = useState<'room' | 'global'>('room')
  const [banReason, setBanReason] = useState('')
  const [banSubmitting, setBanSubmitting] = useState(false)

  const [showBanList, setShowBanList] = useState(false)
  const [bans, setBans] = useState<LocalChatBan[]>([])
  const [loadingBans, setLoadingBans] = useState(false)
  const [unbanningId, setUnbanningId] = useState<string | null>(null)

  // Sync peer origins for in-app SPA autolinking
  const [peerOrigins, setPeerOrigins] = useState<string[]>([])
  const peerOriginSet = useMemo(() => new Set(peerOrigins), [peerOrigins])

  // Translation cache & UI state
  const [translations, setTranslations] = useState<Record<string, TranslationResult>>({})
  const [showTranslation, setShowTranslation] = useState<Record<string, boolean>>({})
  const [translatingIds, setTranslatingIds] = useState<Record<string, boolean>>({})
  const [translateErrors, setTranslateErrors] = useState<Record<string, string>>({})

  const [mobileShowList, setMobileShowList] = useState(!routeRoomId)
  const wsRef = useRef<WebSocket | null>(null)
  const bottomRef = useRef<HTMLDivElement | null>(null)

  const t = useMemo(
    () =>
      isJa
        ? {
            disabledTitle: 'ルームは無効です',
            disabledDesc: '環境変数 VITE_LOCAL_CHAT_ENABLED=true を設定すると有効になります。',
            roomsTitle: 'ルーム',
            newRoom: '新規ルーム',
            createRoom: '作成',
            cancel: 'キャンセル',
            roomName: 'ルーム名',
            roomDesc: '説明（任意）',
            roomReadOnlyLabel: 'お知らせ（読み取り専用・一覧の上部に固定）',
            noRooms: 'ルームがありません。最初のルームを作成してください。',
            selectRoom: '左のリストからルームを選択してください。',
            offchainBanner:
              'このルームはオフチェーン（特定ノード間同期）です。オンチェーンには記録されず、運用変更や終了により履歴が消える場合があります。',
            learnMore: '詳しく見る',
            hideDetails: '閉じる',
            detailsItems: [
              '実験的機能のため、ガス代不要で利用できます。',
              '許可リストに登録された特定ノード間でのみ同期されます。',
              'ノード管理者によるメッセージ削除・ミュート・BAN が行われる場合があります。',
              '永久的な記録を残したい場合は、通常の CAW オンチェーン投稿をご利用ください。',
            ],
            formNote: 'オフチェーン保存・削除される場合があります',
            loadOlder: '過去のメッセージを読み込む',
            loading: '読み込み中...',
            placeholder: 'メッセージを入力...',
            send: '送信',
            reply: '返信',
            replyingTo: '返信先',
            del: '削除',
            translate: '翻訳',
            translating: '翻訳中...',
            hideTranslation: '原文に戻す',
            translatedFrom: (lang: string) => `翻訳 (${lang.toUpperCase()})`,
            translatedLabel: '翻訳',
            translateError: '翻訳できませんでした（時間をおいて再試行してください）',
            deleteRoom: 'ルーム削除',
            confirmDeleteRoom: (name: string) =>
              `ルーム「${name}」を削除しますか？`,
            muteBan: 'ミュート/BAN（即時切断）',
            loginToPost: '投稿するにはCAWプロフィールNFTでのログインが必要です',
            loginToView: 'このルームを閲覧・参加するには、CAWプロフィールNFTでのログインが必要です。',
            peerLinkTitle: 'このノード内で開きます',
            signIn: 'ログイン',
            readOnlyBadge: '📌 お知らせ',
            connected: '接続中',
            reconnecting: '再接続中...',
            emptyMessages: 'まだメッセージがありません。最初の投稿をしてみましょう！',
            confirmDelete: 'このメッセージを削除しますか？',
            banModalTitle: 'ミュート / BAN の設定',
            banTargetLabel: '対象ユーザー',
            banSelfError: '自分自身をミュート/BAN することはできません。',
            banDuration: '期間',
            banDurations: [
              { label: '10分', value: 600 },
              { label: '1時間', value: 3600 },
              { label: '24時間', value: 86400 },
              { label: '7日間', value: 604800 },
              { label: '無期限（BAN）', value: null },
            ] as Array<{ label: string; value: number | null }>,
            banScopeLabel: '対象範囲',
            banScopeRoom: 'このルームのみ',
            banScopeGlobal: '全ルーム',
            banReasonLabel: '理由（任意）',
            banReasonPlaceholder: '例: スパム行為',
            banExecute: '実行する',
            banListBtn: 'BAN一覧',
            banListTitle: '有効なミュート / BAN 一覧',
            noBans: '現在有効なミュート / BAN はありません。',
            unban: '解除',
            permanent: '無期限',
            globalScope: '全ルーム',
            expiresAtLabel: '期限',
            close: '閉じる',
          }
        : {
            disabledTitle: 'Rooms is disabled',
            disabledDesc: 'Set VITE_LOCAL_CHAT_ENABLED=true to enable this experimental feature.',
            roomsTitle: 'Rooms',
            newRoom: 'New Room',
            createRoom: 'Create',
            cancel: 'Cancel',
            roomName: 'Room name',
            roomDesc: 'Description (optional)',
            roomReadOnlyLabel: 'Announcement (read-only, pinned at top)',
            noRooms: 'No rooms yet. Create the first one.',
            selectRoom: 'Select a room from the list.',
            offchainBanner:
              'This room is off-chain (synced only between specific nodes). Messages are not recorded on-chain and may be removed due to operational changes or shutdown.',
            learnMore: 'Learn more',
            hideDetails: 'Close',
            detailsItems: [
              'Experimental feature — no gas fees required.',
              'Synced only between explicitly allowlisted nodes.',
              'Node administrators may delete messages, mute, or ban users.',
              'Use regular on-chain CAW posts for permanent records.',
            ],
            formNote: 'Stored off-chain; messages may be deleted',
            loadOlder: 'Load older messages',
            loading: 'Loading...',
            placeholder: 'Write a message...',
            send: 'Send',
            reply: 'Reply',
            replyingTo: 'Replying to',
            del: 'Delete',
            translate: 'Translate',
            translating: 'Translating...',
            hideTranslation: 'Hide translation',
            translatedFrom: (lang: string) => `Translated (${lang.toUpperCase()})`,
            translatedLabel: 'Translated',
            translateError: 'Translation unavailable (please try again later)',
            deleteRoom: 'Delete room',
            confirmDeleteRoom: (name: string) => `Delete room "${name}"?`,
            muteBan: 'Mute/BAN (disconnect)',
            loginToPost: 'Sign in with a CAW profile NFT to post',
            loginToView: 'Sign in with a CAW Profile NFT to view and participate in Rooms.',
            peerLinkTitle: 'Opens on this node',
            signIn: 'Sign in',
            readOnlyBadge: '📌 Notice',
            connected: 'Live',
            reconnecting: 'Reconnecting...',
            emptyMessages: 'No messages yet. Say hello!',
            confirmDelete: 'Delete this message?',
            banModalTitle: 'Mute / BAN Settings',
            banTargetLabel: 'Target user',
            banSelfError: 'You cannot mute or ban yourself.',
            banDuration: 'Duration',
            banDurations: [
              { label: '10 min', value: 600 },
              { label: '1 hour', value: 3600 },
              { label: '24 hours', value: 86400 },
              { label: '7 days', value: 604800 },
              { label: 'Permanent (BAN)', value: null },
            ] as Array<{ label: string; value: number | null }>,
            banScopeLabel: 'Scope',
            banScopeRoom: 'This room only',
            banScopeGlobal: 'All rooms',
            banReasonLabel: 'Reason (optional)',
            banReasonPlaceholder: 'e.g. spam',
            banExecute: 'Apply',
            banListBtn: 'Bans',
            banListTitle: 'Active Mutes / Bans',
            noBans: 'No active mutes or bans.',
            unban: 'Unban',
            permanent: 'Permanent',
            globalScope: 'All rooms',
            expiresAtLabel: 'Expires',
            close: 'Close',
          },
    [isJa],
  )

  const selectedRoom = useMemo(
    () => rooms.find((r) => r.id === selectedRoomId) ?? null,
    [rooms, selectedRoomId],
  )

  const messageMap = useMemo(() => {
    const map = new Map<string, LocalChatMessage>()
    for (const m of messages) map.set(m.id, m)
    return map
  }, [messages])

  // Sync URL param changes
  useEffect(() => {
    if (routeRoomId) {
      setSelectedRoomId(routeRoomId)
      setMobileShowList(false)
    }
  }, [routeRoomId])

  const authorizedTokenIdsKey = authorizedTokenIds.join(',')

  // Load current user & admin role (supports HttpOnly cookie even when sessionToken is null after reload)
  useEffect(() => {
    let cancelled = false
    if (!LOCAL_CHAT_ENABLED) {
      setMe(null)
      setMeChecked(true)
      return
    }
    fetchLocalChatMe(sessionToken, activeTokenId)
      .then((u) => {
        if (!cancelled) {
          setMe(u)
          setMeChecked(true)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setMe(null)
          setMeChecked(true)
        }
      })
    return () => {
      cancelled = true
    }
  }, [sessionToken, activeTokenId, authorizedTokenIdsKey])

  // Load rooms (only after authenticated NFT user is confirmed)
  const loadRooms = useCallback(async () => {
    if (!LOCAL_CHAT_ENABLED || !me?.tokenId) return
    setLoadingRooms(true)
    try {
      const list = sortRooms(await fetchLocalChatRooms(sessionToken, activeTokenId))
      setRooms(list)
      setError(null)
      setSelectedRoomId((prev) => {
        if (prev && list.some((r) => r.id === prev)) return prev
        if (routeRoomId && list.some((r) => r.id === routeRoomId)) return routeRoomId
        return list[0]?.id ?? null
      })
    } catch (err: any) {
      setError(err?.message || 'Failed to load rooms')
    } finally {
      setLoadingRooms(false)
    }
  }, [routeRoomId, me?.tokenId, sessionToken, activeTokenId])

  useEffect(() => {
    if (!me?.tokenId) {
      setRooms([])
      setMessages([])
      setLoadingRooms(false)
      return
    }
    void loadRooms()
  }, [loadRooms, me?.tokenId])

  // Fetch sync peer origins once on mount (fallback to empty list on error)
  useEffect(() => {
    if (!LOCAL_CHAT_ENABLED) return
    let cancelled = false
    fetchLocalChatHealth()
      .then((h) => {
        if (!cancelled) setPeerOrigins(h.peerOrigins)
      })
      .catch(() => {
        if (!cancelled) setPeerOrigins([])
      })
    return () => {
      cancelled = true
    }
  }, [])

  // Load messages for selected room
  useEffect(() => {
    if (!LOCAL_CHAT_ENABLED || !me?.tokenId || !selectedRoomId) {
      setMessages([])
      setHasMoreHistory(false)
      return
    }
    let cancelled = false
    setLoadingMessages(true)
    setError(null)
    setReplyTo(null)
    fetchLocalChatMessages(selectedRoomId, { limit: 50 }, sessionToken, activeTokenId)
      .then((list) => {
        if (cancelled) return
        setMessages(list)
        setHasMoreHistory(list.length >= 50)
        setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: 'auto' }), 0)
      })
      .catch((err: any) => {
        if (!cancelled) setError(err?.message || 'Failed to load messages')
      })
      .finally(() => {
        if (!cancelled) setLoadingMessages(false)
      })
    return () => {
      cancelled = true
    }
  }, [selectedRoomId, me?.tokenId, sessionToken, activeTokenId])

  // WebSocket with auto-reconnect (only when authenticated)
  useEffect(() => {
    if (!LOCAL_CHAT_ENABLED || !me?.tokenId) return
    let stopped = false
    let retryTimer: ReturnType<typeof setTimeout> | null = null
    let backoff = 1000

    const connect = () => {
      if (stopped) return
      const ws = new WebSocket(buildLocalChatWsUrl(activeTokenId))
      wsRef.current = ws

      ws.onopen = () => {
        backoff = 1000
        setWsConnected(true)
        if (selectedRoomId) {
          ws.send(JSON.stringify({ type: 'subscribe', roomId: selectedRoomId }))
        }
        if (sessionToken) {
          ws.send(
            JSON.stringify({
              type: 'auth',
              token: sessionToken,
              ...(typeof activeTokenId === 'number' && activeTokenId > 0
                ? { tokenId: activeTokenId }
                : {}),
            }),
          )
        }
      }

      ws.onmessage = (event) => {
        let data: LocalChatWsEvent
        try {
          data = JSON.parse(String(event.data))
        } catch {
          return
        }
        if (data.type === 'room_upsert') {
          setRooms((prev) => {
            const idx = prev.findIndex((r) => r.id === data.room.id)
            if (idx >= 0) {
              const next = [...prev]
              next[idx] = { ...data.room, lastMessageAt: data.room.lastMessageAt ?? prev[idx].lastMessageAt ?? null }
              return sortRooms(next)
            }
            return sortRooms([...prev, data.room])
          })
        } else if (data.type === 'room_delete') {
          setRooms((prev) => prev.filter((r) => r.id !== data.roomId))
          setSelectedRoomId((prev) => (prev === data.roomId ? null : prev))
          if (data.roomId === selectedRoomId) {
            setMessages([])
          }
        } else if (data.type === 'message_create') {
          setRooms((prev) =>
            sortRooms(
              prev.map((r) =>
                r.id === data.message.roomId &&
                (!r.lastMessageAt || data.message.createdAt > r.lastMessageAt)
                  ? { ...r, lastMessageAt: data.message.createdAt }
                  : r,
              ),
            ),
          )
          if (data.message.roomId === selectedRoomId) {
            setMessages((prev) => {
              if (prev.some((m) => m.id === data.message.id)) return prev
              return [...prev, data.message]
            })
            setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: 'smooth' }), 20)
          }
        } else if (data.type === 'message_delete') {
          if (data.roomId === selectedRoomId) {
            setMessages((prev) => prev.filter((m) => m.id !== data.messageId))
          }
        } else if (data.type === 'banned') {
          setError(
            isJa
              ? `BAN / キックされました${data.reason ? `: ${data.reason}` : ''}`
              : `You were banned/kicked${data.reason ? `: ${data.reason}` : ''}`,
          )
        }
      }

      ws.onclose = () => {
        setWsConnected(false)
        if (stopped) return
        retryTimer = setTimeout(connect, backoff)
        backoff = Math.min(backoff * 2, 15_000)
      }

      ws.onerror = () => {
        ws.close()
      }
    }

    connect()
    return () => {
      stopped = true
      if (retryTimer) clearTimeout(retryTimer)
      wsRef.current?.close()
      wsRef.current = null
    }
  }, [selectedRoomId, me?.tokenId, sessionToken, activeTokenId, isJa])

  const handleSelectRoom = (id: string) => {
    setSelectedRoomId(id)
    setMobileShowList(false)
    navigate(`/local-chat/${id}`)
  }

  const handleLoadOlder = async () => {
    if (!selectedRoomId || !me?.tokenId || messages.length === 0 || loadingMore) return
    setLoadingMore(true)
    try {
      const older = await fetchLocalChatMessages(
        selectedRoomId,
        {
          before: messages[0].createdAt,
          limit: 50,
        },
        sessionToken,
        activeTokenId,
      )
      setHasMoreHistory(older.length >= 50)
      if (older.length > 0) {
        setMessages((prev) => {
          const seen = new Set(prev.map((m) => m.id))
          return [...older.filter((m) => !seen.has(m.id)), ...prev]
        })
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to load older messages')
    } finally {
      setLoadingMore(false)
    }
  }

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!canPost || !selectedRoomId || !draft.trim() || sending) return
    setSending(true)
    setError(null)
    try {
      const saved = await postLocalChatMessage(
        sessionToken,
        selectedRoomId,
        draft.trim(),
        replyTo?.id ?? null,
        activeTokenId,
      )
      setMessages((prev) => (prev.some((m) => m.id === saved.id) ? prev : [...prev, saved]))
      setRooms((prev) =>
        sortRooms(
          prev.map((r) =>
            r.id === saved.roomId && (!r.lastMessageAt || saved.createdAt > r.lastMessageAt)
              ? { ...r, lastMessageAt: saved.createdAt }
              : r,
          ),
        ),
      )
      setDraft('')
      setReplyTo(null)
      setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: 'smooth' }), 20)
    } catch (err: any) {
      setError(err?.message || 'Failed to send message')
    } finally {
      setSending(false)
    }
  }

  const handleCreateRoom = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!canPost || !newRoomName.trim() || creatingRoom) return
    setCreatingRoom(true)
    setError(null)
    try {
      const room = await createLocalChatRoom(
        sessionToken,
        {
          name: newRoomName.trim(),
          description: newRoomDesc.trim(),
          ...(isAdmin && newRoomReadOnly ? { isReadOnly: true } : {}),
        },
        activeTokenId,
      )
      setRooms((prev) => (prev.some((r) => r.id === room.id) ? prev : sortRooms([...prev, room])))
      setShowCreateRoom(false)
      setNewRoomName('')
      setNewRoomDesc('')
      setNewRoomReadOnly(false)
      handleSelectRoom(room.id)
    } catch (err: any) {
      setError(err?.message || 'Failed to create room')
    } finally {
      setCreatingRoom(false)
    }
  }

  const handleDeleteRoom = async (room: LocalChatRoom) => {
    if (!me || (room.createdByTokenId !== me.tokenId && !isAdmin)) return
    if (!window.confirm(t.confirmDeleteRoom(room.name))) return
    try {
      await deleteLocalChatRoom(sessionToken, room.id, '', activeTokenId)
      setRooms((prev) => {
        const next = prev.filter((r) => r.id !== room.id)
        if (selectedRoomId === room.id) {
          setSelectedRoomId(next[0]?.id ?? null)
          setMessages([])
          if (next[0]) navigate(`/local-chat/${next[0].id}`)
          else navigate('/local-chat')
        }
        return next
      })
    } catch (err: any) {
      setError(err?.message || 'Failed to delete room')
    }
  }

  const handleDelete = async (msg: LocalChatMessage) => {
    if (!canPost || !window.confirm(t.confirmDelete)) return
    try {
      await deleteLocalChatMessage(sessionToken, msg.roomId, msg.id, '', activeTokenId)
      setMessages((prev) => prev.filter((m) => m.id !== msg.id))
    } catch (err: any) {
      setError(err?.message || 'Failed to delete message')
    }
  }

  const openBanModal = (msg: LocalChatMessage) => {
    if (!isAdmin) return
    if (me && msg.authorTokenId === me.tokenId) {
      setError(t.banSelfError)
      return
    }
    setBanTarget(msg)
    setBanDurationSec(3600)
    setBanScope('room')
    setBanReason('')
  }

  const handleSubmitBan = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!isAdmin || !banTarget || banSubmitting) return
    if (me && banTarget.authorTokenId === me.tokenId) {
      setError(t.banSelfError)
      setBanTarget(null)
      return
    }
    setBanSubmitting(true)
    setError(null)
    try {
      await moderateLocalChatBan(
        sessionToken,
        {
          targetTokenId: banTarget.authorTokenId,
          roomId: banScope === 'global' ? null : banTarget.roomId,
          action: 'BAN',
          durationSeconds: banDurationSec,
          reason: banReason.trim(),
        },
        activeTokenId,
      )
      setBanTarget(null)
      setBanReason('')
    } catch (err: any) {
      setError(err?.message || 'Moderation action failed')
    } finally {
      setBanSubmitting(false)
    }
  }

  const openBanListModal = async () => {
    if (!isAdmin) return
    setShowBanList(true)
    setLoadingBans(true)
    setError(null)
    try {
      const list = await fetchLocalChatBans(sessionToken, activeTokenId)
      setBans(list)
    } catch (err: any) {
      setError(err?.message || 'Failed to load bans')
    } finally {
      setLoadingBans(false)
    }
  }

  const handleToggleTranslate = async (msg: LocalChatMessage) => {
    if (translatingIds[msg.id]) return
    if (showTranslation[msg.id]) {
      setShowTranslation((prev) => ({ ...prev, [msg.id]: false }))
      return
    }
    if (translations[msg.id]) {
      setTranslateErrors((prev) => {
        if (!prev[msg.id]) return prev
        const next = { ...prev }
        delete next[msg.id]
        return next
      })
      setShowTranslation((prev) => ({ ...prev, [msg.id]: true }))
      return
    }
    setTranslatingIds((prev) => ({ ...prev, [msg.id]: true }))
    setTranslateErrors((prev) => {
      if (!prev[msg.id]) return prev
      const next = { ...prev }
      delete next[msg.id]
      return next
    })
    try {
      const targetLang = locale.split('-')[0] || 'en'
      const result = await translateTextDetailed(msg.body, targetLang)
      if (!result) {
        setTranslateErrors((prev) => ({ ...prev, [msg.id]: t.translateError }))
        return
      }
      setTranslations((prev) => ({ ...prev, [msg.id]: result }))
      setShowTranslation((prev) => ({ ...prev, [msg.id]: true }))
    } catch (err: any) {
      setTranslateErrors((prev) => ({
        ...prev,
        [msg.id]: err?.message || t.translateError,
      }))
    } finally {
      setTranslatingIds((prev) => {
        const next = { ...prev }
        delete next[msg.id]
        return next
      })
    }
  }

  const handleUnban = async (banId: string) => {
    if (!isAdmin || unbanningId) return
    setUnbanningId(banId)
    setError(null)
    try {
      await revokeLocalChatBan(sessionToken, banId, '', activeTokenId)
      setBans((prev) => prev.filter((b) => b.id !== banId))
    } catch (err: any) {
      setError(err?.message || 'Failed to revoke ban')
    } finally {
      setUnbanningId(null)
    }
  }

  if (!LOCAL_CHAT_ENABLED) {
    return (
      <div className="p-8 text-center">
        <h1 className={`text-xl font-bold mb-2 ${isDark ? 'text-white' : 'text-gray-900'}`}>
          {t.disabledTitle}
        </h1>
        <p className={isDark ? 'text-gray-400' : 'text-gray-600'}>{t.disabledDesc}</p>
      </div>
    )
  }

  const borderCls = isDark ? 'border-white/15' : 'border-gray-200'
  const panelBg = isDark ? 'bg-black text-white' : 'bg-white text-gray-900'
  const mutedCls = isDark ? 'text-gray-400' : 'text-gray-500'
  const canPost = Boolean(me?.tokenId)
  const isAdmin = Boolean(me?.isAdmin)

  if (!meChecked) {
    return (
      <div
        className={`flex items-center justify-center h-[calc(100dvh-var(--app-mobile-header-h,56px)-var(--bottom-nav-h,0px))] md:h-screen ${panelBg}`}
      >
        <div className={`text-sm ${mutedCls}`}>{t.loading}</div>
      </div>
    )
  }

  if (!me?.tokenId) {
    return (
      <div
        className={`flex items-center justify-center p-6 h-[calc(100dvh-var(--app-mobile-header-h,56px)-var(--bottom-nav-h,0px))] md:h-screen ${panelBg}`}
      >
        <div
          className={`max-w-md w-full rounded-2xl border p-6 text-center space-y-4 ${borderCls} ${
            isDark ? 'bg-zinc-950' : 'bg-gray-50'
          }`}
        >
          <h1 className="text-lg font-bold">{t.roomsTitle}</h1>
          <p className={`text-sm ${mutedCls}`}>{t.loginToView}</p>
          <button
            type="button"
            onClick={() => showSignIn()}
            className="px-5 py-2.5 rounded-xl text-sm font-semibold bg-yellow-500 text-black hover:bg-yellow-400 cursor-pointer"
          >
            {t.signIn}
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className={`flex h-[calc(100dvh-var(--app-mobile-header-h,56px)-var(--bottom-nav-h,0px))] md:h-screen overflow-hidden ${panelBg}`}>
      {/* Left pane: Room list */}
      <aside
        className={`${
          mobileShowList ? 'flex' : 'hidden md:flex'
        } flex-col w-full md:w-64 shrink-0 border-r ${borderCls}`}
      >
        <div className={`flex items-center justify-between px-4 py-3 border-b ${borderCls}`}>
          <h1 className="font-bold text-lg truncate">{t.roomsTitle}</h1>
          {canPost && (
            <button
              type="button"
              onClick={() => setShowCreateRoom((v) => !v)}
              className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-yellow-500 text-black hover:bg-yellow-400 cursor-pointer"
            >
              {t.newRoom}
            </button>
          )}
        </div>

        {showCreateRoom && canPost && (
          <form onSubmit={handleCreateRoom} className={`p-3 border-b space-y-2 ${borderCls}`}>
            <input
              type="text"
              value={newRoomName}
              onChange={(e) => setNewRoomName(e.target.value)}
              placeholder={t.roomName}
              className={`w-full px-2.5 py-1.5 rounded-lg text-sm border ${borderCls} ${isDark ? 'bg-zinc-900 text-white' : 'bg-gray-50 text-gray-900'}`}
              required
            />
            <input
              type="text"
              value={newRoomDesc}
              onChange={(e) => setNewRoomDesc(e.target.value)}
              placeholder={t.roomDesc}
              className={`w-full px-2.5 py-1.5 rounded-lg text-sm border ${borderCls} ${isDark ? 'bg-zinc-900 text-white' : 'bg-gray-50 text-gray-900'}`}
            />
            {isAdmin && (
              <label className={`flex items-start gap-2 text-xs cursor-pointer select-none ${mutedCls}`}>
                <input
                  type="checkbox"
                  checked={newRoomReadOnly}
                  onChange={(e) => setNewRoomReadOnly(e.target.checked)}
                  className="mt-0.5 accent-yellow-500 cursor-pointer"
                />
                <span>{t.roomReadOnlyLabel}</span>
              </label>
            )}
            <div className="flex gap-2 justify-end">
              <button
                type="button"
                onClick={() => setShowCreateRoom(false)}
                className={`px-2.5 py-1 rounded-lg text-xs ${mutedCls} hover:underline cursor-pointer`}
              >
                {t.cancel}
              </button>
              <button
                type="submit"
                disabled={creatingRoom}
                className="px-3 py-1 rounded-lg text-xs font-semibold bg-yellow-500 text-black hover:bg-yellow-400 disabled:opacity-50 cursor-pointer"
              >
                {t.createRoom}
              </button>
            </div>
          </form>
        )}

        <div className="flex-1 overflow-y-auto divide-y divide-white/5">
          {loadingRooms ? (
            <div className={`p-4 text-sm ${mutedCls}`}>{t.loading}</div>
          ) : rooms.length === 0 ? (
            <div className={`p-4 text-sm ${mutedCls}`}>{t.noRooms}</div>
          ) : (
            rooms.map((room) => {
              const active = room.id === selectedRoomId
              return (
                <button
                  key={room.id}
                  type="button"
                  onClick={() => handleSelectRoom(room.id)}
                  className={`w-full text-left px-4 py-3 transition-colors cursor-pointer ${
                    active
                      ? isDark
                        ? 'bg-white/10'
                        : 'bg-yellow-50'
                      : isDark
                        ? 'hover:bg-white/5'
                        : 'hover:bg-gray-50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-sm truncate"># {room.name}</span>
                    {room.isReadOnly && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-yellow-500/20 text-yellow-500 shrink-0">
                        {t.readOnlyBadge}
                      </span>
                    )}
                  </div>
                  {room.description && (
                    <div className={`text-xs truncate mt-0.5 ${mutedCls}`}>{room.description}</div>
                  )}
                </button>
              )
            })
          )}
        </div>
      </aside>

      {/* Right pane: Chat view */}
      <section className={`${mobileShowList ? 'hidden md:flex' : 'flex'} flex-col flex-1 min-w-0`}>
        {/* Room header */}
        <header className={`flex items-center justify-between px-4 py-3 border-b ${borderCls} shrink-0`}>
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => setMobileShowList(true)}
              className="md:hidden text-sm px-2 py-1 rounded border border-white/20 cursor-pointer"
            >
              ←
            </button>
            <div className="min-w-0">
              <div className="font-bold text-base truncate">
                {selectedRoom ? `# ${selectedRoom.name}` : t.roomsTitle}
              </div>
              {selectedRoom?.description && (
                <div className={`text-xs truncate ${mutedCls}`}>{selectedRoom.description}</div>
              )}
            </div>
          </div>
          <div className="flex items-center gap-2 text-xs shrink-0">
            {isAdmin && (
              <button
                type="button"
                onClick={() => void openBanListModal()}
                className={`px-2 py-1 rounded border ${borderCls} hover:bg-white/10 cursor-pointer`}
              >
                {t.banListBtn}
              </button>
            )}
            {selectedRoom && me && (selectedRoom.createdByTokenId === me.tokenId || isAdmin) && (
              <button
                type="button"
                onClick={() => void handleDeleteRoom(selectedRoom)}
                className="px-2 py-1 rounded border border-red-500/40 text-red-400 hover:bg-red-500/10 cursor-pointer"
              >
                {t.deleteRoom}
              </button>
            )}
            <div className="flex items-center gap-1.5">
              <span className={`w-2 h-2 rounded-full ${wsConnected ? 'bg-green-500' : 'bg-yellow-500 animate-pulse'}`} />
              <span className={mutedCls}>{wsConnected ? t.connected : t.reconnecting}</span>
            </div>
          </div>
        </header>

        {/* Always-visible slim off-chain disclaimer banner */}
        <div
          className={`px-4 py-2 text-xs border-b shrink-0 ${
            isDark
              ? 'bg-amber-950/40 border-amber-500/30 text-amber-200'
              : 'bg-amber-50 border-amber-200 text-amber-900'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>{t.offchainBanner}</span>
            <button
              type="button"
              onClick={() => setShowOffchainDetails((v) => !v)}
              className="font-semibold underline cursor-pointer shrink-0"
            >
              {showOffchainDetails ? t.hideDetails : t.learnMore}
            </button>
          </div>
          {showOffchainDetails && (
            <ul className="mt-2 list-disc list-inside space-y-1 opacity-90">
              {t.detailsItems.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          )}
        </div>

        {error && (
          <div className="px-4 py-2 text-xs bg-red-500/15 text-red-400 border-b border-red-500/30 shrink-0">
            {error}
          </div>
        )}

        {/* Messages list */}
        <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3">
          {!selectedRoom ? (
            <div className={`text-sm text-center py-12 ${mutedCls}`}>{t.selectRoom}</div>
          ) : loadingMessages ? (
            <div className={`text-sm text-center py-12 ${mutedCls}`}>{t.loading}</div>
          ) : (
            <>
              {hasMoreHistory && (
                <div className="text-center">
                  <button
                    type="button"
                    onClick={handleLoadOlder}
                    disabled={loadingMore}
                    className={`text-xs px-3 py-1 rounded-full border ${borderCls} ${mutedCls} hover:underline cursor-pointer`}
                  >
                    {loadingMore ? t.loading : t.loadOlder}
                  </button>
                </div>
              )}
              {messages.length === 0 ? (
                <div className={`text-sm text-center py-12 ${mutedCls}`}>{t.emptyMessages}</div>
              ) : (
                messages.map((msg) => {
                  const isOwn = Boolean(me && msg.authorTokenId === me.tokenId)
                  const parent = msg.replyToId ? messageMap.get(msg.replyToId) : undefined
                  return (
                    <div
                      key={msg.id}
                      className={`group rounded-2xl px-3.5 py-2.5 max-w-[85%] ${
                        isOwn
                          ? isDark
                            ? 'ml-auto bg-yellow-500/15 border border-yellow-500/30'
                            : 'ml-auto bg-yellow-50 border border-yellow-200'
                          : isDark
                            ? 'bg-zinc-900 border border-white/10'
                            : 'bg-gray-100 border border-gray-200'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-3 text-xs mb-1">
                        <Link
                          to={`/users/${encodeURIComponent(msg.authorUsername)}`}
                          className="flex items-center gap-1.5 min-w-0 font-semibold hover:underline"
                        >
                          {msg.authorAvatar && (
                            <img
                              src={msg.authorAvatar}
                              alt={msg.authorUsername}
                              className="w-5 h-5 rounded-full object-cover shrink-0"
                            />
                          )}
                          <span className="truncate">
                            {msg.authorDisplayName || `@${msg.authorUsername}`}
                          </span>
                        </Link>
                        <span className={`${mutedCls} shrink-0`}>
                          {new Date(msg.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </span>
                      </div>
                      {parent && (
                        <div className={`text-[11px] px-2 py-1 mb-1 rounded border-l-2 border-yellow-500 ${isDark ? 'bg-black/30 text-gray-300' : 'bg-white/70 text-gray-600'} truncate`}>
                          @{parent.authorUsername}: {parent.body}
                        </div>
                      )}
                      <div className="text-sm whitespace-pre-wrap break-words">
                        {renderMessageWithLinks(
                          msg.body,
                          peerOriginSet,
                          `break-all underline ${isDark ? 'text-yellow-400 hover:text-yellow-300' : 'text-blue-600 hover:text-blue-500'}`,
                          t.peerLinkTitle,
                        )}
                      </div>
                      {showTranslation[msg.id] && translations[msg.id] && (
                        <div
                          className={`mt-1.5 rounded-lg border px-2.5 py-1.5 text-sm whitespace-pre-wrap break-words ${
                            isDark
                              ? 'border-white/10 bg-white/5 text-gray-200'
                              : 'border-gray-200 bg-white/80 text-gray-700'
                          }`}
                        >
                          <div className={`mb-0.5 text-[10px] ${mutedCls}`}>
                            {translations[msg.id].sourceLanguage &&
                            translations[msg.id].sourceLanguage !== 'auto'
                              ? t.translatedFrom(translations[msg.id].sourceLanguage)
                              : t.translatedLabel}
                          </div>
                          {renderMessageWithLinks(
                            translations[msg.id].text,
                            peerOriginSet,
                            `break-all underline ${isDark ? 'text-yellow-400 hover:text-yellow-300' : 'text-blue-600 hover:text-blue-500'}`,
                            t.peerLinkTitle,
                          )}
                        </div>
                      )}
                      {translateErrors[msg.id] && (
                        <div className="mt-1 text-[11px] text-red-400">
                          {translateErrors[msg.id]}
                        </div>
                      )}
                      <div className="flex items-center gap-3 mt-1.5 text-[11px] opacity-80">
                        <button
                          type="button"
                          disabled={Boolean(translatingIds[msg.id])}
                          onClick={() => void handleToggleTranslate(msg)}
                          className={`${mutedCls} hover:underline disabled:opacity-50 cursor-pointer`}
                        >
                          {translatingIds[msg.id]
                            ? t.translating
                            : showTranslation[msg.id]
                              ? t.hideTranslation
                              : t.translate}
                        </button>
                        {canPost && (
                          <button
                            type="button"
                            onClick={() => setReplyTo(msg)}
                            className={`${mutedCls} hover:underline cursor-pointer`}
                          >
                            {t.reply}
                          </button>
                        )}
                        {(isOwn || isAdmin) && (
                          <button
                            type="button"
                            onClick={() => void handleDelete(msg)}
                            className="text-red-400 hover:underline cursor-pointer"
                          >
                            {t.del}
                          </button>
                        )}
                        {isAdmin && !isOwn && (
                          <button
                            type="button"
                            onClick={() => openBanModal(msg)}
                            className="text-red-500 hover:underline cursor-pointer"
                          >
                            {t.muteBan}
                          </button>
                        )}
                      </div>
                    </div>
                  )
                })
              )}
              <div ref={bottomRef} />
            </>
          )}
        </div>

        {/* Composer */}
        <footer className={`px-2 py-1.5 md:p-3 border-t ${borderCls} shrink-0`}>
          {replyTo && (
            <div className={`flex items-center justify-between text-xs mb-1 md:mb-2 px-2 py-0.5 md:px-2.5 md:py-1 rounded ${isDark ? 'bg-zinc-900' : 'bg-gray-100'}`}>
              <span className="truncate">
                {t.replyingTo} @{replyTo.authorUsername}: {replyTo.body}
              </span>
              <button
                type="button"
                onClick={() => setReplyTo(null)}
                className="ml-2 text-gray-400 hover:text-white cursor-pointer"
              >
                ×
              </button>
            </div>
          )}

          {canPost && selectedRoom ? (
            <form onSubmit={handleSend} className="flex items-end gap-1.5 md:gap-2">
              <textarea
                rows={1}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                    e.preventDefault()
                    void handleSend(e)
                  }
                }}
                maxLength={2000}
                placeholder={t.placeholder}
                className={`flex-1 resize-none rounded-xl px-2.5 py-1.5 min-h-[36px] h-9 text-sm leading-5 md:px-3 md:py-2 md:min-h-[3.5rem] md:h-14 md:text-sm border ${borderCls} ${isDark ? 'bg-zinc-900 text-white' : 'bg-gray-50 text-gray-900'}`}
              />
              <button
                type="submit"
                disabled={sending || !draft.trim()}
                className="h-9 px-3 md:h-auto md:px-4 md:py-2 rounded-xl text-sm font-semibold bg-yellow-500 text-black hover:bg-yellow-400 disabled:opacity-50 cursor-pointer shrink-0"
              >
                {t.send}
              </button>
            </form>
          ) : (
            <div className="flex items-center justify-between gap-3 py-0.5 md:py-1">
              <span className={`text-xs ${mutedCls}`}>{t.loginToPost}</span>
              <button
                type="button"
                onClick={() => showSignIn()}
                className="px-3 py-1 md:py-1.5 rounded-lg text-xs font-semibold bg-yellow-500 text-black hover:bg-yellow-400 cursor-pointer shrink-0"
              >
                {t.signIn}
              </button>
            </div>
          )}

          <div className={`mt-0.5 text-[10px] leading-tight md:mt-1 md:text-xs ${mutedCls}`}>{t.formNote}</div>
        </footer>
      </section>

      {/* Mute / BAN modal */}
      {banTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          onClick={() => !banSubmitting && setBanTarget(null)}
        >
          <form
            onSubmit={handleSubmitBan}
            onClick={(e) => e.stopPropagation()}
            className={`w-full max-w-md rounded-2xl border p-5 space-y-4 ${borderCls} ${
              isDark ? 'bg-zinc-950 text-white' : 'bg-white text-gray-900'
            }`}
          >
            <h2 className="text-base font-bold">{t.banModalTitle}</h2>
            <div className={`text-xs ${mutedCls}`}>
              {t.banTargetLabel}:{' '}
              <span className="font-semibold text-current">
                @{banTarget.authorUsername} (Token #{banTarget.authorTokenId})
              </span>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold">{t.banDuration}</label>
              <div className="flex flex-wrap gap-2">
                {t.banDurations.map((opt) => {
                  const active = banDurationSec === opt.value
                  return (
                    <button
                      key={String(opt.value)}
                      type="button"
                      onClick={() => setBanDurationSec(opt.value)}
                      className={`px-3 py-1.5 rounded-lg text-xs border cursor-pointer ${
                        active
                          ? 'bg-red-500 border-red-500 text-white font-semibold'
                          : `${borderCls} ${isDark ? 'hover:bg-white/10' : 'hover:bg-gray-100'}`
                      }`}
                    >
                      {opt.label}
                    </button>
                  )
                })}
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold">{t.banScopeLabel}</label>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setBanScope('room')}
                  className={`flex-1 px-3 py-1.5 rounded-lg text-xs border cursor-pointer ${
                    banScope === 'room'
                      ? 'bg-yellow-500 border-yellow-500 text-black font-semibold'
                      : `${borderCls} ${isDark ? 'hover:bg-white/10' : 'hover:bg-gray-100'}`
                  }`}
                >
                  {t.banScopeRoom}
                </button>
                <button
                  type="button"
                  onClick={() => setBanScope('global')}
                  className={`flex-1 px-3 py-1.5 rounded-lg text-xs border cursor-pointer ${
                    banScope === 'global'
                      ? 'bg-yellow-500 border-yellow-500 text-black font-semibold'
                      : `${borderCls} ${isDark ? 'hover:bg-white/10' : 'hover:bg-gray-100'}`
                  }`}
                >
                  {t.banScopeGlobal}
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold">{t.banReasonLabel}</label>
              <input
                type="text"
                maxLength={500}
                value={banReason}
                onChange={(e) => setBanReason(e.target.value)}
                placeholder={t.banReasonPlaceholder}
                className={`w-full px-3 py-2 rounded-lg text-sm border ${borderCls} ${
                  isDark ? 'bg-zinc-900 text-white' : 'bg-gray-50 text-gray-900'
                }`}
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={banSubmitting}
                onClick={() => setBanTarget(null)}
                className={`px-3 py-1.5 rounded-lg text-xs border ${borderCls} cursor-pointer`}
              >
                {t.cancel}
              </button>
              <button
                type="submit"
                disabled={banSubmitting}
                className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-red-600 text-white hover:bg-red-500 disabled:opacity-50 cursor-pointer"
              >
                {t.banExecute}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Active BAN list modal */}
      {showBanList && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          onClick={() => setShowBanList(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className={`w-full max-w-lg max-h-[80vh] flex flex-col rounded-2xl border p-5 space-y-4 ${borderCls} ${
              isDark ? 'bg-zinc-950 text-white' : 'bg-white text-gray-900'
            }`}
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold">{t.banListTitle}</h2>
              <button
                type="button"
                onClick={() => setShowBanList(false)}
                className={`px-2.5 py-1 rounded-lg text-xs border ${borderCls} cursor-pointer`}
              >
                {t.close}
              </button>
            </div>

            <div className="flex-1 overflow-y-auto space-y-2">
              {loadingBans ? (
                <div className={`text-sm py-6 text-center ${mutedCls}`}>{t.loading}</div>
              ) : bans.length === 0 ? (
                <div className={`text-sm py-6 text-center ${mutedCls}`}>{t.noBans}</div>
              ) : (
                bans.map((b) => {
                  const roomObj = b.roomId ? rooms.find((r) => r.id === b.roomId) : null
                  return (
                    <div
                      key={b.id}
                      className={`flex items-center justify-between gap-3 rounded-xl border p-3 ${borderCls}`}
                    >
                      <div className="min-w-0 space-y-0.5 text-xs">
                        <div className="font-semibold">
                          Token #{b.targetTokenId}{' '}
                          <span className={`font-normal ${mutedCls}`}>
                            ({roomObj ? `#${roomObj.name}` : b.roomId ? b.roomId.slice(0, 8) : t.globalScope})
                          </span>
                        </div>
                        <div className={mutedCls}>
                          {t.expiresAtLabel}:{' '}
                          {b.expiresAt ? new Date(b.expiresAt).toLocaleString() : t.permanent}
                        </div>
                        {b.reason && <div className="truncate opacity-80">{b.reason}</div>}
                      </div>
                      <button
                        type="button"
                        disabled={unbanningId === b.id}
                        onClick={() => void handleUnban(b.id)}
                        className="px-3 py-1 rounded-lg text-xs font-semibold border border-green-500/40 text-green-400 hover:bg-green-500/10 disabled:opacity-50 cursor-pointer shrink-0"
                      >
                        {t.unban}
                      </button>
                    </div>
                  )
                })
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

export default LocalChatPage
