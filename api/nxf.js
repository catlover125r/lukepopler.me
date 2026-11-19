// NXF: NCAA cross country fantasy for /nxf. One private league, accounts
// made by the admin ahead of time. Storage is the shared Upstash Redis store;
// every key starts with "nxf:".
//
//   GET  ?op=field                             meet settings, runner pool, team lists
//   POST ?op=login  {username, password}       -> {token, name, username}
//   GET  ?op=board  (Bearer)                   standings, everyone's rosters (others hidden until lock)
//   POST ?op=roster (Bearer) {picks, menTeam, womenTeam}
//   POST ?op=user   (x-admin-key) {username, name, password}   create or reset an account
//   GET  ?op=results                           current results
//   POST ?op=results (x-admin-key) {men, women, menTeam, womenTeam, final}
//        men/women: pasted finish text, one runner per line, in order
//   GET  ?op=results-raw (x-admin-key)         last pasted text

const crypto = require('crypto');
const { MEET, MEN_TEAMS, WOMEN_TEAMS, RUNNERS, BY_ID, norm } = require('./_nxf-field');

const USERS = 'nxf:users';

async function redis(commands) {
  const r = await fetch(`${process.env.KV_REST_API_URL}/pipeline`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.KV_REST_API_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(commands),
  });
  if (!r.ok) throw new Error(`redis ${r.status}`);
  return (await r.json()).map((x) => {
    if (x.error) throw new Error(x.error);
    return x.result;
  });
}

function hashToObject(arr) {
  const o = {};
  for (let i = 0; i < (arr || []).length; i += 2) o[arr[i]] = arr[i + 1];
  return o;
}

async function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') return JSON.parse(req.body || '{}');
  return {};
}

const locked = () => Date.now() >= Date.parse(MEET.lock);
const cleanUser = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 32);

function hashPass(password, salt) {
  return crypto.scryptSync(String(password), salt, 32).toString('hex');
}

function same(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function isAdmin(req) {
  const key = process.env.NXF_ADMIN_KEY;
  return !!key && same(req.headers['x-admin-key'] || '', key);
}

async function authed(req) {
  const h = req.headers.authorization || '';
  const tok = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  if (!/^[a-f0-9]{48}$/.test(tok)) return null;
  const [u] = await redis([['GET', `nxf:tok:${tok}`]]);
  return u || null;
}

function validRoster(picks, menTeam, womenTeam) {
  if (!Array.isArray(picks)) return 'Bad roster.';
  const ids = [...new Set(picks.map(String))];
  if (ids.length !== picks.length) return 'No duplicate runners.';
  if (ids.length > MEET.rosterSize) return `Pick at most ${MEET.rosterSize} runners.`;
  const rs = ids.map((id) => BY_ID[id]);
  if (rs.some((r) => !r)) return 'Unknown runner.';
  const cost = rs.reduce((s, r) => s + r.price, 0);
  if (cost > MEET.cap) return `That roster costs $${cost}. The cap is $${MEET.cap}.`;
  if (menTeam && !MEN_TEAMS.includes(menTeam)) return "Unknown men's team.";
  if (womenTeam && !WOMEN_TEAMS.includes(womenTeam)) return "Unknown women's team.";
  return null;
}

function rosterReady(picks) {
  const rs = picks.map((id) => BY_ID[id]).filter(Boolean);
  const men = rs.filter((r) => r.race === 'men').length;
  return rs.length === MEET.rosterSize && men >= MEET.minEach && rs.length - men >= MEET.minEach;
}

// Pasted finish lines -> {runnerId: place} for one race.
function parseFinish(text, race) {
  const pool = RUNNERS.filter((r) => r.race === race).map((r) => ({ id: r.id, n: ` ${norm(r.name)} ` }));
  const out = {};
  let idx = 0;
  for (const line of String(text || '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    idx += 1;
    const lead = line.match(/^\s*(\d{1,3})\b/);
    const place = lead ? +lead[1] : idx;
    const n = ` ${norm(line)} `;
    const hit = pool.find((p) => !out[p.id] && n.includes(p.n));
    if (hit) out[hit.id] = place;
  }
  return out;
}

async function getResults() {
  const [raw] = await redis([['GET', `nxf:results:${MEET.id}`]]);
  return raw ? JSON.parse(raw) : { men: {}, women: {}, menTeam: '', womenTeam: '', final: false, updated: 0 };
}

function score(m, res) {
  const has = Object.keys(res.men).length + Object.keys(res.women).length > 0;
  const places = m.picks.map((id) => {
    const r = BY_ID[id];
    return { id, place: (r && res[r.race][id]) || null };
  });
  if (!has || !m.picks.length) return { places, total: null, sixth: null, bonus: 0 };
  // Empty roster slots and runners missing from the results both count as a DNF.
  const vals = places.map((p) => p.place || MEET.dnf);
  while (vals.length < MEET.rosterSize) vals.push(MEET.dnf);
  vals.sort((a, b) => a - b);
  let bonus = 0;
  if (res.menTeam && m.menTeam === res.menTeam) bonus += MEET.teamBonus;
  if (res.womenTeam && m.womenTeam === res.womenTeam) bonus += MEET.teamBonus;
  const total = vals.slice(0, MEET.scorers).reduce((s, v) => s + v, 0) - bonus;
  return { places, total, sixth: vals[MEET.scorers], bonus };
}

async function board(me) {
  const [raw] = await redis([['HGETALL', USERS]]);
  const res = await getResults();
  const isLocked = locked();
  const members = Object.entries(hashToObject(raw)).map(([username, json]) => {
    const m = JSON.parse(json);
    const sc = score(m, res);
    const show = isLocked || username === me;
    return {
      username,
      name: m.name,
      you: username === me,
      ready: rosterReady(m.picks),
      count: m.picks.length,
      cost: m.picks.reduce((s, id) => s + (BY_ID[id]?.price || 0), 0),
      picks: show ? m.picks : null,
      places: show ? sc.places : null,
      menTeam: show ? m.menTeam : null,
      womenTeam: show ? m.womenTeam : null,
      total: sc.total,
      sixth: sc.sixth,
      bonus: sc.bonus,
    };
  });
  members.sort((a, b) => {
    if (a.total == null && b.total == null) return a.name.localeCompare(b.name);
    if (a.total == null) return 1;
    if (b.total == null) return -1;
    return a.total - b.total || a.sixth - b.sixth;
  });
  return { locked: isLocked, members, results: res };
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const op = req.query.op;
  try {
    if (op === 'field') {
      return res.json({ meet: { ...MEET, locked: locked() }, runners: RUNNERS, menTeams: MEN_TEAMS, womenTeams: WOMEN_TEAMS });
    }

    if (op === 'login' && req.method === 'POST') {
      const b = await readBody(req);
      const username = cleanUser(b.username);
      const [json] = await redis([['HGET', USERS, username]]);
      const m = json && JSON.parse(json);
      if (!m || !same(hashPass(b.password || '', m.salt), m.pass)) {
        return res.status(403).json({ error: 'Wrong username or password.' });
      }
      const token = crypto.randomBytes(24).toString('hex');
      await redis([['SET', `nxf:tok:${token}`, username, 'EX', 60 * 60 * 24 * 120]]);
      return res.json({ token, name: m.name, username });
    }

    if (op === 'board') {
      const me = await authed(req);
      if (!me) return res.status(401).json({ error: 'Log in first.' });
      return res.json(await board(me));
    }

    if (op === 'roster' && req.method === 'POST') {
      const me = await authed(req);
      if (!me) return res.status(401).json({ error: 'Log in first.' });
      if (locked()) return res.status(403).json({ error: 'Picks are locked. The race has started.' });
      const b = await readBody(req);
      const picks = (b.picks || []).map(String);
      const menTeam = String(b.menTeam || '');
      const womenTeam = String(b.womenTeam || '');
      const bad = validRoster(picks, menTeam, womenTeam);
      if (bad) return res.status(400).json({ error: bad });
      const [json] = await redis([['HGET', USERS, me]]);
      if (!json) return res.status(404).json({ error: 'Account not found.' });
      const m = JSON.parse(json);
      Object.assign(m, { picks, menTeam, womenTeam, updated: Date.now() });
      await redis([['HSET', USERS, me, JSON.stringify(m)]]);
      return res.json({ ok: true, ready: rosterReady(picks) });
    }

    if (op === 'user' && req.method === 'POST') {
      if (!isAdmin(req)) return res.status(403).json({ error: 'Wrong admin key.' });
      const b = await readBody(req);
      const username = cleanUser(b.username);
      if (!username || !b.name || !b.password) return res.status(400).json({ error: 'username, name, password required' });
      const [json] = await redis([['HGET', USERS, username]]);
      const old = json ? JSON.parse(json) : { picks: [], menTeam: '', womenTeam: '' };
      const salt = crypto.randomBytes(12).toString('hex');
      const m = { ...old, name: String(b.name).slice(0, 40), salt, pass: hashPass(b.password, salt), updated: Date.now() };
      await redis([['HSET', USERS, username, JSON.stringify(m)]]);
      return res.json({ ok: true, username, reset: !!json });
    }

    if (op === 'results') {
      if (req.method === 'GET') return res.json(await getResults());
      if (!isAdmin(req)) return res.status(403).json({ error: 'Wrong admin key.' });
      const b = await readBody(req);
      const out = {
        men: parseFinish(b.men, 'men'),
        women: parseFinish(b.women, 'women'),
        menTeam: MEN_TEAMS.includes(b.menTeam) ? b.menTeam : '',
        womenTeam: WOMEN_TEAMS.includes(b.womenTeam) ? b.womenTeam : '',
        final: !!b.final,
        updated: Date.now(),
      };
      await redis([
        ['SET', `nxf:results:${MEET.id}`, JSON.stringify(out)],
        ['SET', `nxf:results-raw:${MEET.id}`, JSON.stringify({ men: b.men || '', women: b.women || '' })],
      ]);
      return res.json({ ok: true, matched: { men: Object.keys(out.men).length, women: Object.keys(out.women).length }, results: out });
    }

    if (op === 'results-raw') {
      if (!isAdmin(req)) return res.status(403).json({ error: 'Wrong admin key.' });
      const [raw] = await redis([['GET', `nxf:results-raw:${MEET.id}`]]);
      return res.json(raw ? JSON.parse(raw) : { men: '', women: '' });
    }

    return res.status(404).json({ error: 'Unknown op.' });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: 'Server error. Try again.' });
  }
};
