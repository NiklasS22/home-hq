// Agent sessions, Feature review and the git graph. GitHub data comes from github.js, demo data from the seed files.
import express from 'express';
import {
  decide as githubDecide, emptyGitData, getGitGraph, getReviews, githubConfigured, prsAwaitingReview, requestRebase, updateBranch,
} from '../github.js';
import { requireRole } from './auth.js';
import { httpError } from './errors.js';

export const GITHUB_MISSING = 'GitHub is not connected yet. Connect it in Setup > Integrations.';

// Upstream (GitHub) errors: keep client-ish statuses, report the rest as 502.
function githubStatus(err) {
  const s = err.status ?? 502;
  return [400, 404, 409, 422].includes(s) ? s : 502;
}
function githubWarning(err) {
  console.error(`[github] ${err.status ?? ''} ${err.message}`);
  return `GitHub request failed: ${err.message}`;
}

/**
 * @param {object} deps
 * @param {boolean} deps.demoData
 * @param {import('../workspace.js').DataFiles} deps.data
 * @param {import('../agents.js').AgentTracker} deps.agentTracker
 */
export function githubRouter({ demoData, data, agentTracker }) {
  const r = express.Router();

  r.get('/agents', async (_req, res, next) => {
    try {
      if (demoData) return res.json({ ...(await data.read('agents')), source: 'demo' });
      await agentTracker.resolveGit();
      res.json(agentTracker.snapshot(Date.now(), prsAwaitingReview()));
    } catch (e) { next(e); }
  });

  r.get('/git', async (_req, res, next) => {
    try {
      if (demoData) return res.json({ ...(await data.read('git')), source: 'demo' });
      if (!githubConfigured()) return res.json(emptyGitData(GITHUB_MISSING));
      try {
        res.json(await getGitGraph());
      } catch (err) {
        res.json(emptyGitData(githubWarning(err)));
      }
    } catch (e) { next(e); }
  });

  r.get('/reviews', async (req, res, next) => {
    try {
      if (demoData) return res.json({ ...(await data.read('reviews')), source: 'demo', canDecide: true });
      const canDecide = req.user.roles.includes('admin');
      if (!githubConfigured()) return res.json({ source: 'github', canDecide, proposals: [], warning: GITHUB_MISSING });
      try {
        res.json({ ...(await getReviews(req.user)), canDecide });
      } catch (err) {
        res.json({ source: 'github', canDecide, proposals: [], warning: githubWarning(err) });
      }
    } catch (e) { next(e); }
  });

  r.post(
    '/reviews/:id/decision',
    (req, res, next) => (demoData ? next() : requireRole('admin')(req, res, next)),
    async (req, res, next) => {
      try {
        const { decision, comment, sha } = req.body ?? {};
        if (!['approved', 'changes_requested', 'rejected', 'pending'].includes(decision)) {
          throw httpError(400, 'decision must be approved, changes_requested, rejected or pending');
        }
        if (!demoData) {
          if (!githubConfigured()) return res.status(503).json({ error: GITHUB_MISSING });
          if (!/^\d+$/.test(req.params.id)) throw httpError(400, 'not a pull request number');
          // Merging needs the commit the admin reviewed, so a push after the page loaded is never merged unseen.
          if (decision === 'approved' && !(typeof sha === 'string' && /^[0-9a-f]{40}$/.test(sha))) {
            throw httpError(400, 'sha of the reviewed head commit is required to approve');
          }
          try {
            const item = await githubDecide(Number(req.params.id), decision, comment, req.user.username, sha);
            console.log(`[reviews] ${req.user.username} set #${req.params.id} to ${decision}`);
            return res.json(item);
          } catch (err) {
            if (!err.status || err.status >= 500) console.error(`[github] ${err.status ?? ''} ${err.message}`);
            return res.status(githubStatus(err)).json({ error: err.message });
          }
        }
        const reviews = await data.read('reviews');
        const item = reviews.proposals.find((p) => p.id === req.params.id);
        if (!item) throw httpError(404, 'no such proposal');
        item.status = decision;
        item.decision = decision === 'pending' ? null : {
          by: req.user.username,
          at: new Date().toISOString(),
          comment: typeof comment === 'string' ? comment.slice(0, 2000) : '',
        };
        await data.write('reviews', reviews);
        res.json(item);
      } catch (e) { next(e); }
    },
  );

  // Admin shortcuts for open PRs: merge main into the branch, or ask the agent to resolve conflicts.
  r.post('/reviews/:id/action', requireRole('admin'), async (req, res, next) => {
    try {
      const { action, sha } = req.body ?? {};
      if (demoData) throw httpError(400, 'not available with demo data');
      if (!githubConfigured()) return res.status(503).json({ error: GITHUB_MISSING });
      if (!/^\d+$/.test(req.params.id)) throw httpError(400, 'not a pull request number');
      if (!['update_branch', 'request_rebase'].includes(action)) throw httpError(400, 'action must be update_branch or request_rebase');
      try {
        const n = Number(req.params.id);
        const item = action === 'update_branch' ? await updateBranch(n, sha) : await requestRebase(n, req.user.username);
        console.log(`[reviews] ${req.user.username} ran ${action} on #${n}`);
        return res.json(item);
      } catch (err) {
        if (!err.status || err.status >= 500) console.error(`[github] ${err.status ?? ''} ${err.message}`);
        return res.status(githubStatus(err)).json({ error: err.message });
      }
    } catch (e) { next(e); }
  });

  return r;
}
