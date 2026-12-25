import { useEffect, useState } from 'react'
import { ArrowRight, KeyRound, UserRound, UsersRound } from 'lucide-react'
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

type Props = Controls & {
  invite: string
  dismiss: () => void
  clearError: () => void
  currentTeam?: string
}

export function TeamEntry({ send, busy, invite, dismiss, clearError, currentTeam }: Props) {
  const [create, setCreate] = useState(!invite)
  const [name, setName] = useState('')
  const [teamName, setTeamName] = useState('')
  const [code, setCode] = useState('')
  const canEnter = name.trim() && (create ? teamName.trim() : invite || code.trim())
  const tabs = ['Создать команду', 'Войти в команду']

  return (
    <main className="welcome">
      <form
        className="panel login"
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
        <img className="crew" src={crew} alt="" />
        <h1>{invite ? 'Вас пригласили на ретро' : 'Ретро команды'}</h1>
        {invite ? (
          <p>
            Представьтесь, чтобы открыть доску.
            {currentTeam && (
              <> Вы выйдете из команды «{currentTeam}». Участие и оценки сохранятся.</>
            )}
          </p>
        ) : (
          <>
            <p>Расскажите, что мешало работе, и вместе выберите темы для обсуждения.</p>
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
            {create ? (
              <>
                <label htmlFor="team">Название команды</label>
                <div className="field">
                  <UsersRound size={19} />
                  <input
                    id="team"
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
    </main>
  )
}
