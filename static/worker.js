"use strict";
const NN = 17, SQ = 289;
class GpuNet {
static async open(bytes, { half = true, most = 64, together = 4 } = {}) {
if (!navigator.gpu) throw new Error("this browser has no WebGPU");
const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
if (!adapter || (adapter.info && adapter.info.isFallbackAdapter)) throw new Error("no usable graphics card");
const f16 = half && adapter.features.has("shader-f16");
const dev = await adapter.requestDevice({ requiredFeatures: f16 ? ["shader-f16"] : [] });
const g = new GpuNet(); g.dev = dev; g.f16 = f16; g.most = most; g.together = together; g.info = adapter.info || {}; g.lost = false; g.wrong = null;
dev.lost.then(() => { g.lost = true; });
dev.onuncapturederror = (e) => { g.wrong = g.wrong || e.error.message; };
await g.build(new DataView(bytes)); return g;
}
async build(v) {
const u = (i) => v.getUint32(i, true), [B, C, PC, VC, F] = [u(12), u(16), u(20), u(24), u(28)], { dev, f16, most: M } = this, C4 = C / 4, F4 = Math.ceil(F / 4);
let at = 48;
const dec = (h) => { const e = h >> 10 & 31, m = h & 1023, s = h & 0x8000 ? -1 : 1; return e ? s * 2 ** (e - 15) * (1 + m / 1024) : s * m / 16777216; };
const take = (n) => { const o = new Uint16Array(n); for (let i = 0; i < n; i++, at += 2) o[i] = v.getUint16(at, true); return o; };
const S = GPUBufferUsage;
const buf = (size, usage = S.STORAGE | S.COPY_DST | S.COPY_SRC) => dev.createBuffer({ size: Math.ceil(size / 16) * 16, usage });
const put = (half, full) => { const a = !full && f16 ? half : Float32Array.from(half, dec), b = buf(a.byteLength); dev.queue.writeBuffer(b, 0, a); return b; };
const mats = (w, out, inn, K, full) => {
const i4 = Math.ceil(inn / 4), o4 = Math.ceil(out / 4), r = new Uint16Array(K * i4 * o4 * 16);
for (let o = 0; o < out; o++) for (let i = 0; i < inn; i++) for (let k = 0; k < K; k++) r[((k * i4 + (i >> 2)) * o4 + (o >> 2)) * 16 + (i & 3) * 4 + (o & 3)] = w[(o * inn + i) * K + k];
return put(r, full);
};
const join = (a, b) => { const r = new Uint16Array(a.length + b.length); r.set(a); r.set(b, a.length); return r; };
const pl = [], slot = new Int32Array(SQ).fill(-1);
for (let p = 0; p < SQ; p++) { const x = p % NN - 8, y = Math.floor(p / NN) - 8; if (x * x + y * y <= 80) { slot[p] = pl.length; pl.push(p); } }
const N = pl.length, near = new Uint32Array(N * 9), near0 = new Uint32Array(N * 9);
pl.forEach((p, i) => { for (let k = 0; k < 9; k++) { const x = p % NN + k % 3 - 1, y = Math.floor(p / NN) + Math.floor(k / 3) - 1, q = x < 0 || x > 16 || y < 0 || y > 16 ? -1 : y * NN + x; near0[i * 9 + k] = q < 0 ? SQ : q; near[i * 9 + k] = q < 0 || slot[q] < 0 ? N : slot[q]; } });
this.slot = slot; this.N = N; this.VC = VC; this.F = F;
const table = (a) => { const b = buf(a.byteLength); dev.queue.writeBuffer(b, 0, a); return b; }, nearB = table(near), near0B = table(near0);
const stem = mats(take(C * F * 9), C, F, 9), L = [];
for (let b = 0; b < B; b++) {
const l = { bn1: put(join(take(C), take(C))), c1: mats(take(C * C * 9), C, C, 9) };
if (b % 3 === 2) { l.gw = mats(take(2 * C * C), C, 2 * C, 1, true); l.gb = put(take(C), true); }
l.bn2 = put(join(take(C), take(C))); l.c2 = mats(take(C * C * 9), C, C, 9); L.push(l);
}
const tbn = put(join(take(C), take(C))), pconv = mats(take(PC * C), PC, C, 1), pgw = mats(take(2 * C * PC), PC, 2 * C, 1, true), pgb = put(take(PC), true), pbn = put(join(take(PC), take(PC)));
const pout = put(join(take(112 * PC), take(112)), true), vconv = mats(take(VC * C), VC, C, 1), vbn = put(join(take(VC), take(VC)));
const real = (n) => Float32Array.from(take(n), dec);
this.fc = { w: real(128 * 2 * VC), b: real(128), ww: real(3 * 128), wb: real(3), sw: real(128), sb: real(1) };
const z = f16 ? 2 : 4, grid = (c) => buf(M * (N + 1) * c * z);
this.feats = buf(M * F * SQ * 4); this.acts = buf(4 << 18); this.logits = buf(4 << 18);
const X = grid(C), H = grid(C), P = grid(C), Q = grid(C), Zp = grid(PC), Zv = grid(VC), T = grid(PC), G = buf(M * 2 * C * 4), D = buf(M * C * 4); this.Gv = buf(M * 2 * VC * 4);
this.back = [0, 1].map(() => dev.createBuffer({ size: M * 2 * VC * 4 + (4 << 18), usage: S.MAP_READ | S.COPY_DST })); this.gvSize = M * 2 * VC * 4;
const head = `${f16 ? "enable f16;\nalias T = f16;" : "alias T = f32;"}\nconst N = ${N}u;\n`, bind = (i, t, rw) => `@group(0) @binding(${i}) var<storage, ${rw ? "read_write" : "read"}> b${i}: array<${t}>;\n`;
const pipe = (code) => dev.createComputePipeline({ layout: "auto", compute: { module: dev.createShaderModule({ code: head + code }), entryPoint: "main" } });
const steps = this.steps = [], run = (pipeline, buffers, size) => steps.push({ pipeline, group: dev.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } })) }), size });
const R = this.together, conv = (i4, o4, first, add) => pipe(bind(0, first ? "f32" : "vec4<T>") + bind(1, "mat4x4<T>") + bind(2, "vec4<T>", 1) + bind(3, "vec4<T>", 1) + bind(4, "vec4<T>") + bind(5, "u32") + `
const J = ${9 * i4}u;
var<workgroup> seen: array<array<vec4<T>, ${R}>, ${9 * i4}>;
var<workgroup> sums: array<array<vec4<T>, ${R}>, ${o4 * 4}>;
@compute @workgroup_size(${o4 * 4}) fn main(@builtin(workgroup_id) w: vec3u, @builtin(local_invocation_index) l: u32) {
let from0 = w.x * ${R}u;
for (var a = l; a < J * ${R}u; a += ${o4 * 4}u) {
let j = a / ${R}u; let r = a % ${R}u; let p = from0 + r;
var v = vec4<T>(0);
if (p < N) {
let q = b5[p * 9u + j / ${i4}u];
${first ? `if (q < ${SQ}u) { let f = (j % ${i4}u) * 4u; for (var c = 0u; c < 4u; c++) { if (f + c < ${F}u) { v[c] = T(b0[(w.y * ${F}u + f + c) * ${SQ}u + q]); } } }` : `v = b0[(w.y * (N + 1u) + q) * ${i4}u + j % ${i4}u];`}
}
seen[j][r] = v;
}
workgroupBarrier();
let o = l / 4u; let part = l % 4u;
var s: array<vec4<T>, ${R}>;
for (var j = part; j < J; j += 4u) { let m = b1[j * ${o4}u + o]; ${Array.from({ length: R }, (_, r) => `s[${r}] += m * seen[j][${r}];`).join(" ")} }
sums[l] = s;
workgroupBarrier();
let r = part; // the four parts share the writing
for (var k = r; k < ${R}u; k += 4u) {
let p = from0 + k; if (p >= N) { continue; }
let g = o * 4u; var t = sums[g][k] + sums[g + 1u][k] + sums[g + 2u][k] + sums[g + 3u][k];
let at = (w.y * (N + 1u) + p) * ${o4}u + o;
${add ? "t += b2[at];" : ""}
b2[at] = t;
b3[at] = max(vec4<T>(0), b4[o] * t + b4[${o4}u + o]);
}
}`);
const pool = (c4) => pipe(bind(0, "vec4<T>") + bind(1, "vec4<f32>", 1) + `
@compute @workgroup_size(${c4}) fn main(@builtin(workgroup_id) w: vec3u, @builtin(local_invocation_index) o: u32) {
var s = vec4f(0); var m = vec4f(-1e30);
for (var p = 0u; p < N; p++) { let v = vec4f(b0[(w.y * (N + 1u) + p) * ${c4}u + o]); s += v; m = max(m, v); }
b1[w.y * ${2 * c4}u + o] = s / f32(N); b1[w.y * ${2 * c4}u + ${c4}u + o] = m;
}`);
const dense = (i4, o4) => pipe(bind(0, "vec4<f32>") + bind(1, "mat4x4<f32>") + bind(2, "vec4<f32>") + bind(3, "vec4<f32>", 1) + `
@compute @workgroup_size(${o4}) fn main(@builtin(workgroup_id) w: vec3u, @builtin(local_invocation_index) o: u32) {
var s = b2[o];
for (var j = 0u; j < ${i4}u; j++) { s += b1[j * ${o4}u + o] * b0[w.y * ${i4}u + j]; }
b3[w.y * ${o4}u + o] = s;
}`);
const act = (c4) => pipe(bind(0, "vec4<T>") + bind(1, "vec4<f32>") + bind(2, "vec4<T>") + bind(3, "vec4<T>", 1) + `
@compute @workgroup_size(${c4}) fn main(@builtin(workgroup_id) w: vec3u, @builtin(local_invocation_index) o: u32) {
let at = (w.y * (N + 1u) + w.x) * ${c4}u + o;
b3[at] = max(vec4<T>(0), b2[o] * vec4<T>(vec4f(b0[at]) + b1[w.y * ${c4}u + o]) + b2[${c4}u + o]);
}`);
const point = (i4, o4) => pipe(bind(0, "vec4<T>") + bind(1, "mat4x4<T>") + bind(2, "vec4<T>", 1) + `
@compute @workgroup_size(${o4}) fn main(@builtin(workgroup_id) w: vec3u, @builtin(local_invocation_index) o: u32) {
let at = w.y * (N + 1u) + w.x; var s = vec4<T>(0);
for (var j = 0u; j < ${i4}u; j++) { s += b1[j * ${o4}u + o] * b0[at * ${i4}u + j]; }
b2[at * ${o4}u + o] = s;
}`);
const pick = pipe(bind(0, "vec4<T>") + bind(1, "f32") + bind(2, "u32") + bind(3, "f32", 1) + `
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) g: vec3u) {
let a = b2[g.x]; if (a == 0xffffffffu) { return; }
let at = ((a >> 16u) * (N + 1u) + ((a >> 8u) & 255u)) * ${PC / 4}u; let plane = a & 255u;
var s = b1[${112 * PC}u + plane];
for (var j = 0u; j < ${PC / 4}u; j++) { let k = plane * ${PC}u + j * 4u; s += dot(vec4f(b0[at + j]), vec4f(b1[k], b1[k + 1u], b1[k + 2u], b1[k + 3u])); }
b3[g.x] = s;
}`);
const all = [N, 0], few = [Math.ceil(N / R), 0], one = [1, 0], out = [N + 1, 0], c1 = conv(C4, C4, 0, 0), c2 = conv(C4, C4, 0, 1), pC = pool(C4), dC = dense(2 * C4, C4), aC = act(C4);
run(conv(F4, C4, 1, 0), [this.feats, stem, X, P, L[0].bn1, near0B], few);
L.forEach((l, b) => {
run(c1, [P, l.c1, H, Q, l.bn2, nearB], few);
if (l.gw) { run(pC, [H, G], one); run(dC, [G, l.gw, l.gb, D], one); run(aC, [H, D, l.bn2, Q], all); }
run(c2, [Q, l.c2, X, P, b + 1 < B ? L[b + 1].bn1 : tbn, nearB], few);
});
run(pC, [P, G], one); run(dense(2 * C4, PC / 4), [G, pgw, pgb, D], one);
run(point(C4, PC / 4), [P, pconv, T], out); run(act(PC / 4), [T, D, pbn, Zp], out);
const zero = buf(M * VC * 4); run(point(C4, VC / 4), [P, vconv, T], out); run(act(VC / 4), [T, zero, vbn, Zv], out); run(pool(VC / 4), [Zv, this.Gv], one);
run(pick, [Zp, pout, this.acts, this.logits], "acts");
this.turn = 0; this.list = new Uint32Array(1 << 18);
await dev.queue.onSubmittedWorkDone(); if (this.wrong) throw new Error(this.wrong);
}
async judge(feats, n, acts, counts, logits, values, wdls) {
const { dev, slot, N, list, VC, fc } = this; let total = 0;
for (let b = 0; b < n; b++) for (let i = 0; i < counts[b]; i++, total++) { const a = acts[total], p = a % SQ, s = slot[p]; list[total] = b << 16 | (s < 0 ? N : s) << 8 | (a - p) / SQ; }
const pad = Math.ceil(total / 64) * 64; list.fill(0xffffffff, total, pad);
dev.queue.writeBuffer(this.feats, 0, feats.buffer, feats.byteOffset, n * this.F * SQ * 4); dev.queue.writeBuffer(this.acts, 0, list.buffer, 0, pad * 4);
const enc = dev.createCommandEncoder(), pass = enc.beginComputePass();
for (const s of this.steps) { pass.setPipeline(s.pipeline); pass.setBindGroup(0, s.group); if (s.size === "acts") pass.dispatchWorkgroups(pad / 64); else pass.dispatchWorkgroups(s.size[0], n); }
pass.end();
const back = this.back[this.turn ^= 1], gv = n * 2 * VC * 4;
enc.copyBufferToBuffer(this.Gv, 0, back, 0, gv); enc.copyBufferToBuffer(this.logits, 0, back, gv, total * 4);
dev.queue.submit([enc.finish()]);
await back.mapAsync(GPUMapMode.READ, 0, gv + total * 4);
if (this.lost || this.wrong) throw new Error(this.wrong || "the graphics card stopped");
const r = new Float32Array(back.getMappedRange(0, gv + total * 4)).slice(); back.unmap();
const out = (o) => { o.set(r.subarray(gv / 4)); }; out(typeof logits === "function" ? logits() : logits);
const h = new Float32Array(128), vs = typeof values === "function" ? values() : values;
for (let b = 0; b < n; b++) {
for (let k = 0; k < 128; k++) { let t = fc.b[k]; for (let j = 0; j < 2 * VC; j++) t += fc.w[k * 2 * VC + j] * r[b * 2 * VC + j]; h[k] = t > 0 ? t : 0; }
const o = [0, 1, 2].map((c) => { let t = fc.wb[c]; for (let k = 0; k < 128; k++) t += fc.ww[c * 128 + k] * h[k]; return t; }), mx = Math.max(...o), e = o.map((x) => Math.exp(x - mx)), sum = e[0] + e[1] + e[2];
vs[b] = (e[0] - e[2]) / sum; if (wdls) wdls.push(e.map((x) => x / sum));
}
}
}
async function wideStep(E, net, visits, batch, done) {
const x = E.x, m = () => x.memory.buffer, n = x.ai_gather(visits, Math.min(batch, net.most, 1 + (done >> 1)));
if (n) {
const counts = new Int32Array(m(), x.ai_leaves_counts(), n); let t = 0; for (let i = 0; i < n; i++) t += counts[i];
await net.judge(new Float32Array(m(), x.ai_leaves_feats(), n * net.F * SQ), n, new Int32Array(m(), x.ai_leaves_acts(), t), counts, () => new Float32Array(m(), x.ai_leaves_logits(), t), () => new Float32Array(m(), x.ai_leaves_values(), n));
}
return x.ai_spread();
}
async function trueCard(E, net) {
const own = E.look(), x = E.x, m = () => x.memory.buffer;
if (!own.actions.length || !x.ai_wide(1, 1) || !x.ai_gather(1, 1)) return;
const n = new Int32Array(m(), x.ai_leaves_counts(), 1)[0], acts = new Int32Array(m(), x.ai_leaves_acts(), n).slice(), logits = new Float32Array(n), values = new Float32Array(1), at = new Map(own.actions.map((a, i) => [a, own.logits[i]]));
await net.judge(new Float32Array(m(), x.ai_leaves_feats(), net.F * SQ), 1, acts, [n], logits, values);
if (!(Math.abs(values[0] - (own.out[0] - own.out[2])) < 0.05) || !logits.every((l, i) => Math.abs(l - at.get(acts[i])) < 0.5)) throw new Error("the graphics card gives other answers");
}
const AI_CONTRACT = 2;
const AI_KINDS = { Rock: 8, Wheel: 9, Knotweed: 10, Boat: 11 };
const AI_ERRORS = { "-1": "too short", "-2": "not a network", "-3": "made for another version", "-4": "of a shape this engine cannot run", "-5": "damaged", "-6": "too big for the memory" };
class Engine {
static async open(base, fast) {
const get = async (f) => { const r = await fetch(base + f); if (!r.ok) throw new Error(`could not load ${f}`); return r.arrayBuffer(); };
let code = fast === false ? null : await get("ai-relaxed.wasm?259c53ec");
const relaxed = !!code && WebAssembly.validate(code);
if (!relaxed) { if (fast) throw new Error("this browser cannot run the fast build"); code = await get("ai.wasm?7b27fa49"); }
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
function report(is) { postMessage({ is, id: job.id, card: job.card, broken, visits: job.done, seconds: (performance.now() - job.began) / 1000, ...engine.result(), action: job.loose ? byChance(engine.result().moves) : engine.x.ai_choose() }); }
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
let file = null, card = null, broken = false;
async function thinkOnCard(j, seed) {
try {
if (!card) card = await GpuNet.open(file);
if (!card.checked) { await trueCard(engine, card); card.checked = true; }
if (job !== j) return;
if (!engine.x.ai_wide(seed, 8)) throw new Error("not enough memory");
j.card = true;
for (let idle = 0; ;) {
const before = j.done;
j.done = await wideStep(engine, card, j.visits, 8, j.done);
if (job !== j) return;
idle = j.done > before ? 0 : idle + 1;
if (j.stop || j.done >= j.visits || idle > 50 || performance.now() - j.began > j.limit) { report("done"); job = null; return; }
if (performance.now() - j.told > 200) { j.told = performance.now(); report("thinking"); }
}
} catch (e) {
card = null; broken = true;
if (job !== j) return;
j.card = false; j.done = 0; engine.begin(seed); later.port2.postMessage(0);
}
}
function fail(e, id) { postMessage({ is: "error", id, text: e.message }); }
self.onmessage = async ({ data: m }) => {
try {
if (m.do === "load") {
job = null;
engine = engine && m.fast === undefined ? engine : await Engine.open(base, m.fast);
const r = await fetch(base + "nets/" + m.net);
if (!r.ok) throw new Error("could not load the network");
file = await r.arrayBuffer(); if (card) card.dev.destroy(); card = null;
engine.load(file);
postMessage({ is: "ready", generation: engine.x.ai_generation(), relaxed: engine.relaxed });
} else if (m.do === "think") {
if (!engine) throw new Error("the AI is still loading");
job = null;
engine.set(m.accents, m.actions); engine.x.ai_style({ aggressive: 1, patient: 2 }[m.style] || 0); const seed = m.seed || 1 + Math.floor(Math.random() * 1e9); engine.begin(seed);
job = { id: m.id, visits: m.visits, loose: m.loose, limit: (m.seconds || 1e6) * 1000, done: 0, stop: false, began: performance.now(), told: performance.now(), card: false };
if (m.card && !broken && m.visits >= 100) thinkOnCard(job, seed); else later.port2.postMessage(0);
} else if (m.do === "stop") { if (job) job.stop = true; }
else throw new Error("unknown request");
} catch (e) { fail(e, m.id); }
};
