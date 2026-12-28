import { beginWebLogin, verifyWebLogin, type WebLoginProof, type WebProfile } from './api'

const telegramOrigin = 'https://oauth.telegram.org'

function waitForProof(popup: Window, nonce: string, signal: AbortSignal) {
  return new Promise<WebLoginProof>((resolve, reject) => {
    window.addEventListener('message', event => {
      if (event.origin !== telegramOrigin || event.source !== popup) return
      let data = event.data
      if (typeof data === 'string') {
        try {
          data = JSON.parse(data)
        } catch {
          return
        }
      }
      if (data?.event !== 'auth_result') return
      const { result } = data
      if (data.error || !result) {
        reject(Error('Telegram не подтвердил вход. Попробуйте ещё раз.'))
      } else if (typeof result === 'string') {
        resolve({ idToken: result })
      } else if (typeof result === 'object' && !Array.isArray(result) && typeof result.hash === 'string') {
        // Login Widget signs the entire object. Only the server can verify it.
        resolve({ widget: result, nonce })
      } else {
        reject(Error('Не удалось распознать ответ Telegram. Попробуйте войти ещё раз.'))
      }
    }, { signal })
  })
}

export async function loginWithTelegram(signal: AbortSignal): Promise<WebProfile> {
  const cancelled = Error('Вход через Telegram отменён.')
  if (signal.aborted) throw cancelled
  // Open during the click, before the first network request loses user activation.
  const popup = window.open('', '_blank', 'popup,width=550,height=650')
  if (!popup) throw Error('Разрешите всплывающие окна для этого сайта и повторите вход.')

  const attempt = new AbortController()
  const cancel = () => attempt.abort(cancelled)
  const stopped = new Promise<never>((_, reject) => {
    attempt.signal.addEventListener('abort', () => reject(attempt.signal.reason), { once: true })
  })
  signal.addEventListener('abort', cancel, { signal: attempt.signal })
  const timeout = window.setTimeout(() => {
    attempt.abort(Error('Время на вход через Telegram истекло. Попробуйте ещё раз.'))
  }, 300_000)
  // Allow a final postMessage queued just before Telegram closed its window.
  let closed = false
  const watch = window.setInterval(() => {
    if (closed) cancel()
    closed = popup.closed
  }, 250)
  try {
    const { clientId, nonce } = await Promise.race([beginWebLogin(attempt.signal), stopped])
    if (popup.closed) throw cancelled
    const params = new URLSearchParams({
      response_type: 'post_message',
      client_id: clientId,
      // Telegram needs the opener origin separately from the redirect URL.
      origin: location.origin,
      redirect_uri: location.origin + '/',
      scope: 'openid profile',
      lang: 'ru',
      nonce,
    })
    const result = waitForProof(popup, nonce, attempt.signal)
    popup.location.replace(telegramOrigin + '/auth?' + params)
    const proof = await Promise.race([result, stopped])
    clearInterval(watch)
    popup.close()
    return await Promise.race([verifyWebLogin(proof, attempt.signal), stopped])
  } finally {
    clearInterval(watch)
    clearTimeout(timeout)
    attempt.abort()
    if (!popup.closed) popup.close()
  }
}
