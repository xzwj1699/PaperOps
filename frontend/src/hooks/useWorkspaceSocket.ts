import { useCallback, useEffect, useRef, type MutableRefObject } from 'react'
import type { NavTab, OnlineUser } from '../types'

interface UseWorkspaceSocketParams {
  isServerMode: boolean
  isAuthenticated: boolean
  activeRepoId: string | null
  activeTab: NavTab
  activeTabRef: MutableRefObject<NavTab>
  activeWriteFileRef: MutableRefObject<string | null>
  activeWriteLineRef: MutableRefObject<number | null>
  onPresenceUsers: (users: OnlineUser[]) => void
  onWorkspaceMutated: (repoId: string) => void
  onCompileFinished: (repoId: string, ok: boolean) => void
  onUnauthorized: () => void
  onAccessLost: () => void
}

export function useWorkspaceSocket({
  isServerMode,
  isAuthenticated,
  activeRepoId,
  activeTab,
  activeTabRef,
  activeWriteFileRef,
  activeWriteLineRef,
  onPresenceUsers,
  onWorkspaceMutated,
  onCompileFinished,
  onUnauthorized,
  onAccessLost,
}: UseWorkspaceSocketParams) {
  const wsRef = useRef<WebSocket | null>(null)
  const onPresenceRef = useRef(onPresenceUsers)
  onPresenceRef.current = onPresenceUsers
  const onMutatedRef = useRef(onWorkspaceMutated)
  onMutatedRef.current = onWorkspaceMutated
  const onCompileRef = useRef(onCompileFinished)
  onCompileRef.current = onCompileFinished
  const onUnauthorizedRef = useRef(onUnauthorized)
  onUnauthorizedRef.current = onUnauthorized
  const onAccessLostRef = useRef(onAccessLost)
  onAccessLostRef.current = onAccessLost

  const sendPresence = useCallback(
    (tab: NavTab, file: string | null, line: number | null) => {
      const ws = wsRef.current
      if (!ws || ws.readyState !== WebSocket.OPEN) return
      ws.send(
        JSON.stringify({
          type: 'presence_update',
          active_tab: tab,
          active_file: file,
          active_line: line,
        }),
      )
    },
    [],
  )

  useEffect(() => {
    if (!isServerMode || !isAuthenticated || !activeRepoId) {
      onPresenceRef.current([])
      return
    }
    let closed = false
    let reconnectTimer: number | null = null
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    const wsUrl = `${proto}//${window.location.host}/ws/workspace/${encodeURIComponent(activeRepoId)}`

    const connect = () => {
      if (closed) return
      const ws = new WebSocket(wsUrl)
      wsRef.current = ws
      ws.onopen = () => {
        ws.send(
          JSON.stringify({
            type: 'presence_update',
            active_tab: activeTabRef.current,
            active_file: activeWriteFileRef.current,
            active_line: activeWriteLineRef.current,
          }),
        )
      }
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data))
          if (msg.type === 'presence' && Array.isArray(msg.users)) {
            onPresenceRef.current(msg.users)
          } else if (msg.type === 'workspace_mutated') {
            onMutatedRef.current(activeRepoId)
          } else if (msg.type === 'compile_finished') {
            onCompileRef.current(activeRepoId, msg.ok !== false)
          }
        } catch {
          // ignore
        }
      }
      ws.onclose = (ev) => {
        if (closed) return
        if (ev.code === 4401) {
          onUnauthorizedRef.current()
          return
        }
        if (ev.code === 4403 || ev.code === 4404) {
          onAccessLostRef.current()
          return
        }
        reconnectTimer = window.setTimeout(connect, 2500)
      }
    }
    connect()

    return () => {
      closed = true
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer)
      if (wsRef.current) {
        try {
          wsRef.current.close()
        } catch {
          // ignore
        }
        wsRef.current = null
      }
    }
  }, [isServerMode, isAuthenticated, activeRepoId, activeTabRef, activeWriteFileRef, activeWriteLineRef])

  useEffect(() => {
    sendPresence(
      activeTab,
      activeTab === 'write' ? activeWriteFileRef.current : null,
      activeTab === 'write' ? activeWriteLineRef.current : null,
    )
  }, [activeTab, activeWriteFileRef, activeWriteLineRef, sendPresence])

  return { sendPresence }
}
