// Team running leaderboard for /runningcomp.
// One function, routed by ?op=. Storage is the shared Upstash Redis store;
// every key here starts with "rc:" so it never touches sequoiaasb's keys.
//
//   GET  ?op=board&period=week|month|season (Bearer)  leaderboard with each athlete's runs, members only
//   POST ?op=join   {first, initial, team, consent}    -> {token, name}
//   GET  ?op=me     (Bearer)                           -> {name, strava, runs}
//   POST ?op=runs   (Bearer) {runs:[{id, start, meters, seconds, source}], deleted:[id]}
//   POST ?op=delete (Bearer) {id}
//   POST ?op=set-code (Bearer) {code}                  -> {token} swaps in a login code the athlete picked
//   GET  ?op=routes (Bearer)                           this week's routes for the heatmap, members only
//   POST ?op=strava-resync (Bearer)                    re-pulls the caller's season from Strava
//
// Strava (one app, owned by a teammate with a subscription):
//   POST ?op=strava-start {team, consent} or (Bearer)  -> {url} to Strava's consent screen
//   GET  /api/strava-callback/ (?op=strava-callback)    Strava redirects here after approval
//   GET  /api/strava-webhook/ (?op=strava-webhook)      subscription handshake
//   POST /api/strava-webhook/                          activity create/update/delete events

const crypto = require('crypto');

const TZ = 'America/Los_Angeles';
const SEASON_START = process.env.RC_SEASON_START || '2026-08-01';
const METERS_PER_MILE = 1609.344;
const SITE = 'https://lukepopler.me';
const CALLBACK = `${SITE}/api/strava-callback/`;
const RUN_TYPES = ['Run', 'TrailRun', 'VirtualRun'];
// Meters cut from each end of a route so nobody's house shows on the map.
const ROUTE_TRIM = 300;

async function redis(commands) {
  const r = await fetch(`${process.env.KV_REST_API_URL}/pipeline`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.KV_REST_API_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(commands),
  });
  if (!r.ok) throw new Error(`redis ${r.status}`);
  const out = await r.json();
  return out.map((x) => {
    if (x.error) throw new Error(x.error);
    return x.result;
  });
}

function hashToObject(arr) {
  const o = {};
  for (let i = 0; i < (arr || []).length; i += 2) o[arr[i]] = arr[i + 1];
  return o;
}

// Wall-clock parts of a date in Pacific time.
function pacific(date) {
  const p = new Intl.DateTimeFormat('en-US', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short',
  }).formatToParts(date);
  const get = (t) => p.find((x) => x.type === t).value;
  return { y: +get('year'), m: +get('month'), d: +get('day'), wd: get('weekday') };
}

// "YYYY-MM-DD" in Pacific time, which sorts and compares as a string.
function dayKey(date) {
  const { y, m, d } = pacific(date);
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function periodStart(period, now) {
  if (period === 'season') return SEASON_START;
  const { y, m, d, wd } = pacific(now);
  if (period === 'month') return `${y}-${String(m).padStart(2, '0')}-01`;
  // Weeks start Monday.
  const back = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(wd);
  const monday = new Date(Date.UTC(y, m - 1, d - back));
  return monday.toISOString().slice(0, 10);
}

// No 0/O or 1/I/L, since people type these in by hand.
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

function token() {
  return Array.from(crypto.randomBytes(8), (b) => CODE_CHARS[b % CODE_CHARS.length]).join('');
}

async function authed(req) {
  const h = req.headers.authorization || '';
  // Codes can be anything, so the page URL-encodes them to fit in a header.
  let t = h.replace(/^Bearer\s+/i, '').trim();
  try { t = decodeURIComponent(t); } catch (e) {}
  t = t.trim().toUpperCase();
  if (!t) return null;
  const [id] = await redis([['GET', `rc:tok:${t}`]]);
  return id || null;
}

function teamCodeOk(team) {
  return String(team || '').trim().toLowerCase() === String(process.env.RC_TEAM_CODE || '').toLowerCase();
}

// Creates an athlete with a login code. Returns null if the name is taken.
async function createAthlete(name) {
  const id = crypto.randomUUID();
  const t = token();
  const [claimed] = await redis([['SET', `rc:name:${name.toLowerCase()}`, id, 'NX']]);
  if (!claimed) return null;
  await redis([
    ['HSET', `rc:ath:${id}`, 'name', name, 'token', t, 'created', new Date().toISOString(), 'consent', new Date().toISOString()],
    ['SET', `rc:tok:${t}`, id],
    ['SADD', 'rc:athletes', id],
  ]);
  return { id, token: t, name };
}

function displayName(first, initial) {
  const f = String(first || '').trim().replace(/[^\p{L}' -]/gu, '').slice(0, 20);
  const i = String(initial || '').trim().replace(/[^\p{L}]/gu, '').slice(0, 1).toUpperCase();
  if (!f || !i) return null;
  return `${f[0].toUpperCase()}${f.slice(1)} ${i}.`;
}

// Rejects anything that isn't plausibly a run: bike rides, GPS glitches, typos.
function cleanRun(r) {
  const meters = Number(r.meters);
  const seconds = Number(r.seconds);
  const start = new Date(r.start);
  if (!r.id || typeof r.id !== 'string' || r.id.length > 80) return null;
  if (!(meters >= 400 && meters <= 100000)) return null;
  if (!(seconds >= 60 && seconds <= 12 * 3600)) return null;
  const secPerMile = seconds / (meters / METERS_PER_MILE);
  // Faster than 3:30/mi, or 4:30/mi past 5k, is a bike or a car.
  if (secPerMile < (meters > 5000 ? 270 : 210) || secPerMile > 1500) return null;
  if (isNaN(start) || start > new Date(Date.now() + 3600e3)) return null;
  if (dayKey(start) < SEASON_START) return null;
  return {
    start: start.toISOString(),
    meters: Math.round(meters),
    seconds: Math.round(seconds),
    source: String(r.source || 'Manual').slice(0, 40),
  };
}

// Same person, starts within 10 minutes, distance within 10%: a duplicate
// (e.g. a COROS run arriving through both Strava and Apple Health).
function isDuplicate(run, existing) {
  const t = Date.parse(run.start);
  return existing.some((e) =>
    Math.abs(Date.parse(e.start) - t) < 10 * 60e3 &&
    Math.abs(e.meters - run.meters) <= 0.1 * Math.max(e.meters, run.meters));
}

// Adds runs (skipping known ids, implausible runs, and duplicates) and
// removes deleted ids. Shared by the app, the website, and Strava.
async function saveRuns(id, incoming, deleted = []) {
  const [current] = await redis([['HGETALL', `rc:runs:${id}`]]);
  const existing = hashToObject(current);
  const kept = Object.entries(existing)
    .filter(([rid]) => !deleted.includes(rid))
    .map(([rid, s]) => ({ id: rid, ...JSON.parse(s) }));

  const cmds = [];
  let added = 0;
  for (const raw of incoming) {
    const run = cleanRun(raw);
    if (!run || existing[raw.id]) continue;
    if (isDuplicate(run, kept)) continue;
    kept.push({ id: raw.id, ...run });
    cmds.push(['HSET', `rc:runs:${id}`, raw.id, JSON.stringify(run)]);
    added++;
  }
  const removed = deleted.filter((rid) => existing[rid]);
  for (const rid of removed) cmds.push(['HDEL', `rc:runs:${id}`, rid]);
  if (cmds.length) await redis(cmds);
  return { added, removed: removed.length };
}

async function board(period) {
  const now = new Date();
  const from = periodStart(period, now);
  const [ids] = await redis([['SMEMBERS', 'rc:athletes']]);
  if (!ids.length) return { period, from, athletes: [] };

  const cmds = [];
  for (const id of ids) cmds.push(['HGET', `rc:ath:${id}`, 'name'], ['HVALS', `rc:runs:${id}`]);
  const res = await redis(cmds);

  const athletes = [];
  ids.forEach((id, i) => {
    const name = res[i * 2];
    if (!name) return;
    const runs = res[i * 2 + 1].map((s) => JSON.parse(s));
    const inPeriod = runs.filter((r) => dayKey(new Date(r.start)) >= from);
    const meters = inPeriod.reduce((a, r) => a + r.meters, 0);
    const seconds = inPeriod.reduce((a, r) => a + r.seconds, 0);
    athletes.push({
      name,
      miles: +(meters / METERS_PER_MILE).toFixed(2),
      runs: inPeriod.length,
      paceSec: meters ? Math.round(seconds / (meters / METERS_PER_MILE)) : null,
      longest: inPeriod.length ? +(Math.max(...inPeriod.map((r) => r.meters)) / METERS_PER_MILE).toFixed(2) : 0,
      // Each athlete's runs in the period, for the expandable row on the board.
      list: inPeriod
        .sort((a, b) => b.start.localeCompare(a.start))
        .map((r) => ({ start: r.start, miles: +(r.meters / METERS_PER_MILE).toFixed(2), seconds: r.seconds })),
    });
  });

  athletes.sort((a, b) => b.miles - a.miles || a.name.localeCompare(b.name));
  return { period, from, athletes };
}

// ---- Routes ----

// Google's encoded polyline format, which Strava uses for map.summary_polyline.
function decodePolyline(str) {
  const pts = [];
  let i = 0, lat = 0, lng = 0;
  while (i < str.length) {
    for (const axis of [0, 1]) {
      let shift = 0, result = 0, b;
      do {
        b = str.charCodeAt(i++) - 63;
        result |= (b & 0x1f) << shift;
        shift += 5;
      } while (b >= 0x20);
      const d = result & 1 ? ~(result >> 1) : result >> 1;
      if (axis === 0) lat += d; else lng += d;
    }
    pts.push([lat / 1e5, lng / 1e5]);
  }
  return pts;
}

function meters(a, b) {
  const rad = Math.PI / 180;
  const x = (b[1] - a[1]) * rad * Math.cos(((a[0] + b[0]) / 2) * rad);
  const y = (b[0] - a[0]) * rad;
  return Math.sqrt(x * x + y * y) * 6371000;
}

// Drops the first and last ROUTE_TRIM meters. Returns null if little is left.
function trimRoute(pts) {
  const dist = [0];
  for (let i = 1; i < pts.length; i++) dist.push(dist[i - 1] + meters(pts[i - 1], pts[i]));
  const total = dist[dist.length - 1];
  if (total < ROUTE_TRIM * 3) return null;
  const kept = pts.filter((_, i) => dist[i] >= ROUTE_TRIM && dist[i] <= total - ROUTE_TRIM);
  return kept.length >= 2 ? kept : null;
}

function routeFromActivity(a) {
  const poly = a.map && (a.map.summary_polyline || a.map.polyline);
  if (!poly) return null;
  const pts = trimRoute(decodePolyline(poly));
  return pts && JSON.stringify(pts.map(([la, ln]) => [+la.toFixed(5), +ln.toFixed(5)]));
}

async function routes() {
  const weekFrom = periodStart('week', new Date());
  const [ids] = await redis([['SMEMBERS', 'rc:athletes']]);
  const cmds = [];
  for (const id of ids) cmds.push(['HGET', `rc:ath:${id}`, 'name'], ['HGETALL', `rc:runs:${id}`], ['HGETALL', `rc:route:${id}`]);
  const res = ids.length ? await redis(cmds) : [];
  const out = [];
  ids.forEach((id, i) => {
    const name = res[i * 3];
    const runs = hashToObject(res[i * 3 + 1]);
    const paths = hashToObject(res[i * 3 + 2]);
    for (const [rid, s] of Object.entries(runs)) {
      if (!paths[rid]) continue;
      const run = JSON.parse(s);
      const day = dayKey(new Date(run.start));
      if (day < weekFrom) continue;
      out.push({ name, day, miles: +(run.meters / METERS_PER_MILE).toFixed(2), pts: JSON.parse(paths[rid]) });
    }
  });
  return { weekFrom, routes: out };
}

// ---- Strava ----

async function stravaToken(params) {
  const r = await fetch('https://www.strava.com/oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_id: process.env.STRAVA_CLIENT_ID,
      client_secret: process.env.STRAVA_CLIENT_SECRET,
      ...params,
    }),
  });
  if (!r.ok) throw new Error(`strava token ${r.status}`);
  return r.json();
}

// A valid access token for one of our athletes, refreshing it if needed.
async function stravaAccess(id) {
  const [raw] = await redis([['HGETALL', `rc:strava:${id}`]]);
  const s = hashToObject(raw);
  if (!s.refresh) return null;
  if (+s.expires > Date.now() / 1000 + 60) return s.access;
  const t = await stravaToken({ grant_type: 'refresh_token', refresh_token: s.refresh });
  await redis([['HSET', `rc:strava:${id}`, 'access', t.access_token, 'refresh', t.refresh_token, 'expires', String(t.expires_at)]]);
  return t.access_token;
}

async function stravaGet(access, path) {
  const r = await fetch(`https://www.strava.com/api/v3${path}`, { headers: { Authorization: `Bearer ${access}` } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`strava ${path} ${r.status}`);
  return r.json();
}

function runFromActivity(a) {
  if (!RUN_TYPES.includes(a.sport_type || a.type)) return null;
  return { id: `strava-${a.id}`, start: a.start_date, meters: a.distance, seconds: a.moving_time, source: 'Strava' };
}

// Pulls every run since the season started, for a newly connected athlete.
async function stravaBackfill(id, access) {
  const after = Math.floor(Date.parse(`${SEASON_START}T00:00:00-07:00`) / 1000);
  const runs = [];
  const paths = [];
  for (let page = 1; page <= 5; page++) {
    const list = await stravaGet(access, `/athlete/activities?after=${after}&per_page=100&page=${page}`);
    if (!list || !list.length) break;
    for (const a of list) {
      const run = runFromActivity(a);
      if (!run) continue;
      runs.push(run);
      const path = routeFromActivity(a);
      if (path) paths.push(run.id, path);
    }
    if (list.length < 100) break;
  }
  if (paths.length) await redis([['HSET', `rc:route:${id}`, ...paths]]);
  return saveRuns(id, runs);
}

async function stravaStart(req, res) {
  const body = await readBody(req);
  const id = await authed(req);
  let state;
  if (id) {
    state = { link: id };
  } else {
    if (!teamCodeOk(body.team)) return res.status(403).json({ error: 'Wrong team code.' });
    if (body.consent !== true) return res.status(400).json({ error: 'Check the box to agree to share your runs with the group.' });
    state = { join: true };
  }
  const nonce = crypto.randomBytes(16).toString('hex');
  await redis([['SET', `rc:state:${nonce}`, JSON.stringify(state), 'EX', 900]]);
  const url = new URL('https://www.strava.com/oauth/authorize');
  url.search = new URLSearchParams({
    client_id: process.env.STRAVA_CLIENT_ID,
    redirect_uri: CALLBACK,
    response_type: 'code',
    approval_prompt: 'auto',
    // activity:read leaves out runs the athlete set to "Only You".
    scope: 'read,activity:read',
    state: nonce,
  }).toString();
  return res.json({ url: url.toString() });
}

async function stravaCallback(req, res) {
  const back = (hash) => res.redirect(302, `${SITE}/runningcomp/#${hash}`);
  const { code, state, scope, error } = req.query;
  if (error || !code) return back('strava=denied');
  if (!String(scope || '').includes('activity:read')) return back('strava=scope');

  const [raw] = await redis([['GET', `rc:state:${state}`], ['DEL', `rc:state:${state}`]]);
  if (!raw) return back('strava=expired');
  const st = JSON.parse(raw);

  const t = await stravaToken({ grant_type: 'authorization_code', code });
  const sid = String(t.athlete.id);
  const [known] = await redis([['GET', `rc:sid:${sid}`]]);

  // Connecting a Strava account that's already on the board signs you in as that person.
  let id = known || st.link;
  let loginToken = null;
  if (!id) {
    const base = displayName(t.athlete.firstname, t.athlete.lastname);
    if (!base) return back('strava=name');
    let made = null;
    for (let n = 1; !made && n < 10; n++) made = await createAthlete(n === 1 ? base : `${base} ${n}`);
    if (!made) return back('strava=name');
    id = made.id;
    loginToken = made.token;
  }
  if (!loginToken) [loginToken] = await redis([['HGET', `rc:ath:${id}`, 'token']]);

  await redis([
    ['HSET', `rc:strava:${id}`, 'sid', sid, 'access', t.access_token, 'refresh', t.refresh_token, 'expires', String(t.expires_at)],
    ['SET', `rc:sid:${sid}`, id],
  ]);
  try {
    await stravaBackfill(id, t.access_token);
  } catch (e) {
    console.error(e);
  }
  return back(`login=${encodeURIComponent(loginToken)}&strava=connected`);
}

async function stravaWebhook(req, res) {
  if (req.method === 'GET') {
    if (req.query['hub.verify_token'] !== process.env.STRAVA_VERIFY_TOKEN) return res.status(403).end();
    return res.json({ 'hub.challenge': req.query['hub.challenge'] });
  }

  const ev = await readBody(req);
  const [id] = await redis([['GET', `rc:sid:${ev.owner_id}`]]);
  if (!id) return res.status(200).end();

  if (ev.object_type === 'athlete' && ev.updates && String(ev.updates.authorized) === 'false') {
    await redis([['DEL', `rc:strava:${id}`, `rc:sid:${ev.owner_id}`]]);
    return res.status(200).end();
  }
  if (ev.object_type !== 'activity') return res.status(200).end();

  const rid = `strava-${ev.object_id}`;
  if (ev.aspect_type === 'delete') {
    await redis([['HDEL', `rc:runs:${id}`, rid], ['HDEL', `rc:route:${id}`, rid]]);
    return res.status(200).end();
  }

  const access = await stravaAccess(id);
  const a = access && await stravaGet(access, `/activities/${ev.object_id}`);
  // Updates (new distance, changed type, made private) replace the old copy.
  if (ev.aspect_type === 'update') await redis([['HDEL', `rc:runs:${id}`, rid], ['HDEL', `rc:route:${id}`, rid]]);
  const run = a && a.visibility !== 'only_me' && !a.private ? runFromActivity(a) : null;
  if (run) {
    const path = routeFromActivity(a);
    if (path) await redis([['HSET', `rc:route:${id}`, rid, path]]);
    await saveRuns(id, [run]);
  }
  return res.status(200).end();
}

async function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') return JSON.parse(req.body || '{}');
  return {};
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(204).end();
  const op = req.query.op;

  try {
    if (op === 'strava-webhook') return await stravaWebhook(req, res);
    if (op === 'strava-callback') return await stravaCallback(req, res);
    if (op === 'strava-start' && req.method === 'POST') return await stravaStart(req, res);

    if (op === 'join' && req.method === 'POST') {
      const body = await readBody(req);
      if (!teamCodeOk(body.team)) return res.status(403).json({ error: 'Wrong team code.' });
      if (body.consent !== true) return res.status(400).json({ error: 'Check the box to agree to share your runs with the group.' });
      const name = displayName(body.first, body.initial);
      if (!name) return res.status(400).json({ error: 'Enter a first name and last initial.' });
      const made = await createAthlete(name);
      if (!made) return res.status(409).json({ error: `${name} already joined. Use your login code instead.` });
      return res.json({ token: made.token, name });
    }

    const id = await authed(req);
    if (!id) return res.status(401).json({ error: 'Unknown login code.' });

    // The board is only shown to people who joined and agreed to share.
    if (op === 'board') {
      const period = ['week', 'month', 'season'].includes(req.query.period) ? req.query.period : 'week';
      return res.json(await board(period));
    }

    if (op === 'routes') return res.json(await routes());

    if (op === 'strava-resync' && req.method === 'POST') {
      const access = await stravaAccess(id);
      if (!access) return res.status(400).json({ error: 'Strava is not connected.' });
      return res.json(await stravaBackfill(id, access));
    }

    if (op === 'me') {
      const [name, runs, sid] = await redis([
        ['HGET', `rc:ath:${id}`, 'name'],
        ['HGETALL', `rc:runs:${id}`],
        ['HGET', `rc:strava:${id}`, 'sid'],
      ]);
      const list = Object.entries(hashToObject(runs)).map(([rid, s]) => {
        const run = JSON.parse(s);
        return { id: rid, ...run, day: dayKey(new Date(run.start)) };
      });
      list.sort((a, b) => b.start.localeCompare(a.start));
      return res.json({ name, strava: !!sid, weekFrom: periodStart('week', new Date()), runs: list });
    }

    if (op === 'runs' && req.method === 'POST') {
      const body = await readBody(req);
      const incoming = Array.isArray(body.runs) ? body.runs.slice(0, 500) : [];
      const deleted = Array.isArray(body.deleted) ? body.deleted.slice(0, 500).map(String) : [];
      return res.json(await saveRuns(id, incoming, deleted));
    }

    if (op === 'set-code' && req.method === 'POST') {
      const body = await readBody(req);
      const next = String(body.code || '').trim().toUpperCase();
      if (!next) return res.status(400).json({ error: 'Enter a code.' });
      const [old] = await redis([['HGET', `rc:ath:${id}`, 'token']]);
      if (next === old) return res.json({ token: next });
      const [claimed] = await redis([['SET', `rc:tok:${next}`, id, 'NX']]);
      if (!claimed) return res.status(409).json({ error: 'That code is taken. Try another.' });
      await redis([['HSET', `rc:ath:${id}`, 'token', next], ['DEL', `rc:tok:${old}`]]);
      return res.json({ token: next });
    }

    if (op === 'delete' && req.method === 'POST') {
      const body = await readBody(req);
      await redis([['HDEL', `rc:runs:${id}`, String(body.id || '')]]);
      return res.json({ ok: true });
    }

    return res.status(404).json({ error: 'Unknown op.' });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: 'Server error.' });
  }
};
