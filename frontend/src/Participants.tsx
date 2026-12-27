import { useEffect, useRef, useState } from 'react'
import {
  ArrowRightCircle,
  Check,
  Copy,
  Crown,
  Link2,
  MessagesSquare,
  Send,
  UserMinus,
  UsersRound,
  X,
} from 'lucide-react'
import type { Action, Member, TeamState } from './api'
import type { Controls } from './useBoard'
import { mini, telegramInvitation } from './telegram'
import { Reminder, TelegramProfile } from './TelegramProfile'

function cardsWord(n: number) {
  if (n % 100 >= 11 && n % 100 <= 14) return 'карточек'
  if (n % 10 === 1) return 'карточка'
  return [2, 3, 4].includes(n % 10) ? 'карточки' : 'карточек'
}

type Panel = 'invite' | 'telegram' | 'discussion' | 'nextRound' | Member
type Props = Controls & { state: TeamState }

function confirmation(
  panel: Exclude<Panel, 'invite' | 'telegram'>,
  round: number,
): {
  title: string
  description: string
  label: string
  action: Action
} {
  if (panel === 'nextRound') {
    return {
      title: 'Начать раунд ' + (round + 1) + '?',
      description:
        'У всей команды откроется пустая доска. Карточки, голоса, мэтчи и черновики удалятся без возможности восстановления. Состав команды, код и ссылка сохранятся.',
      label: 'Начать следующий раунд',
      action: { kind: 'rounds', round },
    }
  }
  if (panel === 'discussion') {
    return {
      title: 'Начать обсуждение досрочно?',
      description:
        'Доска откроется у всей команды. На неё попадут только карточки с лайками. Новая карточка или новый участник снова откроют голосование.',
      label: 'Начать обсуждение',
      action: { kind: 'discussion' },
    }
  }
  return {
    title: 'Удалить участника «' + panel.name + '»?',
    description:
      'Участник потеряет доступ к доске. Его карточки останутся, а поставленные им лайки будут учтены. Код и ссылка для всей команды изменятся.',
    label: 'Удалить',
    action: { kind: 'remove', id: panel.id },
  }
}

function TeamDialog({
  panel,
  close,
  send,
  busy,
  state,
}: Props & { panel: Panel; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [copyState, setCopyState] = useState<'copied' | 'manual'>()
  const telegram = telegramInvitation(state.team.code, state.telegram?.bot)
  const [useTelegram, setUseTelegram] = useState(Boolean(mini && telegram))
  const link = useTelegram && telegram ? telegram : location.origin + '/#invite=' + state.team.code
  const prompt = panel === 'invite' || panel === 'telegram' ? null : confirmation(panel, state.team.round)

  useEffect(() => {
    dialog.current?.showModal()
  }, [])

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(link)
      setCopyState('copied')
    } catch {
      input.current?.select()
      setCopyState('manual')
    }
  }

  return (
    <dialog
      className="team-dialog"
      ref={dialog}
      aria-labelledby="team-action"
      aria-describedby={prompt ? 'team-action-description' : undefined}
      onClose={close}
      onClick={(event) => {
        if (event.target === event.currentTarget) dialog.current?.close()
      }}
    >
      <section>
        <button className="icon close" onClick={() => dialog.current?.close()} aria-label="Закрыть">
          <X size={20} />
        </button>
        {panel === 'telegram' ? (
          <TelegramProfile state={state} busy={busy} send={send} />
        ) : !prompt ? (
          <>
            <h2 id="team-action">Пригласить в команду</h2>
            <p>
              По ссылке коллегам останется только представиться. Любой, у кого есть ссылка или код,
              сможет войти в «{state.team.name}» и увидеть карточки.
            </p>
            {telegram && (
              <div className="entry-tabs" role="group" aria-label="Где открыть доску">
                {['В браузере', 'В Telegram'].map((title, index) => (
                  <button
                    key={title}
                    type="button"
                    aria-pressed={useTelegram === (index === 1)}
                    onClick={() => {
                      setUseTelegram(index === 1)
                      setCopyState(undefined)
                    }}
                  >
                    {title}
                  </button>
                ))}
              </div>
            )}
            <input
              ref={input}
              aria-label="Ссылка-приглашение"
              readOnly
              value={link}
              onFocus={(event) => event.target.select()}
            />
            <button className="primary" onClick={copyLink}>
              {copyState === 'copied' ? <Check size={18} /> : <Copy size={18} />}
              {copyState === 'copied' ? 'Ссылка скопирована' : 'Скопировать ссылку'}
            </button>
            {copyState === 'manual' && <small>Скопируйте выделенную ссылку вручную.</small>}
          </>
        ) : (
          <>
            <h2 id="team-action">{prompt.title}</h2>
            <p id="team-action-description">{prompt.description}</p>
            <div className="form-actions">
              <button className="subtle" onClick={() => dialog.current?.close()}>
                Отмена
              </button>
              <button
                className={panel === 'discussion' ? 'primary' : 'primary danger'}
                disabled={busy}
                onClick={() => {
                  dialog.current?.close()
                  void send(prompt.action)
                }}
              >
                {prompt.label}
              </button>
            </div>
          </>
        )}
      </section>
    </dialog>
  )
}

export function Participants({ state, busy, send }: Props) {
  const { team, me, members, cards, ready } = state
  const owner = me.id === team.ownerId
  const [panel, setPanel] = useState<Panel>()
  const [copied, setCopied] = useState('')
  const codeElement = useRef<HTMLSpanElement>(null)
  const code = team.code.match(/.{1,4}/g)?.join('-')
  const canStart = owner && cards.length > 0 && !ready

  async function copyCode() {
    try {
      await navigator.clipboard.writeText(team.code)
      setCopied(team.code)
      window.setTimeout(() => setCopied(''), 2200)
    } catch {
      const selection = window.getSelection()
      if (codeElement.current && selection) selection.selectAllChildren(codeElement.current)
    }
  }

  return (
    <aside className="panel people">
      <h3>
        <UsersRound size={20} /> {team.name} <span>{members.length}</span>
      </h3>
      <small className="round-number">Раунд {team.round}</small>
      <div className="invite-code">
        <div>
          <small aria-live="polite">
            {copied === team.code ? 'Код скопирован' : 'Код команды'}
          </small>
          <span ref={codeElement} className="team-code">
            {code}
          </span>
        </div>
        <button
          className="icon"
          aria-label="Скопировать код"
          title="Скопировать код"
          onClick={copyCode}
        >
          {copied === team.code ? <Check size={17} /> : <Copy size={17} />}
        </button>
      </div>
      <button className="secondary" onClick={() => setPanel('invite')}>
        <Link2 size={18} /> Пригласить
      </button>
      <small>Сохраните код для повторного входа в этом браузере.</small>
      {state.telegram && (
        <button className="subtle telegram-profile" onClick={() => setPanel('telegram')}>
          <Send size={17} /> Профиль Telegram
        </button>
      )}
      <ul>
        {members.map((member) => (
          <li key={member.id}>
            <span className={'avatar tint' + (member.id % 4)}>
              {Array.from(member.name)[0].toUpperCase()}
            </span>
            <div>
              <b>{member.name}</b>
              {member.id === me.id && <em>вы</em>}
              {member.id === team.ownerId && (
                <span
                  className="owner"
                  title="Создатель команды"
                  aria-label="Создатель команды"
                  role="img"
                >
                  <Crown size={15} />
                </span>
              )}
              <small>
                {!cards.length
                  ? 'Пока нет карточек'
                  : member.remaining
                    ? (team.forced ? 'Без оценки ' : 'Осталось ') +
                      member.remaining +
                      ' ' +
                      cardsWord(member.remaining)
                    : 'Всё оценено'}
              </small>
            </div>
            {!!cards.length && !member.remaining && <Check size={18} className="done" />}
            {owner && member.id !== me.id && (
              <button
                className="icon remove"
                disabled={busy}
                onClick={() => setPanel(member)}
                aria-label={'Удалить участника ' + member.name}
                title="Удалить участника"
              >
                <UserMinus size={17} />
              </button>
            )}
          </li>
        ))}
      </ul>
      {canStart && state.telegram && members.some(m => m.id !== me.id && m.remaining > 0) && (
        <Reminder state={state} busy={busy} />
      )}
      {canStart && (
        <>
          <button className="secondary" disabled={busy} onClick={() => setPanel('discussion')}>
            <MessagesSquare size={17} /> Начать обсуждение
          </button>
          <small>Вы можете открыть доску, не дожидаясь всех голосов.</small>
        </>
      )}
      {owner && (
        <button className="subtle next-round" disabled={busy} onClick={() => setPanel('nextRound')}>
          <ArrowRightCircle size={17} /> Начать следующий раунд
        </button>
      )}
      {panel && (
        <TeamDialog
          key={team.code}
          panel={panel}
          close={() => setPanel(undefined)}
          state={state}
          busy={busy}
          send={send}
        />
      )}
    </aside>
  )
}
