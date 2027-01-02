// Deploys the website and sync server (one Cloudflare Worker) from any machine, usually .github/workflows/deploy.yml.
//
//   node scripts/deploy-site.mjs check                 read the live settings, build a dry run, change nothing
//   node scripts/deploy-site.mjs deploy                deploy ./dist, test the live site, roll back if a test fails
//   node scripts/deploy-site.mjs rollback <version-id> put an earlier version back
//
// Needs CLOUDFLARE_API_TOKEN. Set CLOUDFLARE_ACCOUNT_ID too if the token can see more than one account.
// The database id and Access settings come from the live Worker, so no private config file has to exist anywhere.
import { spawnSync } from 'node:child_process';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const WRANGLER = 'wrangler@4.152.0';
const TEMPLATE = 'deploy/wrangler.example.jsonc';
const CONFIG = 'deploy/wrangler.ci.local.jsonc';
const WORKER = 'kitestring';
const SITE = 'https://kitestring.custom-pomodoro.workers.dev';
const VERSION_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** Fill the template from the live Worker. Throws instead of deploying something that would lose a live setting. */
export function fillConfig(template, bindings) {
  const live = new Map(bindings.map(binding => [binding.name, binding]));
  const need = (name, type, field) => {
    const binding = live.get(name);
    if (binding?.type !== type || (field && !binding[field])) throw new Error(`The live Worker has no usable ${name} (${type}).`);
    return field ? binding[field] : '';
  };
  const values = {
    REPLACE_WITH_D1_DATABASE_ID: need('DB', 'd1', 'database_id'),
    REPLACE_WITH_ACCESS_TEAM_DOMAIN: need('TEAM_DOMAIN', 'plain_text', 'text'),
    REPLACE_WITH_ACCESS_POLICY_AUD: need('POLICY_AUD', 'plain_text', 'text'),
  };
  // Without it, nobody can sign in. Secrets survive a deploy; plain values missing from the template do not.
  need('ALLOWED_EMAILS', 'secret_text');
  const known = ['DB', 'TEAM_DOMAIN', 'POLICY_AUD', 'ASSETS'];
  const lost = bindings.filter(({ name, type }) => type !== 'secret_text' && !known.includes(name)).map(({ name }) => name);
  if (lost.length) throw new Error(`${TEMPLATE} does not have these live settings, so a deploy would remove them: ${lost.join(', ')}`);
  let config = template;
  for (const [placeholder, value] of Object.entries(values)) {
    if (!config.includes(`"${placeholder}"`)) throw new Error(`${TEMPLATE} has no ${placeholder}.`);
    config = config.replace(`"${placeholder}"`, () => JSON.stringify(value));
  }
  return { config, private: Object.values(values) };
}

/** The version that serves all traffic now: the one to go back to. */
export function liveVersion(deployments) {
  const versions = deployments[0]?.versions ?? [];
  if (versions.length !== 1) throw new Error('Expected one live version. Finish or undo the gradual deployment first.');
  return versions[0].version_id;
}

/** The checks a deploy must pass. Returns the problems found. */
export async function siteProblems(site, script, get = fetch) {
  const problems = [];
  const page = await get(`${site}/`, { cache: 'no-store' });
  if (page.status !== 200) problems.push(`the site answered ${page.status}, not 200`);
  else if (script && !(await page.text()).includes(script)) problems.push('the site still serves another build');
  const me = await get(`${site}/api/me`);
  if (me.status !== 401) problems.push(`/api/me without a sign-in answered ${me.status}, not 401`);
  return problems;
}

/** Wrangler prints the Worker's plain settings cut short, which GitHub's masking misses. The logs are public, so drop those lines. */
export const publicOutput = text => text.split('\n').filter(line => !/^\s*env\..*Environment Variable/.test(line)).join('\n');

const mask = value => { if (process.env.GITHUB_ACTIONS) console.log(`::add-mask::${value}`); };

async function api(path) {
  const response = await fetch(`https://api.cloudflare.com/client/v4${path}`, { headers: { authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}` } });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.success) throw new Error(`Cloudflare refused a request (${response.status}): ${(body.errors ?? []).map(e => e.message).join('; ') || 'no reason given'}`);
  return body.result;
}

async function accountId() {
  if (process.env.CLOUDFLARE_ACCOUNT_ID) return process.env.CLOUDFLARE_ACCOUNT_ID;
  const accounts = await api('/accounts');
  if (accounts.length !== 1) throw new Error(`The token can see ${accounts.length} accounts. Set CLOUDFLARE_ACCOUNT_ID.`);
  return accounts[0].id;
}

function wrangler(args, account) {
  const run = spawnSync('npx', ['--yes', WRANGLER, ...args, '--config', CONFIG], { encoding: 'utf8', env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: account } });
  process.stdout.write(publicOutput(`${run.stdout ?? ''}${run.stderr ?? ''}`));
  if (run.error) throw run.error;
  if (run.status !== 0) throw new Error(`wrangler ${args[0]} failed.`);
}

async function settle(script) {
  let problems = [];
  for (let attempt = 0; attempt < 10; attempt++) {
    if (attempt) await new Promise(resolve => setTimeout(resolve, 5000));
    problems = await siteProblems(SITE, script).catch(error => [`the site could not be reached: ${error.message}`]);
    if (!problems.length) break;
  }
  return problems;
}

async function main([command, version]) {
  if (!['check', 'deploy', 'rollback'].includes(command)) throw new Error('Use check, deploy or rollback <version-id>.');
  if (command === 'rollback' && !VERSION_ID.test(version ?? '')) throw new Error('rollback needs a version id.');
  if (!process.env.CLOUDFLARE_API_TOKEN) throw new Error('CLOUDFLARE_API_TOKEN is not set. See deploy/README.md.');
  const account = await accountId();
  mask(account);
  const worker = `/accounts/${account}/workers/scripts/${WORKER}`;
  const filled = fillConfig(await readFile(TEMPLATE, 'utf8'), (await api(`${worker}/settings`)).bindings);
  filled.private.forEach(mask);
  const before = liveVersion((await api(`${worker}/deployments`)).deployments);
  console.log(`Live version now: ${before}`);
  await writeFile(CONFIG, filled.config, { mode: 0o600 });
  try {
    if (command === 'rollback') {
      wrangler(['rollback', version, '--yes', '--message', 'Rolled back with scripts/deploy-site.mjs'], account);
      const problems = await settle();
      if (problems.length) throw new Error(`Rolled back, but ${problems.join(' and ')}.`);
      console.log(`Rolled back to ${version}.`);
      return;
    }
    const script = (await readFile('dist/index.html', 'utf8')).match(/assets\/index-[\w-]+\.js/)?.[0];
    if (!script) throw new Error('dist/index.html has no app script. Run npm run build first.');
    // A deploy does not change the database. This prints any migration that still has to be applied by hand.
    wrangler(['d1', 'migrations', 'list', 'DB', '--remote'], account);
    wrangler(['deploy', '--dry-run'], account);
    if (command === 'check') { console.log('Ready to deploy. Nothing was changed.'); return; }
    wrangler(['deploy'], account);
    const problems = await settle(script);
    if (problems.length) {
      wrangler(['rollback', before, '--yes', '--message', 'The new version failed its live checks'], account);
      throw new Error(`Rolled back to ${before}, because ${problems.join(' and ')}.`);
    }
    console.log(`Deployed. To undo it: rollback ${before}`);
  } finally {
    await rm(CONFIG, { force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
}
