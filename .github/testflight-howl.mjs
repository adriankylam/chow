// Tells Adrian on Howl when a TestFlight build is ready to install (or didn't make it).
// Run by the "Tell Howl" job of ios.yml after the upload. Uploading is only half the wait:
// Apple then processes the build for 5-15 minutes, so this asks App Store Connect every 30 s
// until the build can be installed, then sends one alert with what changed since the last
// build. No packages: Node's own fetch and crypto (ES256 for the App Store Connect key).
//
// Environment:
//   HOWL_TOKEN       Howl app token (repo secret). Without it nothing is sent.
//   HOWL_URL         default https://howl.adrianlam.com (the workflow uses howl.lamaservers.com:
//                    Bot Fight Mode on adrianlam.com challenges GitHub's machines)
//   UPLOAD           "success", "tests" (build/tests failed) or "failure" (upload failed)
//   APP_NAME, BUNDLE_ID, BUILD (the build number = run number), RUN_URL, CHANGES (one per line)
//   ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_P8   the App Store Connect key the upload uses
//   WAIT_MINUTES     default 45
import { createPrivateKey, sign } from 'node:crypto';

const env = process.env;
const HOWL = (env.HOWL_URL || 'https://howl.adrianlam.com').replace(/\/+$/, '');
const APP = env.APP_NAME || 'App';
const BUILD = String(env.BUILD || '');
const WAIT_MS = Number(env.WAIT_MINUTES || 45) * 60_000;
const ASC = 'https://api.appstoreconnect.apple.com';

const changes = () => {
  const lines = String(env.CHANGES || '').split('\n').map((s) => s.trim()).filter(Boolean);
  if (!lines.length) return '';
  const shown = lines.slice(0, 8).map((s) => `• ${s.length > 140 ? `${s.slice(0, 139)}…` : s}`);
  if (lines.length > 8) shown.push(`• and ${lines.length - 8} more`);
  return `What changed:\n${shown.join('\n')}`;
};

async function howl(fields) {
  if (!env.HOWL_TOKEN) { console.log('::notice::No HOWL_TOKEN secret, so no Howl alert. Alert would have been:', JSON.stringify(fields)); return; }
  const r = await fetch(`${HOWL}/hook/${encodeURIComponent(env.HOWL_TOKEN)}`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'testflight-howl' }, body: JSON.stringify(fields),
  });
  const text = await r.text();
  if (!r.ok) {
    // A Cloudflare block page: say which kind (title, error code, Ray ID) rather than raw HTML.
    const title = /<title>([^<]*)/i.exec(text)?.[1]?.trim();
    const code = /error code:?\s*(\d{4})|cf-error-code">(\d{4})/i.exec(text);
    const why = title ? [title, code && `error ${code[1] || code[2]}`, `cf-mitigated: ${r.headers.get('cf-mitigated') || '-'}`, `ray ${r.headers.get('cf-ray') || '-'}`].filter(Boolean).join(' | ') : text.slice(0, 300);
    console.log(`::warning::Howl answered ${r.status}: ${why}`);
    return;
  }
  console.log('Howl alert sent:', fields.title);
}

const b64url = (b) => Buffer.from(b).toString('base64url');
function ascToken() {
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg: 'ES256', kid: env.ASC_KEY_ID, typ: 'JWT' }));
  const body = b64url(JSON.stringify({ iss: env.ASC_ISSUER_ID, iat: now, exp: now + 900, aud: 'appstoreconnect-v1' }));
  const key = createPrivateKey(String(env.ASC_KEY_P8).replace(/\\n/g, '\n'));
  const sig = sign('sha256', Buffer.from(`${head}.${body}`), { key, dsaEncoding: 'ieee-p1363' });
  return `${head}.${body}.${b64url(sig)}`;
}

async function asc(path) {
  const r = await fetch(ASC + path, { headers: { authorization: `Bearer ${ascToken()}` } });
  if (!r.ok) throw new Error(`App Store Connect ${r.status}: ${(await r.text()).slice(0, 300)}`);
  return r.json();
}

const sleep = (ms) => new Promise((res) => setTimeout(res, ms));

async function main() {
  if (env.UPLOAD !== 'success') {
    await howl({
      title: `${APP} build ${BUILD} didn't reach TestFlight`,
      message: env.UPLOAD === 'tests'
        ? 'The build or its tests failed, so nothing was sent to TestFlight. Open the run to see why.'
        : 'The upload to TestFlight failed. Open the run to see why.',
      url: env.RUN_URL, priority: 1,
    });
    return;
  }
  if (!env.ASC_KEY_ID || !env.ASC_ISSUER_ID || !env.ASC_KEY_P8) {
    // Can't watch Apple's processing, so say it's on its way.
    await howl({ title: `${APP} build ${BUILD} sent to TestFlight`, message: ['Ready to install in about 10 minutes.', changes()].filter(Boolean).join('\n\n'), url: env.RUN_URL });
    return;
  }

  const apps = await asc(`/v1/apps?filter[bundleId]=${encodeURIComponent(env.BUNDLE_ID)}&fields[apps]=name,bundleId`);
  const app = (apps.data || []).find((a) => a.attributes?.bundleId === env.BUNDLE_ID);
  if (!app) throw new Error(`No App Store Connect app with bundle id ${env.BUNDLE_ID}`);
  const testflightUrl = `https://beta.itunes.apple.com/v1/app/${app.id}`;

  const until = Date.now() + WAIT_MS;
  let last = '';
  while (Date.now() < until) {
    let state = 'NOT_SEEN_YET', beta = '';
    try {
      const got = await asc(`/v1/builds?filter[app]=${app.id}&filter[version]=${encodeURIComponent(BUILD)}&include=buildBetaDetail`
        + '&fields[builds]=processingState,version,buildBetaDetail&fields[buildBetaDetails]=internalBuildState&limit=5');
      const build = (got.data || [])[0];
      if (build) {
        state = build.attributes?.processingState || 'UNKNOWN';
        const detail = (got.included || []).find((x) => x.type === 'buildBetaDetails');
        beta = detail?.attributes?.internalBuildState || '';
      }
    } catch (e) {
      console.log(`::warning::${e.message}`); // a blip; ask again next time
    }
    const now = `${state}${beta ? ` / ${beta}` : ''}`;
    if (now !== last) { console.log(`${new Date().toISOString()} build ${BUILD}: ${now}`); last = now; }

    if (state === 'VALID' && beta === 'MISSING_EXPORT_COMPLIANCE') {
      await howl({ title: `${APP} build ${BUILD} needs an answer`, message: 'Apple processed the build but is asking about export compliance (encryption). Answer it in App Store Connect > TestFlight to release it to testers.', url: 'https://appstoreconnect.apple.com/apps', priority: 1 });
      return;
    }
    if (state === 'VALID' && beta && beta !== 'PROCESSING') {
      await howl({
        title: `${APP} build ${BUILD} is ready in TestFlight`,
        message: [`Ready to install${beta === 'IN_BETA_TESTING' ? ' (Automatic Updates will fetch it)' : ''}.`, changes()].filter(Boolean).join('\n\n'),
        url: testflightUrl,
      });
      return;
    }
    if (state === 'FAILED' || state === 'INVALID' || beta === 'PROCESSING_EXCEPTION') {
      await howl({ title: `${APP} build ${BUILD} was rejected by Apple`, message: `Apple's processing ended with ${now}. Apple usually emails the reason too.`, url: env.RUN_URL, priority: 1 });
      return;
    }
    await sleep(30_000);
  }
  await howl({
    title: `${APP} build ${BUILD} is still processing`,
    message: [`Apple hasn't finished after ${Math.round(WAIT_MS / 60_000)} minutes (last seen: ${last}). It should show in TestFlight soon.`, changes()].filter(Boolean).join('\n\n'),
    url: testflightUrl,
  });
}

main().catch(async (e) => {
  console.log(`::warning::${e.message}`);
  // Still let Adrian know the upload itself went through.
  await howl({ title: `${APP} build ${BUILD} sent to TestFlight`, message: ['Uploaded. It should be ready to install in about 10 minutes.', changes()].filter(Boolean).join('\n\n'), url: env.RUN_URL }).catch(() => {});
});
