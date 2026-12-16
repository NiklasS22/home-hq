// GitHub integration: the repository whose pull requests appear in Feature review and the git graph.
import { DEFAULT_API, configureGithub } from '../github.js';
import { TestError, testFetch } from './net.js';

const REPO = '^[\\w.-]+/[\\w.-]+$';

const GUIDE = [
  {
    title: 'Create a fine-grained token',
    body: 'On GitHub open **Settings > Developer settings > Personal access tokens > Fine-grained tokens** and choose '
      + '**Generate new token**. Under *Repository access* pick **Only select repositories** and select the repository '
      + 'Home HQ should review.',
  },
  {
    title: 'Give it these permissions',
    body: 'Repository permissions: **Pull requests: Read and write**, **Contents: Read and write** (to merge), '
      + '**Issues: Read and write** (labels and comments), **Checks: Read** and **Metadata: Read**. Nothing else.',
  },
  {
    title: 'Enter the repository and token',
    body: 'Repository as `owner/name`, for example `octocat/home-hq`, and paste the token. The token is stored '
      + 'encrypted and is never shown again.',
  },
  { title: 'Test the connection', body: 'Home HQ reads the repository with the token.', check: 'test' },
];

/** @returns {import('./registry.js').Integration} */
export function githubIntegration({ fetchImpl = (...a) => fetch(...a) } = {}) {
  let values = null;
  let check = null; // { ok, message } of the last background check

  async function test(v) {
    const api = String(v.api || DEFAULT_API).replace(/\/+$/, '');
    try {
      const r = await testFetch(`${api}/repos/${v.repo}`, {
        fetchImpl,
        headers: {
          Authorization: `Bearer ${v.token}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'home-hq',
        },
      });
      if (r.status === 401) return { ok: false, message: 'GitHub did not accept the token. Check that it is complete and not expired.' };
      if (r.status === 404 || r.status === 403) {
        return { ok: false, message: `The token cannot see ${v.repo}. Check the name and the token's repository access.` };
      }
      if (!r.ok) return { ok: false, message: `GitHub answered ${r.status}.` };
      const perms = r.json?.permissions;
      const details = { repository: r.json?.full_name ?? v.repo, private: r.json?.private ?? null, defaultBranch: r.json?.default_branch ?? null };
      if (perms && !perms.push) {
        return { ok: true, message: `Connected to ${details.repository}, read-only: approving and merging will fail.`, details };
      }
      return { ok: true, message: `Connected to ${details.repository}.`, details };
    } catch (err) {
      if (err instanceof TestError) return { ok: false, message: err.message };
      throw err;
    }
  }

  return {
    id: 'github',
    name: 'GitHub',
    description: 'Pull requests for Feature review, the git graph and agent sessions.',
    category: 'development',
    schema: {
      fields: [
        { key: 'repo', label: 'Repository', type: 'text', required: true, placeholder: 'owner/name',
          help: 'The repository Home HQ reviews and merges pull requests in.', pattern: REPO, patternHelp: 'must look like owner/name' },
        { key: 'token', label: 'Access token', type: 'secret', required: true,
          help: 'Fine-grained personal access token limited to that repository.' },
        { key: 'api', label: 'API address', type: 'url', default: DEFAULT_API,
          help: 'Only for GitHub Enterprise Server; keep the default for github.com.' },
      ],
    },
    guide: GUIDE,
    env: { repo: 'GITHUB_REPO', token: 'GITHUB_TOKEN', api: 'GITHUB_API' },
    isConfigured: (v) => Boolean(v.repo && v.token),
    test,
    status() {
      if (!check) return { status: 'warning', message: 'Checking the connection…' };
      return check.ok ? { status: 'ok', message: check.message } : { status: 'error', message: check.message };
    },
    async configure(v) {
      values = v;
      check = null;
      configureGithub(v ? { token: v.token, repo: v.repo, api: v.api } : {});
      if (!v) return;
      // Checked in the background so a save or a start never waits for GitHub.
      test(v).then((r) => { if (values === v) check = r; }, (e) => { if (values === v) check = { ok: false, message: e.message }; });
    },
    async start() {},
    async stop() {},
  };
}
