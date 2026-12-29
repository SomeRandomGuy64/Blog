// Viewing order: first / last film of a day, "see it after" and start times. The solver is checked against brute force, the planner on a stub page.
// Run from anywhere:  deno run --allow-read cinema-frontend-tests/test_order.js
const fs = globalThis.Deno ? null : await import('node:fs');
const read = f => { const u = new URL('../static/cinema/' + f, import.meta.url); return fs ? fs.readFileSync(u, 'utf8') : Deno.readTextFileSync(u); };
const F = Object.fromEntries(['solver', 'dates', 'routes', 'planner', 'same'].map(k => [k, read(k + '.js')]));
const { solve } = new Function(F.solver + '\nreturn SOLVER;')()();
let fails = 0; const ok = (c, m) => { if (!c) fails++; console.log(c ? 'ok  ' : 'FAIL', m); };

// ---------- 1) solver against brute force ----------
let seed = 11; const rnd = n => (seed = seed * 1103515245 + 12345 & 0x7fffffff, (seed >> 8) % n);
function brute(P) { const n = P.films.length, ND = P.win.length, H = P.nc, N = H + 1, best = { key: 0, cost: 0 };
  const cost = new Map();   // "day|set" -> least travel + waiting over the orders that obey the rules
  for (let d = 0; d < ND; d++) { const go = (seq, S, c, l) => { if (seq.length) { const t = P.T[l.c * N + H]; if (l.en + P.buf + t <= P.win[d].l) { const k = d + '|' + S; if (!(cost.get(k) <= c + t)) cost.set(k, c + t); } }
      for (let f = 0; f < n; f++) { if (S >> f & 1) continue; if (seq.length && (P.first.includes(f) || P.last.includes(seq.at(-1)))) continue;
        if (P.seq.some(([a, b]) => a === f && S >> b & 1)) continue;
        for (const s of P.films[f].days[d]) { const t = l ? (l.c === s.c ? 0 : P.T[l.c * N + s.c]) : P.T[H * N + s.c];
          if ((l ? l.en + P.buf : P.win[d].e) + t > s.st) continue; go([...seq, f], S | 1 << f, c + (l ? s.st - l.en - P.buf : t), s); } } }; go([], 0, 0, null); }
  const day = Array(n).fill(-1);
  const rec = f => { if (f === n) { let c = 0, cnt = 0, mv = 0; for (let d = 0; d < ND; d++) { let S = 0; day.forEach((x, g) => { if (x === d) S |= 1 << g; }); if (S) { const v = cost.get(d + '|' + S); if (v == null) return; c += v; } }
      for (const [a, b] of P.seq) if (day[a] >= 0 && day[b] >= 0 && day[a] > day[b]) return;
      day.forEach((x, g) => { if (x >= 0) { cnt++; mv += 2 ** (n - 1 - g); } }); const key = P.mode === 'strict' ? mv : cnt * 2 ** n + mv;
      if (key > best.key || key === best.key && c < best.cost) { best.key = key; best.cost = c; } return; }
    for (let d = -1; d < ND; d++) { day[f] = d; rec(f + 1); } day[f] = -1; };
  rec(0); return best; }
let bad = 0, moved = 0; const N1 = 400;
for (let it = 0; it < N1; it++) { const nc = 3, n = 5, ND = 3, T = new Int32Array((nc + 1) ** 2); for (let a = 0; a <= nc; a++) for (let b = 0; b <= nc; b++) T[a * (nc + 1) + b] = a === b ? 0 : 20 + (a * 7 + b * 11 + it) % 15;
  let id = 0; const films = Array.from({ length: n }, () => ({ days: Array.from({ length: ND }, () => Array.from({ length: rnd(3) }, () => { const st = 660 + rnd(56) * 10; return { i: id++, c: rnd(nc), st, en: st + 90 + rnd(6) * 10 }; })) }));
  const seq = [], perm = [0, 1, 2, 3, 4].sort(() => rnd(3) - 1), len = 2 + rnd(3);
  for (let i = 0; i < len; i++) for (let j = i + 1; j < len; j++) seq.push([perm[i], perm[j]]);
  const first = rnd(2) ? [rnd(n)] : [], last = rnd(2) ? [rnd(n), rnd(n)] : [];
  const P = { films, win: Array.from({ length: ND }, () => ({ e: 600, l: 1430 })), T, nc, buf: 10, late: 0, maxDay: 0, mode: it % 2 ? 'strict' : 'most', budget: 3000, first, last, seq, ...(it % 3 ? {} : { order: 'priority' }) };
  const r = solve(P), b = brute(P), mv = r.chosen.reduce((m, f) => m + 2 ** (n - 1 - f), 0), key = P.mode === 'strict' ? mv : r.chosen.length * 2 ** n + mv, cost = r.days.reduce((c, d) => c + d.cost, 0);
  if (key !== b.key || cost !== b.cost || r.status !== 'optimal') { bad++; if (bad < 4) console.log('mismatch', it, key, b.key, cost, b.cost, r.status); }
  const { first: _, last: __, seq: ___, ...Q } = P, q = solve(Q); if (JSON.stringify(q.days) !== JSON.stringify(r.days)) moved++; }
ok(bad === 0, `solver: matches brute force on ${N1} random plans (${bad} differ)`);
ok(moved > N1 / 4, `solver: the rules really change plans (${moved} of ${N1})`);
// film sets past 31 bits: 36 films, one a day at most two, order set between the high ones
{ const nc = 1, T = Int32Array.of(0, 10, 10, 0), n = 36, ND = 10; let id = 0;
  const films = Array.from({ length: n }, (_, f) => ({ days: Array.from({ length: ND }, () => (f < 30 ? [] : [{ i: id++, c: 0, st: 700 + (35 - f) * 5, en: 800 }, { i: id++, c: 0, st: 900 + f, en: 1000 }])) }));
  const P = { films, win: Array.from({ length: ND }, () => ({ e: 600, l: 1430 })), T, nc, buf: 10, late: 0, maxDay: 0, mode: 'most', budget: 1500 }, seq = []; for (let a = 30; a < 36; a++) for (let b = a + 1; b < 36; b++) seq.push([b, a]);
  const r = solve({ ...P, seq }), at = new Map(); r.days.sort((a, b) => a.d - b.d).forEach(d => d.seq.forEach(i => at.set(30 + Math.floor(i / 20), at.size)));
  ok(r.chosen.length === 6 && seq.every(([a, b]) => at.get(a) < at.get(b)), 'solver: order holds for films past the 31st ' + [...at.keys()]);
  const r2 = solve({ ...P, first: [35], last: [34] }), day = f => r2.days.find(d => d.seq.some(i => 30 + Math.floor(i / 20) === f)), ix = f => day(f).seq.findIndex(i => 30 + Math.floor(i / 20) === f);
  ok(r2.chosen.length === 6 && ix(35) === 0 && ix(34) === day(34).seq.length - 1, 'solver: first and last hold for films past the 31st'); }

// ---------- 2) planner on a stub page ----------
class El { constructor(id) { this.id = id; this.dataset = {}; this.style = {}; this.innerHTML = ''; this.textContent = ''; this.value = ''; this.children = []; this.L = {}; this.parentNode = {}; this.parentNode.classList = this.classList = { add() {}, remove() {}, toggle() {} }; }
  querySelector() { return null; } querySelectorAll() { return []; } addEventListener(t, f) { (this.L[t] ||= []).push(f); } setAttribute() {} insertAdjacentHTML() {} before() {} scrollIntoView() {} }
const dstr = n => { const d = new Date(Date.now() + n * 864e5); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }, D1 = dstr(1), D2 = dstr(2);
const sh = (k, day, a, b) => ({ k, c: 0, t: `${day}T${a}:00`, e: `${day}T${b}:00`, d: 100, x: [] });
const DATA = () => ({ from: D1, to: D2, films: { one: 'Part One', two: 'Part Two', x: 'Other' }, cinemas: [{ name: 'A', chain: 'X', lat: 53.48, lng: -2.24 }], shows: [
  sh('one', D1, '18:00', '20:00'), sh('one', D2, '12:00', '14:00'), sh('two', D1, '12:00', '14:00'), sh('two', D2, '18:00', '20:00'), sh('x', D1, '12:00', '14:00'), sh('x', D1, '15:00', '17:00'), sh('x', D1, '21:00', '23:00')] });
const LIB = { screenType: () => 'Standard', isScreen: () => false, stCmp: () => 0, pickAllows: (p, x, c, day) => !p.dd || !p.dd.includes(day), esc: String, tagBadges: () => '', staleNote: () => '' };
function page(picks) { const LS = new Map([['fazon-cinema-planner', JSON.stringify({ picks, set: { noHome: true, len: 2 } })]]), els = new Map(), t = {};
  const localStorage = { getItem: k => LS.get(k) ?? null, setItem: (k, v) => void LS.set(k, String(v)), removeItem: k => void LS.delete(k) };
  const document = { getElementById: id => els.get(id) || els.set(id, new El(id)).get(id), createElement: () => new El('') };
  new Function('document', 'localStorage', 'window', 'fetch', 'location', 'history', 'Worker', 'hook', [F.dates, F.solver, 'const S0=SOLVER;SOLVER=function(){const s=S0();return {solve(P){hook(P);return s.solve(P)}}};', F.routes, F.planner, 'return CINEMA_PLANNER;'].join('\n'))(document, localStorage, { matchMedia: () => ({ matches: false }) }, () => { throw new Error('no network'); }, { hash: '', search: '', pathname: '/' }, { replaceState() {} }, undefined, P => { t.P = P; })(DATA(), LIB);
  t.$ = document.getElementById; t.plan = async () => { await t.$('pgo').onclick(); return t.$('pout').innerHTML; }; t.saved = () => JSON.parse(LS.get('fazon-cinema-planner')); return t; }
const order = h => [...h.matchAll(/class="ftm">(\d\d:\d\d).*?class="fti">([^<]*)</gs)].map(m => m[2] + ' ' + m[1]).join(', ');
{ const t = page([{ k: 'two', aft: 'one' }, { k: 'one' }]), h = await t.plan();
  ok(/Part One 12:00, Part Two 18:00|Part One 18:00, Part Two 18:00/.test(order(h)), 'planner: the sequel comes second: ' + order(h)); ok(JSON.stringify(t.P.seq) === '[[1,0]]', 'planner: order sent to the solver');
  ok(t.$('picks').innerHTML.includes('after Part One'), 'planner: the pick says what it follows'); }
{ const h = await page([{ k: 'x', pos: 'last' }, { k: 'one', dd: [D2] }]).plan(); ok(order(h) === 'Part One 18:00, Other 21:00', 'planner: last film of the day: ' + order(h)); }
{ const h = await page([{ k: 'x', pos: 'first' }, { k: 'one', dd: [D2] }]).plan(); ok(/^Other (12|15):00, Part One 18:00$/.test(order(h)), 'planner: first film of the day: ' + order(h)); }
{ const h = await page([{ k: 'x', sa: '14:00', sb: '16:00' }]).plan(); ok(order(h) === 'Other 15:00', 'planner: start times: ' + order(h));
  const n = await page([{ k: 'x', sa: '22:00' }]).plan(); ok(/time choices/.test(n), 'planner: no showing in the start times is explained'); }
{ const h = await page([{ k: 'two', aft: 'one', dd: [D2] }, { k: 'one', dd: [D1, D2] }]).plan(); ok(/which you wanted to see first, isn’t/.test(h), 'planner: a sequel planned without the first film is pointed out'); }
{ const t = page([{ k: 'two', aft: 'x' }, { k: 'x', aft: 'one', dd: [D1, D2] }, { k: 'one' }]); await t.plan(); ok(JSON.stringify(t.P.seq) === '[[1,0]]', 'planner: a chain holds across a film that can’t be planned'); }
{ const t = page([{ k: 'one', aft: 'two', pos: 'zz', sa: 5 }, { k: 'two', aft: 'one' }, { k: 'x', aft: 'gone' }]); await t.plan(); ok(t.P.seq.length === 1 && !t.P.first.length && !t.P.last.length, 'planner: saved loops and bad values are dropped'); }
{ const S = new Function('localStorage', F.same + '\nreturn CINEMA_SAME;')({ getItem: () => null })(), p = (k, o) => ({ k, cin: [], st: [], req: [], exc: [], dd: null, pos: '', sa: '', sb: '', aft: '', ...o }), D = { aliases: { old: 'new' } };
  ok(S.remap([p('b', { aft: 'old' }), p('old')], D)[0].aft === 'new', 'remap: the film it follows is followed too');
  const m = S.remap([p('new', { pos: 'last' }), p('old', { aft: 'new' })], D); ok(m.length === 1 && m[0].pos === '' && m[0].aft === '', 'remap: merged picks never follow themselves'); }
console.log(fails ? fails + ' FAILED' : 'ALL PASSED'); if (fails && globalThis.Deno) Deno.exit(1);
