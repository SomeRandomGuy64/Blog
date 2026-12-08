// Fazon STT worker: parakeet-tdt (Japanese, fine-tuned "full3") in the browser.
// Encoder runs on WebGPU when there is one, otherwise on WASM; the small TDT decoder/joint always
// runs on WASM (one tiny step per frame, so GPU dispatch overhead would dominate).
// Messages in:  {type:"load", base, variant, device} | {type:"run", audio(Float32Array 16 kHz)} | {type:"cancel"}
// Messages out: progress / status / ready / segment / chunk / done / error

const ORT_VER = "1.31.1";
const ORT_BASE = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VER}/dist/`;
const CACHE = "fazon-stt-v1";
const SR = 16000, HOP = 160, N_FFT = 512, WIN_LEN = 400, N_MELS = 80, SUB = 8;
const FRAME_S = HOP * SUB / SR; // 0.08 s per encoder frame
const DURS = [0, 1, 2, 3, 4];
const MAX_SYMBOLS = 10;

let ort = null, enc = null, dec = null, vocab = null, blank = 0, fb = null, win = null;
let device = "wasm", cancelled = false;

const post = (m, t) => self.postMessage(m, t || []);

// ---------- downloads (Cache API, with progress) ----------
async function fetchCached(url, label) {
	let cache = null;
	try { cache = await caches.open(CACHE); } catch (_) { /* opaque origins etc. */ }
	if (cache) {
		const hit = await cache.match(url);
		if (hit) {
			post({ type: "progress", file: label, loaded: 1, total: 1, cached: true });
			return new Uint8Array(await hit.arrayBuffer());
		}
	}
	const res = await fetch(url);
	if (!res.ok) throw new Error(`${label}: HTTP ${res.status}`);
	const total = +res.headers.get("content-length") || 0;
	const reader = res.body.getReader();
	let buf = new Uint8Array(total || 1 << 20), n = 0, last = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		if (n + value.length > buf.length) {
			const bigger = new Uint8Array(Math.max(buf.length * 2, n + value.length));
			bigger.set(buf.subarray(0, n)); buf = bigger;
		}
		buf.set(value, n); n += value.length;
		const now = performance.now();
		if (now - last > 100) { last = now; post({ type: "progress", file: label, loaded: n, total }); }
	}
	if (n !== buf.length) buf = buf.slice(0, n);
	post({ type: "progress", file: label, loaded: n, total: n });
	if (cache) {
		try { await cache.put(url, new Response(buf, { headers: { "content-length": String(n) } })); }
		catch (e) { post({ type: "status", text: "Couldn't cache the model (storage full?): it will download again next time." }); }
	}
	return buf;
}

// ---------- log-mel (mirrors NeMo AudioToMelSpectrogramPreprocessor; checked against it in Python) ----------
let fftCos, fftSin, rev;
function initFFT() {
	fftCos = new Float32Array(N_FFT / 2); fftSin = new Float32Array(N_FFT / 2);
	for (let i = 0; i < N_FFT / 2; i++) { fftCos[i] = Math.cos(2 * Math.PI * i / N_FFT); fftSin[i] = -Math.sin(2 * Math.PI * i / N_FFT); }
	rev = new Uint16Array(N_FFT);
	const bits = Math.log2(N_FFT);
	for (let i = 0; i < N_FFT; i++) { let r = 0; for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b); rev[i] = r; }
}
function fft(re, im) {
	for (let i = 0; i < N_FFT; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
	for (let size = 2; size <= N_FFT; size <<= 1) {
		const half = size >> 1, step = N_FFT / size;
		for (let i = 0; i < N_FFT; i += size) {
			for (let j = 0, k = 0; j < half; j++, k += step) {
				const a = i + j, b = a + half;
				const tr = re[b] * fftCos[k] - im[b] * fftSin[k];
				const ti = re[b] * fftSin[k] + im[b] * fftCos[k];
				re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
			}
		}
	}
}
function logMel(x) {
	const n = x.length, seqLen = Math.floor(n / HOP);
	const pad = N_FFT / 2, padded = new Float32Array(n + 2 * pad);
	padded[pad] = x[0];
	for (let i = 1; i < n; i++) padded[pad + i] = x[i] - 0.97 * x[i - 1];
	const frames = 1 + Math.floor((padded.length - N_FFT) / HOP);
	const w = new Float32Array(N_FFT), off = (N_FFT - WIN_LEN) >> 1;
	w.set(win, off);
	const nb = N_FFT / 2 + 1;
	const out = new Float32Array(N_MELS * frames);
	const re = new Float32Array(N_FFT), im = new Float32Array(N_FFT), pw = new Float32Array(nb);
	const guard = Math.pow(2, -24);
	for (let f = 0; f < frames; f++) {
		const s = f * HOP;
		for (let i = 0; i < N_FFT; i++) { re[i] = padded[s + i] * w[i]; im[i] = 0; }
		fft(re, im);
		for (let k = 0; k < nb; k++) pw[k] = re[k] * re[k] + im[k] * im[k];
		for (let m = 0; m < N_MELS; m++) {
			let acc = 0; const row = m * nb;
			for (let k = 0; k < nb; k++) acc += pw[k] * fb[row + k];
			out[m * frames + f] = Math.log(acc + guard);
		}
	}
	for (let m = 0; m < N_MELS; m++) {
		const row = m * frames;
		let mean = 0;
		for (let f = 0; f < seqLen; f++) mean += out[row + f];
		mean /= seqLen;
		let v = 0;
		for (let f = 0; f < seqLen; f++) { const d = out[row + f] - mean; v += d * d; }
		const std = Math.sqrt(v / Math.max(1, seqLen - 1)) + 1e-5;
		for (let f = 0; f < frames; f++) out[row + f] = f < seqLen ? (out[row + f] - mean) / std : 0;
	}
	return { feats: out, frames, seqLen };
}

// ---------- chunking: cut long audio at the quietest 100 ms between MIN and MAX seconds ----------
const MIN_CHUNK = 12, MAX_CHUNK = 30;
// Audio arrives as 16-bit PCM (Int16Array) from stt-decode.js; Float32Array is still accepted.
function toF32(x) {
	if (x instanceof Float32Array) return x;
	const f = new Float32Array(x.length);
	for (let i = 0; i < x.length; i++) f[i] = x[i] / 32768;
	return f;
}

function planChunks(x) {
	const k = x instanceof Int16Array ? 1 / 32768 : 1;
	const W = SR / 10, nW = Math.ceil(x.length / W), rms = new Float32Array(nW);
	for (let i = 0; i < nW; i++) {
		let s = 0; const a = i * W, b = Math.min(x.length, a + W);
		for (let j = a; j < b; j++) s += x[j] * x[j];
		rms[i] = k * Math.sqrt(s / Math.max(1, b - a));
	}
	const chunks = [];
	let start = 0;
	while (start < nW) {
		let end;
		if (nW - start <= MAX_CHUNK * 10) end = nW;
		else {
			let best = start + MIN_CHUNK * 10, bestV = Infinity;
			for (let i = start + MIN_CHUNK * 10; i < start + MAX_CHUNK * 10; i++) if (rms[i] < bestV) { bestV = rms[i]; best = i; }
			end = best;
		}
		let peak = 0;
		for (let i = start; i < end; i++) if (rms[i] > peak) peak = rms[i];
		chunks.push({ a: start * W, b: Math.min(x.length, end * W), silent: peak < 0.004 });
		start = end;
	}
	return chunks;
}

// ---------- TDT greedy decode ----------
async function decodeChunk(x) {
	const { feats, frames, seqLen } = logMel(x);
	const r = await enc.run({
		audio_signal: new ort.Tensor("float32", feats, [1, N_MELS, frames]),
		length: new ort.Tensor("int64", BigInt64Array.from([BigInt(seqLen)]), [1]),
	});
	const outT = r.outputs, D = outT.dims[1], Tall = outT.dims[2];
	const e = outT.data instanceof Float32Array ? outT.data : Float32Array.from(outT.data);
	const T = Number(r.encoded_lengths.data[0]);
	let s1 = new ort.Tensor("float32", new Float32Array(2 * 640), [2, 1, 640]);
	let s2 = new ort.Tensor("float32", new Float32Array(2 * 640), [2, 1, 640]);
	const frame = new Float32Array(D);
	const tlen = new ort.Tensor("int32", Int32Array.from([1]), [1]);
	let last = blank, t = 0, sym = 0, prevT = -1;
	let encFrame = null;
	const toks = [];
	while (t < T) {
		if (cancelled) return null;
		if (t !== prevT) {
			for (let d = 0; d < D; d++) frame[d] = e[d * Tall + t];
			encFrame = new ort.Tensor("float32", frame.slice(), [1, D, 1]);
			prevT = t;
		}
		const o = await dec.run({
			encoder_outputs: encFrame,
			targets: new ort.Tensor("int32", Int32Array.from([last]), [1, 1]),
			target_length: tlen, input_states_1: s1, input_states_2: s2,
		});
		const lg = o.outputs.data;
		let tok = 0, bv = -Infinity;
		for (let i = 0; i <= blank; i++) if (lg[i] > bv) { bv = lg[i]; tok = i; }
		let di = 0, dv = -Infinity;
		for (let i = 0; i < DURS.length; i++) if (lg[blank + 1 + i] > dv) { dv = lg[blank + 1 + i]; di = i; }
		const dur = DURS[di];
		if (tok !== blank) {
			toks.push({ id: tok, t });
			last = tok; s1 = o.output_states_1; s2 = o.output_states_2; sym++;
		}
		if (dur > 0) { t += dur; sym = 0; }
		else if (tok === blank || sym >= MAX_SYMBOLS) { t += 1; sym = 0; }
	}
	return toks;
}

// Turn tokens (with absolute times) into subtitle-sized lines.
function toLines(toks) {
	const lines = [];
	let cur = null;
	const flush = () => { if (cur && cur.text.trim()) { cur.text = cur.text.trim(); lines.push(cur); } cur = null; };
	for (let i = 0; i < toks.length; i++) {
		const k = toks[i];
		const piece = vocab[k.id].replace(/▁/g, " ");
		if (cur && k.time - cur.lastT > 0.9) flush();
		if (!cur) cur = { start: k.time, end: k.time + FRAME_S, text: "", lastT: k.time };
		cur.text += piece; cur.end = k.time + FRAME_S; cur.lastT = k.time;
		const endsSentence = /[。？！?!]$/.test(piece);
		const longAtComma = cur.text.length >= 32 && /、$/.test(piece);
		if (endsSentence || longAtComma || cur.text.length >= 48) flush();
	}
	flush();
	for (let i = 0; i < lines.length; i++) {
		const next = lines[i + 1];
		lines[i].end = Math.min(lines[i].end + 0.4, next ? next.start : Infinity);
		delete lines[i].lastT;
	}
	return lines;
}

// ---------- message handling ----------
async function load({ base, variant, device: want }) {
	if (!base.endsWith("/")) base += "/";
	ort = await import(`${ORT_BASE}ort.webgpu.min.mjs`);
	ort.env.wasm.wasmPaths = ORT_BASE;
	ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(8, navigator.hardwareConcurrency || 4) : 1;
	ort.env.logLevel = "error";

	// config.json is tiny and says which files to use, so it's always fetched fresh; the model files
	// it names are immutable, so those are cached.
	const cfgRes = await fetch(base + "config.json", { cache: "no-cache" });
	if (!cfgRes.ok) throw new Error("config.json: HTTP " + cfgRes.status);
	const cfg = await cfgRes.json();
	const v = cfg.variants[variant];
	if (!v) throw new Error("Unknown model variant " + variant);
	vocab = new TextDecoder().decode(await fetchCached(base + "vocab.txt", "vocab.txt"))
		.split("\n").filter(Boolean).map(l => l.slice(0, l.lastIndexOf(" ")));
	blank = vocab.length - 1; // "<blk>" is the last line
	vocab[blank] = "";
	fb = new Float32Array((await fetchCached(base + "mel_fb.f32", "mel_fb.f32")).slice().buffer);
	win = new Float32Array((await fetchCached(base + "window.f32", "window.f32")).slice().buffer);
	initFFT();

	const decBytes = await fetchCached(base + cfg.decoder, cfg.decoder);
	const encGraph = await fetchCached(base + v.encoder, v.encoder);
	const encData = await fetchCached(base + v.encoder + ".data", v.encoder + ".data");

	post({ type: "status", text: "Starting the model…" });
	device = "wasm";
	let note = "";
	if (want !== "wasm" && self.navigator.gpu) {
		try {
			const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
			// SwiftShader is Chrome's CPU emulation of a GPU: slower than plain WASM, so treat it as no GPU.
			const info = adapter && (adapter.info || {});
			const fake = adapter && (adapter.isFallbackAdapter || info.isFallbackAdapter || /swiftshader/i.test(`${info.vendor} ${info.architecture} ${info.description}`));
			if (!adapter || fake) {
				const linux = /Linux/.test(navigator.userAgent) && !/Android/.test(navigator.userAgent);
				note = "Your browser has WebGPU but didn't find a usable GPU, so it's running on the CPU." + (linux
					? " On Linux, Chrome/Chromium usually needs three settings in chrome://flags: Unsafe WebGPU Support → Enabled, Vulkan → Enabled, and Choose ANGLE graphics backend → Vulkan. Then relaunch."
					: "");
			}
			else if (v.needs_f16 && !adapter.features.has("shader-f16"))
				note = "Your GPU/browser doesn't support fp16 in WebGPU, so the Full model is running on the CPU. Pick Quantised to use the GPU: it gives practically the same output.";
			else {
				try { ort.env.webgpu.adapter = adapter; } catch (_) { /* older ort: it picks its own */ }
				enc = await ort.InferenceSession.create(encGraph, {
					executionProviders: ["webgpu"],
					externalData: [{ path: v.encoder + ".data", data: encData }],
					graphOptimizationLevel: "all",
				});
				device = "webgpu";
			}
		} catch (e) {
			note = /f16/.test(String(e && e.message))
				? "Your GPU/browser doesn't support fp16 in WebGPU, so the Full model is running on the CPU. Pick Quantised to use the GPU: it gives practically the same output."
				: "WebGPU failed (" + (e.message || e) + "), so it's running on the CPU.";
			enc = null;
		}
	}
	if (!enc) {
		enc = await ort.InferenceSession.create(encGraph, {
			executionProviders: ["wasm"],
			externalData: [{ path: v.encoder + ".data", data: encData }],
			graphOptimizationLevel: "all",
		});
	}
	dec = await ort.InferenceSession.create(decBytes, { executionProviders: ["wasm"], graphOptimizationLevel: "all" });
	post({ type: "ready", device, variant, note });
}

// from (samples): resume point after the page restarted a crashed worker; earlier chunks are skipped.
let runAt = -1;
async function run({ audio, from = 0 }) {
	cancelled = false;
	const chunks = planChunks(audio);
	const t0 = performance.now();
	for (let i = 0; i < chunks.length; i++) {
		if (cancelled) break;
		const c = chunks[i];
		if (c.b <= from) continue;
		runAt = c.a;
		post({ type: "chunk", index: i, total: chunks.length, at: c.a / SR, dur: audio.length / SR, elapsed: (performance.now() - t0) / 1000 });
		if (c.silent) continue;
		const toks = await decodeChunk(toF32(audio.subarray(c.a, c.b)));
		if (!toks) break;
		const off = c.a / SR;
		for (const k of toks) k.time = off + k.t * FRAME_S;
		const lines = toLines(toks);
		if (lines.length) post({ type: "segment", lines });
	}
	runAt = -1;
	post({ type: "done", cancelled, elapsed: (performance.now() - t0) / 1000, dur: audio.length / SR });
}

self.onmessage = async (ev) => {
	const m = ev.data;
	try {
		if (m.type === "load") await load(m);
		else if (m.type === "run") await run(m);
		else if (m.type === "cancel") cancelled = true;
	} catch (e) {
		// During a run, say where it stopped so the page can restart the worker and resume there.
		post({ type: "error", text: String(e && e.message || e), during: m.type, at: runAt >= 0 ? runAt : null, device });
		runAt = -1;
	}
};
