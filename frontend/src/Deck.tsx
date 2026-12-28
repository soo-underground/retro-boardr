import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { Heart, X, ArrowLeft, ArrowRight } from 'lucide-react'
import type { Card, Choice } from './api'
import { categories } from './categories'
import { deckVisible, haptic } from './telegram'

type Props = {
  card: Pick<Card, 'id' | 'text' | 'category'>
  remaining: number
  total: number
  busy: boolean
  vote: (choice: Choice) => boolean | Promise<boolean>
}

function edgeAt(e: PointerEvent<HTMLElement>): Choice | undefined {
  const { left, width } = e.currentTarget.getBoundingClientRect()
  const position = (e.clientX - left) / width
  if (position <= 0.2) return 'dislike'
  if (position >= 0.8) return 'like'
}

type Gesture = {
  id: number
  x: number
  y: number
  edge?: Choice
}

const tapSlop = 10

export function Deck({ card, remaining, total, busy, vote }: Props) {
  const category = categories[card.category]
  const start = useRef<Gesture | null>(null)
  const [hover, setHover] = useState<Choice>()
  const [offset, setOffset] = useState(0)
  const [leaving, setLeaving] = useState<Choice>()
  const lock = useRef(false)
  const index = total - remaining
  const hint = leaving ?? (Math.abs(offset) > 42 ? (offset > 0 ? 'like' : 'dislike') : '')
  async function pick(choice: Choice) {
    if (busy || lock.current) return
    lock.current = true
    start.current = null
    setLeaving(choice)
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches)
      await new Promise((resolve) => setTimeout(resolve, 175))
    if (await vote(choice)) {
      haptic('vote')
    } else {
      setOffset(0)
      setLeaving(undefined)
      lock.current = false
    }
  }

  useEffect(() => {
    deckVisible(true)
    return () => deckVisible(false)
  }, [])

  useEffect(() => {
    function keyboard(e: KeyboardEvent) {
      if (e.repeat || e.altKey || e.ctrlKey || e.metaKey || document.querySelector('dialog[open]'))
        return
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault()
        void pick(e.key === 'ArrowLeft' ? 'dislike' : 'like')
      }
    }
    window.addEventListener('keydown', keyboard)
    return () => window.removeEventListener('keydown', keyboard)
  })

  return (
    <section className="panel deck">
      <div className="progress">
        <div className={'tag category ' + category.tint}>
          <category.Icon size={16} aria-hidden="true" />
          {category.title}
        </div>
        <span>
          {index + 1} из {total}
        </span>
      </div>
      <div className="track">
        <div style={{ width: ((index + 1) / total) * 100 + '%' }} />
      </div>
      <h1>{category.question}</h1>
      <div className={'pile ' + (remaining > 1 ? 'stacked' : '')}>
        <article
          className={[
            'swipe',
            category.tint,
            hint,
            leaving ? 'gone' : '',
            offset && !leaving ? 'drag' : '',
          ].join(' ')}
          data-edge={!busy && !leaving ? hover : undefined}
          style={
            leaving
              ? undefined
              : { transform: 'translateX(' + offset + 'px) rotate(' + offset / 14 + 'deg)' }
          }
          onPointerDown={(e) => {
            if (!busy && !lock.current && e.isPrimary && e.button === 0) {
              start.current = { id: e.pointerId, x: e.clientX, y: e.clientY, edge: edgeAt(e) }
              setHover(undefined)
              e.currentTarget.setPointerCapture(e.pointerId)
            }
          }}
          onPointerMove={(e) => {
            const gesture = start.current
            if (!gesture) {
              if (e.pointerType === 'mouse') setHover(edgeAt(e))
              return
            }
            if (gesture.id !== e.pointerId) return
            const dx = e.clientX - gesture.x
            const dy = e.clientY - gesture.y
            // A drag that returns to the edge must not become a tap.
            if (Math.hypot(dx, dy) > tapSlop) gesture.edge = undefined
            setOffset(Math.abs(dx) > Math.abs(dy) ? dx : 0)
          }}
          onPointerLeave={() => setHover(undefined)}
          onPointerCancel={(e) => {
            if (start.current?.id !== e.pointerId) return
            start.current = null
            setOffset(0)
          }}
          onPointerUp={(e) => {
            const gesture = start.current
            if (!gesture || gesture.id !== e.pointerId) return
            start.current = null
            const dx = e.clientX - gesture.x
            const dy = e.clientY - gesture.y
            if (Math.abs(dx) > 64 && Math.abs(dx) > Math.abs(dy)) void pick(dx > 0 ? 'like' : 'dislike')
            else if (gesture.edge && Math.hypot(dx, dy) <= tapSlop) void pick(gesture.edge)
            else setOffset(0)
          }}
        >
          <span className="quote" aria-hidden="true">
            “
          </span>
          {hint && <b className="stamp">{category[hint]}</b>}
          <p>{card.text}</p>
        </article>
      </div>
      <div className="choices">
        <button
          className="dislike"
          aria-label={'Дизлайк — ' + category.dislike.toLowerCase()}
          disabled={busy || !!leaving}
          onClick={() => pick('dislike')}
        >
          <span>
            <X size={29} strokeWidth={2.8} />
          </span>
          {category.dislike}
        </button>
        <button
          className="like"
          aria-label={'Лайк — ' + category.like.toLowerCase()}
          disabled={busy || !!leaving}
          onClick={() => pick('like')}
        >
          <span>
            <Heart size={25} fill="currentColor" />
          </span>
          {category.like}
        </button>
      </div>
      <small className="hint">
        <ArrowLeft size={15} /> Свайп, нажатие на край или стрелки <ArrowRight size={15} />
      </small>
    </section>
  )
}
