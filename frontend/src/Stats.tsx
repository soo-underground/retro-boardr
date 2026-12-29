import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowRight, BarChart3, ChevronRight, KeyRound, Lock, Repeat2 } from 'lucide-react'
import { fetchReport, type Metric, type Report } from './api'
import './stats.css'

const labels: Record<Metric, string> = {
  landing: 'Открытия главной',
  web_invites: 'Открытия веб-приглашений',
  board_opens: 'Открытия доски',
  demo_started: 'Запуски демо',
  demo_invited: 'Демо по приглашению',
  demo_replays: 'Повторы по кнопке «Ещё раз»',
  demo_step_1: 'Оценили 1 из 6',
  demo_step_2: 'Оценили 2 из 6',
  demo_step_3: 'Оценили 3 из 6',
  demo_step_4: 'Оценили 4 из 6',
  demo_step_5: 'Оценили 5 из 6',
  demo_finished: 'Завершения демо',
  teams: 'Новые команды',
  members: 'Новые участники',
  joined: 'Пришёл второй участник',
  first: 'Первые итоги команды',
  repeat: 'Повторные итоги команды',
  rounds: 'Раунды с итогами',
  cards: 'Созданные карточки',
  likes: 'Лайки',
  dislikes: 'Дизлайки',
  matches: 'Мэтчи',
  tg_opens: 'Открытия Mini App',
  tg_invites: 'Из них по приглашению',
  tg_demo_started: 'Начали демо',
  tg_demo_first: 'Оценили первую карточку',
  tg_demo_finished: 'Завершили демо',
  tg_teams: 'Создали команду',
  tg_members: 'Вступили в команду',
  tg_bot_cards: 'Карточки из чата с ботом',
  tg_links: 'Привязки профилей',
  tg_subscriptions: 'Включения уведомлений',
  tg_reminders: 'Напоминания командам',
  tg_sent: 'Отправленные сообщения',
}
const demoSteps: Metric[] = [
  'demo_started', 'demo_step_1', 'demo_step_2', 'demo_step_3',
  'demo_step_4', 'demo_step_5', 'demo_finished',
]
const demoNote = 'Демо можно запустить с главной, по приглашению и напрямую из Telegram. Кнопка «Ещё раз» даёт новый запуск. В «Старт» входят все эти запуски.'
const groups: [string, Metric[], string][] = [
  [
    'Открытия',
    ['landing', 'web_invites', 'board_opens'],
    'Один человек может открыть страницу несколько раз. Приглашения считаем отдельно от главной. Фоновая синхронизация доски счётчик открытий не увеличивает.',
  ],
  ['Из всех запусков демо', ['demo_invited', 'demo_replays'], demoNote],
  [
    'Команды',
    ['teams', 'members', 'joined', 'first', 'repeat'],
    'Вступления считаем без создателей и повторных входов. Приход второго участника, первые и вторые итоги учитываем по одному разу на команду.',
  ],
  [
    'Активность команд',
    ['rounds', 'cards', 'likes', 'dislikes', 'matches'],
    'Для итогов нужны минимум два участника, карточка и голос. Раунд учитываем один раз. Смена голоса тоже считается оценкой. Первый лайк карточки даёт один мэтч. Голоса демо остаются в браузере.',
  ],
  [
    'Telegram',
    [
      'tg_opens', 'tg_invites', 'tg_demo_started', 'tg_demo_first', 'tg_demo_finished',
      'tg_teams', 'tg_members', 'tg_bot_cards',
    ],
    'Приглашения входят в открытия Mini App. Запуски демо, оценки первой карточки, завершения, новые команды и вступления из Mini App уже учтены в общих показателях. То же касается карточек из чата с ботом.',
  ],
  [
    'Профили и уведомления',
    ['tg_links', 'tg_subscriptions', 'tg_reminders', 'tg_sent'],
    'Повторную привязку профиля или включение уведомлений учитываем снова. Одно напоминание команде может дать несколько сообщений. Считаем только уведомления, которые принял Telegram. Ответы бота в чате сюда не входят.',
  ],
]
const dateFormat = new Intl.DateTimeFormat('ru', {
  day: 'numeric', month: 'short', timeZone: 'UTC',
})
const shortDate = (date: string) => dateFormat.format(new Date(date))
const number = (value: number) => value.toLocaleString('ru-RU')
const total = (days: Report['days'], key: Metric) => days.reduce((sum, day) => sum + day[key], 0)

function Activity({ days, metric, group }: { days: Report['days']; metric: Metric; group: string }) {
  const [selected, setSelected] = useState<number>()
  const max = Math.max(...days.map(day => day[metric]))
  const current = days[selected ?? days.length - 1]
  return (
    <section className="panel timeline" aria-label="Динамика по дням">
      <small>{group} · За {days.length} дней — {number(total(days, metric))}</small>
      <div className="report-line">
        <h2>{labels[metric]}</h2>
        <span className="reading">{shortDate(current.date)} · {number(current[metric])}</span>
      </div>
      <div className="bars" onMouseLeave={() => setSelected(undefined)}>
        {days.map((day, i) => (
          <button
            key={day.date}
            type="button"
            onMouseEnter={() => setSelected(i)}
            onClick={() => setSelected(i)}
            onFocus={() => setSelected(i)}
            onBlur={() => setSelected(undefined)}
            aria-label={shortDate(day.date) + ', ' + number(day[metric])}
            className={current === day ? 'selected' : ''}
          >
            <span style={{ height: (max ? day[metric] / max * 100 : 0) + '%' }} />
          </button>
        ))}
        {!max && <p>Пока нет событий</p>}
      </div>
      <div className="report-line">
        <small>{shortDate(days[0].date)}</small>
        <small>UTC</small>
        <small>{shortDate(days[days.length - 1].date)}</small>
      </div>
    </section>
  )
}

function Dashboard({ report, lock }: { report: Report; lock: () => void }) {
  const [openedAt] = useState(() => new Date().toLocaleTimeString('ru-RU', { timeZone: 'UTC' }))
  const [period, setPeriod] = useState(30)
  const [metric, setMetric] = useState<Metric>('rounds')
  const chart = useRef<HTMLDivElement>(null)
  function showMetric(key: Metric) {
    setMetric(key)
    if (window.matchMedia('(max-width: 760px)').matches) {
      chart.current?.scrollIntoView({ block: 'start' })
    } else if (demoSteps.includes(key)) {
      chart.current?.querySelector('.timeline')?.scrollIntoView({ block: 'nearest' })
    }
  }
  const days = report.days.slice(-period)
  const steps = demoSteps.map(key => ({ key, count: total(days, key) }))
  const max = Math.max(1, ...steps.map(step => step.count))
  const group = groups.find(([, keys]) => keys.includes(metric))
  const { first, repeat } = report.totals
  const share = first ? (repeat / first).toLocaleString('ru', {
    style: 'percent', maximumFractionDigits: 1,
  }) : '—'
  return (
    <main className="report">
      <div className="report-line">
        <h1>Статистика</h1>
        <button className="secondary compact" onClick={lock}>
          <Lock size={16} /> Закрыть
        </button>
      </div>
      <small className="snapshot">Данные на {openedAt} UTC. Для обновления откройте отчёт заново.</small>
      <section className="panel retention">
        <div>
          <h2><Repeat2 size={21} /> Вернулись на второе ретро</h2>
          <p>
            {first
              ? <>Команд со вторыми итогами — <b>{number(repeat)} из {number(first)}</b> за всё время сбора.</>
              : 'Доля появится, когда хотя бы одна команда дойдёт до итогов.'}
          </p>
        </div>
        <strong>{share}</strong>
      </section>
      <div className="report-line">
        <h2>За последние дни</h2>
        <div className="periods" aria-label="Период" role="group">
          {[7, 30].map(length => (
            <button key={length} aria-pressed={period === length} onClick={() => setPeriod(length)}>
              {length} дней
            </button>
          ))}
        </div>
      </div>
      <section className="panel demo-stats" aria-labelledby="demo-heading">
        <h2 id="demo-heading">Демо по шагам</h2>
        <div className="demo-steps">
          {steps.map(({ key, count }, index) => (
            <button
              key={key}
              onClick={() => showMetric(key)}
              aria-pressed={key === metric}
              aria-label={labels[key] + ', ' + number(count)}
            >
              <span>{index ? index + ' из 6' : 'Старт'}</span>
              <b>{number(count)}</b>
              <span className="step-track" aria-hidden="true">
                <span style={{ width: count / max * 100 + '%' }} />
              </span>
            </button>
          ))}
        </div>
        <small>
          Выберите шаг, чтобы увидеть, сколько раз до него дошли. После шестой оценки открываются итоги.
          Промежуточные шаги начали считать позже, чем запуски и завершения.
        </small>
      </section>
      <div className="report-grid">
        <div className="panel metrics">
          <small>Выберите показатель для графика</small>
          {groups.map(([group, keys]) => (
            <div key={group}>
              <h3>{group}</h3>
              {keys.map(key => (
                <button key={key} onClick={() => showMetric(key)} aria-pressed={key === metric}>
                  {labels[key]}
                  <b>{number(total(days, key))}</b>
                  <ChevronRight size={16} />
                </button>
              ))}
            </div>
          ))}
        </div>
        <div className="chart-area" ref={chart}>
          <Activity key={period + metric} days={days} metric={metric} group={group?.[0] ?? 'Демо по шагам'} />
          <div className="report-notes">
            <h3>Как считаем</h3>
            <p>{group?.[2] ?? demoNote}</p>
            <p>Границы дня определяем по UTC. По новым показателям данные есть только с момента обновления.</p>
          </div>
        </div>
      </div>
    </main>
  )
}

export default function Stats() {
  const [report, setReport] = useState<Report>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!report) return
    const lock = () => setReport(undefined)
    const timer = window.setTimeout(lock, 15 * 60 * 1000)
    window.addEventListener('pagehide', lock)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('pagehide', lock)
    }
  }, [report])

  async function open(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const field = event.currentTarget.querySelector('input')!
    setBusy(true)
    setError('')
    try {
      const result = fetchReport(field.value)
      field.value = ''
      setReport(await result)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Не удалось открыть статистику.')
    } finally {
      setBusy(false)
    }
  }

  if (report) return <Dashboard report={report} lock={() => setReport(undefined)} />

  return (
    <main className="welcome">
      <form className="panel login report-login" onSubmit={open}>
        <span className="report-icon"><BarChart3 size={30} /></span>
        <h1>Статистика</h1>
        <p>Только для владельца сервиса. Отчёт закроется через 15 минут.</p>
        <label htmlFor="stats-key">Ключ доступа</label>
        <div className="field">
          <KeyRound size={19} />
          <input id="stats-key" type="password" autoComplete="off" maxLength={128} required />
        </div>
        {error && <p role="alert">{error}</p>}
        <button className="primary" type="submit" disabled={busy}>
          {busy ? 'Проверяем…' : 'Открыть отчёт'} <ArrowRight size={18} />
        </button>
        <a href="/">На главную</a>
      </form>
    </main>
  )
}
