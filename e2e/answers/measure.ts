// Asks Claude the same questions about a made-up company, without its context
// and then with it, and counts how many answers are right and how often they
// agree. See "Does it work?" in docs/specs/20261224090028-context.md.
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { connectAIApp } from '../support/aiApp.ts';
import { call } from '../support/api.ts';
import { glintURL, sampleConnection, sampleDatabase } from '../support/settings.ts';
import { contextFor, questions, type Question } from './questions.ts';

const runs = Number(process.env.ANSWERS_RUNS || 5);
const model = process.env.ANSWERS_MODEL || 'sonnet';
const claude = process.env.ANSWERS_CLAUDE || 'claude';
const only = (process.env.ANSWERS_ONLY || '').split(',').filter(Boolean);
/** How many conversations go on at the same time. */
const atOnce = 4;
const here = new URL('.', import.meta.url).pathname;

/** Runs SQL on the made-up company's database, apart from Glint. */
function rightAnswer(sql: string) {
  const psql = ['psql', '-qXAt', '-v', 'ON_ERROR_STOP=1', '-U', sampleDatabase.username, '-d', sampleDatabase.database];
  const out = execFileSync('docker', ['compose', '--profile', 'test', 'exec', '-T', 'source-oldest', ...psql, '-c', sql], {
    cwd: join(here, '../..'),
    encoding: 'utf8',
  });
  return Number(out);
}

interface Answer {
  question: string;
  context: boolean;
  /** Null if it gave no number. */
  value: number | null;
  right: boolean;
  tools: string[];
  cost: number;
  text: string;
}

/** What Claude Code writes for each message, as far as it's read here. */
interface Event {
  type: string;
  subtype?: string;
  is_error?: boolean;
  result?: string;
  total_cost_usd?: number;
  mcp_servers?: { name: string; status: string }[];
  message?: { content: { type: string; name?: string }[] };
}

/** Asks one question in a new conversation, which has Glint's tools and nothing else. */
async function ask(question: Question, token: string, right: number, context: boolean): Promise<Answer> {
  const glint = { type: 'http', url: `${glintURL}/mcp`, headers: { Authorization: `Bearer ${token}` } };
  const child = spawn(
    claude,
    [
      '--print',
      ...['--model', model],
      // None of the settings, plugins, or skills of whoever runs this.
      ...['--setting-sources', ''],
      '--disable-slash-commands',
      '--strict-mcp-config',
      ...['--mcp-config', JSON.stringify({ mcpServers: { glint } })],
      ...['--tools', ''],
      ...['--allowedTools', 'mcp__glint'],
      '--no-session-persistence',
      ...['--output-format', 'stream-json'],
      '--verbose',
    ],
    {
      // Nothing from this repo, or from a Claude Code that runs this.
      cwd: mkdtempSync(join(tmpdir(), 'glint-answers-')),
      env: { PATH: process.env.PATH, HOME: process.env.HOME, USER: process.env.USER },
      stdio: ['pipe', 'pipe', 'inherit'],
    },
  );
  child.stdin.end(
    `${question.ask}\n\nNobody can answer questions, so decide what's best. End with a line that has only "Answer: " and the number.`,
  );
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => (output += chunk));
  await new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', resolve);
  });
  const events = output
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Event);
  const result = events.find((e) => e.type === 'result');
  if (!result || result.is_error) {
    throw new Error(`Claude didn't answer: ${result?.result ?? output.slice(-500)}`);
  }
  const { mcp_servers: servers } = events.find((e) => e.type === 'system' && e.subtype === 'init') ?? {};
  expect(servers, 'Claude should be connected to Glint, and to nothing else').toEqual([
    expect.objectContaining({ name: 'glint', status: 'connected' }),
  ]);
  const text = result.result ?? '';
  const written = [...text.matchAll(/Answer:[\s*$]*(-?[\d,]+(?:\.\d+)?)/gi)].at(-1)?.[1];
  const value = written === undefined ? null : Number(written.replaceAll(',', ''));
  return {
    question: question.id,
    context,
    value,
    right: value !== null && Math.abs(value - right) <= question.within,
    tools: events
      .flatMap((e) => (e.type === 'assistant' ? (e.message?.content ?? []) : []))
      .filter((c) => c.type === 'tool_use')
      .map((c) => c.name!.replace('mcp__glint__', '')),
    cost: result.total_cost_usd ?? 0,
    text,
  };
}

/** Runs jobs, a few at a time. */
async function inTurn<T>(jobs: (() => Promise<T>)[]): Promise<T[]> {
  const out: T[] = [];
  const queue = jobs.entries();
  await Promise.all(
    Array.from({ length: atOnce }, async () => {
      for (const [i, job] of queue) {
        out[i] = await job();
      }
    }),
  );
  return out;
}

/** How many of a question's answers are the one given most often. */
const agreeing = (answers: Answer[]) =>
  Math.max(...answers.map((a) => answers.filter((b) => a.value !== null && a.value === b.value).length));

test('answers without and with context', async ({ request }) => {
  const right = new Map(questions.map(({ id, answer }) => [id, rightAnswer(answer)]));
  for (const { id, trap, within } of questions) {
    if (trap) {
      expect(Math.abs(rightAnswer(trap) - right.get(id)!), `${id} should have a trap`).toBeGreaterThan(within);
    }
  }
  const { id: connectionId } = JSON.parse(readFileSync(sampleConnection, 'utf8')) as { id: string };
  await call(request, 'SettingsService/UpdateAiSettings', { settings: { mcpEnabled: true } });

  const asked = questions.filter(({ id }) => only.length === 0 || only.includes(id));
  const answers: Answer[] = [];
  mkdirSync(join(here, 'results'), { recursive: true });
  for (const context of [false, true]) {
    if (context) {
      for (const input of contextFor(connectionId)) {
        await call(request, 'ContextService/CreateContext', { input });
      }
    }
    const { token } = await connectAIApp(request);
    const jobs = Array.from({ length: runs }, () => asked).flat();
    answers.push(...(await inTurn(jobs.map((q) => () => ask(q, token, right.get(q.id)!, context)))));
    writeFileSync(join(here, 'results/answers.json'), JSON.stringify(answers, null, 2));
  }

  const of = (context: boolean, id?: string) => answers.filter((a) => a.context === context && (!id || a.question === id));
  const score = (list: Answer[]) => `${list.filter((a) => a.right).length}/${list.length}`;
  const agreed = (context: boolean) => asked.reduce((sum, { id }) => sum + agreeing(of(context, id)), 0);
  const values = (list: Answer[]) => list.map((a) => a.value ?? 'none').join(', ');
  const all = asked.length * runs;
  const lines = [
    `${model}, ${runs} times each`,
    '',
    '| Question | Right answer | Without: right | Agree | With: right | Agree |',
    '|---|---|---|---|---|---|',
    ...asked.map(({ id }) => {
      const [without, withIt] = [of(false, id), of(true, id)];
      const answer = Number(right.get(id)!.toFixed(2));
      return `| ${id} | ${answer} | ${score(without)} | ${agreeing(without)}/${runs} | ${score(withIt)} | ${agreeing(withIt)}/${runs} |`;
    }),
    `| **All** | | **${score(of(false))}** | **${agreed(false)}/${all}** | **${score(of(true))}** | **${agreed(true)}/${all}** |`,
    '',
    ...asked.flatMap(({ id }) => [id, `  without: ${values(of(false, id))}`, `  with:    ${values(of(true, id))}`]),
    '',
    `Cost, at API prices: $${answers.reduce((sum, a) => sum + a.cost, 0).toFixed(2)}`,
  ];
  console.log(`\n${lines.join('\n')}\n`);
});
