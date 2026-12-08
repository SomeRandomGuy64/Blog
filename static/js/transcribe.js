// Japanese Transcriber page: UI for js/stt-worker.js.
(function () {
	"use strict";
	const DEFAULT_BASE = "https://huggingface.co/FazonNexus/parakeet-ja-fazon/resolve/main/";
	const qs = new URLSearchParams(location.search);
	const BASE = qs.get("model") || DEFAULT_BASE;
	const $ = (id) => document.getElementById(id);
	const el = {
		load: $("stLoad"), cpu: $("stCpu"), prog: $("stProg"), bar: $("stBar"), progText: $("stProgText"),
		status: $("stStatus"), drop: $("stDrop"), file: $("stFile"), dropText: $("stDropText"),
		run: $("stRun"), stop: $("stStop"), media: $("stMedia"), lines: $("stLines"), empty: $("stEmpty"),
		meta: $("stMeta"), srt: $("stSrt"), txt: $("stTxt"),
	};
	let worker = null, ready = false, busy = false, audio = null, fileName = "", player = null;
	let lines = [], files = {}, activeLi = null;

	const fmtMB = (b) => b >= 1e9 ? (b / 1e9).toFixed(2) + " GB" : Math.round(b / 1e6) + " MB";
	const status = (t, bad) => { el.status.textContent = t || ""; el.status.classList.toggle("bad", !!bad); };
	const variant = () => document.querySelector('input[name="stVariant"]:checked').value;
	const clock = (s, ms) => {
		const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, sec = Math.floor(s) % 60;
		const p = (n, w = 2) => String(n).padStart(w, "0");
		return ms ? `${p(h)}:${p(m)}:${p(sec)},${p(Math.round((s % 1) * 1000) % 1000, 3)}`
			: (h ? `${h}:${p(m)}` : `${m}`) + `:${p(sec)}`;
	};

	// Sizes from config.json, so the radio buttons can say how big each download is and the
	// progress bar knows the whole total from the start.
	const sizes = {};
	fetch(BASE + "config.json").then(r => r.json()).then(cfg => {
		for (const [k, v] of Object.entries(cfg.variants || {})) {
			if (v.bytes) sizes[k] = v.bytes + (cfg.decoder_bytes || 0);
			const s = document.querySelector(`[data-size="${k}"]`);
			if (s && v.bytes) s.textContent = "· " + fmtMB(sizes[k]);
		}
	}).catch(() => {});

	if (!("gpu" in navigator)) {
		el.cpu.checked = true; el.cpu.disabled = true;
		status("This browser has no WebGPU, so the model will run on the CPU. That works, but it's several times slower.");
	}

	function startWorker() {
		worker = new Worker(window.FZ_STT_WORKER, { type: "module" });
		worker.onmessage = (ev) => onMsg(ev.data);
		worker.onerror = (e) => { status("The worker crashed: " + (e.message || "unknown error"), true); resetLoad(); };
	}
	function resetLoad() { el.load.disabled = false; el.prog.hidden = true; ready = false; updateRun(); }

	el.load.addEventListener("click", () => {
		if (worker) worker.terminate();
		ready = false; files = {}; updateRun();
		el.load.disabled = true; el.prog.hidden = false; el.bar.style.width = "0"; el.progText.textContent = "";
		status("Downloading the model. It's saved in your browser afterwards, so this only happens once.");
		if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
		startWorker();
		resume = null; recoveries = 0;
		worker.postMessage({ type: "load", base: BASE, variant: variant(), device: el.cpu.checked ? "wasm" : "webgpu" });
	});

	// A WebGPU failure mid-run (seen when a video started playing on the same GPU) leaves the worker's
	// GPU device unusable. Start a fresh worker (the model comes from the browser cache) and carry on
	// from the chunk that failed, keeping the lines so far; the second time, fall back to the CPU.
	let resume = null, recoveries = 0;
	function recover(m) {
		recoveries++;
		const cpu = el.cpu.checked || recoveries > 1 || m.device !== "webgpu";
		resume = m.at;
		status(`The ${m.device === "webgpu" ? "GPU" : "model"} hit an error at ${clock(m.at / 16000)}, so it's restarting` +
			`${cpu && m.device === "webgpu" ? " on the CPU" : ""} and carrying on from there…`);
		worker.terminate();
		ready = false; files = {};
		startWorker();
		worker.postMessage({ type: "load", base: BASE, variant: variant(), device: cpu ? "wasm" : "webgpu" });
	}
	function sendRun(from) {
		const copy = audio.slice(); // keep ours for re-runs; hand the worker its own copy without cloning again
		worker.postMessage({ type: "run", audio: copy, from }, [copy.buffer]);
	}

	function onMsg(m) {
		if (m.type === "progress") {
			files[m.file] = m;
			let loaded = 0, total = 0;
			for (const f of Object.values(files)) { loaded += f.loaded; total += Math.max(f.total, f.loaded); }
			total = Math.max(total, sizes[variant()] || 0);
			const allCached = Object.values(files).every(f => f.cached);
			el.bar.style.width = (total ? 100 * loaded / total : 0).toFixed(1) + "%";
			el.progText.textContent = allCached ? "Loaded from your browser's cache" : `${m.file} · ${fmtMB(loaded)}${total > loaded ? " / " + fmtMB(total) : ""}`;
		} else if (m.type === "status") {
			status(m.text);
		} else if (m.type === "ready" && resume !== null) {
			ready = true; el.prog.hidden = true;
			const from = resume; resume = null;
			if (busy && audio) { status("Transcribing…" + (m.device === "webgpu" ? "" : " (on the CPU now)")); sendRun(from); }
		} else if (m.type === "ready") {
			ready = true; el.load.disabled = false; el.load.textContent = "Reload model"; el.prog.hidden = true;
			status(m.device === "webgpu" ? "Ready, running on your GPU (WebGPU)."
				: "Ready. " + (m.note ? m.note + " " : "Running on your CPU. ") + "Expect it to be slow on long files.");
			updateRun();
		} else if (m.type === "chunk") {
			const pct = m.dur ? Math.min(100, 100 * m.at / m.dur) : 0;
			const el2 = (performance.now() - runT0) / 1000;
			const speed = el2 > 1 && m.at > 0 ? ` · ${(m.at / el2).toFixed(1)}× realtime` : "";
			el.meta.textContent = `${clock(m.at)} / ${clock(m.dur)} (${pct.toFixed(0)}%)${speed}`;
		} else if (m.type === "segment") {
			for (const l of m.lines) addLine(l);
		} else if (m.type === "done") {
			busy = false; el.stop.hidden = true; updateRun();
			const took = (performance.now() - runT0) / 1000;
			const speed = took > 0 ? ` in ${clock(took)} (${(m.dur / took).toFixed(1)}× realtime)` : "";
			el.meta.textContent = `${lines.length} lines${speed}${m.cancelled ? " · stopped" : ""}`;
			status(m.cancelled ? "Stopped." : "Done.");
		} else if (m.type === "error" && m.during === "run" && busy && m.at !== null && recoveries < 2 && !stopping) {
			recover(m);
		} else if (m.type === "error") {
			if (resume !== null && busy) resume = null; // a restart itself failed
			busy = false; el.stop.hidden = true;
			status("Something went wrong: " + m.text, true);
			if (!ready) resetLoad(); else updateRun();
		}
	}

	function addLine(l) {
		lines.push(l);
		el.empty.hidden = true;
		const li = document.createElement("li");
		li.className = "st-line";
		li.dataset.start = l.start;
		li.innerHTML = `<button type="button" class="st-t" tabindex="-1"></button><span class="st-x"></span>`;
		li.firstChild.textContent = clock(l.start);
		li.lastChild.textContent = l.text;
		li.addEventListener("click", () => { if (player) { player.currentTime = l.start; player.play().catch(() => {}); } });
		const follow = el.lines.lastElementChild && isNearBottom();
		el.lines.appendChild(li);
		if (follow && !(player && !player.paused)) li.scrollIntoView({ block: "nearest" });
		el.srt.disabled = el.txt.disabled = false;
	}
	function isNearBottom() {
		const box = el.lines.closest(".w-pane");
		if (document.documentElement.classList.contains("layout-wide") && box) return box.scrollHeight - box.scrollTop - box.clientHeight < 120;
		return true;
	}

	// ---- file in ----
	async function takeFile(f) {
		if (!f) return;
		fileName = f.name.replace(/\.[^.]+$/, "");
		el.dropText.textContent = `${f.name} · decoding…`;
		audio = null; updateRun();
		el.media.hidden = false; el.media.innerHTML = "";
		const isVideo = /^video\//.test(f.type) || /\.(mp4|mkv|webm|mov)$/i.test(f.name);
		player = document.createElement(isVideo ? "video" : "audio");
		player.controls = true; player.preload = "metadata"; player.src = URL.createObjectURL(f);
		el.media.appendChild(player);
		player.addEventListener("timeupdate", highlight);
		const token = ++decodeToken;
		try {
			const pcm = await window.FzSttDecode(f, (p) => {
				if (token === decodeToken) el.dropText.textContent = `${f.name} · decoding… ${Math.round(p * 100)}%`;
			});
			if (token !== decodeToken) return; // another file was chosen meanwhile
			audio = pcm;
			el.dropText.textContent = `${f.name} · ${clock(audio.length / 16000)}`;
		} catch (e) {
			if (token !== decodeToken) return;
			el.dropText.textContent = `${f.name}: the browser couldn't decode its audio (${e.message || e}). Try an M4A, MP3, WAV or a normal MP4.`;
		}
		updateRun();
	}
	let decodeToken = 0;
	el.file.addEventListener("change", () => takeFile(el.file.files[0]));
	["dragenter", "dragover"].forEach(t => el.drop.addEventListener(t, (e) => { e.preventDefault(); el.drop.classList.add("over"); }));
	["dragleave", "drop"].forEach(t => el.drop.addEventListener(t, () => el.drop.classList.remove("over")));
	el.drop.addEventListener("drop", (e) => { e.preventDefault(); takeFile(e.dataTransfer.files[0]); });

	function updateRun() {
		el.run.disabled = !(ready && audio && !busy);
		el.run.textContent = !ready ? "Transcribe (load the model first)" : !audio ? "Transcribe (choose a file)" : "Transcribe";
	}
	el.run.addEventListener("click", () => {
		if (!ready || !audio || busy) return;
		busy = true; lines = []; el.lines.innerHTML = ""; el.empty.hidden = false; activeLi = null;
		el.srt.disabled = el.txt.disabled = true; el.stop.hidden = false; updateRun();
		status("Transcribing…");
		runT0 = performance.now(); recoveries = 0; stopping = false;
		sendRun(0);
	});
	let runT0 = 0, stopping = false;
	el.stop.addEventListener("click", () => {
		stopping = true;
		if (resume !== null) { // mid-restart: nothing is running, so finish here
			resume = null; busy = false; el.stop.hidden = true; updateRun();
			el.meta.textContent = `${lines.length} lines · stopped`; status("Stopped.");
			return;
		}
		if (worker) worker.postMessage({ type: "cancel" });
	});

	function highlight() {
		const t = player.currentTime;
		let found = null;
		for (const li of el.lines.children) { if (+li.dataset.start <= t + 0.05) found = li; else break; }
		if (found === activeLi) return;
		if (activeLi) activeLi.classList.remove("on");
		activeLi = found;
		if (found) { found.classList.add("on"); if (!player.paused) found.scrollIntoView({ block: "center", behavior: "smooth" }); }
	}

	// ---- export ----
	function save(text, name, type) {
		const a = document.createElement("a");
		a.href = URL.createObjectURL(new Blob([text], { type }));
		a.download = name; a.click();
		setTimeout(() => URL.revokeObjectURL(a.href), 5000);
	}
	el.srt.addEventListener("click", () => save(lines.map((l, i) =>
		`${i + 1}\n${clock(l.start, true)} --> ${clock(l.end, true)}\n${l.text}\n`).join("\n"), (fileName || "transcript") + ".ja.srt", "application/x-subrip"));
	el.txt.addEventListener("click", () => save(lines.map(l => l.text).join("\n") + "\n", (fileName || "transcript") + ".ja.txt", "text/plain"));

	updateRun();
})();
