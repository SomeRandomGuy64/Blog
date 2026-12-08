// Turn an audio/video File into 16 kHz mono 16-bit PCM for the transcriber without holding the whole
// decoded soundtrack in memory. decodeAudioData() decodes everything at the source rate first
// (a 3.5 h stereo 44.1 kHz video is ~4.4 GB of floats) and crashes the tab on long files, so
// MP4/M4A/MOV are streamed instead: mp4box.js demuxes the audio track, WebCodecs decodes it, and each
// ~30 s block is resampled with an OfflineAudioContext. Other formats fall back to decodeAudioData.
// window.FzSttDecode(file, onProgress(fraction)) -> Promise<Int16Array>
(function () {
	"use strict";
	const OUT_SR = 16000;
	const MP4BOX = "https://cdn.jsdelivr.net/npm/mp4box@2.6.0/dist/mp4box.all.mjs";
	const READ = 8 << 20; // max bytes per file read

	const gcd = (a, b) => (b ? gcd(b, a % b) : a);

	// Growable Int16 output.
	function sink(estimate) {
		let buf = new Int16Array(Math.max(OUT_SR, Math.ceil(estimate * 1.02))), n = 0;
		return {
			push(f32) {
				if (n + f32.length > buf.length) {
					const b = new Int16Array(Math.ceil((n + f32.length) * 1.25)); b.set(buf.subarray(0, n)); buf = b;
				}
				for (let i = 0; i < f32.length; i++) {
					const v = f32[i] * 32767;
					buf[n++] = v > 32767 ? 32767 : v < -32768 ? -32768 : v;
				}
			},
			done() { return buf.length === n ? buf : buf.slice(0, n); },
		};
	}

	// Streaming resampler: feed mono Float32 at srcRate, get 16 kHz out. Works in blocks that map to a
	// whole number of output samples, with a pre-roll from the previous block so block edges are clean.
	function resampler(srcRate, out) {
		const g = gcd(srcRate, OUT_SR), stepIn = srcRate / g, stepOut = OUT_SR / g;
		const blockIn = stepIn * Math.max(1, Math.round(30 * srcRate / stepIn));
		const preIn = stepIn * Math.ceil(1024 / stepIn), preOut = preIn / stepIn * stepOut;
		let pend = new Float32Array(blockIn + preIn), have = 0, prev = new Float32Array(preIn), total = 0;
		let chain = Promise.resolve();

		async function render(samples, outLen, skip) {
			const ab = new AudioBuffer({ length: samples.length, numberOfChannels: 1, sampleRate: srcRate });
			ab.copyToChannel(samples, 0);
			const ctx = new OfflineAudioContext(1, skip + outLen, OUT_SR);
			const s = ctx.createBufferSource(); s.buffer = ab; s.connect(ctx.destination); s.start();
			const r = (await ctx.startRendering()).getChannelData(0);
			out.push(r.subarray(skip, skip + outLen));
		}
		function block(len, last) {
			const body = pend.slice(0, len);
			const withPre = new Float32Array(preIn + len);
			withPre.set(prev); withPre.set(body, preIn);
			const skip = total === 0 ? 0 : preOut;
			const input = total === 0 ? body : withPre;
			const outLen = last ? Math.round(len * OUT_SR / srcRate) : len / stepIn * stepOut;
			if (len >= preIn) prev = body.slice(len - preIn);
			total += len;
			chain = chain.then(() => render(input, outLen, skip));
		}
		return {
			push(x) {
				let i = 0;
				while (i < x.length) {
					const k = Math.min(x.length - i, blockIn - have);
					pend.set(x.subarray(i, i + k), have); have += k; i += k;
					if (have === blockIn) { block(blockIn, false); have = 0; }
				}
				return chain;
			},
			async end() { if (have) block(have, true); have = 0; await chain; },
			pending: () => chain,
		};
	}

	function isMp4(head) {
		return head.length >= 8 && String.fromCharCode(head[4], head[5], head[6], head[7]) === "ftyp";
	}

	// AAC needs its AudioSpecificConfig (esds descriptor tag 5) as the decoder description.
	function aacDescription(entry) {
		const find = (d) => {
			if (!d) return null;
			if (d.tag === 5 && d.data) return d.data;
			for (const c of d.descs || []) { const r = find(c); if (r) return r; }
			return null;
		};
		return entry && entry.esds && find(entry.esds.esd);
	}

	// Top-level MP4 boxes (type, offset, size) from their headers only.
	async function topBoxes(file) {
		const boxes = [];
		let off = 0;
		while (off + 8 <= file.size && boxes.length < 1000) {
			const h = new DataView(await file.slice(off, off + 16).arrayBuffer());
			let size = h.getUint32(0);
			const type = String.fromCharCode(h.getUint8(4), h.getUint8(5), h.getUint8(6), h.getUint8(7));
			if (size === 1) size = Number(h.getBigUint64(8));
			else if (size === 0) size = file.size - off;
			if (size < 8) break;
			boxes.push({ type, off, size });
			off += size;
		}
		return boxes;
	}

	// Only the index (ftyp + moov) goes through mp4box; the audio samples are then read straight from the
	// file by offset, so memory stays at the decoded 16 kHz output however big the video is.
	async function decodeMp4(file, onProgress) {
		const boxes = await topBoxes(file);
		const moov = boxes.find((x) => x.type === "moov");
		if (!moov) throw new Error("couldn't find the MP4 index (moov)");
		if (boxes.some((x) => x.type === "moof")) throw new Error("fragmented MP4");
		const MP4Box = await import(MP4BOX);
		const mp4 = MP4Box.createFile();
		let info = null, err = null;
		mp4.onReady = (i) => { info = i; };
		mp4.onError = (e) => { err = e; };
		for (const x of boxes.filter((x) => x.type === "ftyp" || x.type === "moov")) {
			const ab = await file.slice(x.off, x.off + x.size).arrayBuffer();
			ab.fileStart = x.off;
			mp4.appendBuffer(ab);
		}
		mp4.flush();
		if (err) throw new Error("MP4 parse error: " + err);
		if (!info) throw new Error("couldn't read the MP4 index");
		const track = info.audioTracks && info.audioTracks[0];
		if (!track) throw new Error("this file has no audio track");
		const trak = mp4.getTrackById(track.id);
		const samples = trak.samples;
		if (!samples || !samples.length) throw new Error("no audio samples in the MP4 index");
		const srcRate = track.audio.sample_rate;
		const config = { codec: track.codec, sampleRate: srcRate, numberOfChannels: track.audio.channel_count };
		const desc = aacDescription(trak.mdia.minf.stbl.stsd.entries[0]);
		if (desc) config.description = desc;
		const sup = await AudioDecoder.isConfigSupported(config).catch(() => ({ supported: false }));
		if (!sup.supported) throw new Error(`the browser can't decode ${track.codec} audio`);

		const out = sink(track.duration / track.timescale * OUT_SR);
		const rs = resampler(srcRate, out);
		let failed = null, mixBuf = new Float32Array(0);
		const decoder = new AudioDecoder({
			output: (ad) => {
				const n = ad.numberOfFrames, ch = ad.numberOfChannels;
				if (mixBuf.length < n) mixBuf = new Float32Array(n);
				const mono = new Float32Array(n);
				for (let c = 0; c < ch; c++) {
					ad.copyTo(mixBuf, { planeIndex: c, format: "f32-planar" });
					for (let i = 0; i < n; i++) mono[i] += mixBuf[i] / ch;
				}
				ad.close();
				rs.push(mono);
			},
			error: (e) => { failed = e; },
		});
		decoder.configure(config);

		// Read runs of samples whose byte span (audio interleaved with video) stays under READ.
		let i = 0;
		while (i < samples.length) {
			if (failed) throw failed;
			const start = samples[i].offset;
			let j = i;
			while (j < samples.length && j - i < 2000 && samples[j].offset + samples[j].size - start <= READ) j++;
			if (j === i) j = i + 1; // a single sample bigger than READ
			const end = samples[j - 1].offset + samples[j - 1].size;
			const bytes = new Uint8Array(await file.slice(start, end).arrayBuffer());
			for (let k = i; k < j; k++) {
				const s = samples[k], o = s.offset - start;
				decoder.decode(new EncodedAudioChunk({
					type: "key", timestamp: Math.round(1e6 * s.cts / s.timescale),
					duration: Math.round(1e6 * s.duration / s.timescale), data: bytes.subarray(o, o + s.size),
				}));
			}
			i = j;
			while (decoder.decodeQueueSize > 500) await new Promise((r) => setTimeout(r, 2));
			await rs.pending();
			onProgress && onProgress(i / samples.length);
		}
		await decoder.flush();
		decoder.close();
		if (failed) throw failed;
		await rs.end();
		return out.done();
	}

	async function decodeWhole(file) {
		const buf = await file.arrayBuffer();
		const b = await new OfflineAudioContext(1, OUT_SR, OUT_SR).decodeAudioData(buf);
		let mono;
		if (b.sampleRate === OUT_SR && b.numberOfChannels === 1) mono = b.getChannelData(0);
		else {
			const ctx = new OfflineAudioContext(1, Math.ceil(b.duration * OUT_SR), OUT_SR);
			const s = ctx.createBufferSource(); s.buffer = b; s.connect(ctx.destination); s.start();
			mono = (await ctx.startRendering()).getChannelData(0);
		}
		const out = sink(mono.length); out.push(mono); return out.done();
	}

	window.FzSttDecode = async function (file, onProgress) {
		const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
		if (isMp4(head) && "AudioDecoder" in window) {
			try { return await decodeMp4(file, onProgress); }
			catch (e) {
				if (file.size > 300e6) throw e; // too big for the fallback anyway
				console.warn("Streaming decode failed, trying decodeAudioData:", e);
			}
		}
		return decodeWhole(file);
	};
})();
