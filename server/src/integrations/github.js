// GitHub integration: the repository whose pull requests appear in Feature review and the git graph.
import { DEFAULT_API, configureGithub } from '../github.js';
import { TestError, testFetch } from './net.js';

const REPO = '^[\\w.-]+/[\\w.-]+$';

/** github.com page for a new fine-grained token with name, description and the permissions below prefilled. */
export const TOKEN_LINK = 'https://github.com/settings/personal-access-tokens/new?name=Home+HQ+dashboard'
  + '&description=Lets+the+Home+HQ+dashboard+review+and+merge+PRs'
  + '&contents=write&pull_requests=write&issues=write&checks=read&metadata=read';

/** Exactly the repository permissions Home HQ uses; GitHub adds Metadata (read) to every token itself. */
export const TOKEN_PERMISSIONS = [
  { name: 'Pull requests', access: 'Read and write', why: 'list, approve, close and reopen pull requests' },
  { name: 'Contents', access: 'Read and write', why: 'commits and branches for the git graph; merging' },
  { name: 'Issues', access: 'Read and write', why: 'labels and status comments on pull requests' },
  { name: 'Checks', access: 'Read-only', why: 'CI results on each pull request' },
  { name: 'Metadata', access: 'Read-only', why: 'required by GitHub for every token' },
];

const GUIDE = [
  {
    title: 'Open the token page on GitHub',
    body: `Sign in to GitHub as the owner of the repository and open **[this prefilled token page](${TOKEN_LINK})** `
      + '(it is *Settings > Developer settings > Personal access tokens > Fine-grained tokens > Generate new token*). '
      + 'Name, description and permissions are already filled in.',
  },
  {
    title: 'Pick the repository and an expiry date',
    body: 'Under **Repository access** choose **Only select repositories** and select only the repository Home HQ '
      + 'should review. Choose an expiry date (for example 90 days) and put a reminder in your calendar to renew it.',
  },
  {
    title: 'Check the permissions',
    body: 'Under **Repository permissions** exactly these, nothing else (no account permissions):\n\n'
      + '| Permission | Access | Used for |\n| --- | --- | --- |\n'
      + TOKEN_PERMISSIONS.map((p) => `| ${p.name} | ${p.access} | ${p.why} |`).join('\n')
      + '\n\nThen choose **Generate token** and copy it (GitHub shows it only once).',
  },
  {
    title: 'Enter the repository and token',
    body: 'Repository as `owner/name`, for example `octocat/home-hq`, and paste the token. The token is stored '
      + 'encrypted and is never shown again.',
  },
  { title: 'Test the connection', body: 'Home HQ reads the repository, its pull requests, issues and checks with the token.', check: 'test' },
];

/** @returns {import('./registry.js').Integration} */
export function githubIntegration({ fetchImpl = (...a) => fetch(...a) } = {}) {
  let values = null;
  let check = null; // { ok, message } of the last background check

  async function test(v) {
    const api = String(v.api || DEFAULT_API).replace(/\/+$/, '');
    const get = (p) => testFetch(`${api}/repos/${v.repo}${p}`, {
      fetchImpl,
      headers: {
        Authorization: `Bearer ${v.token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'home-hq',
      },
    });
    try {
      const r = await get('');
      if (r.status === 401) return { ok: false, message: 'GitHub did not accept the token. Check that it is complete and not expired.' };
      if (r.status === 404 || r.status === 403) {
        return { ok: false, message: `The token cannot see ${v.repo}. Check the name and the token's repository access.` };
      }
      if (!r.ok) return { ok: false, message: `GitHub answered ${r.status}.` };
      const details = { repository: r.json?.full_name ?? v.repo, private: r.json?.private ?? null, defaultBranch: r.json?.default_branch ?? null };

      // A fine-grained token without a permission gets 403 on that API; other answers say nothing about permissions.
      const branch = encodeURIComponent(details.defaultBranch ?? 'HEAD');
      const probes = [['Pull requests', '/pulls?per_page=1'], ['Issues', '/issues?per_page=1'], ['Checks', `/commits/${branch}/check-runs?per_page=1`]];
      const missing = [];
      for (const [name, p] of probes) if ((await get(p)).status === 403) missing.push(name);
      if (missing.includes('Pull requests')) {
        return { ok: false, message: 'The token cannot read pull requests. Give it the permission "Pull requests: Read and write".', details: { ...details, missing } };
      }
      const notes = [];
      if (missing.length) notes.push(`missing permission${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}`);
      if (r.json?.permissions && !r.json.permissions.push) notes.push('read-only: approving and merging will fail');
      if (notes.length) return { ok: true, message: `Connected to ${details.repository}, but ${notes.join('; ')}.`, details: { ...details, missing } };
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
