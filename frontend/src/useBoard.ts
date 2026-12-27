import { useCallback, useEffect, useRef, useState } from 'react'
import { listen, request, type Action, type Snapshot } from './api'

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
        setState(await request(action, state))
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

  return { state, send, busy, error, offline, refresh, clearError: () => setError('') }
}
