import { useEffect, useRef, useState } from 'react'
import { Send } from 'lucide-react'
import type { WebProfile } from './api'
import { webLoginRedirect } from './telegram'
import { TelegramTeams } from './TelegramProfile'
import { errorMessage, type Controls } from './useBoard'
import { loginWithTelegram } from './webLogin'

export function useWebLogin() {
  const controller = useRef<AbortController | null>(null)
  const [pending, setPending] = useState(false)
  const [account, setAccount] = useState<WebProfile>()
  const [expired, setExpired] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => () => controller.current?.abort(), [])
  useEffect(() => {
    if (!account) return
    const timer = window.setTimeout(() => {
      setAccount(undefined)
      setExpired(true)
    }, account.expiresIn * 1000)
    return () => clearTimeout(timer)
  }, [account])

  async function start() {
    if (controller.current) return
    const attempt = new AbortController()
    controller.current = attempt
    setPending(true)
    setError('')
    try {
      const verified = await loginWithTelegram(attempt.signal)
      if (!attempt.signal.aborted) {
        setAccount(verified)
        setExpired(false)
      }
    } catch (reason) {
      if (!attempt.signal.aborted) setError(errorMessage(reason))
    } finally {
      controller.current = null
      setPending(false)
    }
  }

  function cancel() {
    controller.current?.abort()
    setError('')
  }

  function reset() {
    cancel()
    setAccount(undefined)
    setExpired(false)
  }

  return { account, pending, expired, error, start, cancel, reset }
}

type Props = Controls & {
  login: ReturnType<typeof useWebLogin>
  code: string
  invited: boolean
  dismiss: () => void
  clearError: () => void
}

export function WebLoginOption({ login, send, busy, code, invited, dismiss, clearError }: Props) {
  const { account, pending, expired, error, start, reset } = login
  const redirect = webLoginRedirect(code)
  const fromLegacy = new URLSearchParams(location.hash.slice(1)).get('login') === 'telegram'
  const button = <><Send size={19} aria-hidden="true" /> Войти через Telegram</>

  if (account) {
    const restore = async (teamId: number) => {
      if (await send({ kind: 'telegram/web/restore', teamId, ticket: account.ticket }) && invited) dismiss()
    }
    const teams = <TelegramTeams teams={account.profiles} busy={busy} restore={restore} />
    return (
      <div className="telegram-entry web-account">
        <strong className="telegram-heading">
          {invited ? 'Telegram' : 'Мои команды'}{account.name && ' · ' + account.name}
        </strong>
        {invited ? (
          !!account.profiles.length && <details>
            <summary>Мои команды</summary>
            {teams}
          </details>
        ) : account.profiles.length ? teams : (
          <small>Пока нет привязанных команд. Создайте свою или войдите по коду.</small>
        )}
        <button type="button" className="subtle" disabled={busy} onClick={() => { clearError(); reset() }}>
          Продолжить без Telegram
        </button>
      </div>
    )
  }

  return (
    <>
      {redirect ? (
        <a className="tg-login" href={redirect} rel="noreferrer">{button}</a>
      ) : (
        <button type="button" className="tg-login" disabled={busy || pending}
          autoFocus={fromLegacy} onClick={() => { clearError(); void start() }}>
          {pending ? 'Подтвердите вход в Telegram' : button}
        </button>
      )}
      {pending ? (
        <button type="button" className="subtle" onClick={login.cancel}>Отменить вход</button>
      ) : (
        <>
          {error && <small className="telegram-error" role="alert">{error}</small>}
          {expired && !error && <small role="alert">Время на выбор команды истекло. Войдите ещё раз.</small>}
          {redirect && <small>Продолжите вход на {new URL(redirect).host}</small>}
          {fromLegacy && !redirect && <small>Вы на основном сайте. Нажмите кнопку выше, чтобы подтвердить вход.</small>}
          {expired && <button type="button" className="subtle" onClick={reset}>Продолжить без Telegram</button>}
        </>
      )}
    </>
  )
}
