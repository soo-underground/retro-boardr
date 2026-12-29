import { Coffee, Heart, Layers, Lightbulb } from 'lucide-react'
import { categoryOrder, type Card } from './api'
import { categories } from './categories'

type Props = {
  cards: Pick<Card, 'id' | 'text' | 'category' | 'likes' | 'problemId'>[]
  onPropose?: (id: number) => void
  meetingNeeded: boolean | null
  forced?: boolean
  demo?: boolean
}

export function Results({ cards, meetingNeeded, forced, demo, onPropose }: Props) {
  const topics = cards.filter((c) => c.likes).sort((a, b) => b.likes! - a.likes!)
  const problems = new Map(topics.filter(c => c.category === 'problem').map(c => [c.id, c.text]))
  const skip = meetingNeeded === false
  return (
    <section className="results">
      {skip ? (
        <div className="free-time">
          <div className="coffee">
            <Coffee size={34} aria-hidden="true" />
          </div>
          <h1>Ретро сегодня не нужно</h1>
          <p>
            {topics.length
              ? 'Лайки собрали только хорошие новости. Оставим их на доске.'
              : 'Ни одна карточка не получила лайка.'}
          </p>
          <p className="saved-time">
            Человеко-часы спасены! Займите это время в календаре, пока никто не заметил.
          </p>
        </div>
      ) : (
        <>
          <div className="tag">
            <Layers size={16} /> Доска ретро
          </div>
          <h1>{meetingNeeded ? 'Обсудим вместе' : 'Итоги по первым голосам'}</h1>
          <p>
            {forced && 'Создатель открыл доску досрочно. '}
            {meetingNeeded === null
              ? 'Остались карточки без оценки. Пока рано решать, можно ли пропустить встречу.'
              : demo
                ? 'Вы поддержали темы для встречи. В команде хватит одного лайка от коллеги.'
                : 'Начните с проблем и идей, которые набрали больше всего лайков.'}
          </p>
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
            <div className="topics">
              {group.map((card) => (
                <article key={card.id} className={'topic ' + tint}>
                  <p>{card.text}</p>
                  <strong aria-label={'Лайков ' + card.likes}>
                    <Heart size={15} fill="currentColor" />
                    {card.likes}
                  </strong>
                  {card.problemId && problems.has(card.problemId) && (
                    <small className="problem-ref">К проблеме «{problems.get(card.problemId)}»</small>
                  )}
                  {key === 'problem' && onPropose && (
                    <button className="propose" onClick={() => onPropose(card.id)}>
                      <Lightbulb size={16} aria-hidden="true" /> Предложить решение
                    </button>
                  )}
                </article>
              ))}
            </div>
          </section>
        )
      })}
    </section>
  )
}
