// Node agent API (ADR 0004): mounted before the Keycloak middleware; nodes authenticate with their own token.
// Also serves the agent and its install scripts under /node/.
import express from 'express';
import { clientAddress } from '../nodes/limiter.js';
import { NodeError } from '../nodes/service.js';
import { SERVED_FILES } from '../nodes/agentFiles.js';

export const PROTOCOL_HEADER = 'Home-HQ-Node-Protocol';
export const PROTOCOL = 1;

function send(res, err, next) {
  if (!(err instanceof NodeError)) {
    if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'request body too large', code: 'too_large' });
    if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'body is not valid JSON', code: 'invalid_request' });
    return next(err);
  }
  if (err.retryAfterMs) res.set('Retry-After', String(Math.max(1, Math.ceil(err.retryAfterMs / 1000))));
  res.status(err.status).json({ error: err.message, code: err.code });
}

/**
 * @param {object} deps
 * @param {import('../nodes/service.js').NodeService} deps.nodes
 */
export function nodeAgentRouter({ nodes }) {
  const r = express.Router();
  const json = (limit) => express.json({ limit, strict: true });

  r.use((req, res, next) => {
    res.set(PROTOCOL_HEADER, String(PROTOCOL));
    res.set('Cache-Control', 'no-store');
    const sent = String(req.get(PROTOCOL_HEADER) ?? '');
    const major = /^(\d{1,4})(?:\.\d+)*$/.exec(sent.trim())?.[1];
    if (Number(major) !== PROTOCOL) {
      return res.status(426).json({
        error: `This Home HQ speaks node protocol ${PROTOCOL}${sent ? `, the agent sent ${sent.slice(0, 10)}` : ' and the agent sent none'}. Run the install command from Home HQ again to update the agent.`,
        code: 'protocol',
      });
    }
    if (!nodes.running) return res.status(503).json({ error: 'Home HQ is starting or stopping. Try again shortly.', code: 'unavailable' });
    next();
  });

  r.get('/ping', (req, res) => {
    const nonce = String(req.query.nonce ?? '');
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(nonce)) return res.status(400).json({ error: 'nonce must be 8 to 64 letters or digits', code: 'invalid_request' });
    res.json({ hubId: nodes.hubId, nonce });
  });

  // Gate (rate limits, pause) before the body is read, so refused requests cost almost nothing.
  r.post('/enroll', (req, _res, next) => { req.nodeAddress = clientAddress(req); nodes.enrollGate(req.nodeAddress); next(); }, json('4kb'), async (req, res, next) => {
    try {
      res.status(201).json(await nodes.enroll(req.body ?? {}, req.nodeAddress));
    } catch (err) { send(res, err, next); }
  });

  const authed = async (req, _res, next) => {
    try {
      Object.assign(req, await nodes.authenticate(req.get('authorization')));
      next();
    } catch (err) { next(err); }
  };

  r.post('/heartbeat', authed, json('32kb'), (req, res) => {
    res.json(nodes.heartbeat(req.node, req.body, clientAddress(req)));
  });

  r.get('/config', authed, (req, res) => {
    if (req.node.state !== 'active') return res.status(403).json({ error: 'This node is waiting for approval in Home HQ.', code: 'pending' });
    res.json({ version: req.node.configVersion ?? 0, values: {} });
  });

  r.post('/rotate', authed, json('1kb'), async (req, res, next) => {
    try { res.json(await nodes.rotate(req.node, req.usedHash)); } catch (err) { next(err); }
  });

  r.use((_req, res) => res.status(404).json({ error: 'not found', code: 'not_found' }));
  r.use((err, _req, res, next) => send(res, err, next));
  return r;
}

/** GET /node/<file>: the agent and install scripts, no login. */
export function agentFilesRouter({ agentFiles }) {
  const r = express.Router();
  r.get('/:file', async (req, res, next) => {
    try {
      const name = req.params.file;
      const buf = SERVED_FILES.includes(name) ? await agentFiles.read(name) : null;
      if (!buf) return res.status(404).type('text/plain').send('not found');
      res.set('Cache-Control', 'no-store');
      res.type(name.endsWith('.mjs') ? 'text/javascript' : 'text/plain').send(buf);
    } catch (err) { next(err); }
  });
  return r;
}
