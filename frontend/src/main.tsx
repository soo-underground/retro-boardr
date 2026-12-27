import { lazy, Suspense, useEffect, useLayoutEffect, useState, useRef, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import {
  CircleHelp,
  LogOut,
  X,
  Plus,
  Heart,
  ArrowUpRight,
  TriangleAlert,
} from 'lucide-react'
import '@fontsource-variable/onest'
import { recordPageEvent, type TeamState } from './api'
import { mini, ready } from './telegram'
import { SoloDemo } from './SoloDemo'
import { Participants } from './Participants'
import { TeamEntry, useInvitation } from './TeamEntry'
import { useBoard, type Controls } from './useBoard'
import { Deck } from './Deck'
import { Results } from './Results'
import { MatchNotice } from './MatchNotice'
import { ThemeToggle } from './ThemeToggle'
import mark from '../mark.png'
import crew from './crew.svg'
import './styles.css'

function Help() {
  const dialog = useRef<HTMLDialogElement>(null)
  return (
    <>
      <button
        className="subtle help"
        onClick={() => dialog.current?.showModal()}
        aria-label="Как это работает"
      >
        <CircleHelp size={19} />
        <span>Как это работает</span>
      </button>
      <dialog
        aria-labelledby="help-title"
        ref={dialog}
        onClick={(e) => {
          if (e.target === e.currentTarget) dialog.current?.close()
        }}
      >
        <section>
          <button
            className="icon close"
            onClick={() => dialog.current?.close()}
            aria-label="Закрыть"
          >
            <X />
          </button>
          <h2 id="help-title">Как проходит ретро</h2>
          <ol>
            <li>
              Создайте команду и отправьте коллегам приглашение. Если вас уже пригласили, откройте
              ссылку или введите код команды и своё имя.
            </li>
            <li>
              Напишите, что мешало работе. Можно пропустить этот шаг и добавить карточку позже.
            </li>
            <li>
              Оцените все чужие карточки. Смахните вправо, если проблема знакома, или влево, если
              нет.
            </li>
            <li>
              При первом лайке автор карточки увидит «У вас мэтч!». Имя проголосовавшего и число
              лайков в уведомлении не показываются.
            </li>
            <li>
              Когда все закончат, откроется доска с темами, которые получили хотя бы один лайк.
              Создатель команды может начать обсуждение раньше или удалить участника.
            </li>
            <li>
              К следующему ретро создатель может начать новый раунд по прежней ссылке. Карточки,
              голоса и мэтчи прошлого раунда удалятся безвозвратно.
            </li>
          </ol>
          <p>
            Новая карточка или участник снова откроют голосование. Выход из профиля сохраняет
            участие и голоса. Для возврата нужны код команды, прежнее имя и тот же профиль браузера
            с сохранёнными cookie.
          </p>
        </section>
      </dialog>
    </>
  )
}

function Composer({
  send,
  busy,
  onClose,
  pending,
  text,
  setText,
}: Controls & {
  onClose: () => void
  pending: number
  text: string
  setText: (text: string) => void
}) {
  return (
    <form
      className="panel composer"
      onSubmit={async (e) => {
        e.preventDefault()
        if (text.trim() && (await send({ kind: 'cards', text: text.trim() }))) onClose()
      }}
    >
      <h1>
        <label htmlFor="issue">Что мешало работе?</label>
      </h1>
      <p>Одна ситуация на карточку. Остальные можно добавить позже.</p>
      <div className="note">
        <textarea
          id="issue"
          placeholder="Например, долго ждали ревью и не успели выпустить задачу…"
          autoFocus
          maxLength={500}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) e.currentTarget.form?.requestSubmit()
          }}
        />
        <small>{text.length} / 500</small>
      </div>
      <div className="form-actions">
        <button className="subtle" disabled={busy} type="button" onClick={onClose}>
          {text.trim() ? 'Отмена' : pending ? 'Сразу к оценке' : 'Пропустить'}
        </button>
        <button className="primary" disabled={!text.trim() || busy}>
          <Plus size={19} /> Добавить карточку
        </button>
      </div>
    </form>
  )
}

function Waiting({ state, compose }: { state: TeamState; compose: () => void }) {
  const empty = !state.cards.length
  const solo = state.members.length < 2
  return (
    <section className="panel waiting">
      <img className="crew" alt="" src={crew} />
      <h1>{empty ? 'Пока нет карточек' : solo ? 'Ждём коллег' : 'Вы всё оценили'}</h1>
      <p>
        {empty
          ? 'Здесь появятся карточки команды. Свою можно написать в любой момент.'
          : solo
            ? 'Ваши карточки сохранены. Для голосования нужен ещё один участник.'
            : 'Как только остальные закончат голосовать, доска откроется автоматически.'}
      </p>
      <button className="secondary" onClick={compose}>
        <Plus size={18} /> Добавить карточку
      </button>
    </section>
  )
}

function Workspace({ state, busy, send }: Controls & { state: TeamState }) {
  const mine = state.cards.filter((c) => c.authorId === state.me.id)
  const others = state.cards.filter((c) => c.authorId !== state.me.id)
  const pending = others.filter((c) => !c.vote)
  const [composing, setComposing] = useState(mine.length === 0 && !state.ready)
  const [draft, setDraft] = useState('')
  useEffect(() => {
    if (state.ready) setComposing(false)
  }, [state.ready])
  const compose = () => setComposing(true)
  const rated = others.filter((c) => c.vote)
  return (
    <main className="workspace">
      <MatchNotice state={state} />
      <div className="toolbar">
        <div className="stage">
          {composing ? 'Новая карточка' : state.ready ? 'Итоги' : 'Голосование'}
        </div>
        {!composing && (
          <button className="primary compact" onClick={compose}>
            <Plus size={18} /> {draft ? 'К черновику' : 'Новая карточка'}
          </button>
        )}
      </div>
      <div className="layout">
        <div className="primary-area" aria-live="polite">
          {composing ? (
            <Composer
              send={send}
              busy={busy}
              text={draft}
              setText={setDraft}
              onClose={() => {
                setComposing(false)
                setDraft('')
              }}
              pending={pending.length}
            />
          ) : state.ready ? (
            <Results cards={state.cards} forced={state.team.forced} />
          ) : pending.length ? (
            <Deck
              key={pending[0].id}
              card={pending[0]}
              total={others.length}
              remaining={pending.length}
              busy={busy}
              vote={(vote) => send({ kind: 'vote', id: pending[0].id, vote })}
            />
          ) : (
            <Waiting state={state} compose={compose} />
          )}
          {!composing && mine.length > 0 && (
            <details className="panel history">
              <summary>
                Мои карточки <span>{mine.length}</span>
              </summary>
              {mine.map((c) => (
                <p key={c.id}>{c.text}</p>
              ))}
            </details>
          )}
          {!composing && rated.length > 0 && (
            <details className="panel history">
              <summary>
                Мои оценки <span>{rated.length}</span>
              </summary>
              {rated.map((c) => (
                <div key={c.id} className="decision">
                  <p>{c.text}</p>
                  <div className="reactions">
                    {(['dislike', 'like'] as const).map((v) => (
                      <button
                        key={v}
                        disabled={busy}
                        aria-pressed={c.vote === v}
                        title={v === 'like' ? 'Тоже мешало' : 'Не мешало'}
                        aria-label={v === 'like' ? 'Лайк' : 'Дизлайк'}
                        className={'icon ' + v}
                        onClick={() => send({ kind: 'vote', id: c.id, vote: v })}
                      >
                        {v === 'like' ? <Heart size={17} fill="currentColor" /> : <X size={19} />}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </details>
          )}
        </div>
        <Participants state={state} send={send} busy={busy} />
      </div>
    </main>
  )
}

function Header({ children }: { children?: ReactNode }) {
  return (
    <header>
      <div className="nav">
        <div className="wordmark">
          <img src={mark} alt="" />
          <span>retro-bordr</span>
          <small>ретро с тиндер-механикой</small>
        </div>
        <div className="menu">
          <ThemeToggle />
          {children}
        </div>
      </div>
    </header>
  )
}

function App() {
  const { state, send, busy, error, offline, refresh, clearError } = useBoard()
  const { invite, dismiss } = useInvitation(state?.team?.code)
  const [direct, setDirect] = useState<'demo' | 'home' | 'create'>(mini?.demo ? 'demo' : 'home')
  // The entry form may be below the fold on a phone.
  useLayoutEffect(() => {
    window.scrollTo(0, 0)
  }, [state?.me?.id, invite])
  return (
    <>
      <Header>
        <Help />
        {state?.me && !invite && direct !== 'demo' && (
          <>
            <span className="username">{state.me.name}</span>
            <button
              className="icon"
              title="Выйти"
              aria-label="Выйти"
              disabled={busy}
              onClick={() => send({ kind: 'logout' })}
            >
              <LogOut size={18} />
            </button>
          </>
        )}
      </Header>
      {(offline || error) && (
        <div role="alert" className="alert">
          <TriangleAlert size={18} />
          {offline ? 'Не удаётся связаться с сервером.' : error}
          {offline ? (
            <button className="subtle" onClick={refresh}>
              Повторить <ArrowUpRight size={16} />
            </button>
          ) : (
            <button aria-label="Закрыть" className="icon" onClick={clearError}>
              <X size={17} />
            </button>
          )}
        </div>
      )}
      {!state ? (
        <main className="welcome">{offline ? '' : 'Загружаем ретро…'}</main>
      ) : direct === 'demo' && !invite ? (
        <SoloDemo
          onExit={() => setDirect('home')}
          onCreate={state.me ? undefined : () => setDirect('create')}
        />
      ) : !state.me || !state.team || invite ? (
        <TeamEntry
          key={invite}
          focusTeam={direct === 'create'}
          invite={invite}
          dismiss={dismiss}
          clearError={clearError}
          currentTeam={state.team?.name}
          send={send}
          busy={busy}
        />
      ) : (
        <Workspace
          key={state.me.id + '/' + state.team.round}
          state={{ ...state, team: state.team, me: state.me }}
          send={send}
          busy={busy}
        />
      )}
    </>
  )
}

const Stats = lazy(() => import('./Stats'))
const isStats = location.pathname === '/stats'
if (isStats) document.title = 'Статистика · retro-bordr'
if (mini) {
  ready()
  recordPageEvent(mini.invite ? 'tg_invite' : 'tg_open')
}
createRoot(document.getElementById('root')!).render(
  isStats ? (
    <>
      <Header />
      <Suspense fallback={<main className="welcome">Загружаем…</main>}>
        <Stats />
      </Suspense>
    </>
  ) : (
    <App />
  ),
)
