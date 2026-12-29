import { embedded, mini, requestWriteAccess } from './telegram'

export type Choice = 'like' | 'dislike'
export const categoryOrder = ['problem', 'idea', 'good'] as const
export type Category = (typeof categoryOrder)[number]
type SiteEvent =
  | 'landing' | 'web_invites' | 'board_opens'
  | 'demo_started' | 'demo_invited' | 'demo_replays' | 'demo_finished'
  | `demo_step_${1 | 2 | 3 | 4 | 5}`
type PageEvent = SiteEvent | 'tg_open' | 'tg_invite'
export type Metric =
  | SiteEvent | 'teams' | 'joined' | 'members' | 'cards' | 'likes' | 'dislikes' | 'matches'
  | 'rounds' | 'first' | 'repeat' | 'tg_bot_cards' | 'tg_demo_first'
  | 'tg_opens' | 'tg_invites' | 'tg_teams' | 'tg_members' | 'tg_demo_started' | 'tg_demo_finished'
  | 'tg_links' | 'tg_subscriptions' | 'tg_reminders' | 'tg_sent'
type Counts = Record<Metric, number>
export interface Report {
  days: (Counts & { date: string })[]
  totals: Counts
}

// Keep measurements independent of the team session, and never block the UI.
export function recordPageEvent(event: PageEvent) {
  const headers = new Headers({ 'Content-Type': 'application/json' })
  if (mini) headers.set('X-Retro-Client', 'telegram')
  void fetch('/api/page-event', {
    method: 'POST',
    headers,
    credentials: 'omit',
    body: JSON.stringify({ event }),
    signal: AbortSignal.timeout(5000),
    keepalive: true,
  }).catch(() => {})
}

export async function fetchReport(key: string): Promise<Report> {
  const response = await fetch('/api/stats', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'omit',
    cache: 'no-store',
    redirect: 'error',
    body: JSON.stringify({ key }),
    signal: AbortSignal.timeout(8000),
  }).catch(() => null)
  if (!response) throw Error('Не удалось связаться с сервером.')
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    throw Error(body?.detail || 'Не удалось открыть статистику.')
  }
  return response.json()
}

export interface User {
  id: number
  name: string
}
export interface Member extends User {
  remaining: number
}
export interface Card {
  id: number
  text: string
  category: Category
  problemId?: number
  authorId: number
  createdAt: string
  vote: Choice | null
  likes: number | null
}
export interface Team {
  id: number
  name: string
  code: string
  ownerId: number
  round: number
  forced: boolean
}
export interface Snapshot {
  team: Team | null
  me: User | null
  telegram: { bot: string; linked: boolean; enabled: boolean; webLogin?: boolean } | null
  members: Member[]
  cards: Card[]
  initialDeckDone: boolean
  pendingMatchIds: number[]
  ready: boolean
  meetingNeeded: boolean | null
}

export type TeamState = Snapshot & { team: Team; me: User }
export type Action =
  | { kind: 'teams'; teamName: string; name: string; webTicket?: string }
  | { kind: 'join'; code: string; name: string; webTicket?: string }
  | { kind: 'logout' }
  | { kind: 'remove'; id: number }
  | { kind: 'discussion' }
  | { kind: 'rounds'; round: number }
  | { kind: 'cards'; text: string; category: Category; problemId?: number }
  | { kind: 'edit'; id: number; text: string; originalText: string }
  | { kind: 'vote'; id: number; vote: Choice }
  | { kind: 'telegram/restore'; teamId: number }
  | { kind: 'telegram/web/restore'; teamId: number; ticket: string }
  | { kind: 'telegram/link' }
  | { kind: 'telegram/redeem'; code: string }
  | { kind: 'telegram/unlink' }
  | { kind: 'telegram/notifications'; enabled: boolean }

export async function request(action?: Action, state?: Snapshot): Promise<Snapshot> {
  if (!action) return json('state', 'GET')
  if (action.kind === 'edit') {
    const { id, text, originalText } = action
    return json('cards/' + id, 'PATCH', { text, originalText }, state)
  }
  if (action.kind === 'vote') {
    return json('cards/' + action.id + '/vote', 'PUT', { vote: action.vote }, state)
  }
  if (action.kind === 'remove') {
    return json('members/' + action.id + '/remove', 'POST', {}, state)
  }
  const { kind, ...body } = action
  const enable = action.kind === 'telegram/notifications' && action.enabled
  const miniEntry = (kind === 'teams' || kind === 'join') && state?.telegram && mini?.initData
  if (enable) await requestWriteAccess()
  if (
    miniEntry || enable || kind === 'telegram/restore' || kind === 'telegram/link' || kind === 'telegram/redeem'
  ) {
    return json(kind, 'POST', { ...body, initData: mini?.initData }, state)
  }
  return json(kind, 'POST', body, state)
}

export interface TelegramProfiles {
  profiles: { teamId: number; teamName: string; name: string; round: number; remaining: number }[]
  avatar: string | null
}

export interface WebProfile extends TelegramProfiles {
  name: string
  ticket: string
  expiresIn: number
}

export function beginWebLogin(signal: AbortSignal) {
  return json<{ clientId: string; nonce: string }>('telegram/web/begin', 'POST', {}, undefined, signal)
}

export type WebLoginProof = { idToken: string } | { widget: Record<string, unknown>; nonce: string }

export function verifyWebLogin(proof: WebLoginProof, signal: AbortSignal) {
  return json<WebProfile>('telegram/web/verify', 'POST', proof, undefined, signal)
}

export function invitation(code: string) {
  return json<{ teamName: string }>('invitation', 'POST', { code })
}

export function telegramProfiles(state: Snapshot) {
  return json<TelegramProfiles>('telegram/profiles', 'POST', { initData: mini?.initData }, state)
}

export function telegramCode(state: TeamState) {
  return json<{ code: string; expiresIn: number }>('telegram/code', 'POST', {}, state)
}

export function remind(state: TeamState) {
  return json<{ queued: number }>('telegram/remind', 'POST', { round: state.team.round }, state)
}

export async function claimMatch(id: number, state: TeamState): Promise<boolean> {
  const result = await json<{ claimed: boolean }>('cards/' + id + '/match/claim', 'POST', {}, state)
  return result.claimed
}

async function json<T>(
  path: string,
  method: 'GET' | 'PUT' | 'POST' | 'PATCH',
  payload?: object,
  state?: Snapshot,
  signal?: AbortSignal,
): Promise<T> {
  const headers = new Headers({ 'Content-Type': 'application/json' })
  if (embedded) headers.set('X-Retro-Embed', 'telegram')
  if (mini && (path === 'teams' || path === 'join')) headers.set('X-Retro-Client', 'telegram')
  if (state?.team && state.me) {
    headers.set('X-Team-Id', String(state.team.id))
    headers.set('X-User-Id', String(state.me.id))
    if (path === 'cards' || path === 'discussion' || method === 'PATCH') {
      headers.set('X-Round', String(state.team.round))
    }
  }
  const timeout = AbortSignal.timeout(8000)
  const response = await fetch('/api/' + path, {
    method,
    headers,
    credentials: path === 'invitation' ? 'omit' : 'same-origin',
    redirect: 'error',
    body: JSON.stringify(payload),
    cache: 'no-store',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  })
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    if (typeof body?.detail === 'string') throw Error(body.detail)
    throw Error('Не удалось сохранить изменения. Попробуйте ещё раз.')
  }
  return response.json()
}

// An event invalidates the snapshot. Only the API returns personalised votes.
export function listen(refresh: () => void) {
  let socket: WebSocket
  let timer: number
  let stopped = false
  function connect() {
    const url = new URL('/api/events', location.href)
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
    if (embedded) url.searchParams.set('embed', 'telegram')
    socket = new WebSocket(url)
    socket.onopen = refresh
    socket.onmessage = refresh
    socket.onclose = (event) => {
      if (!stopped && event.code === 1008) refresh()
      if (!stopped) timer = window.setTimeout(connect, 3000)
    }
  }
  connect()
  window.addEventListener('focus', refresh)
  const poll = window.setInterval(() => {
    if (document.visibilityState === 'visible') refresh()
  }, 15000)
  return () => {
    stopped = true
    clearTimeout(timer)
    clearInterval(poll)
    window.removeEventListener('focus', refresh)
    socket.close()
  }
}
