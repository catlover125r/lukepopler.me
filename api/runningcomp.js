// Team running leaderboard for /runningcomp.
// One function, routed by ?op=. Storage is the shared Upstash Redis store;
// every key here starts with "rc:" so it never touches sequoiaasb's keys.
//
//   GET  ?op=board&period=week|month|season   public leaderboard + recent runs
//   POST ?op=join   {first, initial, team}      -> {token, name}
//   GET  ?op=me     (Bearer token)             -> {name, runs}
//   POST ?op=runs   (Bearer token) {runs:[{id, start, meters, seconds, source}], deleted:[id]}
//   POST ?op=delete (Bearer token) {id}

const crypto = require('crypto');

const TZ = 'America/Los_Angeles';
const SEASON_START = process.env.RC_SEASON_START || '2026-08-01';
const METERS_PER_MILE = 1609.344;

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
  const t = h.replace(/^Bearer\s+/i, '').trim().toUpperCase();
  if (!t) return null;
  const [id] = await redis([['GET', `rc:tok:${t}`]]);
  return id || null;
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
// (e.g. a watch and Strava both writing the run into Apple Health).
function isDuplicate(run, existing) {
  const t = Date.parse(run.start);
  return existing.some((e) =>
    Math.abs(Date.parse(e.start) - t) < 10 * 60e3 &&
    Math.abs(e.meters - run.meters) <= 0.1 * Math.max(e.meters, run.meters));
}

async function board(period) {
  const now = new Date();
  const from = periodStart(period, now);
  const [ids] = await redis([['SMEMBERS', 'rc:athletes']]);
  if (!ids.length) return { period, from, athletes: [], recent: [] };

  const cmds = [];
  for (const id of ids) cmds.push(['HGET', `rc:ath:${id}`, 'name'], ['HVALS', `rc:runs:${id}`]);
  const res = await redis(cmds);

  const athletes = [];
  const recent = [];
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
    });
    for (const r of runs) recent.push({ name, start: r.start, miles: +(r.meters / METERS_PER_MILE).toFixed(2), seconds: r.seconds });
  });

  athletes.sort((a, b) => b.miles - a.miles || a.name.localeCompare(b.name));
  recent.sort((a, b) => b.start.localeCompare(a.start));
  return { period, from, athletes, recent: recent.slice(0, 15) };
}

async function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') return JSON.parse(req.body || '{}');
  return {};
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  if (req.method === 'OPTIONS') return res.status(204).end();
  const op = req.query.op;

  try {
    if (op === 'board') {
      const period = ['week', 'month', 'season'].includes(req.query.period) ? req.query.period : 'week';
      res.setHeader('Cache-Control', 'no-store');
      return res.json(await board(period));
    }

    if (op === 'join' && req.method === 'POST') {
      const body = await readBody(req);
      if (String(body.team || '').trim().toLowerCase() !== String(process.env.RC_TEAM_CODE || '').toLowerCase()) {
        return res.status(403).json({ error: 'Wrong team code.' });
      }
      const first = String(body.first || '').trim().replace(/[^\p{L}' -]/gu, '').slice(0, 20);
      const initial = String(body.initial || '').trim().replace(/[^\p{L}]/gu, '').slice(0, 1).toUpperCase();
      if (!first || !initial) return res.status(400).json({ error: 'Enter a first name and last initial.' });
      const name = `${first[0].toUpperCase()}${first.slice(1)} ${initial}.`;

      const id = crypto.randomUUID();
      const t = token();
      const [claimed] = await redis([['SET', `rc:name:${name.toLowerCase()}`, id, 'NX']]);
      if (!claimed) return res.status(409).json({ error: `${name} already joined. Use your login code instead.` });
      await redis([
        ['HSET', `rc:ath:${id}`, 'name', name, 'token', t, 'created', new Date().toISOString()],
        ['SET', `rc:tok:${t}`, id],
        ['SADD', 'rc:athletes', id],
      ]);
      return res.json({ token: t, name });
    }

    const id = await authed(req);
    if (!id) return res.status(401).json({ error: 'Unknown login code.' });

    if (op === 'me') {
      const [name, runs] = await redis([['HGET', `rc:ath:${id}`, 'name'], ['HGETALL', `rc:runs:${id}`]]);
      const list = Object.entries(hashToObject(runs)).map(([rid, s]) => ({ id: rid, ...JSON.parse(s) }));
      list.sort((a, b) => b.start.localeCompare(a.start));
      return res.json({ name, runs: list });
    }

    if (op === 'runs' && req.method === 'POST') {
      const body = await readBody(req);
      const incoming = Array.isArray(body.runs) ? body.runs.slice(0, 500) : [];
      const deleted = Array.isArray(body.deleted) ? body.deleted.slice(0, 500).map(String) : [];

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
      for (const rid of deleted) if (existing[rid]) cmds.push(['HDEL', `rc:runs:${id}`, rid]);
      if (cmds.length) await redis(cmds);
      return res.json({ added, removed: deleted.filter((rid) => existing[rid]).length });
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
