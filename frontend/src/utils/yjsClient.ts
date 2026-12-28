/**
 * Lightweight Yjs WebSocket client compatible with PaperOps FastAPI /ws/yjs/{repo_id}
 * (standard y-protocols sync + awareness binary framing).
 */

import * as Y from 'yjs'
import * as syncProtocol from 'y-protocols/sync'
import * as awarenessProtocol from 'y-protocols/awareness'
import * as encoding from 'lib0/encoding'
import * as decoding from 'lib0/decoding'

const MSG_SYNC = 0
const MSG_AWARENESS = 1

export interface YjsPeerUser {
  name: string
  color: string
  colorLight?: string
}

export interface YjsSyncedBinding {
  doc: Y.Doc
  text: Y.Text
  awareness: awarenessProtocol.Awareness
  undoManager: Y.UndoManager
}

export interface YjsFileSession {
  doc: Y.Doc
  text: Y.Text
  awareness: awarenessProtocol.Awareness
  undoManager: Y.UndoManager
  destroy: () => void
}

export function createYjsFileSession(opts: {
  repoId: string
  filePath: string
  user: YjsPeerUser
  onSynced?: (initialText: string, binding: YjsSyncedBinding) => void
  onStatusChange?: (status: 'connecting' | 'connected' | 'disconnected') => void
  onFatalClose?: (code: number, reason: string) => void
}): YjsFileSession {
  const makeFreshBinding = (): YjsSyncedBinding => {
    const d = new Y.Doc()
    const t = d.getText('codemirror')
    const aw = new awarenessProtocol.Awareness(d)
    const um = new Y.UndoManager(t)
    aw.setLocalStateField('user', {
      name: opts.user.name,
      color: opts.user.color,
      colorLight: opts.user.colorLight ?? `${opts.user.color}33`,
    })
    return { doc: d, text: t, awareness: aw, undoManager: um }
  }

  let current: YjsSyncedBinding = makeFreshBinding()
  let ws: WebSocket | null = null
  let destroyed = false
  let syncedThisConn = false
  let reconnectTimer: number | null = null
  let isReconnect = false

  const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  const wsUrl = `${wsProto}//${window.location.host}/ws/yjs/${encodeURIComponent(
    opts.repoId,
  )}?path=${encodeURIComponent(opts.filePath)}`

  const sendBytes = (bytes: Uint8Array) => {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(bytes)
    }
  }

  const handleDocUpdate = (update: Uint8Array, origin: unknown) => {
    if (origin === 'remote') return
    const encoder = encoding.createEncoder()
    encoding.writeVarUint(encoder, MSG_SYNC)
    syncProtocol.writeUpdate(encoder, update)
    sendBytes(encoding.toUint8Array(encoder))
  }

  const handleAwarenessUpdate = (
    { added, updated, removed }: { added: number[]; updated: number[]; removed: number[] },
    origin: unknown,
  ) => {
    if (origin === 'remote') return
    const changed = added.concat(updated).concat(removed)
    if (changed.length === 0) return
    const encoder = encoding.createEncoder()
    encoding.writeVarUint(encoder, MSG_AWARENESS)
    encoding.writeVarUint8Array(
      encoder,
      awarenessProtocol.encodeAwarenessUpdate(current.awareness, changed),
    )
    sendBytes(encoding.toUint8Array(encoder))
  }

  const attachListeners = (b: YjsSyncedBinding) => {
    b.doc.on('update', handleDocUpdate)
    b.awareness.on('update', handleAwarenessUpdate)
  }

  const detachListeners = (b: YjsSyncedBinding) => {
    b.doc.off('update', handleDocUpdate)
    b.awareness.off('update', handleAwarenessUpdate)
  }

  attachListeners(current)

  const sessionObj: YjsFileSession = {
    get doc() {
      return current.doc
    },
    get text() {
      return current.text
    },
    get awareness() {
      return current.awareness
    },
    get undoManager() {
      return current.undoManager
    },
    destroy: () => {
      destroyed = true
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer)
      }
      detachListeners(current)
      try {
        awarenessProtocol.removeAwarenessStates(current.awareness, [current.doc.clientID], 'local')
      } catch {
        // ignore
      }
      if (ws) {
        try {
          ws.close()
        } catch {
          // ignore
        }
        ws = null
      }
      current.undoManager.destroy()
      current.awareness.destroy()
      current.doc.destroy()
    },
  }

  const connect = () => {
    if (destroyed) return
    // On reconnect, allocate a fresh Y.Doc so we re-sync cleanly from the authoritative
    // server state without ever merging a stale pre-restart CRDT copy!
    if (isReconnect) {
      const prev = current
      detachListeners(prev)
      current = makeFreshBinding()
      attachListeners(current)
      try {
        prev.undoManager.destroy()
        prev.awareness.destroy()
        prev.doc.destroy()
      } catch {
        // ignore
      }
    }
    syncedThisConn = false
    opts.onStatusChange?.('connecting')
    const socket = new WebSocket(wsUrl)
    socket.binaryType = 'arraybuffer'
    ws = socket

    socket.onopen = () => {
      if (destroyed) {
        socket.close()
        return
      }
      opts.onStatusChange?.('connected')
      // Initiate SyncStep1 + broadcast our local awareness state
      const syncEnc = encoding.createEncoder()
      encoding.writeVarUint(syncEnc, MSG_SYNC)
      syncProtocol.writeSyncStep1(syncEnc, current.doc)
      sendBytes(encoding.toUint8Array(syncEnc))

      const awEnc = encoding.createEncoder()
      encoding.writeVarUint(awEnc, MSG_AWARENESS)
      encoding.writeVarUint8Array(
        awEnc,
        awarenessProtocol.encodeAwarenessUpdate(current.awareness, [current.doc.clientID]),
      )
      sendBytes(encoding.toUint8Array(awEnc))
    }

    socket.onmessage = (ev) => {
      if (destroyed || !(ev.data instanceof ArrayBuffer)) return
      const buf = new Uint8Array(ev.data)
      const decoder = decoding.createDecoder(buf)
      const msgType = decoding.readVarUint(decoder)
      if (msgType === MSG_SYNC) {
        const encoder = encoding.createEncoder()
        encoding.writeVarUint(encoder, MSG_SYNC)
        const syncMsgType = syncProtocol.readSyncMessage(decoder, encoder, current.doc, 'remote')
        if (encoding.length(encoder) > 1) {
          sendBytes(encoding.toUint8Array(encoder))
        }
        if (syncMsgType === syncProtocol.messageYjsSyncStep2 && !syncedThisConn) {
          syncedThisConn = true
          opts.onSynced?.(current.text.toString(), current)
        }
      } else if (msgType === MSG_AWARENESS) {
        const update = decoding.readVarUint8Array(decoder)
        awarenessProtocol.applyAwarenessUpdate(current.awareness, update, 'remote')
      }
    }

    socket.onclose = (ev) => {
      if (destroyed) return
      opts.onStatusChange?.('disconnected')
      // Do NOT loop-reconnect on fatal auth/permission/missing-file close codes!
      if (ev.code === 4401 || ev.code === 4403 || ev.code === 4404) {
        opts.onFatalClose?.(ev.code, ev.reason || '')
        return
      }
      isReconnect = true
      reconnectTimer = window.setTimeout(connect, 2000)
    }

    socket.onerror = () => {
      try {
        socket.close()
      } catch {
        // ignore
      }
    }
  }

  connect()

  return sessionObj
}
