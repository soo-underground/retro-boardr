import { useCallback, useEffect, useRef, useState } from 'react'
import { listen, request, type Action, type Snapshot } from './api'
import { mini } from './telegram'

export type Controls = Pick<ReturnType<typeof useBoard>, 'send' | 'busy'>

export function errorMessage(reason: unknown) {
  return reason instanceof TypeError || !(reason instanceof Error) || reason.name === 'TimeoutError'
    ? 'Нет связи с сервером. Проверьте подключение.'
    : reason.message
}

export function useBoard() {
  const [state, setState] = useState<Snapshot>()
  const [error, setError] = useState('')
  const [offline, setOffline] = useState(false)
  const [busy, setBusy] = useState(false)
  const [welcome, setWelcome] = useState<{ userId: number; kind: 'created' | 'joined' }>()
  const writing = useRef(false)
  const serial = useRef(0)

  const refresh = useCallback(async () => {
    if (writing.current) return
    const seq = ++serial.current
    try {
      const current = await request()
      if (seq === serial.current) {
        setState(current)
        setOffline(false)
      }
    } catch {
      if (seq === serial.current) setOffline(true)
    }
  }, [])

  useEffect(() => {
    void refresh()
    if (state?.me) return listen(refresh)
  }, [state?.me?.id, refresh])

  const send = useCallback(
    async (action: Action, onError: (message: string) => void = setError) => {
      if (writing.current) return false
      writing.current = true
      ++serial.current
      setBusy(true)
      setError('')
      try {
        const next = await request(action, state)
        setState(next)
        if (mini?.initData && next.me && next.telegram?.linked &&
            (action.kind === 'teams' || action.kind === 'join')) {
          setWelcome({ userId: next.me.id, kind: action.kind === 'teams' ? 'created' : 'joined' })
        } else if (next.me?.id !== state?.me?.id) {
          setWelcome(undefined)
        }
        setOffline(false)
        return true
      } catch (reason) {
        onError(errorMessage(reason))
        return false
      } finally {
        writing.current = false
        setBusy(false)
        // Also receive commits made by a second participant during this write.
        void refresh()
      }
    },
    [refresh, state],
  )

  return {
    state, send, busy, error, offline, refresh, clearError: () => setError(''),
    welcome: welcome?.userId === state?.me?.id ? welcome?.kind : undefined,
    closeWelcome: () => setWelcome(undefined),
  }
}
