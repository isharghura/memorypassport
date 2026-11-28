import { base44 } from '@/api/base44Client';

export class PassportError extends Error {
  constructor(code, message, status) {
    super(message || 'Something went wrong');
    this.code = code || 'error';
    this.status = status;
  }
}

/**
 * Call the dashboard backend (`app` function). Returns `data` on success,
 * throws PassportError with the backend's code/message otherwise.
 */
export async function call(op, args = {}) {
  let res;
  try {
    res = await base44.functions.invoke('app', { op, args });
  } catch (err) {
    const body = err?.response?.data;
    const status = err?.response?.status;
    if (body && body.error) {
      throw new PassportError(body.error.code, body.error.message, status);
    }
    if (status === 404) {
      throw new PassportError('not_deployed', 'The Memory Passport backend (app function) is not reachable yet.', status);
    }
    if (status === 401 || status === 403) {
      throw new PassportError('unauthorized', 'Your session has expired. Please sign in again.', status);
    }
    throw new PassportError('network', body?.message || err?.message || 'Network error', status);
  }
  const body = res?.data;
  if (!body || typeof body !== 'object') {
    throw new PassportError('bad_response', `Unexpected response from backend for "${op}"`);
  }
  if (body.ok === false) {
    throw new PassportError(body.error?.code, body.error?.message, res.status);
  }
  return body.data;
}

/** Normalise list-shaped responses: accepts an array or an object holding one. */
export function list(data, ...keys) {
  if (Array.isArray(data)) return data;
  if (!data || typeof data !== 'object') return [];
  for (const k of [...keys, 'items', 'results']) {
    if (Array.isArray(data[k])) return data[k];
  }
  return [];
}

export const auth = base44.auth;
