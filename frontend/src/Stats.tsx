import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowRight, BarChart3, ChevronRight, KeyRound, Lock, Repeat2 } from 'lucide-react'
import { fetchReport, type Metric, type Report } from './api'
import './stats.css'

const labels: Record<Metric, string> = {
  landing: 'Открытия главной',
  demo_started: 'Запуски демо',
  demo_finished: 'Завершения демо',
  teams: 'Новые команды',
  joined: 'Пришёл второй участник',
  first: 'Первые итоги команды',
  repeat: 'Повторные итоги команды',
  rounds: 'Раунды с итогами',
  cards: 'Созданные карточки',
  likes: 'Лайки',
  matches: 'Мэтчи',
  tg_opens: 'Открытия Mini App',
  tg_invites: 'Из них по приглашению',
  tg_demo_started: 'Начали демо',
  tg_demo_finished: 'Завершили демо',
  tg_teams: 'Создали команду',
  tg_members: 'Вступили в команду',
  tg_links: 'Привязки профилей',
  tg_subscriptions: 'Включения уведомлений',
  tg_reminders: 'Напоминания командам',
  tg_sent: 'Отправленные сообщения',
}
const groups: [string, Metric[]][] = [
  ['Знакомство', ['landing', 'demo_started', 'demo_finished']],
  ['Telegram', ['tg_opens', 'tg_invites', 'tg_demo_started', 'tg_demo_finished', 'tg_teams', 'tg_members']],
  ['Профили и уведомления', ['tg_links', 'tg_subscriptions', 'tg_reminders', 'tg_sent']],
  ['Команды', ['teams', 'joined', 'first', 'repeat']],
  ['Активность', ['rounds', 'cards', 'likes', 'matches']],
]
const dateFormat = new Intl.DateTimeFormat('ru', {
  day: 'numeric', month: 'short', timeZone: 'UTC',
})
const shortDate = (date: string) => dateFormat.format(new Date(date))
const number = (value: number) => value.toLocaleString('ru-RU')

function Activity({ days, metric }: { days: Report['days']; metric: Metric }) {
  const [selected, setSelected] = useState<number>()
  const max = Math.max(...days.map(day => day[metric]))
  const current = days[selected ?? days.length - 1]
  return (
    <section className="panel timeline" aria-label="Динамика по дням">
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
  const [period, setPeriod] = useState(30)
  const [metric, setMetric] = useState<Metric>('rounds')
  const chart = useRef<HTMLDivElement>(null)
  function showMetric(key: Metric) {
    setMetric(key)
    if (window.matchMedia('(max-width: 760px)').matches) {
      chart.current?.scrollIntoView({ block: 'start' })
    }
  }
  const days = report.days.slice(-period)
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
      <div className="report-grid">
        <div className="panel metrics">
          <small>Выберите показатель для графика</small>
          {groups.map(([group, keys]) => (
            <div key={group}>
              <h3>{group}</h3>
              {keys.map(key => (
                <button key={key} onClick={() => showMetric(key)} aria-pressed={key === metric}>
                  {labels[key]}
                  <b>{number(days.reduce((sum, day) => sum + day[key], 0))}</b>
                  <ChevronRight size={16} />
                </button>
              ))}
            </div>
          ))}
        </div>
        <div className="chart-area" ref={chart}>
          <Activity key={period + metric} days={days} metric={metric} />
          <div className="report-notes">
            <h3>Как считаем</h3>
            <p>Для итогов нужны минимум два участника, карточка и голос. Каждый раунд учитывается один раз.</p>
            <p>Первые и повторные итоги учитываем по одному разу на команду с начала сбора. Третий и следующие раунды увеличивают только число раундов с итогами.</p>
            <p>Открытия и запуски могут повторяться. Голоса из демо в активность команд не входят.</p>
            <p>Демо и новые команды из Telegram уже входят в общие показатели. Вступления считаем только для новых участников, без создателей и повторных входов.</p>
            <p>Если участник заново привязал профиль или отключил и снова включил уведомления, учитываем это ещё раз.</p>
            <p>Напоминание считаем один раз, если в очередь попало хотя бы одно сообщение. Отдельно учитываем каждое уведомление, которое принял Telegram. Ответы на /start сюда не входят.</p>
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
