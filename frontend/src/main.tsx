import { lazy, Suspense, useEffect, useLayoutEffect, useState, useRef, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import {
  CircleHelp,
  LogOut,
  X,
  Plus,
  Pencil,
  Heart,
  ArrowUpRight,
  TriangleAlert,
} from 'lucide-react'
import '@fontsource-variable/onest'
import { categoryOrder, recordPageEvent, type Card, type Category, type TeamState } from './api'
import { categories, firstDeck } from './categories'
import { mini, ready } from './telegram'
import { SoloDemo } from './SoloDemo'
import { Participants, TeamWelcome } from './Participants'
import { TeamEntry, useInvitation, type EntryMode } from './TeamEntry'
import { useBoard, type Controls } from './useBoard'
import { Deck } from './Deck'
import { Results } from './Results'
import { MatchNotice } from './MatchNotice'
import { ThemeToggle } from './ThemeToggle'
import mark from '../mark.png'
import crew from './crew.svg'
import './styles.css'
import './landing.css'

function Help({ telegram }: { telegram: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null)
  return (
    <>
      <button
        className="subtle help"
        onClick={() => dialog.current?.showModal()}
        title="Как это работает"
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
              Расскажите, что мешало, что получилось или что стоит улучшить. Карточку можно
              добавить в любой момент. Исправить текст можно в разделе «Мои карточки».
            </li>
            <li>
              Все карточки коллег собраны в одной колоде. Смахните вправо, чтобы поддержать
              карточку, или влево, чтобы пройти дальше.
            </li>
            <li>
              При первом лайке автор карточки увидит «У вас мэтч!». Имя проголосовавшего и число
              лайков в уведомлении не показываются.
            </li>
            <li>
              В итогах видно, сколько участников закончили оценку. Если все закончили и никто
              не поддержал проблемы или идеи, созвон можно пропустить. Хорошие новости с лайками
              останутся на доске.
            </li>
            <li>
              Проблемы и идеи без лайков можно раскрыть в разделе «Остались без мэтча».
              Они не попадают в повестку. Под любой проблемой можно предложить решение.
              Коллеги оценят его как новую идею.
            </li>
            <li>
              Создатель может открыть итоги досрочно, удалить участника или начать следующий
              раунд по той же ссылке. При смене раунда все карточки, голоса и мэтчи удалятся
              безвозвратно.
            </li>
          </ol>
          <p>
            Новая карточка или участник снова откроют голосование. Выход из профиля сохраняет
            участие и голоса. Если вошли по имени, для возврата нужны код команды, прежнее имя и тот же
            браузер с сохранёнными cookie.
            {telegram && ' Если привязали Telegram, выберите «Мои команды» после входа через Telegram в браузере или в Mini App. Уведомления можно включить отдельно в Mini App. Если к Telegram привязана одна команда, отправьте боту /card, чтобы добавить карточку прямо из чата.'}
          </p>
        </section>
      </dialog>
    </>
  )
}

function CardNote({ text, setText, editing = false, busy, placeholder }: {
  text: string
  setText: (text: string) => void
  editing?: boolean
  busy: boolean
  placeholder?: string
}) {
  return (
    <div className="note">
      <textarea
        id={editing ? 'edit-issue' : 'issue'}
        placeholder={placeholder}
        aria-label={editing ? 'Текст карточки' : undefined}
        autoFocus
        disabled={busy}
        maxLength={500}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) e.currentTarget.form?.requestSubmit()
        }}
      />
      <small>{text.length} / 500</small>
    </div>
  )
}

type CardAction = { mode: 'edit' | 'solution'; card: Card }

function CardDialog({ mode, card, send, busy, close }: Controls & CardAction & { close: () => void }) {
  const solution = mode === 'solution'
  const dialog = useRef<HTMLDialogElement>(null)
  const [text, setText] = useState(solution ? '' : card.text)
  const [error, setError] = useState('')
  const updated = text.trim()
  const changed = updated.length > 0 && (solution || updated !== card.text)
  useLayoutEffect(() => {
    dialog.current?.showModal()
  }, [])
  return (
    <dialog
      className="edit-card"
      aria-labelledby="edit-title"
      ref={dialog}
      onClose={close}
      onCancel={(e) => { if (busy) e.preventDefault() }}
    >
      <section>
        <h2 id="edit-title">{solution ? 'Предложить решение' : 'Редактировать карточку'}</h2>
        {solution ? (
          <>
            <blockquote>{card.text}</blockquote>
            <p>Решение станет новой идеей. Коллеги увидят её в колоде и смогут проголосовать.</p>
          </>
        ) : (
          <p>Оценки сохранятся. Если хотите предложить другую тему, создайте новую карточку.</p>
        )}
        <form onSubmit={async (e) => {
          e.preventDefault()
          if (!changed || busy) return
          setError('')
          const saved = await send(
            solution
              ? { kind: 'cards', category: 'idea', text: updated, problemId: card.id }
              : { kind: 'edit', id: card.id, originalText: card.text, text: updated },
            setError,
          )
          if (saved) dialog.current?.close()
        }}>
          <CardNote
            text={text}
            setText={setText}
            busy={busy}
            editing
            placeholder={solution ? categories.idea.placeholder : undefined}
          />
          {error && <small role="alert">{error}</small>}
          <div className="form-actions">
            <button type="button" className="subtle" disabled={busy} onClick={() => dialog.current?.close()}>
              Отмена
            </button>
            <button className="primary" disabled={!changed || busy}>
              {solution ? 'Отправить на оценку' : 'Сохранить'}
            </button>
          </div>
        </form>
      </section>
    </dialog>
  )
}

function Composer({
  send,
  busy,
  onClose,
  pending,
  text,
  setText,
  category,
  setCategory,
}: Controls & {
  onClose: () => void
  pending: number
  text: string
  setText: (text: string) => void
  category: Category
  setCategory: (category: Category) => void
}) {
  const selected = categories[category]
  return (
    <form
      className="panel composer"
      onSubmit={async (e) => {
        e.preventDefault()
        if (text.trim() && (await send({ kind: 'cards', category, text: text.trim() }))) onClose()
      }}
    >
      <div className="categories" role="radiogroup" aria-label="Категория карточки">
        {categoryOrder.map((key) => {
          const { Icon, tint, label } = categories[key]
          return (
            <label key={key} className={category === key ? tint : ''}>
              <input
                type="radio"
                name="category"
                value={key}
                checked={category === key}
                onChange={() => setCategory(key)}
                disabled={busy}
              />
              <Icon size={19} aria-hidden="true" />
              {label}
            </label>
          )
        })}
      </div>
      <h1>
        <label htmlFor="issue">{selected.prompt}</label>
      </h1>
      <p>
        {category === 'good'
          ? 'С лайком карточка попадёт в итоги. Ради неё встречу собирать не придётся.'
          : 'Одного лайка от коллеги хватит, чтобы обсудить тему на ретро.'}
      </p>
      <CardNote text={text} setText={setText} busy={busy} placeholder={selected.placeholder} />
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
  const unrated = others.filter((c) => !c.vote)
  const pending = state.initialDeckDone ? unrated : firstDeck(unrated)
  const fromReminder = mini?.teamId === state.team.id && pending.length > 0
  const [composing, setComposing] = useState(!fromReminder && mine.length === 0 && !state.ready)
  const [draft, setDraft] = useState('')
  const [action, setAction] = useState<CardAction>()
  const [category, setCategory] = useState<Category>('problem')
  useEffect(() => {
    if (state.ready) setComposing(false)
  }, [state.ready])
  const compose = () => setComposing(true)
  const rated = others.filter((c) => c.vote)
  return (
    <main className="workspace">
      {action && (
        <CardDialog {...action} send={send} busy={busy} close={() => setAction(undefined)} />
      )}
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
              category={category}
              setCategory={setCategory}
              onClose={() => {
                setComposing(false)
                setDraft('')
                setCategory('problem')
              }}
              pending={pending.length}
            />
          ) : state.ready ? (
            <Results
              cards={state.cards}
              meetingNeeded={state.meetingNeeded}
              forced={state.team.forced}
              participation={{
                finished: state.members.filter((member) => member.remaining === 0).length,
                total: state.members.length,
              }}
              onPropose={id => {
                const card = state.cards.find(c => c.id === id)
                if (card && !busy) setAction({ mode: 'solution', card })
              }}
            />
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
                <div key={c.id} className="decision own-card">
                  <HistoryCard category={c.category} text={c.text} />
                  <button className="subtle" disabled={busy} onClick={() => setAction({ mode: 'edit', card: c })}>
                    <Pencil size={15} aria-hidden="true" /> Редактировать
                  </button>
                </div>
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
                  <HistoryCard category={c.category} text={c.text} />
                  <div className="reactions">
                    {(['dislike', 'like'] as const).map((v) => (
                      <button
                        key={v}
                        disabled={busy}
                        aria-pressed={c.vote === v}
                        title={categories[c.category][v]}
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

function HistoryCard({ category, text }: { category: Category; text: string }) {
  const { Icon, title, tint } = categories[category]
  return (
    <div>
      <small className={'tag category ' + tint}>
        <Icon size={14} aria-hidden="true" /> {title}
      </small>
      <p>{text}</p>
    </div>
  )
}

function Header({ children, onLogin }: { children?: ReactNode; onLogin?: () => void }) {
  return (
    <header className={onLogin ? 'entry-header' : undefined}>
      <div className="nav">
        <div className="wordmark">
          <img src={mark} alt="" />
          <span>retro-boardr</span>
          <small>свайпай сейчас, созвон — по необходимости</small>
        </div>
        <div className="menu">
          {onLogin && (
            <button type="button" className="account-link" aria-haspopup="dialog" onClick={onLogin}>
              Войти
            </button>
          )}
          <ThemeToggle />
          {children}
        </div>
      </div>
    </header>
  )
}

function App() {
  const { state, send, busy, error, offline, refresh, clearError, welcome, closeWelcome } = useBoard()
  const { invite, dismiss } = useInvitation()
  const [demo, setDemo] = useState(!!mini?.demo)
  const [entryMode, setEntryMode] = useState<EntryMode>(() =>
    !invite && new URLSearchParams(location.hash.slice(1)).get('login') === 'telegram' ? 'login' : null,
  )
  const [opening, setOpening] = useState(Boolean(mini?.teamId && mini.initData))
  const started = useRef(false)
  useEffect(() => {
    if (!opening || !state || started.current) return
    started.current = true
    if (invite || demo || !state.telegram || !mini?.teamId) {
      setOpening(false)
      return
    }
    // A notification identifies a team, never a user. The server requires an existing link.
    void send({ kind: 'telegram/restore', teamId: mini.teamId }).finally(() => setOpening(false))
  }, [opening, state, send, demo, invite])
  // A board change must not leave the entry dialog or guest demo open.
  useLayoutEffect(() => {
    if (state?.me && entryMode) {
      setEntryMode(null)
      setDemo(false)
    }
  }, [state?.me?.id, entryMode])
  useEffect(() => {
    const followInvite = () => {
      setDemo(false)
      setEntryMode(null)
    }
    window.addEventListener('hashchange', followInvite)
    return () => window.removeEventListener('hashchange', followInvite)
  }, [])
  useLayoutEffect(() => {
    window.scrollTo(0, 0)
  }, [state?.me?.id, invite, welcome])
  const teamState = state?.me && state.team ? { ...state, team: state.team, me: state.me } : null
  // Count an actual visit, never a socket refresh, poll or round change.
  const boardViewer = !opening && !invite && !demo && !welcome ? teamState?.me.id : undefined
  useEffect(() => {
    if (boardViewer) recordPageEvent('board_opens')
  }, [boardViewer])
  return (
    <>
      <Header onLogin={state && !state.me && !invite && !opening && !demo
        ? () => { clearError(); setEntryMode('login') }
        : undefined}>
        <Help telegram={!!state?.telegram} />
        {state?.me && !opening && !invite && !demo && (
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
      {teamState && (
        <MatchNotice
          key={'match/' + teamState.me.id + '/' + teamState.team.round}
          state={teamState}
          enabled={!!boardViewer || (!opening && !demo && invite === teamState.team.code)}
        />
      )}
      {(offline || error) && !(state && entryMode && !invite && !teamState) && (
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
      {!state || opening ? (
        <main className="welcome">{offline ? '' : 'Загружаем ретро…'}</main>
      ) : demo && teamState && !invite ? (
        <SoloDemo onExit={() => setDemo(false)} />
      ) : !teamState || invite ? (
        <TeamEntry
          key={invite}
          demo={demo}
          onDemoChange={setDemo}
          mode={entryMode}
          onModeChange={setEntryMode}
          error={offline ? 'Не удаётся связаться с сервером.' : error}
          invite={invite}
          dismiss={dismiss}
          clearError={clearError}
          state={state}
          send={send}
          busy={busy}
        />
      ) : welcome ? (
        <TeamWelcome
          state={teamState}
          send={send}
          busy={busy}
          kind={welcome}
          close={closeWelcome}
        />
      ) : (
        <Workspace
          key={teamState.me.id + '/' + teamState.team.round}
          state={teamState}
          send={send}
          busy={busy}
        />
      )}
    </>
  )
}

const Stats = lazy(() => import('./Stats'))
const isStats = location.pathname === '/stats'
if (isStats) document.title = 'Статистика · retro-boardr'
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
