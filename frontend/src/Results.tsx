import { Heart, Layers } from 'lucide-react'
import type { Card } from './api'

type Props = {
  cards: Pick<Card, 'id' | 'text' | 'likes'>[]
  forced?: boolean
  demo?: boolean
}

export function Results({ cards, forced, demo }: Props) {
  const topics = cards.filter((c) => c.likes).sort((a, b) => b.likes! - a.likes!)
  const description = demo
    ? 'Вы выбрали темы для обсуждения. В команде учитываются лайки всех участников.'
    : 'Эти темы поддержал хотя бы один коллега.'
  const empty = demo
    ? 'Обе карточки остались без лайков. Попробуйте ещё раз и поддержите знакомую тему.'
    : 'Пока ни одна карточка не получила лайк. Можно добавить ещё одну.'
  return (
    <section className="results">
      <div className="tag">
        <Layers size={16} /> Доска ретро
      </div>
      <h1>{topics.length ? 'Обсудим вместе' : 'Общих тем пока нет'}</h1>
      <p>
        {forced && 'Создатель открыл доску досрочно. Учтены только полученные голоса. '}
        {topics.length ? description : empty}
      </p>
      <div className="topics">
        {topics.map((c, i) => (
          <article key={c.id} className={'topic tint' + (i % 4)}>
            <div>
              <span>#{i + 1}</span>
              <strong aria-label={'Лайков ' + c.likes}>
                <Heart size={16} fill="currentColor" />
                {c.likes}
              </strong>
            </div>
            <p>{c.text}</p>
          </article>
        ))}
      </div>
    </section>
  )
}
