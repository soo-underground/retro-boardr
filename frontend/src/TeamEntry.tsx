import { useEffect, useState } from 'react'
import {
  ArrowRight,
  CirclePlay,
  Heart,
  KeyRound,
  ListChecks,
  PencilLine,
  UserRound,
  UsersRound,
} from 'lucide-react'
import { SoloDemo } from './SoloDemo'
import { recordPageEvent, type Snapshot } from './api'
import { mini } from './telegram'
import { TelegramEntry } from './TelegramProfile'
import type { Controls } from './useBoard'
import crew from './crew.svg'

function readInvitation() {
  const value = new URLSearchParams(location.hash.slice(1)).get('invite')
  return value?.replace(/[-\s]/g, '').toUpperCase() ?? ''
}

export function useInvitation(currentCode?: string) {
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
  useEffect(() => {
    if (code && code === currentCode) dismiss()
  }, [code, currentCode])
  return { invite: code === currentCode ? '' : code, dismiss }
}

function Intro({ onTry, busy }: { onTry: () => void; busy: boolean }) {
  return (
    <section className="intro" aria-labelledby="headline">
      <h1 id="headline">
        А сегодня ретро <span>точно нужно?</span>
      </h1>
      <ul className="benefits">
        <li>
          <span className="tint1">
            <PencilLine />
          </span>
          <div>
            <strong>Собирайте темы весь спринт</strong>
            <p>Записывайте проблемы, идеи и удачи, пока помните детали.</p>
          </div>
        </li>
        <li>
          <span className="tint3">
            <Heart />
          </span>
          <div>
            <strong>Голосуйте свайпом</strong>
            <p>Один лайк от коллеги — и карточка на итоговой доске.</p>
          </div>
        </li>
        <li>
          <span className="tint2">
            <ListChecks />
          </span>
          <div>
            <strong>Встречайтесь, когда есть что обсудить</strong>
            <p>Если проблемы и идеи остались без лайков, ретро можно пропустить.</p>
          </div>
        </li>
      </ul>
      <div className="try-demo">
        <button type="button" className="primary" onClick={onTry} disabled={busy}>
          <CirclePlay size={21} /> Попробовать одному
        </button>
        <small>6 карточек · без регистрации</small>
      </div>
    </section>
  )
}

type Props = Controls & {
  invite: string
  dismiss: () => void
  clearError: () => void
  state: Snapshot
  focusTeam?: boolean
}

export function TeamEntry({ send, busy, invite, dismiss, clearError, state, focusTeam }: Props) {
  const currentTeam = state.team?.name
  const showTelegram = mini?.initData && state.telegram
  useEffect(() => {
    if (!invite) recordPageEvent('landing')
  }, [invite])
  const [screen, setScreen] = useState<'home' | 'demo' | 'newTeam'>(focusTeam ? 'newTeam' : 'home')
  const [create, setCreate] = useState(!invite)
  const [name, setName] = useState(mini?.name ?? '')
  const [teamName, setTeamName] = useState('')
  const [code, setCode] = useState('')
  const [profiles, setProfiles] = useState(false)
  const canEnter = name.trim() && (create ? teamName.trim() : invite || code.trim())
  const tabs = ['Создать команду', 'Войти в команду']

  if (screen === 'demo') {
    return (
      <SoloDemo
        onExit={() => setScreen('home')}
        onCreate={() => {
          setCreate(true)
          setScreen('newTeam')
        }}
      />
    )
  }

  const login = (
    <div className="panel login">
      {showTelegram && !invite && <TelegramEntry state={state} send={send} busy={busy} />}
      <form
        onSubmit={(event) => {
          event.preventDefault()
          if (!canEnter) return
          void send(
            create
              ? { kind: 'teams', teamName: teamName.trim(), name: name.trim() }
              : { kind: 'join', code: invite || code.trim(), name: name.trim() },
          )
        }}
      >
        {(!showTelegram || invite) && <img className="crew" src={crew} alt="" />}
        {invite ? (
          <>
            <h1>Вас пригласили на ретро</h1>
            <p>
              {mini?.name ? 'Проверьте имя или выберите другой ник.' : 'Представьтесь, чтобы открыть доску.'}
              {currentTeam && (
                <> Вы выйдете из команды «{currentTeam}». Участие и оценки сохранятся.</>
              )}
            </p>
          </>
        ) : (
          <>
            <h2>Ретро команды</h2>
            <div className="entry-tabs" role="tablist" aria-label="Доступ к доске">
              {tabs.map((label, index) => (
                <button
                  type="button"
                  key={label}
                  role="tab"
                  aria-selected={create === (index === 0)}
                  tabIndex={create === (index === 0) ? 0 : -1}
                  onClick={() => {
                    setScreen('home')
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
        <button type="submit" className="primary" disabled={busy || !canEnter}>
          {create ? 'Создать команду' : 'Войти в команду'} <ArrowRight size={19} />
        </button>
        {invite ? (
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
        ) : (
          <small>
            {create
              ? 'После создания вы получите код и ссылку для коллег.'
              : 'Чтобы вернуться под своим именем, используйте прежний браузер.'}
          </small>
        )}
      </form>
      {showTelegram && invite && (
        <details className="other-profiles" onToggle={event => setProfiles(event.currentTarget.open)}>
          <summary>Мои команды в Telegram</summary>
          {profiles && <TelegramEntry state={state} send={send} busy={busy} dismiss={dismiss} />}
        </details>
      )}
    </div>
  )

  return (
    <main className={invite ? 'welcome' : 'welcome landing'}>
      {!invite && (
        <Intro
          busy={busy}
          onTry={() => {
            clearError()
            setScreen('demo')
          }}
        />
      )}
      {login}
    </main>
  )
}
