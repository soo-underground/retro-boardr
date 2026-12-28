import { useEffect, useState } from 'react'
import { ArrowRight, Bell, BellOff, KeyRound, Link2, Send, Unlink } from 'lucide-react'
import {
  remind, telegramCode, telegramProfiles,
  type Action, type Snapshot, type TeamState, type TelegramProfiles,
} from './api'
import { mini, telegramInvitation } from './telegram'
import { errorMessage, type Controls } from './useBoard'

type Props = Controls & { state: TeamState }

function TelegramAvatar({ url }: { url: string | null }) {
  const [failed, setFailed] = useState(false)
  // Only the server's verified hint, never a photo URL read from the location.
  const allowed = /^https:\/\/(?:t\.me\/i\/userpic|cdn\d*\.telesco\.pe)\/[A-Za-z0-9_./=-]{1,2048}$/
  if (!url || failed || !allowed.test(url) || url.split('/').includes('..')) return null
  return (
    <img className="avatar" referrerPolicy="no-referrer" alt="" src={url} onError={() => setFailed(true)} />
  )
}

export function BrowserTransfer({
  send, busy, dismiss, compact,
}: Controls & { dismiss?: () => void; compact?: boolean }) {
  const [error, setError] = useState('')
  const [showCode, setShowCode] = useState(false)
  const [code, setCode] = useState('')

  async function redeem() {
    const value = code.replace(/[-\s]/g, '').toUpperCase()
    setError('')
    if (value && await send({ kind: 'telegram/redeem', code: value }, setError)) dismiss?.()
  }

  const transfer = (
    <>
      <button
        className="subtle"
        aria-expanded={showCode}
        disabled={busy}
        onClick={() => setShowCode(!showCode)}
      >
        <KeyRound size={17} /> У меня есть код привязки
      </button>
      {showCode && (
        <form onSubmit={event => {
          event.preventDefault()
          void redeem()
        }}>
          <label htmlFor="link-code">Код привязки</label>
          <input
            id="link-code"
            autoFocus
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            placeholder="XXXX-XXXX-XXXX"
            maxLength={64}
            required
            value={code}
            onChange={event => setCode(event.target.value)}
          />
          <small>
            Введите свой одноразовый код из браузера. Он действует пять минут.
          </small>
          <button className="primary" disabled={busy || !code.trim()}>Привязать и войти</button>
        </form>
      )}
      {error && <small className="telegram-error" role="alert">{error}</small>}
    </>
  )

  return compact ? transfer : (
    <details className="transfer telegram-entry">
      <summary>Уже пользовались retro-boardr в браузере?</summary>
      <small>Чтобы войти с теми же правами, получите код в разделе «Профиль Telegram» на доске в браузере.</small>
      {transfer}
    </details>
  )
}

export function TelegramTeams({ teams, busy, restore }: {
  teams: TelegramProfiles['profiles']
  busy: boolean
  restore: (id: number) => void
}) {
  return (
    <div className="telegram-teams">
      {teams.map(({ teamId, teamName, name, round, remaining }) => (
        <button type="button" className="secondary" key={teamId} disabled={busy} onClick={() => restore(teamId)}>
          <span>
            {teamName}
            <small>{name} · Раунд {round} · {remaining ? 'Осталось оценить ' + remaining : 'Всё оценено'}</small>
          </span>
          <ArrowRight size={18} />
        </button>
      ))}
    </div>
  )
}

export function TelegramEntry({
  state, send, busy, dismiss,
}: Controls & { state: Snapshot; dismiss?: () => void }) {
  const [data, setData] = useState<TelegramProfiles>()
  const [error, setError] = useState('')
  const inTeam = !!state.me && !dismiss

  useEffect(() => {
    let active = true
    setError('')
    telegramProfiles(state).then(
      result => { if (active) setData(result) },
      reason => { if (active) setError(errorMessage(reason)) },
    )
    return () => { active = false }
    // Ordinary board polling must not replay the signed launch data.
  }, [state.me?.id, state.telegram?.linked])

  async function restore(teamId: number) {
    setError('')
    if (await send({ kind: 'telegram/restore', teamId }, setError)) dismiss?.()
  }
  const teams = data?.profiles.filter(p => !inTeam || p.teamId !== state.team?.id || !state.telegram?.linked)

  return (
    <div className="telegram-entry">
      {data && (
        <strong className="telegram-heading">
          <TelegramAvatar url={data.avatar} />
          {teams?.length ? 'Мои команды' : 'Telegram'}{mini?.name && ' · ' + mini.name}
        </strong>
      )}
      {!!teams?.length && <TelegramTeams teams={teams} busy={busy} restore={restore} />}
      {inTeam && !!teams?.length && <small>При переходе на другую доску черновик пропадёт.</small>}
      {(inTeam || dismiss) && <BrowserTransfer send={send} busy={busy} dismiss={dismiss} compact={inTeam} />}
      {error && <small className="telegram-error" role="alert">{error}</small>}
    </div>
  )
}

function OpenTelegram({ bot }: { bot: string }) {
  return (
    <a className="telegram-link" href={telegramInvitation('', bot)} target="_blank" rel="noreferrer">
      <Send size={17} /> Открыть в Telegram
    </a>
  )
}

function LinkCode({ state, bot }: { state: TeamState; bot: string }) {
  const [pending, setPending] = useState(false)
  const [code, setCode] = useState('')
  const [expires, setExpires] = useState(0)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!code) return
    const timer = window.setTimeout(() => setCode(''), expires - Date.now())
    return () => clearTimeout(timer)
  }, [code, expires])

  async function generate() {
    setPending(true)
    setError('')
    try {
      const result = await telegramCode(state)
      setCode(result.code.match(/.{1,4}/g)?.join('-') ?? result.code)
      setExpires(Date.now() + result.expiresIn * 1000)
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setPending(false)
    }
  }

  return code ? (
    <>
      <input
        aria-label="Код привязки"
        className="team-code"
        readOnly
        value={code}
        onFocus={event => event.target.select()}
      />
      <small>
        Код действует до {new Date(expires).toLocaleTimeString('ru-RU')}. Никому его не передавайте.
        Оставайтесь на доске в браузере. В Telegram выберите «У меня есть код привязки» и введите код.
      </small>
      <OpenTelegram bot={bot} />
    </>
  ) : (
    <>
      <p>Получите одноразовый код и введите его в приложении бота. Код даёт доступ к вашему профилю.</p>
      <button className="primary" disabled={pending} onClick={generate}>
        <KeyRound size={17} /> Получить код привязки
      </button>
      {expires > 0 && <small>Срок действия кода истёк.</small>}
      {error && <small className="telegram-error" role="alert">{error}</small>}
    </>
  )
}

export function TelegramProfile({ state, busy, send }: Props) {
  const [confirm, setConfirm] = useState(false)
  const [error, setError] = useState('')
  if (!state.telegram) return <h2 id="team-action">Telegram недоступен</h2>
  const { linked, enabled, bot } = state.telegram

  async function change(action: Action) {
    setError('')
    if (await send(action, setError)) setConfirm(false)
  }

  return (
    <>
      <h2 id="team-action">Профиль Telegram</h2>
      <p>«{state.team.name}» · {state.me.name}</p>
      {!linked ? (
        <>
          <p>
            После привязки вы сможете открывать эту доску через Telegram на других устройствах.
            Уведомления включаются отдельно.
          </p>
          {mini?.initData ? (
            <button className="primary" disabled={busy} onClick={() => change({ kind: 'telegram/link' })}>
              <Link2 size={17} /> Привязать Telegram
            </button>
          ) : <LinkCode state={state} bot={bot} />}
        </>
      ) : confirm ? (
        <>
          <p>
            Вход через Telegram и уведомления отключатся. Другие сеансы входа через Telegram
            в этой команде завершатся. Сохраните код команды для входа в прежнем браузере.
          </p>
          <div className="form-actions">
            <button className="subtle" disabled={busy} onClick={() => setConfirm(false)}>Отмена</button>
            <button className="primary danger" disabled={busy} onClick={() => change({ kind: 'telegram/unlink' })}>
              Подтвердить отвязку
            </button>
          </div>
        </>
      ) : (
        <>
          <strong>Telegram привязан</strong>
          <p>
            Уведомления {enabled ? 'включены' : 'выключены'}. Бот сообщит о новых карточках,
            мэтчах, итогах и новом раунде. Мэтчи за 30 секунд придут одним сообщением.
            Создатель команды сможет напомнить о голосовании.
          </p>
          {enabled || mini?.initData ? (
            <button
              className={enabled ? 'secondary' : 'primary'}
              disabled={busy}
              onClick={() => change({ kind: 'telegram/notifications', enabled: !enabled })}
            >
              {enabled ? <BellOff size={17} /> : <Bell size={17} />}
              {enabled ? 'Выключить уведомления' : 'Включить уведомления'}
            </button>
          ) : (
            <>
              <small>Чтобы включить уведомления, откройте профиль в Telegram.</small>
              <OpenTelegram bot={bot} />
            </>
          )}
          <button className="subtle telegram-unlink" disabled={busy} onClick={() => setConfirm(true)}>
            <Unlink size={16} /> Отвязать Telegram
          </button>
        </>
      )}
      {error && <small className="telegram-error" role="alert">{error}</small>}
      {mini?.initData && !confirm && <TelegramEntry state={state} send={send} busy={busy} />}
    </>
  )
}

export function Reminder({ state, busy }: { state: TeamState; busy: boolean }) {
  const [pending, setPending] = useState(false)
  const [status, setStatus] = useState('')
  async function queue() {
    setPending(true)
    setStatus('')
    try {
      const { queued } = await remind(state)
      setStatus(queued
        ? 'В очереди ' + queued + '. Повторить можно через 10 минут.'
        : 'Никто не подписался на напоминания или все уже получили их недавно.')
    } catch (reason) {
      setStatus(errorMessage(reason))
    } finally {
      setPending(false)
    }
  }
  return (
    <div className="reminder">
      <button className="secondary" disabled={busy || pending} onClick={queue}>
        <Bell size={17} /> Отправить напоминалку
      </button>
      <small aria-live="polite">
        {status || 'В Telegram тем, кто ещё голосует и включил уведомления.'}
      </small>
    </div>
  )
}
