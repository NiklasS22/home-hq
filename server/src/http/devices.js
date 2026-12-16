// Devices from Zigbee2MQTT and the pairing wizard.
import express from 'express';
import { requireRole } from './auth.js';
import { httpError } from './errors.js';

const DEVICE_KINDS = new Set(['light', 'sensor', 'plug', 'thermostat', 'camera', 'lock', 'speaker', 'tv', 'hub', 'network']);

/** @param {{ zigbee: () => import('../zigbee.js').Zigbee2MQTT }} deps current client (it changes on reconfigure) */
export function devicesRouter({ zigbee }) {
  const r = express.Router();

  r.get('/', (_req, res) => {
    const z = zigbee();
    res.json({ zigbee: z.status(), devices: z.list(), pairing: z.pairing(Date.now()) });
  });

  r.get('/pairing', requireRole('admin'), (req, res) => {
    const z = zigbee();
    res.json({ zigbee: z.status(), ...z.pairing(Number(req.query.since) || 0), devices: z.list() });
  });

  r.post('/pairing', requireRole('admin'), async (req, res, next) => {
    try {
      const seconds = req.body?.seconds === 0 ? 0 : Number(req.body?.seconds) || 120;
      await zigbee().permitJoin(seconds);
      console.log(`[zigbee] ${req.user.username} set permit_join ${seconds}s`);
      res.json({ ok: true, seconds, now: Date.now() });
    } catch (e) { next(httpError(409, e.message)); }
  });

  r.put('/:ieee', requireRole('admin'), async (req, res, next) => {
    try {
      const z = zigbee();
      const dev = z.devices.find((d) => d.ieee_address === req.params.ieee);
      if (!dev) throw httpError(404, 'unknown device');
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      const room = typeof req.body?.room === 'string' ? req.body.room.trim().slice(0, 60) : '';
      const kind = DEVICE_KINDS.has(req.body?.kind) ? req.body.kind : undefined;
      if (name && !/^[^#+]{1,80}$/.test(name)) throw httpError(400, 'Name must be 1-80 characters without # or +');
      if (name && name !== dev.friendly_name) {
        try { await z.rename(dev.friendly_name, name); } catch (e) { throw httpError(409, e.message); }
      }
      await z.setMeta(dev.ieee_address, { ...(room ? { room } : {}), ...(kind ? { kind } : {}) });
      console.log(`[zigbee] ${req.user.username} registered ${dev.ieee_address} as "${name || dev.friendly_name}"`);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  return r;
}
