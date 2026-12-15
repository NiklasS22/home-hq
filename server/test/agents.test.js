import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AgentTracker, gitInfo, maskText, summarizeReply } from '../src/agents.js';

const T0 = 1_800_000_000_000;

async function tmp() {
  return fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hq-agents-')));
}

/** A tracker plus a helper that posts hook payloads for one session. */
async function setup(opts = {}) {
  const dir = await tmp();
  const tr = new AgentTracker(path.join(dir, 'data'), opts);
  const post = (ev, now = T0, sid = 's1') => tr.handle({ session_id: sid, cwd: opts.cwd ?? 'C:\\work\\home-hq', ...ev }, now);
  const agent = (sid = 's1', now = T0 + 1000, extra) => tr.snapshot(now, extra).agents.find((a) => a.id === sid);
  return { tr, post, agent, dir };
}

test('working while tools run', async () => {
  const { post, agent } = await setup();
  post({ hook_event_name: 'UserPromptSubmit', prompt: 'Fix the tests' });
  post({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'npm test', description: 'Run tests' } });
  const a = agent();
  assert.equal(a.status, 'working');
  assert.equal(a.need, null);
});

test('permission prompt: needs_permission with tool and description', async () => {
  const { post, agent } = await setup();
  post({ hook_event_name: 'UserPromptSubmit', prompt: 'x' });
  post({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'npm test', description: 'npm test' } });
  post({ hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' }, T0 + 500);
  const a = agent();
  assert.equal(a.status, 'blocked');
  assert.equal(a.need, 'permission');
  assert.equal(a.needText, 'Allow Bash: npm test?');
  assert.equal(a.needAt, T0 + 500);

  post({ hook_event_name: 'PostToolUse', tool_name: 'Bash' }, T0 + 900);
  assert.equal(agent().need, null);
  assert.equal(agent().status, 'working');
});

test('Stop with a closing question: needs_answer with that question', async () => {
  const { post, agent } = await setup();
  post({ hook_event_name: 'UserPromptSubmit', prompt: 'x' });
  post({
    hook_event_name: 'Stop',
    last_assistant_message: 'I looked at the failing tests.\n\nThere are two options. Is this OK? Then:\n\nShould I **merge** `main` into the branch first?',
  });
  const a = agent();
  assert.equal(a.status, 'blocked');
  assert.equal(a.need, 'answer');
  assert.equal(a.needText, 'Should I merge main into the branch first?');
});

test('question followed by an options list still counts', async () => {
  const r = summarizeReply('Done with the draft.\n\nWhich layout do you prefer?\n\n- Grid\n- List');
  assert.deepEqual(r, { asks: true, text: 'Which layout do you prefer?' });
});

test('Stop asking to approve without a question mark: needs_answer', async () => {
  const r = summarizeReply('The migration is ready.\n\nPlease confirm before I run it on the server.');
  assert.equal(r.asks, true);
  assert.equal(r.text, 'Please confirm before I run it on the server.');
});

test('Stop without a question: done, with the first sentence', async () => {
  const { post, agent } = await setup();
  post({ hook_event_name: 'UserPromptSubmit', prompt: 'x' });
  post({ hook_event_name: 'Stop', last_assistant_message: 'Opened PR #12 with the fix. Why it broke? A typo, fixed.\n\nAll tests pass.' });
  const a = agent();
  assert.equal(a.status, 'idle');
  assert.equal(a.need, 'done');
  assert.equal(a.needText, 'Opened PR #12 with the fix.');
  // idle_prompt after a finished turn does not turn it into a question
  post({ hook_event_name: 'Notification', notification_type: 'idle_prompt', message: 'Claude is waiting for your input' }, T0 + 60_000);
  assert.equal(agent('s1', T0 + 61_000).need, 'done');
});

test('idle_prompt without a known reason and elicitation: needs_answer', async () => {
  const { post, agent } = await setup();
  post({ hook_event_name: 'UserPromptSubmit', prompt: 'x' }, T0, 'a');
  post({ hook_event_name: 'Notification', notification_type: 'idle_prompt', message: 'waiting' }, T0, 'a');
  assert.equal(agent('a').need, 'answer');
  assert.equal(agent('a').needText, 'Waiting for your input');

  post({ hook_event_name: 'UserPromptSubmit', prompt: 'x' }, T0, 'b');
  post({ hook_event_name: 'Notification', notification_type: 'elicitation_dialog', message: 'Pick a database' }, T0, 'b');
  assert.equal(agent('b').need, 'answer');
  assert.equal(agent('b').needText, 'Pick a database');
});

test('new prompt clears the need; ended sessions have none', async () => {
  const { post, agent } = await setup();
  post({ hook_event_name: 'Stop', last_assistant_message: 'Shall I continue?' });
  assert.equal(agent().need, 'answer');
  post({ hook_event_name: 'UserPromptSubmit', prompt: 'yes' });
  assert.equal(agent().need, null);
  assert.equal(agent().status, 'working');
  post({ hook_event_name: 'Stop', last_assistant_message: 'Shall I continue?' });
  post({ hook_event_name: 'SessionEnd' });
  assert.equal(agent().ended, true);
  assert.equal(agent().need, null);
});

test('summary is clipped to one line of about 140 chars', () => {
  const long = `${'word '.repeat(80)}end?`;
  const r = summarizeReply(`Intro.\n\n${long}`);
  assert.equal(r.asks, true);
  assert.ok(r.text.length <= 140);
  assert.ok(!r.text.includes('\n'));
  assert.ok(r.text.endsWith('…'));
});

test('secrets, emails and URL credentials are masked', () => {
  const cases = [
    'Use token ghp_abcdefghijklmnopqrstuvwxyz0123456789 for the push?',
    'Should I set GITHUB_TOKEN=abc123secretvalue in .env?',
    'Mail niklas.test@example.org about it?',
    'Clone https://bob:hunter2@git.example.com/repo.git now?',
    'Is the API key sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAA right?',
    'The password is Sommer2026! - keep it?',
    'Use Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc here?',
  ];
  const leaks = ['ghp_abc', 'abc123secret', 'niklas.test', 'example.org', 'hunter2', 'sk-ant-api03-AAAA', 'Sommer2026', 'eyJhbGci'];
  for (const c of cases) {
    const r = summarizeReply(c);
    assert.equal(r.asks, true, c);
    for (const l of leaks) assert.ok(!r.text.includes(l), `${l} leaked in "${r.text}"`);
  }
  assert.equal(maskText('https://bob:pw@host/x'), 'https://***@host/x');
});

test('the full message is never stored', async () => {
  const { tr, post } = await setup();
  const secret = 'TOPSECRET-PARAGRAPH';
  post({ hook_event_name: 'Stop', last_assistant_message: `All done here.\n\n${secret} ${'x '.repeat(500)}` });
  const stored = JSON.stringify([...tr.sessions.values()]);
  assert.ok(!stored.includes(secret));
  assert.ok(!stored.includes('last_assistant_message'));
  assert.ok(!JSON.stringify(tr.snapshot(T0 + 1000)).includes(secret));
});

test('HTML-like input is reduced to plain text', () => {
  const r = summarizeReply('<img src=x onerror=alert(1)>Should I <b>deploy</b> [now](javascript:alert(1))?');
  assert.equal(r.asks, true);
  assert.ok(!/[<>]/.test(r.text), r.text);
  assert.ok(!r.text.includes('javascript:'), r.text);
  assert.equal(r.text, 'Should I deploy now?');
});

test('non-string or missing message counts as done with no text', async () => {
  const { post, agent } = await setup();
  post({ hook_event_name: 'Stop', last_assistant_message: { html: '<b>x</b>' } });
  assert.equal(agent().need, 'done');
  assert.equal(agent().needText, '');
});

/* ------------------------------------------------------------ pr_waiting */

async function repoTree() {
  const home = await tmp();
  const repo = path.join(home, 'Develop', 'home-hq');
  await fs.mkdir(path.join(repo, '.git', 'worktrees', 'wt1'), { recursive: true });
  await fs.writeFile(path.join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  await fs.writeFile(path.join(repo, '.git', 'config'), '[remote "origin"]\n\turl = https://github.com/Owner/Home-HQ.git\n');
  // A worktree: .git is a file pointing at .git/worktrees/wt1, which points back with commondir.
  const wt = path.join(repo, '.claude', 'worktrees', 'wt1');
  await fs.mkdir(path.join(wt, 'web', 'src'), { recursive: true });
  await fs.writeFile(path.join(wt, '.git'), `gitdir: ${path.join(repo, '.git', 'worktrees', 'wt1')}\n`);
  await fs.writeFile(path.join(repo, '.git', 'worktrees', 'wt1', 'HEAD'), 'ref: refs/heads/claude/feature-x\n');
  await fs.writeFile(path.join(repo, '.git', 'worktrees', 'wt1', 'commondir'), '../..\n');
  return { home, repo, wt };
}

test('gitInfo reads the branch of a repo and of a worktree subfolder', async () => {
  const { home, repo, wt } = await repoTree();
  assert.deepEqual(await gitInfo(repo, home), { branch: 'main', repos: ['owner/home-hq'] });
  assert.deepEqual(await gitInfo(path.join(wt, 'web', 'src'), home), { branch: 'claude/feature-x', repos: ['owner/home-hq'] });
});

test('gitInfo refuses folders outside the root and gitdirs pointing outside', async () => {
  const { home, repo } = await repoTree();
  const other = await tmp();
  assert.equal(await gitInfo(repo, other), null);
  assert.equal(await gitInfo('relative/path', home), null);
  const evil = path.join(home, 'evil');
  await fs.mkdir(evil);
  await fs.writeFile(path.join(evil, '.git'), `gitdir: ${path.join(other, 'x')}\n`);
  await fs.mkdir(path.join(other, 'x'), { recursive: true });
  await fs.writeFile(path.join(other, 'x', 'HEAD'), 'ref: refs/heads/claude/feature-x\n');
  assert.equal(await gitInfo(evil, home), null);
});

test('idle session on a branch with an open PR: pr_waiting', async () => {
  const { home, wt } = await repoTree();
  const { tr, post, agent } = await setup({ gitRoot: home, cwd: wt });
  post({ hook_event_name: 'UserPromptSubmit', prompt: 'x' });
  post({ hook_event_name: 'Stop', last_assistant_message: 'Opened the PR.' });
  await tr.resolveGit(T0);
  const prs = [{ number: 42, branch: 'claude/feature-x', created: new Date(T0 - 60_000).toISOString() }];
  const a = agent('s1', T0 + 1000, { repo: 'owner/home-hq', prs });
  assert.equal(a.need, 'pr');
  assert.equal(a.pr, 42);
  assert.equal(a.needText, 'PR #42 waiting for your review');
  assert.equal(a.needAt, T0 - 60_000);

  // Another repo with the same branch name does not count.
  assert.equal(agent('s1', T0 + 1000, { repo: 'someone/else', prs }).need, 'done');
  // A question outranks the PR.
  post({ hook_event_name: 'Stop', last_assistant_message: 'Should I also update the docs?' }, T0 + 2000);
  assert.equal(agent('s1', T0 + 3000, { repo: 'owner/home-hq', prs }).need, 'answer');
  // Working outranks the PR.
  post({ hook_event_name: 'UserPromptSubmit', prompt: 'yes' }, T0 + 4000);
  assert.equal(agent('s1', T0 + 5000, { repo: 'owner/home-hq', prs }).need, null);
});
