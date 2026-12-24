import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useParams } from 'react-router-dom'
import { useNavigate } from '~/utils/localizedRouter'
import { useTheme } from '~/hooks/useTheme'
import { useLocale } from '~/i18n/I18nProvider'
import { useAuthStore } from '~/store/authStore'
import { useSignInModalStore } from '~/store/signInModalStore'
import {
  buildLocalChatWsUrl,
  createLocalChatRoom,
  deleteLocalChatMessage,
  fetchLocalChatMe,
  fetchLocalChatMessages,
  fetchLocalChatRooms,
  LOCAL_CHAT_ENABLED,
  moderateLocalChatBan,
  postLocalChatMessage,
  type LocalChatMessage,
  type LocalChatRoom,
  type LocalChatUser,
  type LocalChatWsEvent,
} from '~/api/localChat'

export const LocalChatPage: React.FC = () => {
  const { roomId: routeRoomId } = useParams<{ roomId?: string }>()
  const navigate = useNavigate()
  const { isDark } = useTheme()
  const locale = useLocale()
  const isJa = locale.startsWith('ja')

  const sessionToken = useAuthStore((s) => s.sessionToken)
  const authorizedTokenIds = useAuthStore((s) => s.authorizedTokenIds)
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
  const [draft, setDraft] = useState('')
  const [replyTo, setReplyTo] = useState<LocalChatMessage | null>(null)
  const [sending, setSending] = useState(false)

  const [showCreateRoom, setShowCreateRoom] = useState(false)
  const [newRoomName, setNewRoomName] = useState('')
  const [newRoomSlug, setNewRoomSlug] = useState('')
  const [newRoomDesc, setNewRoomDesc] = useState('')
  const [creatingRoom, setCreatingRoom] = useState(false)

  const [mobileShowList, setMobileShowList] = useState(!routeRoomId)
  const wsRef = useRef<WebSocket | null>(null)
  const bottomRef = useRef<HTMLDivElement | null>(null)

  const t = useMemo(
    () =>
      isJa
        ? {
            disabledTitle: 'ローカルチャットは無効です',
            disabledDesc: '環境変数 VITE_LOCAL_CHAT_ENABLED=true を設定すると有効になります。',
            roomsTitle: 'ローカルチャット',
            newRoom: '新規ルーム',
            createRoom: '作成',
            cancel: 'キャンセル',
            roomName: 'ルーム名',
            roomSlug: 'スラッグ（英数字・ハイフン）',
            roomDesc: '説明（任意）',
            noRooms: 'ルームがありません。最初のルームを作成してください。',
            selectRoom: '左のリストからルームを選択してください。',
            offchainBanner:
              'このチャットはオフチェーン（特定ノード間同期）です。オンチェーンには記録されず、運用変更や終了により履歴が消える場合があります。',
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
            muteBan: 'ミュート/BAN',
            kick: 'キック',
            loginToPost: '投稿するにはCAWプロフィールNFTでのログインが必要です',
            signIn: 'ログイン',
            readOnlyBadge: '読取専用',
            connected: '接続中',
            reconnecting: '再接続中...',
            emptyMessages: 'まだメッセージがありません。最初の投稿をしてみましょう！',
            confirmDelete: 'このメッセージを削除しますか？',
            confirmBan: (tokenId: number) =>
              `Token #${tokenId} を一時ミュート/BAN しますか？（OK で実行、キャンセルで中止）`,
          }
        : {
            disabledTitle: 'Local Chat is disabled',
            disabledDesc: 'Set VITE_LOCAL_CHAT_ENABLED=true to enable this experimental feature.',
            roomsTitle: 'Local Chat',
            newRoom: 'New Room',
            createRoom: 'Create',
            cancel: 'Cancel',
            roomName: 'Room name',
            roomSlug: 'Slug (letters, numbers, hyphens)',
            roomDesc: 'Description (optional)',
            noRooms: 'No rooms yet. Create the first one.',
            selectRoom: 'Select a room from the list.',
            offchainBanner:
              'This chat is off-chain (synced across allowlisted nodes only). It is not recorded on-chain and history may disappear if operations change or end.',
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
            muteBan: 'Mute/BAN',
            kick: 'Kick',
            loginToPost: 'Sign in with a CAW profile NFT to post',
            signIn: 'Sign in',
            readOnlyBadge: 'Read-only',
            connected: 'Live',
            reconnecting: 'Reconnecting...',
            emptyMessages: 'No messages yet. Say hello!',
            confirmDelete: 'Delete this message?',
            confirmBan: (tokenId: number) => `Mute/BAN Token #${tokenId}?`,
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

  // Load current user & admin role (supports HttpOnly cookie even when sessionToken is null after reload)
  useEffect(() => {
    let cancelled = false
    if (!LOCAL_CHAT_ENABLED) {
      setMe(null)
      return
    }
    fetchLocalChatMe(sessionToken)
      .then((u) => {
        if (!cancelled) setMe(u)
      })
      .catch(() => {
        if (!cancelled) setMe(null)
      })
    return () => {
      cancelled = true
    }
  }, [sessionToken, authorizedTokenIds.length])

  // Load rooms
  const loadRooms = useCallback(async () => {
    if (!LOCAL_CHAT_ENABLED) return
    setLoadingRooms(true)
    try {
      const list = await fetchLocalChatRooms()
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
  }, [routeRoomId])

  useEffect(() => {
    void loadRooms()
  }, [loadRooms])

  // Load messages for selected room
  useEffect(() => {
    if (!LOCAL_CHAT_ENABLED || !selectedRoomId) {
      setMessages([])
      setHasMoreHistory(false)
      return
    }
    let cancelled = false
    setLoadingMessages(true)
    setError(null)
    setReplyTo(null)
    fetchLocalChatMessages(selectedRoomId, { limit: 50 })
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
  }, [selectedRoomId])

  // WebSocket with auto-reconnect
  useEffect(() => {
    if (!LOCAL_CHAT_ENABLED) return
    let stopped = false
    let retryTimer: ReturnType<typeof setTimeout> | null = null
    let backoff = 1000

    const connect = () => {
      if (stopped) return
      const ws = new WebSocket(buildLocalChatWsUrl())
      wsRef.current = ws

      ws.onopen = () => {
        backoff = 1000
        setWsConnected(true)
        if (selectedRoomId) {
          ws.send(JSON.stringify({ type: 'subscribe', roomId: selectedRoomId }))
        }
        if (sessionToken) {
          ws.send(JSON.stringify({ type: 'auth', token: sessionToken }))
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
              next[idx] = data.room
              return next
            }
            return [...prev, data.room]
          })
        } else if (data.type === 'room_delete') {
          setRooms((prev) => prev.filter((r) => r.id !== data.roomId))
        } else if (data.type === 'message_create') {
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
  }, [selectedRoomId, sessionToken, isJa])

  const handleSelectRoom = (id: string) => {
    setSelectedRoomId(id)
    setMobileShowList(false)
    navigate(`/local-chat/${id}`)
  }

  const handleLoadOlder = async () => {
    if (!selectedRoomId || messages.length === 0 || loadingMore) return
    setLoadingMore(true)
    try {
      const older = await fetchLocalChatMessages(selectedRoomId, {
        before: messages[0].createdAt,
        limit: 50,
      })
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
      )
      setMessages((prev) => (prev.some((m) => m.id === saved.id) ? prev : [...prev, saved]))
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
    if (!canPost || !newRoomName.trim() || !newRoomSlug.trim() || creatingRoom) return
    setCreatingRoom(true)
    setError(null)
    try {
      const room = await createLocalChatRoom(sessionToken, {
        name: newRoomName.trim(),
        slug: newRoomSlug.trim(),
        description: newRoomDesc.trim(),
      })
      setRooms((prev) => (prev.some((r) => r.id === room.id) ? prev : [...prev, room]))
      setShowCreateRoom(false)
      setNewRoomName('')
      setNewRoomSlug('')
      setNewRoomDesc('')
      handleSelectRoom(room.id)
    } catch (err: any) {
      setError(err?.message || 'Failed to create room')
    } finally {
      setCreatingRoom(false)
    }
  }

  const handleDelete = async (msg: LocalChatMessage) => {
    if (!canPost || !window.confirm(t.confirmDelete)) return
    try {
      await deleteLocalChatMessage(sessionToken, msg.roomId, msg.id)
      setMessages((prev) => prev.filter((m) => m.id !== msg.id))
    } catch (err: any) {
      setError(err?.message || 'Failed to delete message')
    }
  }

  const handleModAction = async (msg: LocalChatMessage, action: 'BAN' | 'KICK') => {
    if (!isAdmin) return
    if (action === 'BAN' && !window.confirm(t.confirmBan(msg.authorTokenId))) return
    try {
      await moderateLocalChatBan(sessionToken, {
        targetTokenId: msg.authorTokenId,
        roomId: msg.roomId,
        action,
        durationSeconds: action === 'BAN' ? 3600 : null,
        reason: action === 'BAN' ? 'Muted by node admin' : 'Kicked by node admin',
      })
    } catch (err: any) {
      setError(err?.message || 'Moderation action failed')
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

  return (
    <div className={`flex h-[calc(100dvh-1px)] max-h-[100dvh] overflow-hidden ${panelBg}`}>
      {/* Left pane: Room list */}
      <aside
        className={`${
          mobileShowList ? 'flex' : 'hidden md:flex'
        } flex-col w-full md:w-72 shrink-0 border-r ${borderCls}`}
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
              value={newRoomSlug}
              onChange={(e) => setNewRoomSlug(e.target.value)}
              placeholder={t.roomSlug}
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
          <div className="flex items-center gap-1.5 text-xs shrink-0">
            <span className={`w-2 h-2 rounded-full ${wsConnected ? 'bg-green-500' : 'bg-yellow-500 animate-pulse'}`} />
            <span className={mutedCls}>{wsConnected ? t.connected : t.reconnecting}</span>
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
                        <span className="font-semibold truncate">
                          {msg.authorDisplayName || `@${msg.authorUsername}`}
                        </span>
                        <span className={mutedCls}>
                          {new Date(msg.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </span>
                      </div>
                      {parent && (
                        <div className={`text-[11px] px-2 py-1 mb-1 rounded border-l-2 border-yellow-500 ${isDark ? 'bg-black/30 text-gray-300' : 'bg-white/70 text-gray-600'} truncate`}>
                          @{parent.authorUsername}: {parent.body}
                        </div>
                      )}
                      <div className="text-sm whitespace-pre-wrap break-words">{msg.body}</div>
                      <div className="flex items-center gap-3 mt-1.5 text-[11px] opacity-80">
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
                          <>
                            <button
                              type="button"
                              onClick={() => void handleModAction(msg, 'KICK')}
                              className="text-amber-400 hover:underline cursor-pointer"
                            >
                              {t.kick}
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleModAction(msg, 'BAN')}
                              className="text-red-500 hover:underline cursor-pointer"
                            >
                              {t.muteBan}
                            </button>
                          </>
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
        <footer className={`p-3 border-t ${borderCls} shrink-0`}>
          {replyTo && (
            <div className={`flex items-center justify-between text-xs mb-2 px-2.5 py-1 rounded ${isDark ? 'bg-zinc-900' : 'bg-gray-100'}`}>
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
            <form onSubmit={handleSend} className="flex items-end gap-2">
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
                className={`flex-1 resize-none rounded-xl px-3 py-2 text-sm border ${borderCls} ${isDark ? 'bg-zinc-900 text-white' : 'bg-gray-50 text-gray-900'}`}
              />
              <button
                type="submit"
                disabled={sending || !draft.trim()}
                className="px-4 py-2 rounded-xl text-sm font-semibold bg-yellow-500 text-black hover:bg-yellow-400 disabled:opacity-50 cursor-pointer shrink-0"
              >
                {t.send}
              </button>
            </form>
          ) : (
            <div className="flex items-center justify-between gap-3 py-1">
              <span className={`text-xs ${mutedCls}`}>{t.loginToPost}</span>
              <button
                type="button"
                onClick={() => showSignIn()}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-yellow-500 text-black hover:bg-yellow-400 cursor-pointer shrink-0"
              >
                {t.signIn}
              </button>
            </div>
          )}

          <div className={`mt-1.5 text-[11px] ${mutedCls}`}>{t.formNote}</div>
        </footer>
      </section>
    </div>
  )
}

export default LocalChatPage
