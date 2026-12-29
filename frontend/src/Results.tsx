import { CheckCheck, Coffee, Heart, Layers, Lightbulb, UsersRound } from 'lucide-react'
import { categoryOrder, type Card } from './api'
import { cardsWord, categories } from './categories'

type ResultCard = Pick<Card, 'id' | 'text' | 'category' | 'likes' | 'problemId'>
type Props = {
  cards: ResultCard[]
  onPropose?: (id: number) => void
  meetingNeeded: boolean | null
  forced?: boolean
  participation?: { finished: number; total: number }
}

function Participation({ participation, count }: Pick<Props, 'participation'> & { count: number }) {
  if (!participation) {
    return (
      <div className="participation">
        <CheckCheck size={17} aria-hidden="true" /> Вы оценили {count} из {count} {cardsWord(count)}
      </div>
    )
  }
  const { finished, total } = participation
  return (
    <div className="participation">
      <span title="Завершили те, кто оценил все чужие карточки. Свои оценивать не нужно.">
        <UsersRound size={16} aria-hidden="true" />
        {total < 2 ? 'В команде пока один участник' : `Завершили ${finished} из ${total}`}
      </span>
      <span><Layers size={15} aria-hidden="true" /> {count} {cardsWord(count)}</span>
    </div>
  )
}

export function Results({ cards, meetingNeeded, forced, participation, onPropose }: Props) {
  const topics = cards.filter((c) => c.likes).sort((a, b) => b.likes! - a.likes!)
  const unmatched = cards.filter((c) => c.likes === 0 && c.category !== 'good')
  const problems = new Map(cards.filter(c => c.category === 'problem').map(c => [c.id, c.text]))
  const partial = participation && (participation.total < 2 || participation.finished < participation.total)
  const progress = <Participation participation={participation} count={cards.length} />

  function renderCard(card: ResultCard) {
    const { Icon, label, tint } = categories[card.category]
    return (
      <article key={card.id} className={(card.likes ? 'topic ' : 'unmatched-card ') + tint}>
        {!card.likes && <span className="tag"><Icon size={16} aria-hidden="true" />{label}</span>}
        <p>{card.text}</p>
        {!!card.likes && (
          <strong aria-label={'Лайков ' + card.likes}>
            <Heart size={15} fill="currentColor" />
            {card.likes}
          </strong>
        )}
        {card.problemId && problems.has(card.problemId) && (
          <small className="problem-ref">К проблеме «{problems.get(card.problemId)}»</small>
        )}
        {card.category === 'problem' && onPropose && (
          <button className="propose" onClick={() => onPropose(card.id)}>
            <Lightbulb size={16} aria-hidden="true" /> Предложить решение
          </button>
        )}
      </article>
    )
  }

  return (
    <section className="results">
      {meetingNeeded === false ? (
        <div className="free-time">
          <div className="coffee">
            <Coffee size={34} aria-hidden="true" />
          </div>
          <h1>Созвон можно пропустить</h1>
          {progress}
          <p>{topics.length ? 'Лайки собрали только хорошие.' : 'Ни одна карточка не получила лайка.'}</p>
          <p className="saved-time">Человеко-часы спасены!</p>
        </div>
      ) : (
        <>
          <h1>{meetingNeeded ? 'Обсудим вместе' : 'Предварительные итоги'}</h1>
          {progress}
          {forced && partial && <p>Доску открыли досрочно. Голосование ещё не завершено.</p>}
        </>
      )}
      {categoryOrder.map((key) => {
        const group = topics.filter((card) => card.category === key)
        if (!group.length) return null
        const { Icon, title, tint } = categories[key]
        return (
          <section className="result-group" key={key} aria-label={title}>
            <h2>
              <span className={tint}>
                <Icon size={18} aria-hidden="true" />
              </span>
              {title}
            </h2>
            <div className="topics">{group.map(renderCard)}</div>
          </section>
        )
      })}
      {unmatched.length > 0 && (
        <details className="panel history unmatched">
          <summary>
            {partial ? 'Пока без мэтча' : 'Остались без мэтча'} <span>{unmatched.length}</span>
          </summary>
          <div className="unmatched-list">
            {unmatched.map(renderCard)}
          </div>
        </details>
      )}
    </section>
  )
}
