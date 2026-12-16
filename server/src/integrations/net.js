// Network helpers for "test connection" with user-entered addresses (SSRF care): only http(s), short timeouts,
// redirects followed only within the same origin, response bodies capped.

const MAX_REDIRECTS = 3;
const MAX_BODY = 256 * 1024;

export class TestError extends Error {}

/** Parses an http(s) URL without embedded credentials, or throws a TestError. */
export function httpUrl(raw, protocols = ['http:', 'https:']) {
  let u;
  try { u = new URL(String(raw)); } catch { throw new TestError('That is not a valid address.'); }
  if (!protocols.includes(u.protocol)) throw new TestError(`Only ${protocols.map((p) => p.replace(':', '')).join('/')} addresses are allowed.`);
  if (u.username || u.password) throw new TestError('The address must not contain a user name or password.');
  return u;
}

/**
 * fetch() for test calls: same-origin redirects only (headers such as Authorization never go to another host),
 * a timeout and a capped JSON/text body. Network failures become a TestError with a readable message.
 */
export async function testFetch(raw, { headers = {}, timeoutMs = 8_000, fetchImpl = fetch } = {}) {
  let url = httpUrl(raw);
  const origin = url.origin;
  const signal = AbortSignal.timeout(timeoutMs);
  for (let hop = 0; ; hop++) {
    let res;
    try {
      res = await fetchImpl(url, { headers, redirect: 'manual', signal });
    } catch (err) {
      throw new TestError(reason(err, url));
    }
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      res.body?.cancel().catch(() => {});
      const next = new URL(res.headers.get('location'), url);
      if (next.origin !== origin) throw new TestError(`${url.host} redirects to ${next.host}, which is not followed.`);
      if (hop >= MAX_REDIRECTS) throw new TestError('Too many redirects.');
      url = next;
      continue;
    }
    const text = await readCapped(res);
    let json = null;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, ok: res.ok, headers: res.headers, text, json };
  }
}

async function readCapped(res) {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_BODY) { reader.cancel().catch(() => {}); break; }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Readable reason for a failed request; never includes headers or tokens. */
export function reason(err, url) {
  if (err?.name === 'TimeoutError' || err?.name === 'AbortError') return `No answer from ${url.host} in time.`;
  const code = err?.cause?.code ?? err?.code;
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return `${url.hostname} could not be found. Check the address.`;
  if (code === 'ECONNREFUSED') return `${url.host} refused the connection. Is the service running on that port?`;
  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH') return `${url.host} is not reachable from this PC.`;
  if (typeof code === 'string' && /CERT|SSL|TLS/.test(code)) return `The HTTPS certificate of ${url.host} was not accepted (${code}).`;
  return `Could not connect to ${url.host}${code ? ` (${code})` : ''}.`;
}
