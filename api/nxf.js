// NXF: NCAA cross country fantasy for /nxf. One private league, run as a
// snake draft. Accounts are made by the admin ahead of time. Storage is the
// shared Upstash Redis store; every key starts with "nxf:".
//
//   GET  ?op=field                             meet settings, runners, team lists
//   POST ?op=login  {username, password}       -> {token, name, username}
//   GET  ?op=board  (Bearer)                   members, draft state, standings
//   POST ?op=draft-start (Bearer, commissioner) randomizes the order and opens the draft
//   POST ?op=pick   (Bearer) {runner}           make your pick when you're on the clock
//   POST ?op=champs (Bearer) {menTeam, womenTeam}
//   POST ?op=user   (x-admin-key) {username, name, password}   create or reset an account
//   POST ?op=draft-reset (x-admin-key)          wipe the draft and everyone's picks
//   GET  ?op=results                           current results
//   POST ?op=results (x-admin-key) {men, women, menTeam, womenTeam, final}
//   GET  ?op=results-raw (x-admin-key)         last pasted text

const crypto = require('crypto');
const { MEET, MEN_TEAMS, WOMEN_TEAMS, RUNNERS, BY_ID, norm } = require('./_nxf-field');

const USERS = 'nxf:users';
const DRAFT = `nxf:draft:${MEET.id}`;
const LOCK = `nxf:draftlock:${MEET.id}`;
const COMMISSIONER = process.env.NXF_COMMISSIONER || 'lpopler';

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
const hashPass = (password, salt) => crypto.scryptSync(String(password), salt, 32).toString('hex');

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

// ---------- draft ----------

async function getDraft() {
  const [raw] = await redis([['GET', DRAFT]]);
  return raw ? JSON.parse(raw) : { order: [], picks: [], started: 0 };
}

// Snake order: 1..n, then n..1, and so on.
function slot(draft, i) {
  const n = draft.order.length;
  const round = Math.floor(i / n);
  const pos = i % n;
  return { round: round + 1, pickInRound: pos + 1, user: round % 2 === 0 ? draft.order[pos] : draft.order[n - 1 - pos] };
}

function draftView(draft) {
  const total = draft.order.length * MEET.rosterSize;
  const done = draft.started && draft.picks.length >= total;
  const now = draft.started && !done ? slot(draft, draft.picks.length) : null;
  const upcoming = [];
  if (draft.started) for (let i = draft.picks.length; i < Math.min(total, draft.picks.length + draft.order.length * 2); i++) upcoming.push(slot(draft, i).user);
  return {
    started: draft.started,
    order: draft.order,
    picks: draft.picks.map((p, i) => ({ ...p, n: i + 1, ...slot(draft, i) })),
    total,
    done: !!done,
    onClock: now ? now.user : null,
    round: now ? now.round : null,
    pickInRound: now ? now.pickInRound : null,
    upcoming,
  };
}

// Can this user still reach the minimum of each race after taking this runner?
function legalPick(mine, runner) {
  const after = [...mine, runner];
  const men = after.filter((r) => r.race === 'men').length;
  const women = after.length - men;
  const left = MEET.rosterSize - after.length;
  return Math.max(0, MEET.minEach - men) + Math.max(0, MEET.minEach - women) <= left;
}

// ---------- scoring ----------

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

function score(picks, m, res) {
  const has = Object.keys(res.men).length + Object.keys(res.women).length > 0;
  const places = picks.map((id) => ({ id, place: (BY_ID[id] && res[BY_ID[id].race][id]) || null }));
  if (!has || !picks.length) return { places, total: null, sixth: null, bonus: 0 };
  const vals = places.map((p) => p.place || MEET.dnf);
  while (vals.length < MEET.rosterSize) vals.push(MEET.dnf);
  vals.sort((a, b) => a - b);
  let bonus = 0;
  if (res.menTeam && m.menTeam === res.menTeam) bonus += MEET.teamBonus;
  if (res.womenTeam && m.womenTeam === res.womenTeam) bonus += MEET.teamBonus;
  return { places, total: vals.slice(0, MEET.scorers).reduce((s, v) => s + v, 0) - bonus, sixth: vals[MEET.scorers], bonus };
}

async function board(me) {
  const [raw] = await redis([['HGETALL', USERS]]);
  const [draft, res] = await Promise.all([getDraft(), getResults()]);
  const users = hashToObject(raw);
  const picksBy = {};
  for (const p of draft.picks) (picksBy[p.user] = picksBy[p.user] || []).push(p.runner);
  const isLocked = locked();
  const members = Object.entries(users).map(([username, json]) => {
    const m = JSON.parse(json);
    const picks = picksBy[username] || [];
    const sc = score(picks, m, res);
    const showChamps = isLocked || username === me;
    return {
      username,
      name: m.name,
      you: username === me,
      picks,
      places: sc.places,
      menTeam: showChamps ? m.menTeam || '' : null,
      womenTeam: showChamps ? m.womenTeam || '' : null,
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
  return { locked: isLocked, commissioner: me === COMMISSIONER, members, draft: draftView(draft), results: res };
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
      if (!m || !same(hashPass(b.password || '', m.salt), m.pass)) return res.status(403).json({ error: 'Wrong username or password.' });
      const token = crypto.randomBytes(24).toString('hex');
      await redis([['SET', `nxf:tok:${token}`, username, 'EX', 60 * 60 * 24 * 120]]);
      return res.json({ token, name: m.name, username });
    }

    if (op === 'board') {
      const me = await authed(req);
      if (!me) return res.status(401).json({ error: 'Log in first.' });
      return res.json(await board(me));
    }

    if (op === 'draft-start' && req.method === 'POST') {
      const me = await authed(req);
      if (!me) return res.status(401).json({ error: 'Log in first.' });
      if (me !== COMMISSIONER) return res.status(403).json({ error: 'Only the commissioner can start the draft.' });
      const [usersRaw] = await redis([['HKEYS', USERS]]);
      const order = [...usersRaw];
      for (let i = order.length - 1; i > 0; i--) {
        const j = crypto.randomInt(i + 1);
        [order[i], order[j]] = [order[j], order[i]];
      }
      const draft = { order, picks: [], started: Date.now() };
      const [ok] = await redis([['SET', DRAFT, JSON.stringify(draft), 'NX']]);
      if (!ok) return res.status(409).json({ error: 'The draft already started.' });
      return res.json({ ok: true, order });
    }

    if (op === 'pick' && req.method === 'POST') {
      const me = await authed(req);
      if (!me) return res.status(401).json({ error: 'Log in first.' });
      if (locked()) return res.status(403).json({ error: 'The race has started. The draft is closed.' });
      const b = await readBody(req);
      const runner = BY_ID[String(b.runner || '')];
      if (!runner) return res.status(400).json({ error: 'Unknown runner.' });
      const [got] = await redis([['SET', LOCK, me, 'NX', 'EX', 10]]);
      if (!got) return res.status(409).json({ error: 'Someone else is picking. Try again in a second.' });
      try {
        const draft = await getDraft();
        if (!draft.started) return res.status(400).json({ error: "The draft hasn't started." });
        const total = draft.order.length * MEET.rosterSize;
        if (draft.picks.length >= total) return res.status(400).json({ error: 'The draft is over.' });
        if (slot(draft, draft.picks.length).user !== me) return res.status(403).json({ error: "It's not your pick." });
        if (draft.picks.some((p) => p.runner === runner.id)) return res.status(409).json({ error: `${runner.name} is already taken.` });
        const mine = draft.picks.filter((p) => p.user === me).map((p) => BY_ID[p.runner]);
        if (!legalPick(mine, runner)) {
          return res.status(400).json({ error: `You need at least ${MEET.minEach} men and ${MEET.minEach} women, so this pick has to be a ${runner.race === 'men' ? 'woman' : 'man'}.` });
        }
        draft.picks.push({ user: me, runner: runner.id, at: Date.now() });
        await redis([['SET', DRAFT, JSON.stringify(draft)]]);
        return res.json({ ok: true });
      } finally {
        await redis([['DEL', LOCK]]);
      }
    }

    if (op === 'champs' && req.method === 'POST') {
      const me = await authed(req);
      if (!me) return res.status(401).json({ error: 'Log in first.' });
      if (locked()) return res.status(403).json({ error: 'Picks are locked. The race has started.' });
      const b = await readBody(req);
      const menTeam = String(b.menTeam || '');
      const womenTeam = String(b.womenTeam || '');
      if (menTeam && !MEN_TEAMS.includes(menTeam)) return res.status(400).json({ error: "Unknown men's team." });
      if (womenTeam && !WOMEN_TEAMS.includes(womenTeam)) return res.status(400).json({ error: "Unknown women's team." });
      const [json] = await redis([['HGET', USERS, me]]);
      if (!json) return res.status(404).json({ error: 'Account not found.' });
      const m = JSON.parse(json);
      Object.assign(m, { menTeam, womenTeam, updated: Date.now() });
      await redis([['HSET', USERS, me, JSON.stringify(m)]]);
      return res.json({ ok: true });
    }

    if (op === 'user' && req.method === 'POST') {
      if (!isAdmin(req)) return res.status(403).json({ error: 'Wrong admin key.' });
      const b = await readBody(req);
      const username = cleanUser(b.username);
      if (!username || !b.name || !b.password) return res.status(400).json({ error: 'username, name, password required' });
      const [json] = await redis([['HGET', USERS, username]]);
      const old = json ? JSON.parse(json) : { menTeam: '', womenTeam: '' };
      const salt = crypto.randomBytes(12).toString('hex');
      const m = { ...old, name: String(b.name).slice(0, 40), salt, pass: hashPass(b.password, salt), updated: Date.now() };
      delete m.picks;
      await redis([['HSET', USERS, username, JSON.stringify(m)]]);
      return res.json({ ok: true, username, reset: !!json });
    }

    if (op === 'draft-reset' && req.method === 'POST') {
      if (!isAdmin(req)) return res.status(403).json({ error: 'Wrong admin key.' });
      await redis([['DEL', DRAFT, LOCK]]);
      return res.json({ ok: true });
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
