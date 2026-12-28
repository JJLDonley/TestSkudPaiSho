"use strict";
const AI_CONTRACT = 2;
const AI_KINDS = { Rock: 8, Wheel: 9, Knotweed: 10, Boat: 11 };
const AI_ERRORS = { "-1": "too short", "-2": "not a network", "-3": "made for another version", "-4": "of a shape this engine cannot run", "-5": "damaged", "-6": "too big for the memory" };
class Engine {
static async open(base, fast) {
const get = async (f) => { const r = await fetch(base + f); if (!r.ok) throw new Error(`could not load ${f}`); return r.arrayBuffer(); };
let code = fast === false ? null : await get("ai-relaxed.wasm");
const relaxed = !!code && WebAssembly.validate(code);
if (!relaxed) { if (fast) throw new Error("this browser cannot run the fast build"); code = await get("ai.wasm"); }
const { exp, log, pow, cos, tanh } = Math;
const { instance } = await WebAssembly.instantiate(code, { env: { exp, log, pow, cos, tanh } });
const e = new Engine();
e.x = instance.exports; e.relaxed = relaxed;
if (e.x.ai_contract() !== AI_CONTRACT) throw new Error("the engine is from another version, please reload the page");
return e;
}
ints(at, n) { return Array.from(new Int32Array(this.x.memory.buffer, at, n)); }
floats(at, n) { return Array.from(new Float32Array(this.x.memory.buffer, at, n)); }
load(bytes) {
const p = this.x.ai_alloc(bytes.byteLength);
if (!p) throw new Error("not enough memory");
new Uint8Array(this.x.memory.buffer, p, bytes.byteLength).set(new Uint8Array(bytes));
const e = this.x.ai_load(p, bytes.byteLength);
this.x.ai_release(p);
if (e) throw new Error(`the network file is ${AI_ERRORS[e]}`);
}
set(accents, actions) {
if (!this.x.ai_new(...accents.slice(0, 2).flatMap((l) => [0, 1, 2, 3].map((i) => (i < l.length ? AI_KINDS[l[i]] : -1))))) throw new Error("those accent pieces are not allowed");
if (accents[2] === "plain") this.x.ai_plain();
actions.forEach((a, i) => { if (!this.x.ai_play(a)) throw new Error(`move ${i + 1} is not legal`); });
}
legal() { const n = this.x.ai_legal(); return this.ints(this.x.ai_actions(), n); }
digest() {
const p = this.x.ai_alloc(512), n = this.x.ai_state(p), acts = Int32Array.from(this.legal()).sort();
const all = new Uint8Array(n + 4 * acts.length);
all.set(new Uint8Array(this.x.memory.buffer, p, n)); all.set(new Uint8Array(acts.buffer), n);
this.x.ai_release(p);
let c = -1;
for (const b of all) { c ^= b; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xEDB88320 : c >>> 1; }
return ~c >>> 0;
}
look() { const n = this.x.ai_eval(); return { actions: this.ints(this.x.ai_actions(), n), logits: this.floats(this.x.ai_logits(), n), out: this.floats(this.x.ai_outputs(), 4) }; }
begin(seed = 1) { if (!this.x.ai_begin(seed)) throw new Error("there is nothing to search"); }
search(visits, calls) { return this.x.ai_search(visits, calls); }
result() {
const n = this.x.ai_children(), actions = this.ints(this.x.ai_actions(), n), visits = this.ints(this.x.ai_visits(), n);
const values = this.floats(this.x.ai_values(), n), priors = this.floats(this.x.ai_priors(), n);
const moves = actions.map((action, i) => ({ action, visits: visits[i], value: values[i], prior: priors[i] })).sort((a, b) => b.visits - a.visits);
return { moves, line: this.ints(this.x.ai_actions(), this.x.ai_line(8)) };
}
}
const AI_NAMES = ["R3", "R4", "R5", "W3", "W4", "W5", "L", "O", "Rock", "Wheel", "Knotweed", "Boat"], AI_PASS = 111 * 289;
const AI_AROUND = [[0, 1], [1, 1], [1, 0], [1, -1], [0, -1], [-1, -1], [-1, 0], [-1, 1]], AI_STEPS = [];
for (let dx = -6; dx <= 6; dx++) for (let dy = -6; dy <= 6; dy++) { const m = Math.abs(dx) + Math.abs(dy); if (m >= 1 && m <= 6) AI_STEPS.push([dx, dy]); }
const aiPoint = (p) => [p % 17 - 8, Math.floor(p / 17) - 8];
function describeAction(a) {
const plane = Math.floor(a / 289), at = aiPoint(a % 289);
if (plane < 84) return { type: "arrange", from: at, to: [at[0] + AI_STEPS[plane][0], at[1] + AI_STEPS[plane][1]] };
if (plane < 87) return { type: "accent", kind: AI_NAMES[plane - 76], at };
if (plane === 87) return { type: "boat_accent", kind: "Boat", at };
if (plane < 96) return { type: "boat_piece", kind: "Boat", at, to: [at[0] + AI_AROUND[plane - 88][0], at[1] + AI_AROUND[plane - 88][1]] };
if (plane < 104) return { type: "plant", kind: AI_NAMES[plane - 96], at };
if (plane < 110) return { type: "opening", kind: AI_NAMES[plane - 104] };
return { type: plane === 110 ? "skip" : "pass" };
}
function notation(d) {
const f = (c) => `(${c[0]},${c[1]})`;
return { arrange: () => `${f(d.from)}-${f(d.to)}`, plant: () => `${d.kind} ${f(d.at)}`, accent: () => `+${d.kind} ${f(d.at)}`, boat_accent: () => `+Boat x${f(d.at)}`,
boat_piece: () => `+Boat ${f(d.at)}->${f(d.to)}`, opening: () => `open ${d.kind}`, skip: () => "skip", pass: () => "pass" }[d.type]();
}
Engine.prototype.board = function board() {
const p = this.x.ai_alloc(512), n = this.x.ai_state(p), b = Array.from(new Uint8Array(this.x.memory.buffer, p, n));
this.x.ai_release(p);
const v = this.ints(this.x.ai_actions(), this.x.ai_view()), k = 3 + 3 * v[2], free = new Set(v.slice(k + 1)), tiles = [], harmonies = [];
const at = 313, pile = (o) => Object.fromEntries(AI_NAMES.map((name, i) => [name, b[289 + 12 * o + i]]));
for (let i = 0; i < 289; i++) if (b[i]) {
const [x, y] = aiPoint(i), kind = (b[i] - 1) % 12;
tiles.push({ x, y, owner: Math.floor((b[i] - 1) / 12), kind: AI_NAMES[kind], waiting: Math.abs(x) + Math.abs(y) === 8 && (!x || !y), stuck: kind < 8 && !free.has(i) });
}
for (let i = 3; i < k; i += 3) harmonies.push([...aiPoint(v[i]), ...aiPoint(v[i + 1]), v[i + 2]]);
const toMove = b[at], end = b[at + 7], why = ["", "", `${toMove ? "Guest" : "Host"} planted their last rank piece`, "both players passed", "turn limit reached"][end];
return { tiles, reserve: [pile(0), pile(1)], toMove, phase: ["opening", "main", "bonus", "over"][b[at + 1]], turn: b[at + 4] + 256 * b[at + 5], winner: b[at + 6] ? b[at + 6] - 2 : null,
endReason: end === 1 ? "Harmony Ring" : end ? `${why}; harmonies across the midlines ${v[0]}-${v[1]}` : "", harmonies, midlines: [v[0], v[1]] };
};
Engine.prototype.moves = function moves() { return this.legal().map((a) => ({ ...describeAction(a), id: a })); };
function entryOf(board, a) {
const desc = describeAction(a), e = { player: board.toMove, text: notation(desc), turn: board.turn, desc }, on = (c) => board.tiles.find((t) => t.x === c[0] && t.y === c[1]);
if (desc.type === "arrange") { e.piece = on(desc.from).kind; const t = on(desc.to); if (t) e.captured = t.kind; }
return e;
}
const base = self.location.href.replace(/[^/]*$/, "ai/");
let engine = null, job = null;
const later = new MessageChannel();
later.port1.onmessage = step;
function report(is) { postMessage({ is, id: job.id, visits: job.done, seconds: (performance.now() - job.began) / 1000, ...engine.result(), action: job.loose ? byChance(engine.result().moves) : engine.x.ai_choose() }); }
function byChance(moves) {
const w = moves.map((m) => m.visits ** 1.3);
let r = Math.random() * w.reduce((a, b) => a + b, 0);
return moves[Math.max(0, w.findIndex((x) => (r -= x) < 0))].action;
}
function step() {
if (!job) return;
try {
const until = performance.now() + 25;
let before;
do { before = job.done; job.done = engine.search(job.visits, 2); } while (job.done > before && job.done < job.visits && performance.now() < until);
if (job.stop || job.done >= job.visits || job.done === before || performance.now() - job.began > job.limit) { report("done"); job = null; return; }
if (performance.now() - job.told > 200) { job.told = performance.now(); report("thinking"); }
later.port2.postMessage(0);
} catch (e) { fail(e, job.id); job = null; }
}
function fail(e, id) { postMessage({ is: "error", id, text: e.message }); }
self.onmessage = async ({ data: m }) => {
try {
if (m.do === "load") {
job = null;
engine = engine && m.fast === undefined ? engine : await Engine.open(base, m.fast);
const r = await fetch(base + "nets/" + m.net);
if (!r.ok) throw new Error("could not load the network");
engine.load(await r.arrayBuffer());
postMessage({ is: "ready", generation: engine.x.ai_generation(), relaxed: engine.relaxed });
} else if (m.do === "think") {
if (!engine) throw new Error("the AI is still loading");
job = null;
engine.set(m.accents, m.actions); engine.x.ai_style({ aggressive: 1, patient: 2 }[m.style] || 0); engine.begin(m.seed || 1 + Math.floor(Math.random() * 1e9));
job = { id: m.id, visits: m.visits, loose: m.loose, limit: (m.seconds || 1e6) * 1000, done: 0, stop: false, began: performance.now(), told: performance.now() };
later.port2.postMessage(0);
} else if (m.do === "stop") { if (job) job.stop = true; }
else throw new Error("unknown request");
} catch (e) { fail(e, m.id); }
};
