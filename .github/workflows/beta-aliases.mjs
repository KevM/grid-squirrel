import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const hosts = ['pwusagebeta.fm.rodeo', 'beta.gridsquirrel.app'];

export async function assignBetaAliases(url, project, lookup, assign) {
  if (!project || typeof url !== 'string' || !/^https:\/\/[a-z0-9-]+\.vercel\.app\/?$/.test(url)) {
    throw new Error('Missing project or invalid preview URL');
  }
  const host = new URL(url).hostname;
  const deployment = await lookup('v13/deployments/' + host);
  if (deployment.url !== host || !/^dpl_[a-zA-Z0-9]+$/.test(deployment.id)
      || deployment.projectId !== project || deployment.readyState !== 'READY'
      || ![null, 'preview'].includes(deployment.target)) {
    throw new Error('Expected a ready preview for this project');
  }

  for (const alias of hosts) await assign(alias);
  // Read both back after both writes. A concurrent preview can supersede either alias.
  for (const alias of hosts) {
    const record = await lookup('v4/aliases/' + alias);
    if (record.alias !== alias || record.deploymentId !== deployment.id) {
      throw new Error('Unexpected deployment for ' + alias);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { DEPLOYMENT_URL, VERCEL_ORG_ID, VERCEL_PROJECT_ID, VERCEL_TOKEN } = process.env;
  async function lookup(path) {
    const endpoint = new URL(path, 'https://api.vercel.com/');
    endpoint.searchParams.set('teamId', VERCEL_ORG_ID);
    const response = await fetch(endpoint, {
      headers: { Authorization: 'Bearer ' + VERCEL_TOKEN },
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error('Deployment lookup failed');
    return response.json();
  }
  try {
    if (!VERCEL_ORG_ID || !VERCEL_TOKEN) throw new Error('Missing scope');
    await assignBetaAliases(DEPLOYMENT_URL, VERCEL_PROJECT_ID, lookup, alias => {
      execFileSync('npx', ['--yes', 'vercel@65.17.0', 'alias', 'set', DEPLOYMENT_URL, alias,
        '--scope', VERCEL_ORG_ID, '--token', VERCEL_TOKEN], { stdio: 'ignore', timeout: 120000 });
    });
  } catch {
    // Never log CLI errors (include arguments) or API responses.
    console.error('::error::Beta alias assignment or identity check failed. Verify both aliases before proceeding.');
    process.exitCode = 1;
  }
}
