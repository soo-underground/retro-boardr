import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Flame,
  KeyRound,
  UserRound,
  UsersRound,
  X,
} from 'lucide-react'
import { SoloDemo } from './SoloDemo'
import { invitation, recordPageEvent, type Snapshot } from './api'
import { embedded, mini, telegramInvitation } from './telegram'
import { BrowserTransfer, TelegramEntry } from './TelegramProfile'
import { useWebLogin, WebLoginOption } from './WebLoginOption'
import { errorMessage, type Controls } from './useBoard'
import crew from './crew.svg'
import matchLight from './match-light.webp'
import matchDark from './match-dark.webp'
import meetingLight from './meeting-light.webp'
import meetingDark from './meeting-dark.webp'
import timeLight from './time-light.webp'
import timeDark from './time-dark.webp'

function readInvitation() {
  const value = new URLSearchParams(location.hash.slice(1)).get('invite')
  return value?.replace(/[-\s]/g, '').toUpperCase() ?? ''
}

export function useInvitation() {
  const [code, setCode] = useState(readInvitation)
  function dismiss() {
    history.replaceState(history.state, '', location.pathname + location.search)
    setCode('')
  }
  useEffect(() => {
    const update = () => setCode(readInvitation())
    window.addEventListener('hashchange', update)
    return () => window.removeEventListener('hashchange', update)
  }, [])
  return { invite: code, dismiss }
}

function Screenshots() {
  const match = 'У вас мэтч! Кому-то тоже понравилось: «Прод в этом спринте не падал»'
  const meeting = 'Обсудим вместе. Завершили 8 из 8. 6 карточек. На ревью закидывают 10к строк слопа. 5 лайков.'
  const time = 'Созвон можно пропустить. Лайки собрали только хорошие. Человеко-часы спасены!'
  return (
    <div className="screens">
      <div className="screen-match love-note">
        <svg className="rays" viewBox="0 0 42 46" fill="none" aria-hidden="true">
          <path d="M37 18 Q33 10 32 4 M26 26 Q19 21 9 14 M23 38 Q12 37 4 39" stroke="currentColor" strokeWidth="3.6" strokeLinecap="round"/>
        </svg>
        <img src={matchLight} width="772" height="204" alt={match} />
        <img src={matchDark} width="772" height="204" alt={match} />
      </div>
      <svg className="sparks" viewBox="0 0 62 68" fill="none" aria-hidden="true">
        <path d="M37 6Q39 23 53 24Q39 26 37 43Q35 26 21 24Q35 23 37 6Z" fill="currentColor" />
        <path d="M13 36Q14 46 23 47Q14 48 13 58Q12 48 3 47Q12 46 13 36Z" fill="#ff9a76"/>
      </svg>
      <div className="outcomes">
        <div className="meeting-shot">
          <img src={meetingLight} width="608" height="316" alt={meeting} />
          <img src={meetingDark} width="608" height="316" alt={meeting} />
        </div>
        <span className="either">или</span>
        <div className="time-shot">
          <img src={timeLight} width="608" height="316" alt={time} />
          <img src={timeDark} width="608" height="316" alt={time} />
        </div>
      </div>
    </div>
  )
}

export type EntryMode = 'login' | 'code' | 'create' | null

type Props = Controls & {
  invite: string
  demo: boolean
  onDemoChange: (active: boolean) => void
  mode: EntryMode
  onModeChange: (mode: EntryMode) => void
  dismiss: () => void
  clearError: () => void
  error: string
  state: Snapshot
}

export function TeamEntry({
  send, busy, invite, dismiss, clearError, error, state, demo, onDemoChange, mode, onModeChange,
}: Props) {
  const currentTeam = state.team?.name
  const sameTeam = !!invite && invite === state.team?.code
  const showTelegram = !!(mini?.initData && state.telegram)
  const [invitedTeam, setInvitedTeam] = useState('')
  const [previewError, setPreviewError] = useState('')
  const [attempt, setAttempt] = useState(0)
  // Opening a dialog or returning from the demo is still the same landing visit.
  const counted = useRef(false)
  useEffect(() => {
    if (demo || counted.current) return
    counted.current = true
    if (!invite) recordPageEvent('landing')
    else if (!mini) recordPageEvent('web_invites')
  }, [demo, invite])

  useEffect(() => {
    if (!invite || sameTeam) return
    let active = true
    setPreviewError('')
    setInvitedTeam('')
    invitation(invite).then(
      result => { if (active) setInvitedTeam(result.teamName) },
      reason => { if (active) setPreviewError(errorMessage(reason)) },
    )
    return () => { active = false }
  }, [invite, sameTeam, attempt])
  const dialog = useRef<HTMLDialogElement>(null)
  const web = useWebLogin()
  const [typedName, setName] = useState<string>()
  const name = typedName ?? web.account?.name ?? mini?.name ?? ''
  const [teamName, setTeamName] = useState('')
  const [code, setCode] = useState('')
  const [profiles, setProfiles] = useState(false)
  const create = mode === 'create'
  const canEnter = !web.pending && !web.expired && name.trim()
    && (create ? teamName.trim() : invite ? invitedTeam : code.trim())
  const blocked = busy || web.pending

  useLayoutEffect(() => {
    const node = dialog.current
    if (!mode || !node) return
    if (!node.open) node.showModal()
    node.scrollTop = 0
    node.querySelector<HTMLElement>('#team, #code, .tg-login, .by-code')?.focus({ preventScroll: true })
  }, [mode])
  useLayoutEffect(() => {
    if (!demo) window.scrollTo(0, 0)
  }, [demo])

  function changeMode(next: EntryMode) {
    if (web.pending || web.error) web.cancel()
    clearError()
    onModeChange(next)
  }

  async function enterTeam() {
    if (!canEnter) return
    const profile = { name: name.trim(), webTicket: web.account?.ticket }
    const entered = await send(
      create
        ? { kind: 'teams', teamName: teamName.trim(), ...profile }
        : { kind: 'join', code: invite || code.trim(), ...profile },
    )
    if (entered) {
      onDemoChange(false)
      if (invite) dismiss()
    }
  }

  const destination = invite || (mode === 'code' ? code : '')
  const telegramUrl = !mini && (!invite || invitedTeam || sameTeam)
    ? telegramInvitation(destination, state.telegram?.bot)
    : undefined
  const webLogin = telegramUrl && state.telegram?.webLogin && !embedded && !sameTeam ? (
    <WebLoginOption
      login={web} send={send} busy={busy} dismiss={dismiss} clearError={clearError}
      code={destination} invited={!!invite}
    />
  ) : null
  const miniLink = telegramUrl && !web.pending && (
    <a className="subtle" href={telegramUrl} rel="noreferrer">
      Открыть в Telegram <ArrowUpRight size={15} aria-hidden="true" />
    </a>
  )

  const form = (
    <form onSubmit={event => {
      event.preventDefault()
      void enterTeam()
    }}>
      {invite && webLogin && (
        <>
          {webLogin}
          {!web.account && <div className="division">или</div>}
        </>
      )}
      {!invite && (create ? (
        <>
          <label htmlFor="team">Название команды</label>
          <div className="field">
            <UsersRound size={19} />
            <input id="team" autoComplete="off" placeholder="Например, Маяк" required
              maxLength={64} value={teamName} onChange={event => setTeamName(event.target.value)} />
          </div>
        </>
      ) : (
        <>
          <label htmlFor="code">Код команды</label>
          <div className="field">
            <KeyRound size={19} />
            <input id="code" autoComplete="off" autoCapitalize="characters" spellCheck={false}
              placeholder="XXXX-XXXX-XXXX" maxLength={64} required value={code}
              onChange={event => setCode(event.target.value)} />
          </div>
        </>
      ))}
      <label htmlFor="nickname">Имя или ник</label>
      <div className="field">
        <UserRound size={19} />
        <input id="nickname" autoComplete="off" placeholder="Например, Саша" required
          maxLength={32} value={name} onChange={event => setName(event.target.value)} />
      </div>
      {!invite && webLogin && <div className="inline-profile">{webLogin}</div>}
      {(showTelegram || web.account) && (
        <small className="telegram-hint">
          {web.account && !create
            ? 'Если вы уже в команде, откроется ваш прежний профиль.'
            : 'Мы привяжем ваш Telegram к команде. Уведомления включаются отдельно.'}
        </small>
      )}
      <button type="submit" className="primary submit-team" disabled={busy || !canEnter}>
        {create ? 'Создать команду' : 'Войти в команду'} <ArrowRight size={18} />
      </button>
    </form>
  )

  const invitationPanel = (
    <section className="team-panel panel" aria-labelledby="team-name">
      {previewError ? (
        <>
          <h2 id="team-name">Не удалось открыть приглашение</h2>
          <p role="alert">{previewError}</p>
          <button className="secondary" type="button" onClick={() => setAttempt(n => n + 1)}>
            Проверить ещё раз
          </button>
        </>
      ) : (
        <>
          <h2 className="panel-title" id="team-name">
            <img width="96" height="48" src={crew} alt="" />
            <span>Вас пригласили в команду</span>
            <strong className="invite-team" aria-live="polite">
              {sameTeam ? currentTeam : invitedTeam || 'Проверяем приглашение…'}
            </strong>
          </h2>
          {sameTeam ? (
            <>
              <p>Вы уже в команде под именем «{state.me?.name}».</p>
              <button type="button" className="primary submit-team" onClick={dismiss}>
                Открыть доску <ArrowRight size={19} />
              </button>
            </>
          ) : (
            <>
              {currentTeam && <p>При входе вы смените доску. Ваши оценки в «{currentTeam}» сохранятся.</p>}
              {form}
            </>
          )}
        </>
      )}
      <div className="other-ways">
        {!sameTeam && (
          <button type="button" className="subtle" disabled={blocked} onClick={() => {
            changeMode(currentTeam ? null : 'login')
            dismiss()
          }}>
            {currentTeam ? 'Остаться на своей доске' : 'Другая команда'}
          </button>
        )}
        {miniLink}
      </div>
      {showTelegram && !sameTeam && (
        <details className="other-profiles" onToggle={event => setProfiles(event.currentTarget.open)}>
          <summary>Мои команды в Telegram</summary>
          {profiles && <TelegramEntry state={state} send={send} busy={busy} dismiss={dismiss} />}
        </details>
      )}
    </section>
  )

  const openCreate = () => changeMode('create')
  return (
    <>
      {demo ? (
        <SoloDemo onExit={() => onDemoChange(false)} invited={!!invite} onCreate={invite ? undefined : openCreate} />
      ) : (
        <main className={invite ? 'concept invited' : 'concept front'}>
          <div className="pitch">
            <h1>Ретро уже идёт. <span>А созвон точно нужен?</span></h1>
            <p>Свайпайте карточки коллег и встречайтесь, только&nbsp;когда есть что обсудить.</p>
            <div className="actions">
              <button type="button" className={invite ? 'secondary try' : 'primary try'}
                onClick={() => { clearError(); onDemoChange(true) }} disabled={blocked}>
                <Flame size={21} strokeWidth={1.6} fill="currentColor" aria-hidden="true" />
                Попробовать одному
              </button>
              <small>{invite ? '6 карточек · без входа в команду' : '6 карточек · без регистрации'}</small>
              {!invite && (
                <button type="button" className="secondary make-team" aria-haspopup="dialog" onClick={openCreate}>
                  Создать команду <ArrowRight size={16} aria-hidden="true" />
                </button>
              )}
            </div>
            {invite && <Screenshots />}
          </div>
          {invite ? invitationPanel : <div className="stage-art"><Screenshots /></div>}
        </main>
      )}
      {mode && !invite && (
        <dialog className="entry-modal" ref={dialog} aria-labelledby="entry-heading"
          onCancel={event => { if (busy) event.preventDefault() }}
          onClose={() => changeMode(null)}
          onClick={event => {
            if (!busy && event.target === event.currentTarget) dialog.current?.close()
          }}>
          <section className="team-panel">
            <button type="button" className="icon close" disabled={busy}
              onClick={() => dialog.current?.close()} aria-label="Закрыть">
              <X size={21} />
            </button>
            {mode === 'code' && (
              <button type="button" className="icon return" disabled={busy}
                onClick={() => changeMode('login')} aria-label="Назад">
                <ArrowLeft size={21} />
              </button>
            )}
            <div className="panel-title">
              <img width="96" height="48" src={crew} alt="" />
              <h2 id="entry-heading">{create ? 'Создать команду' : mode === 'code' ? 'Войти по коду' : 'Войти в команду'}</h2>
            </div>
            {mode === 'login' ? (
              <>
                {showTelegram && <TelegramEntry state={state} send={send} busy={busy} />}
                {webLogin}
                <button type="button" className="secondary by-code" disabled={blocked} onClick={() => changeMode('code')}>
                  <KeyRound size={19} /> Войти по коду
                </button>
                {web.account && <button type="button" className="subtle" disabled={busy} onClick={openCreate}>Создать команду</button>}
                {showTelegram && (
                  <div className="telegram-entry transfer">
                    <BrowserTransfer send={send} busy={busy} compact />
                  </div>
                )}
              </>
            ) : form}
            {error && <p className="entry-error" role="alert">{error}</p>}
            {miniLink && <div className="other-ways">{miniLink}</div>}
          </section>
        </dialog>
      )}
    </>
  )
}
