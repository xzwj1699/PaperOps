import { useEffect, type MutableRefObject } from 'react'
import { EditorState, type Compartment } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import { history, historyKeymap } from '@codemirror/commands'
import { yCollab, yUndoManagerKeymap } from 'y-codemirror.next'
import type { ToastAction } from '../../components/Toast'
import type { AuthUser } from '../../types'
import { countLatexWords } from '../../utils/latexEditorUtils'
import { createYjsFileSession, type YjsFileSession } from '../../utils/yjsClient'

interface UseWriteYjsCollabParams {
  serverMode: boolean
  repoId: string
  activeFile: string | null
  currentUser: AuthUser | null
  previewFigure: string | null
  lang: 'zh' | 'en'
  editorViewRef: MutableRefObject<EditorView | null>
  collabCompartmentRef: MutableRefObject<Compartment>
  historyCompartmentRef: MutableRefObject<Compartment>
  readOnlyCompartmentRef: MutableRefObject<Compartment>
  yjsSessionRef: MutableRefObject<YjsFileSession | null>
  yjsBoundFileRef: MutableRefObject<string | null>
  savedContentRef: MutableRefObject<string>
  canEditRef: MutableRefObject<boolean>
  pendingSilentPeekRef: MutableRefObject<{ file: string; line: number } | null>
  onUnauthorizedRef: MutableRefObject<(() => void) | undefined>
  setYjsStatus: (st: 'off' | 'connecting' | 'connected' | 'disconnected') => void
  setDirty: (v: boolean) => void
  setWordCounts: (wc: { total: number; selected: number }) => void
  scrollEditorToLine: (lineNumber: number, flash?: boolean, silent?: boolean) => void
  onToast: (
    type: 'success' | 'error' | 'info',
    title: string,
    detail?: string,
    action?: ToastAction,
  ) => void
}

export function useWriteYjsCollab({
  serverMode,
  repoId,
  activeFile,
  currentUser,
  previewFigure,
  lang,
  editorViewRef,
  collabCompartmentRef,
  historyCompartmentRef,
  readOnlyCompartmentRef,
  yjsSessionRef,
  yjsBoundFileRef,
  savedContentRef,
  canEditRef,
  pendingSilentPeekRef,
  onUnauthorizedRef,
  setYjsStatus,
  setDirty,
  setWordCounts,
  scrollEditorToLine,
  onToast,
}: UseWriteYjsCollabParams) {
  const currentUserId = currentUser?.id ?? null
  const currentUserName = currentUser?.display_name || currentUser?.handle || 'Me'
  const currentUserColor = currentUser?.color || '#3b82f6'

  useEffect(() => {
    const view = editorViewRef.current
    yjsBoundFileRef.current = null
    if (!serverMode || !activeFile || !currentUserId || previewFigure || !view) {
      if (yjsSessionRef.current) {
        yjsSessionRef.current.destroy()
        yjsSessionRef.current = null
      }
      if (view) {
        view.dispatch({
          effects: [
            collabCompartmentRef.current.reconfigure([]),
            historyCompartmentRef.current.reconfigure([history(), keymap.of(historyKeymap)]),
          ],
        })
      }
      setYjsStatus('off')
      return
    }

    view.dispatch({
      effects: [
        collabCompartmentRef.current.reconfigure([]),
        historyCompartmentRef.current.reconfigure([history(), keymap.of(historyKeymap)]),
      ],
    })
    if (yjsSessionRef.current) {
      yjsSessionRef.current.destroy()
      yjsSessionRef.current = null
    }

    let cancelled = false
    const session = createYjsFileSession({
      repoId,
      filePath: activeFile,
      user: {
        name: currentUserName,
        color: currentUserColor,
      },
      onStatusChange: (st) => {
        if (!cancelled) setYjsStatus(st)
      },
      onFatalClose: (code, reason) => {
        if (cancelled) return
        if (code === 4401) {
          onUnauthorizedRef.current?.()
        } else if (code === 4404) {
          onToast(
            'info',
            lang === 'en' ? 'File removed or moved' : '文件已被删除或重命名',
            reason || activeFile,
          )
        } else if (code === 4403) {
          onToast(
            'error',
            lang === 'en' ? 'Access restricted' : '编辑权限受限或已变更',
            reason || undefined,
          )
        }
      },
      onSynced: (initialText, binding) => {
        if (cancelled) return
        const curView = editorViewRef.current
        if (!curView) return
        savedContentRef.current = initialText
        setDirty(false)
        setWordCounts({ total: countLatexWords(initialText), selected: 0 })
        // CRITICAL: Never combine document replacement (`changes`) and `yCollab` attachment
        // in the same CodeMirror dispatch! Doing so causes y-codemirror.next's ViewPlugin to
        // observe the synthetic insert and push a duplicate copy of the file into Y.Text.
        curView.dispatch({
          effects: [
            collabCompartmentRef.current.reconfigure([]),
            historyCompartmentRef.current.reconfigure([]),
          ],
        })
        curView.dispatch({
          changes: { from: 0, to: curView.state.doc.length, insert: initialText },
        })
        curView.dispatch({
          effects: [
            collabCompartmentRef.current.reconfigure(
              yCollab(binding.text, binding.awareness, { undoManager: binding.undoManager }),
            ),
            historyCompartmentRef.current.reconfigure(
              canEditRef.current ? [keymap.of(yUndoManagerKeymap)] : [],
            ),
            readOnlyCompartmentRef.current.reconfigure(
              canEditRef.current
                ? []
                : [EditorState.readOnly.of(true), EditorView.editable.of(false)],
            ),
          ],
        })
        yjsBoundFileRef.current = activeFile

        const peek = pendingSilentPeekRef.current
        if (peek && peek.file === activeFile) {
          pendingSilentPeekRef.current = null
          window.requestAnimationFrame(() => {
            scrollEditorToLine(peek.line, true, true)
          })
        }
      },
    })
    yjsSessionRef.current = session

    return () => {
      cancelled = true
      yjsBoundFileRef.current = null
      if (editorViewRef.current) {
        editorViewRef.current.dispatch({
          effects: [
            collabCompartmentRef.current.reconfigure([]),
            historyCompartmentRef.current.reconfigure([history(), keymap.of(historyKeymap)]),
          ],
        })
      }
      session.destroy()
      if (yjsSessionRef.current === session) {
        yjsSessionRef.current = null
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverMode, repoId, activeFile, currentUserId, currentUserName, currentUserColor, previewFigure])
}
