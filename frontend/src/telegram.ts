// Launch hints never grant access. Only the API can verify raw Telegram data.
type Palette = 'dark' | 'light'
type Receive = (event: string, value: unknown) => void
type BridgeWindow = Window & {
  TelegramWebviewProxy?: { postEvent: (name: string, data: string) => void }
  external?: { notify?: (data: string) => void }
  Telegram?: { WebView?: { receiveEvent: Receive } }
  TelegramGameProxy?: { receiveEvent: Receive }
  TelegramGameProxy_receiveEvent?: Receive
}

const client = window as BridgeWindow
const webOrigin = 'https://web.telegram.org'
const teamCode = /^[A-HJ-NP-Z2-9]{12}$/i
export const embedded = window.parent !== window && location.pathname === '/'

function object(value: unknown): Record<string, unknown> {
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value)
    } catch {
      return {}
    }
  }
  return value && typeof value === 'object' ? value as Record<string, unknown> : {}
}

function palette(params: unknown): Palette | undefined {
  const color = object(params).bg_color
  if (typeof color !== 'string' || !/^#[\da-f]{6}$/i.test(color)) return
  const rgb = parseInt(color.slice(1), 16)
  const brightness = 299 * (rgb >> 16) + 587 * ((rgb >> 8) & 255) + 114 * (rgb & 255)
  return brightness < 128000 ? 'dark' : 'light'
}

function launch() {
  const url = new URL(location.href)
  const hash = new URLSearchParams(url.hash.slice(1))
  const version = hash.get('tgWebAppVersion') ?? ''
  if (url.pathname !== '/' || !/^[1-9]\d*(?:\.\d+)*$/.test(version) || !hash.has('tgWebAppPlatform')) return
  const [major, minor = 0] = version.split('.').map(Number)

  const initData = hash.get('tgWebAppData') ?? ''
  const data = new URLSearchParams(initData)
  const user = object(data.get('user'))
  const first = user.first_name
  const name = typeof first === 'string'
    ? first.replace(/[\p{Cc}\p{Cs}]/gu, '').trim().slice(0, 32).replace(/\p{Cs}$/u, '')
    : ''
  const start = data.get('start_param') || url.searchParams.get('tgWebAppStartParam')
    || hash.get('tgWebAppStartParam') || ''
  const invite = teamCode.test(start) ? start.toUpperCase() : ''
  const teamId = /^team_[1-9]\d*$/.test(start) ? Number(start.slice(5)) : undefined
  // Keep the original value only in memory. Never cache Telegram profile data.
  url.searchParams.delete('tgWebAppStartParam')
  url.hash = invite ? 'invite=' + invite : ''
  history.replaceState(history.state, '', url.pathname + url.search + url.hash)
  return {
    name, invite,
    supports: (minMajor: number, minMinor = 0) =>
      major > minMajor || (major === minMajor && minor >= minMinor),
    initData: data.has('hash') ? initData : '',
    teamId: Number.isSafeInteger(teamId) ? teamId : undefined,
    canMessage: user.allows_write_to_pm === true,
    demo: start === 'demo',
    theme: palette(hash.get('tgWebAppThemeParams')),
  }
}

export const mini = launch()

// Both public hosts share a board. Other installations keep their own origin and bot.
const publicOrigin = 'https://retro-boardr.up.railway.app'
const invitationOrigin = location.origin === 'https://retro-bordr.up.railway.app'
  ? publicOrigin : location.origin

export function browserInvitation(code: string) {
  return invitationOrigin + '/#invite=' + encodeURIComponent(code)
}

export function webLoginRedirect(code: string) {
  if (location.origin === invitationOrigin) return
  const normalized = code.replace(/[-\s]/g, '').toUpperCase()
  const params = new URLSearchParams({ login: 'telegram' })
  if (teamCode.test(normalized)) params.set('invite', normalized)
  return invitationOrigin + '/#' + params
}

export function telegramInvitation(code: string, bot?: string) {
  if (!bot && invitationOrigin === publicOrigin) bot = 'retro_bordr_bot'
  if (!bot || !/^[a-zA-Z0-9_]+$/.test(bot)) return
  // Only a complete team code can travel from the browser form to Telegram.
  const normalized = code.replace(/[-\s]/g, '').toUpperCase()
  return 'https://t.me/' + bot + '?startapp' + (teamCode.test(normalized) ? '=' + normalized : '')
}

function post(eventType: string, eventData: object = {}) {
  if (!mini) return false
  try {
    if (embedded) {
      window.parent.postMessage(JSON.stringify({ eventType, eventData }), webOrigin)
    } else if (client.TelegramWebviewProxy) {
      client.TelegramWebviewProxy.postEvent(eventType, JSON.stringify(eventData))
    } else if (client.external?.notify) {
      client.external.notify(JSON.stringify({ eventType, eventData }))
    } else return false
    return true
  } catch {
    // A missing or older native bridge must never interrupt a vote.
    return false
  }
}

export function shareInvitation(link: string) {
  if (!mini?.supports(6, 1)) return false
  return post('web_app_open_tg_link', { path_full: '/share/url?url=' + encodeURIComponent(link) })
}

export function haptic(kind: 'vote' | 'match') {
  if (!mini?.supports(6, 1)) return
  post('web_app_trigger_haptic_feedback', kind === 'vote'
    ? { type: 'impact', impact_style: 'light' }
    : { type: 'notification', notification_type: 'success' })
}

export function deckVisible(visible: boolean) {
  if (mini?.supports(7, 7)) {
    post('web_app_setup_swipe_behavior', { allow_vertical_swipe: !visible })
  }
}

let resolveAccess: ((allowed: boolean) => void) | undefined

// Telegram reports a previously granted write permission in signed launch data.
// In either case the user must still opt in separately for each team.
export async function requestWriteAccess() {
  if (mini?.canMessage) return
  if (!mini?.supports(6, 9)) {
    throw Error('Обновите Telegram и откройте приложение заново.')
  }
  const allowed = await new Promise<boolean>((resolve) => {
    const timer = window.setTimeout(() => resolveAccess?.(false), 30000)
    resolveAccess = (granted) => {
      clearTimeout(timer)
      resolveAccess = undefined
      resolve(granted)
    }
    post('web_app_request_write_access')
  })
  if (!allowed) throw Error('Telegram не дал разрешение на сообщения. Уведомления выключены.')
  mini.canMessage = true
}

function receiveEvent(event: string, value: unknown) {
  if (!mini) return
  const data = object(value)
  if (event === 'write_access_requested') resolveAccess?.(data.status === 'allowed')
  if (event === 'theme_changed') {
    const theme = palette(data.theme_params)
    if (!theme) return
    mini.theme = theme
    window.dispatchEvent(new Event('retro-theme'))
  }
  if (event === 'safe_area_changed' || event === 'content_safe_area_changed') {
    const area = event === 'safe_area_changed' ? 'safe' : 'content'
    for (const edge of ['top', 'bottom', 'left', 'right']) {
      const px = data[edge]
      if (typeof px === 'number' && px >= 0 && px <= 250) {
        document.documentElement.style.setProperty('--' + area + '-' + edge, px + 'px')
      }
    }
  }
}

export function ready() {
  if (!mini) return
  document.documentElement.dataset.mini = 'true'
  if (embedded) {
    window.addEventListener('message', (message) => {
      if (message.source !== window.parent || message.origin !== webOrigin) return
      const { eventType, eventData } = object(message.data)
      if (typeof eventType === 'string') receiveEvent(eventType, eventData)
    })
    post('iframe_ready', { reload_supported: false })
  } else {
    client.Telegram ??= {}
    client.Telegram.WebView = { receiveEvent }
    client.TelegramGameProxy = { receiveEvent }
    client.TelegramGameProxy_receiveEvent = receiveEvent
  }
  post('web_app_ready')
  post('web_app_expand')
  post('web_app_request_theme')
  if (mini.supports(8)) {
    post('web_app_request_safe_area')
    post('web_app_request_content_safe_area')
  }
}
