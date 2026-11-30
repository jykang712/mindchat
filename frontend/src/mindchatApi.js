async function request(path, { method = 'GET', body, signal } = {}) {
  const headers = {}
  if (method !== 'GET') headers['X-Mindchat-Request'] = '1'
  if (body) headers['Content-Type'] = 'application/json'

  let response
  try {
    response = await fetch(`/api${path}`, {
      method, headers, signal, credentials: 'same-origin',
      body: body ? JSON.stringify(body) : undefined,
    })
  } catch (error) {
    if (error.name === 'AbortError') throw error
    throw new Error('백엔드에 연결하지 못했어요. 서버가 실행 중인지 확인해 주세요.', { cause: error })
  }

  if (!response.ok) {
    const error = await response.json().catch(() => null)
    const detail = error?.detail || error?.message
    throw new Error(detail || `요청을 처리하지 못했어요. (HTTP ${response.status})`)
  }
  return response.status === 204 ? undefined : response.json()
}

export const mindchatApi = {
  session: () => request('/session', { method: 'POST' }),
  room: (date, signal) => request(`/chat/rooms/${date}`, { signal }),
  send: (message, roomDate, requestId) =>
    request('/chat/messages', { method: 'POST', body: { message, roomDate, requestId } }),
  confirm: (turnId, status, emotion) =>
    request(`/chat/turns/${turnId}/emotion`, { method: 'PUT', body: { status, emotion } }),
  days: (from, to, signal) => request(`/mood/days?${new URLSearchParams({ from, to })}`, { signal }),
  screening: signal => request('/screening/status', { signal }),
  deleteRooms: () => request('/chat/rooms', { method: 'DELETE' }),
}
