// @vitest-environment node
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { fillConfig, liveVersion, publicOutput, siteProblems } from './deploy-site.mjs';

const template = readFileSync('deploy/wrangler.example.jsonc', 'utf8');
const live = [
  { type: 'assets', name: 'ASSETS' },
  { type: 'd1', name: 'DB', database_id: 'db-id' },
  { type: 'plain_text', name: 'TEAM_DOMAIN', text: 'team.example' },
  { type: 'plain_text', name: 'POLICY_AUD', text: 'aud$&1' },
  { type: 'secret_text', name: 'ALLOWED_EMAILS' },
];
const without = name => live.filter(binding => binding.name !== name);

it('fills every placeholder from the live Worker', () => {
  const { config } = fillConfig(template, live);
  expect(config).not.toContain('"REPLACE_WITH_');
  const parsed = JSON.parse(config.replace(/^\s*\/\/.*$/gm, ''));
  expect(parsed.d1_databases[0].database_id).toBe('db-id');
  expect(parsed.vars).toEqual({ TEAM_DOMAIN: 'team.example', POLICY_AUD: 'aud$&1' });
});

it('refuses to deploy when a live setting is missing or would be lost', () => {
  for (const name of ['DB', 'TEAM_DOMAIN', 'POLICY_AUD', 'ALLOWED_EMAILS']) expect(() => fillConfig(template, without(name))).toThrow(name);
  expect(() => fillConfig(template, [...live, { type: 'plain_text', name: 'NEW_FLAG', text: '1' }])).toThrow('NEW_FLAG');
  expect(() => fillConfig(template, [...live, { type: 'secret_text', name: 'OTHER_SECRET' }])).not.toThrow();
});

it('goes back to the one live version only', () => {
  expect(liveVersion([{ versions: [{ version_id: 'new' }] }, { versions: [{ version_id: 'old' }] }])).toBe('new');
  expect(() => liveVersion([{ versions: [{ version_id: 'a' }, { version_id: 'b' }] }])).toThrow('one live version');
  expect(() => liveVersion([])).toThrow('one live version');
});

it('reports a broken site, an old build and an open API', async () => {
  const get = (page, me, body = '') => async url => url.endsWith('/api/me') ? { status: me } : { status: page, text: async () => body };
  expect(await siteProblems('https://x', 'index-a.js', get(200, 401, 'index-a.js'))).toEqual([]);
  expect(await siteProblems('https://x', 'index-a.js', get(200, 401, 'index-b.js'))).toHaveLength(1);
  expect(await siteProblems('https://x', 'index-a.js', get(500, 200))).toHaveLength(2);
});

it('keeps the settings that Wrangler prints out of the public log', () => {
  const kept = ['env.DB (custom-pomodoro-sync)      D1 Database', 'Current Version ID: abc', ''];
  expect(publicOutput([kept[0], 'env.POLICY_AUD ("0123456789...")      Environment Variable', ...kept.slice(1)].join('\n'))).toBe(kept.join('\n'));
});
