import { useEffect, useLayoutEffect, useState } from 'react'
import {
  ArrowRight,
  CirclePlay,
  Flame,
  KeyRound,
  Send,
  UserRound,
  UsersRound,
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
      <div className="screen-match">
        <img loading="lazy" src={matchLight} width="772" height="204" alt={match} />
        <img loading="lazy" src={matchDark} width="772" height="204" alt={match} />
      </div>
      <div>
        <img loading="lazy" src={meetingLight} width="608" height="316" alt={meeting} />
        <img loading="lazy" src={meetingDark} width="608" height="316" alt={meeting} />
      </div>
      <div>
        <img loading="lazy" src={timeLight} width="608" height="316" alt={time} />
        <img loading="lazy" src={timeDark} width="608" height="316" alt={time} />
      </div>
    </div>
  )
}

function Intro({ onTry, busy, invited }: { onTry: () => void; busy: boolean; invited: boolean }) {
  return (
    <section className="intro" aria-labelledby="headline">
      <h1 id="headline">
        Ретро уже идёт. <span>А созвон точно нужен?</span>
      </h1>
      <p className="intro-lead">
        Собирайте темы в течение спринта, свайпайте карточки коллег и встречайтесь, только когда есть что обсудить.
      </p>
      <Screenshots />
      <section className="try-demo" aria-labelledby="demo-title">
        <div>
          <h2 id="demo-title">
            <Flame size={21} aria-hidden="true" /> Почти как Tinder
          </h2>
          <p>Только здесь вы узнаёте, что вас с&nbsp;коллегами бесит одно и то же.</p>
        </div>
        <div className="demo-action">
          <button type="button" className={invited ? 'secondary' : 'primary'} onClick={onTry} disabled={busy}>
            <CirclePlay size={21} /> Попробовать одному
          </button>
          <small>{invited ? '6 примеров · без вступления в команду' : '6 карточек · без регистрации'}</small>
        </div>
      </section>
    </section>
  )
}

type Props = Controls & {
  invite: string
  onDemoChange: (active: boolean) => void
  dismiss: () => void
  clearError: () => void
  state: Snapshot
  focusTeam?: boolean
}

export function TeamEntry({
  send, busy, invite, dismiss, clearError, state, focusTeam, onDemoChange,
}: Props) {
  const currentTeam = state.team?.name
  const sameTeam = !!invite && invite === state.team?.code
  const showTelegram = !!(mini?.initData && state.telegram)
  const [invitedTeam, setInvitedTeam] = useState('')
  const [previewError, setPreviewError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!invite) recordPageEvent('landing')
    else if (!mini) recordPageEvent('web_invites')
  }, [invite])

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
  const [screen, setScreen] = useState<'home' | 'demo' | 'newTeam'>(focusTeam ? 'newTeam' : 'home')
  const [create, setCreate] = useState(!invite)
  const web = useWebLogin()
  const [typedName, setName] = useState<string>()
  const name = typedName ?? web.account?.name ?? mini?.name ?? ''
  const [teamName, setTeamName] = useState('')
  const [code, setCode] = useState('')
  const [profiles, setProfiles] = useState(false)
  const canEnter = !web.pending && !web.expired && name.trim()
    && (create ? teamName.trim() : invite ? invitedTeam : code.trim())
  const tabs = ['Создать команду', 'Войти в команду']
  useLayoutEffect(() => {
    if (screen === 'home') window.scrollTo(0, 0)
    if (screen !== 'demo') return
    onDemoChange(true)
    return () => onDemoChange(false)
  }, [screen, onDemoChange])

  async function enterTeam() {
    if (!canEnter) return
    const profile = { name: name.trim(), webTicket: web.account?.ticket }
    const entered = await send(
      create
        ? { kind: 'teams', teamName: teamName.trim(), ...profile }
        : { kind: 'join', code: invite || code.trim(), ...profile },
    )
    if (entered && invite) dismiss()
  }

  if (screen === 'demo') {
    return (
      <SoloDemo
        onExit={() => setScreen('home')}
        invited={!!invite}
        onCreate={invite ? undefined : () => {
          setCreate(true)
          setScreen('newTeam')
        }}
      />
    )
  }

  const telegramUrl = !mini && (!invite || invitedTeam || sameTeam)
    ? telegramInvitation(invite || (create ? '' : code), state.telegram?.bot)
    : undefined
  const telegramOption = telegramUrl && state.telegram?.webLogin && !embedded && !sameTeam ? (
    <WebLoginOption
      login={web} send={send} busy={busy} dismiss={dismiss} clearError={clearError}
      code={invite || (create ? '' : code)} invited={!!invite} miniUrl={telegramUrl}
    />
  ) : telegramUrl && (
    <div className="telegram-option">
      <a href={telegramUrl} rel="noreferrer" aria-describedby="telegram-benefits">
        <Send size={19} aria-hidden="true" /> Открыть в Telegram
      </a>
      <small id="telegram-benefits">
        {invite
          ? 'В Telegram откроется приглашение в эту же команду.'
          : state.telegram
            ? 'Ваши команды сохранятся в профиле. Уведомления — по желанию.'
            : 'Откройте ретро прямо в приложении Telegram.'}
      </small>
      <span>или в браузере</span>
    </div>
  )

  const login = (
    <div className="panel login">
      {showTelegram && !invite && <TelegramEntry state={state} send={send} busy={busy} />}
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void enterTeam()
        }}
      >
        {!showTelegram && !invite && !telegramUrl && <img className="crew" src={crew} alt="" />}
        {invite ? (
          <>
            {previewError ? (
              <>
                <h2>Не удалось открыть приглашение</h2>
                <p role="alert">{previewError}</p>
                <button className="secondary" type="button" onClick={() => setAttempt(n => n + 1)}>
                  Проверить ещё раз
                </button>
              </>
            ) : (
              <>
                <div className="invite-team" aria-live="polite">
                  <UsersRound size={18} /> {sameTeam ? currentTeam : invitedTeam || 'Проверяем приглашение…'}
                </div>
                <h2>Вас пригласили на ретро</h2>
                <p>
                  {sameTeam
                    ? <>Вы уже в команде под именем «{state.me?.name}».</>
                    : 'Добавьте свои темы и оцените карточки коллег. Вместе решите, нужна ли встреча.'}
                  {currentTeam && !sameTeam && <> При входе вы смените доску. Ваши оценки в «{currentTeam}» сохранятся.</>}
                </p>
                {telegramOption}
              </>
            )}
          </>
        ) : (
          <>
            {!showTelegram && !web.account && <h2>Ретро команды</h2>}
            {telegramOption}
            <div className="entry-tabs" role="tablist" aria-label="Доступ к доске">
              {tabs.map((label, index) => (
                <button
                  type="button"
                  key={label}
                  role="tab"
                  aria-selected={create === (index === 0)}
                  tabIndex={create === (index === 0) ? 0 : -1}
                  onClick={() => {
                    setCreate(index === 0)
                    clearError()
                  }}
                  onKeyDown={(e) => {
                    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
                    e.preventDefault()
                    const next = e.currentTarget.parentElement!.children[
                      1 - index
                    ] as HTMLButtonElement
                    next.click()
                    next.focus()
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
            <p className="entry-guide">
              {create ? (
                <>Пригласите коллег по ссылке{state.telegram ? ' и напоминайте им о голосовании в Telegram.' : ' и откройте итоги, когда будете готовы.'}</>
              ) : 'Введите код от коллеги, чтобы добавить свои темы и оценить карточки команды.'}
            </p>
            {create ? (
              <>
                <label htmlFor="team">Название команды</label>
                <div className="field">
                  <UsersRound size={19} />
                  <input
                    id="team"
                    autoFocus={screen === 'newTeam'}
                    autoComplete="off"
                    placeholder="Например, Маяк"
                    required
                    maxLength={64}
                    value={teamName}
                    onChange={(e) => setTeamName(e.target.value)}
                  />
                </div>
              </>
            ) : (
              <>
                <label htmlFor="code">Код команды</label>
                <div className="field">
                  <KeyRound size={19} />
                  <input
                    id="code"
                    autoComplete="off"
                    autoCapitalize="characters"
                    spellCheck={false}
                    placeholder="XXXX-XXXX-XXXX"
                    maxLength={64}
                    required
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                  />
                </div>
              </>
            )}
          </>
        )}
        {sameTeam && (
          <button type="button" className="primary" onClick={dismiss}>
            Открыть доску <ArrowRight size={19} />
          </button>
        )}
        {!sameTeam && !previewError && (
          <>
            <label htmlFor="nickname">Имя или ник</label>
            <div className="field">
              <UserRound size={19} />
              <input
                id="nickname"
                autoComplete="off"
                placeholder="Например, Саша"
                required
                maxLength={32}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            {(showTelegram || web.account) && (
              <small className="telegram-hint">
                {web.account && !create
                  ? 'Если вы уже в команде, откроется ваш прежний профиль.'
                  : 'Мы привяжем ваш Telegram к команде. Уведомления включаются отдельно.'}
              </small>
            )}
            <button type="submit" className="primary" disabled={busy || !canEnter}>
              {create ? 'Создать команду' : 'Войти в команду'} <ArrowRight size={19} />
            </button>
          </>
        )}
        {invite && !sameTeam && (
          <button
            type="button"
            className="subtle"
            disabled={busy}
            onClick={() => {
              clearError()
              dismiss()
            }}
          >
            {currentTeam ? 'Остаться на своей доске' : 'Ввести другой код или создать команду'}
          </button>
        )}
        {!invite && !showTelegram && !web.account && (
          <small>
            {create
              ? 'После создания вы получите код и ссылку для коллег.'
              : 'Чтобы вернуться под своим именем, используйте прежний браузер.'}
          </small>
        )}
      </form>
      {showTelegram && !invite && <BrowserTransfer send={send} busy={busy} />}
      {showTelegram && invite && !sameTeam && (
        <details className="other-profiles" onToggle={event => setProfiles(event.currentTarget.open)}>
          <summary>Мои команды в Telegram</summary>
          {profiles && <TelegramEntry state={state} send={send} busy={busy} dismiss={dismiss} />}
        </details>
      )}
    </div>
  )

  return (
    <main className={'welcome landing' + (invite ? ' invited' : '')}>
      <Intro
        busy={busy || web.pending}
        invited={!!invite}
        onTry={() => {
          clearError()
          setScreen('demo')
        }}
      />
      {login}
    </main>
  )
}
