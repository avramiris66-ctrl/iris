const TOKEN_KEY = 'arena.token';
const ORGANIZER_KEY = 'arena.organizer';

export function getToken() {
  try {
    return localStorage.getItem(TOKEN_KEY) || '';
  } catch {
    return '';
  }
}

export function setToken(token) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* storage unavailable */
  }
}

export function getOrganizerToken() {
  try {
    return localStorage.getItem(ORGANIZER_KEY) || '';
  } catch {
    return '';
  }
}

export function setOrganizerToken(token) {
  try {
    if (token) localStorage.setItem(ORGANIZER_KEY, token);
    else localStorage.removeItem(ORGANIZER_KEY);
  } catch {
    /* storage unavailable */
  }
}

export async function api(path, { method = 'GET', body, token, idempotencyKey } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const authToken = token ?? getToken();
  if (authToken) headers.Authorization = `Bearer ${authToken}`;
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;

  const response = await fetch(`/api${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
  }

  if (!response.ok) {
    const error = new Error(data?.error || `Request failed (${response.status})`);
    error.status = response.status;
    error.data = data;
    throw error;
  }
  return data;
}

export const requestKey = (prefix) =>
  `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
