// Mirroring & Chorusing (layouts/tools/mirroring.html): loop a clip, record yourself over it, and
// hear the two lined up. Everything runs here; only a clip report ever leaves the page.
//
// Timing. Clips are scheduled on the AudioContext clock, and mirroring-recorder.js stamps the
// microphone's samples with the same clock, so where the clip was in every recording is known
// exactly. What the clock can't see is the round trip: the clip reaches the ears a little after its
// scheduled time and the voice reaches the page a little after it was spoken. That delay
// (`latency`: estimated from what the browser reports, or measured with clicks) is taken off every
// recording, and the "Move your recording" control (`take.nudge`) goes on top.
//
// YouTube is the exception: its sound stays inside its own frame, so those repeats are only timed
// to within about a tenth of a second and can't be cut, panned, mixed or downloaded.
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var F = window.Fazon, el = F.el, root = $("mr");
  var MAX_TAKE = 600, MAX_FILE = 200e6, FADE = 0.005;

  // ---- saved settings ----
  var KEY = "fz-mirroring";
  var set = { gap: 1, volC: 1, volV: 1, split: false, swap: false, hideDone: false, muteRec: false, latency: null, mic: "" };
  try { Object.assign(set, JSON.parse(localStorage.getItem(KEY)) || {}); } catch (e) { /* defaults */ }
  function save() { try { localStorage.setItem(KEY, JSON.stringify(set)); } catch (e) { /* storage blocked */ } }

  function say(id, text, bad) { var n = $(id); n.textContent = text || ""; n.classList.toggle("err", !!bad); }
  function clamp(x, a, b) { return Math.min(b, Math.max(a, x)); }
  function mmss(t) { t = Math.max(0, Math.floor(t)); var s = t % 60; return Math.floor(t / 60) + ":" + (s < 10 ? "0" : "") + s; }

  // ---- audio graph: clip and voice each have a volume and a side ----
  var ctx = null, clipGain, clipPan, voiceGain, voicePan;
  function audio() {
    if (!ctx) {
      ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: "interactive" });
      clipGain = ctx.createGain(); clipPan = ctx.createStereoPanner();
      voiceGain = ctx.createGain(); voicePan = ctx.createStereoPanner();
      clipGain.connect(clipPan).connect(ctx.destination);
      voiceGain.connect(voicePan).connect(ctx.destination);
    }
    return ctx.state === "running" ? Promise.resolve() : ctx.resume();
  }
  function levels() {
    if (!ctx) return;
    // muted while recording, the clip still runs on the clock, so the take knows where it was
    var both = listen ? $("mrWith").checked : !muted(), side = listen && set.split ? (set.swap ? 1 : -1) : 0;
    clipGain.gain.value = both ? set.volC : 0; clipPan.pan.value = side;
    voiceGain.gain.value = set.volV; voicePan.pan.value = side ? -side : 0;
    if (yt.player && yt.player.setVolume) yt.player.setVolume(muted() ? 0 : clamp(set.volC, 0, 1) * 100);
  }
  function muted() { return !!(rec && rec.on && set.muteRec); }

  // ---- what's loaded ----
  // {kind: "buf", title, ja, sub, clip?, url?, name, orig, buf, undo: []} or
  // {kind: "yt", title, sub, id, start, end}
  var src = null, sel = null, peaks = null, loadSeq = 0;
  function busy() {
    if (!rec) return false;
    say("mrStatus", "Stop recording first.", true);
    return true;
  }
  function loaded(s) {
    stopAll();
    src = s; sel = null; peaks = null; played = 0; reps = 0;
    $("mrEmpty").hidden = true; $("mrWork").hidden = false;
    var t = $("mrTitle"); t.textContent = s.title; if (s.ja) t.lang = "ja"; else t.removeAttribute("lang");
    $("mrSub").textContent = s.sub || "";
    var isYt = s.kind === "yt", clip = !isYt && s.clip;
    $("mrYt").hidden = !isYt; $("mrWave").hidden = isYt; $("mrCut").hidden = isYt;
    document.querySelectorAll(".mr-clips").forEach(function (b) { b.hidden = !clip; });
    $("mrDl").hidden = !clip; $("mrReportBtn").hidden = !clip;
    if (clip) { $("mrDl").href = s.url; $("mrDl").download = s.name + ".mp3"; }
    closeReport(); say("mrStatus", ""); say("mrMsg", ""); paintDone();
    paintEdit(); paintTime(); drawWave();
    play();
  }
  // everything that stops when something else is loaded
  function stopAll() { stopListen(); stopPlay(); }

  // ---- the library: women / men, then a speaker, then a clip ----
  var speakers = [], speaker = null, cache = {};
  var CLIPS = root.dataset.clips;
  var libP = fetch(CLIPS + "clips.json").then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
    .then(function (d) { speakers = d; }, function () { say("mrStatus", "Couldn't load the clip list. Reload the page to try again.", true); });
  function pad3(n) { return ("00" + n).slice(-3); }
  function press(sel, on) { document.querySelectorAll(sel).forEach(function (b) { b.setAttribute("aria-pressed", String(on(b))); }); }
  function pickGroup(g) {
    libP.then(function () {
      press("#mrGroups button", function (b) { return b.dataset.group === g; });
      var box = $("mrSpeakers"); box.textContent = "";
      speakers.filter(function (s) { return s.group === g; }).forEach(function (s) {
        box.appendChild(el("button", { type: "button", class: "mr-btn", "data-speaker": s.id, "aria-pressed": "false", onclick: function () { pickSpeaker(s); } },
          el("span", { lang: "ja", text: s.ja }), "\u00a0" + s.name));
      });
      if (!speaker || speaker.group !== g) {
        speaker = null; $("mrList").hidden = true; $("mrPickNote").textContent = "Now choose a speaker.";
      } else pickSpeaker(speaker);
    });
  }
  function dlIcon() {
    var ns = "http://www.w3.org/2000/svg", s = document.createElementNS(ns, "svg"), p = document.createElementNS(ns, "path");
    s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("aria-hidden", "true");
    p.setAttribute("d", "M12 3v12m-5-5 5 5 5-5M4 20h16"); p.setAttribute("fill", "none"); p.setAttribute("stroke", "currentColor"); p.setAttribute("stroke-width", "2");
    s.appendChild(p); return s;
  }
  function clipName(s, i) { return s.id + "-" + pad3(i + 1) + " " + s.clips[i][0].replace(/[\/\\:*?"<>|]/g, ""); }
  function clipUrl(s, i) { return CLIPS + s.id + "/" + pad3(i + 1) + ".mp3"; }
  function pickSpeaker(s) {
    speaker = s;
    press("#mrSpeakers button", function (b) { return b.dataset.speaker === s.id; });
    var note = $("mrPickNote"); note.textContent = "";
    note.append(el("span", { id: "mrCount" }), " from ", el("a", { href: s.link, target: "_blank", rel: "noopener", text: s.name + "'s YouTube channel" }));
    var list = $("mrList"); list.textContent = "";
    s.clips.forEach(function (c, i) {
      list.appendChild(el("li", null,
        el("button", { type: "button", onclick: function () { pickClip(s, i); } },
          el("span", { class: "n", text: i + 1 }), el("span", { lang: "ja", text: c[0] }), el("span", { class: "r", text: c[1] }), el("span", { class: "d" })),
        el("a", { href: clipUrl(s, i), download: clipName(s, i) + ".mp3", "aria-label": "Download clip " + (i + 1) }, dlIcon())));
    });
    list.hidden = false; list.scrollTop = 0;
    markClip(); paintDone();
  }
  function markClip(scroll) {
    var on = src && src.clip && speaker && src.clip.s === speaker ? src.clip.i : -1;
    $("mrList").querySelectorAll("button").forEach(function (b, i) {
      if (i === on) { b.setAttribute("aria-current", "true"); if (scroll) b.scrollIntoView({ block: "nearest" }); } else b.removeAttribute("aria-current");
    });
  }
  function pickClip(s, i) {
    if (busy()) return;
    var id = clipId(s, i), seq = ++loadSeq, c = s.clips[i], url = clipUrl(s, i);
    audio();
    if (!cache[id]) {
      cache[id] = fetch(url).then(function (r) { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); })
        .then(function (b) { return ctx.decodeAudioData(b); });
      cache[id].catch(function () { delete cache[id]; });
    }
    cache[id].then(function (buf) {
      if (seq !== loadSeq || rec) return;
      loaded({ kind: "buf", title: c[0], ja: true, sub: c[1] + " · " + s.name + " " + (i + 1), clip: { id: id, s: s, i: i }, url: url, name: clipName(s, i), orig: buf, buf: buf, undo: [] });
      markClip(true);
    }, function () { if (seq === loadSeq) say("mrStatus", "Couldn't load that clip. Check your connection and try again.", true); });
  }
  function step(d) {
    if (!src || !src.clip) return;
    var s = src.clip.s, n = s.clips.length, i = src.clip.i, k = 0;
    do i = (i + d + n) % n; while (++k < n && set.hideDone && done[clipId(s, i)]);
    pickClip(s, i);
  }

  // ---- done: the clips a logged-in user has ticked off, kept in their account ----
  var done = {};   // clip id → true
  function clipId(s, i) { return s.id + "-" + pad3(i + 1); }
  function paintDone() {
    var user = me && me.user, on = src && src.clip, isDone = on && done[on.id];
    $("mrDone").hidden = !on || !user; $("mrDoneLogin").hidden = !on || !me || !!user;
    $("mrDone").setAttribute("aria-pressed", String(!!isDone)); $("mrDone").textContent = isDone ? "Done ✓" : "Mark as done";
    if (!speaker) return;
    var n = 0;
    $("mrList").querySelectorAll("li").forEach(function (li, i) {
      var id = clipId(speaker, i), d = !!done[id]; if (d) n++;
      li.classList.toggle("done", d); li.querySelector(".d").textContent = d ? "Done" : "";
      li.hidden = d && set.hideDone && !(on && on.id === id);
    });
    $("mrCount").textContent = user && n ? n + " of " + speaker.clips.length + " clips done," : speaker.clips.length + " clips,";
    $("mrHideWrap").hidden = !user || !n;
  }
  function toggleDone() {
    var c = src && src.clip; if (!c || !me || !me.user) return;
    var id = c.id, want = !done[id], b = $("mrDone");
    if (b.disabled) return;
    b.disabled = true; mark(want); say("mrMsg", "");
    F.api("/v1/clips/done", { method: "POST", body: { clip: id, done: want } }).catch(function (e) {
      mark(!want); say("mrMsg", "Couldn't save that: " + e.message, true);
    }).then(function () { b.disabled = false; });
    function mark(v) { if (v) done[id] = true; else delete done[id]; paintDone(); }
  }

  // ---- your own file ----
  function openFile(f) {
    if (!f || busy()) return;
    if (f.size > MAX_FILE) { say("mrStatus", "That file is too big to open here (the limit is 200 MB).", true); return; }
    var seq = ++loadSeq;
    say("mrStatus", "Opening " + f.name + "…");
    audio();
    f.arrayBuffer().then(function (b) { return ctx.decodeAudioData(b); }).then(function (buf) {
      if (seq !== loadSeq || rec) return;
      loaded({ kind: "buf", title: f.name, sub: "Your file", name: f.name.replace(/\.[^.]*$/, ""), orig: buf, buf: buf, undo: [] });
      markClip();
    }, function () { if (seq === loadSeq) say("mrStatus", "Your browser couldn't read any audio in that file. Try an MP3 or WAV.", true); });
  }

  // ---- looping ----
  // plays: every repeat scheduled so far, {at, len, buf | yt}, times on the audio clock. A recording
  // keeps the ones it overlaps, so listening back repeats exactly what was heard.
  var playing = false, plays = [], nodes = [], nextAt = 0, tick = 0, preview = null;
  var played = 0, runFrom = 0, reps = 0;   // the timer: seconds banked, when this run began, repeats started
  function play() {
    var s = src;
    if (!s) return;
    stopListen(); stopPreview();
    audio().then(function () {
      if (playing || src !== s) return;
      playing = true; levels();
      runFrom = ctx.currentTime;
      if (s.kind === "yt") ytPlay();
      else { nextAt = ctx.currentTime + 0.06; schedule(); tick = setInterval(schedule, 200); }
      paintPlay(); frame();
    });
  }
  function schedule() {
    // far enough ahead that a background tab, whose timers run once a second, never misses a repeat
    while (nextAt < ctx.currentTime + 2.5) {
      var n = ctx.createBufferSource(), p = { at: nextAt, len: src.buf.duration, buf: src.buf };
      n.buffer = src.buf; n.connect(clipGain); n.start(nextAt);
      nodes.push({ n: n, p: p }); plays.push(p);
      nextAt += p.len + set.gap;
    }
    var now = ctx.currentTime;
    nodes = nodes.filter(function (x) { return x.p.at + x.p.len > now; });
    countReps();   // before they're dropped: a background tab doesn't repaint
    if (!rec) plays = plays.filter(function (x) { return x.at + x.len > now; });
  }
  // drop repeats that haven't started; `cut` also silences the one playing now
  function unschedule(cut) {
    var now = ctx.currentTime;
    nodes = nodes.filter(function (x) {
      if (x.p.at <= now && !cut) return true;
      try { x.n.stop(); } catch (e) { /* not started */ }
      if (x.p.at <= now) x.p.len = Math.min(x.p.len, now - x.p.at);
      return false;
    });
    plays = plays.filter(function (p) { return p.at <= now; });
  }
  // the gap or the clip changed while playing: redo what's to come
  function reschedule(cut) {
    if (!playing || src.kind !== "buf") return;
    unschedule(cut);
    var last = cut ? null : nodes[nodes.length - 1], lastP = plays[plays.length - 1], now = ctx.currentTime + 0.03;
    nextAt = cut ? now : Math.max(now, last ? last.p.at + last.p.len + set.gap : lastP ? lastP.at + lastP.len + set.gap : now);
    schedule();
  }
  function stopPlay() {
    stopPreview();
    if (!playing) return;
    playing = false; played += ctx.currentTime - runFrom;
    clearInterval(tick);
    if (src.kind === "yt") ytStop(); else { reps += startedReps(); unschedule(true); repBase = 0; }
    paintPlay(); paintTime(); drawWave();
  }
  // repeats begun in this run
  var repBase = 0;
  function startedReps() { return repBase + plays.filter(function (p) { return !p.counted && p.at <= ctx.currentTime && (p.counted = true); }).length; }
  function countReps() { repBase = startedReps(); return reps + repBase; }
  function paintPlay() {
    var b = $("mrPlay"); b.textContent = playing ? "Stop" : "Play"; b.classList.toggle("on", playing);
  }
  function paintTime() {
    $("mrTime").textContent = mmss(played + (playing ? ctx.currentTime - runFrom : 0));
    var n = playing && src.kind === "buf" ? countReps() : reps;
    $("mrReps").textContent = n + (n === 1 ? " repeat" : " repeats");
  }
  function resetTime() { played = 0; reps = 0; repBase = 0; if (playing) runFrom = ctx.currentTime; paintTime(); }

  var raf = 0;
  function frame() {
    cancelAnimationFrame(raf);
    if (playing) { paintTime(); if (src.kind === "buf") drawWave(); }
    if (rec) paintRec();
    if (listen) { if (listenPos() >= listen.end) stopListen(true); else { follow(); drawMix(); } }
    if (playing || rec || listen) raf = requestAnimationFrame(frame);
  }
  // rAF stops in a background tab: keep the recording limit and the end of a listen-back honest
  setInterval(function () {
    if (rec && rec.on && ctx.currentTime - rec.from > MAX_TAKE) stopRec("Stopped at " + MAX_TAKE / 60 + " minutes, the longest a recording can be.");
    if (document.hidden && listen && listenPos() >= listen.end) stopListen(true);
  }, 500);

  // ---- YouTube ----
  var yt = { player: null, api: null, ready: null, timer: 0, state: "", p: null, resume: 0 };
  function ytId(u) {
    u = (u || "").trim();
    if (/^[\w-]{11}$/.test(u)) return u;
    try {
      var x = new URL(/^https?:/i.test(u) ? u : "https://" + u), m;
      if (/(^|\.)youtu\.be$/.test(x.hostname)) m = x.pathname.match(/^\/([\w-]{11})/);
      else if (/(^|\.)youtube(-nocookie)?\.com$/.test(x.hostname)) m = /^[\w-]{11}$/.test(x.searchParams.get("v") || "") ? [0, x.searchParams.get("v")] : x.pathname.match(/\/(?:embed|live|shorts|v)\/([\w-]{11})/);
      return m ? m[1] : null;
    } catch (e) { return null; }
  }
  // "1:23.5", "1:02:03", "83.5", "1m23s" → seconds, or null
  function parseTime(v) {
    v = String(v || "").trim().toLowerCase();
    var m = v.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s?)?$/);
    if (v && m) return (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0);
    if (!/^\d+(:\d{1,2}){1,2}(\.\d+)?$/.test(v)) return null;
    return v.split(":").reduce(function (t, x) { return t * 60 + +x; }, 0);
  }
  function fmtTime(t) { var s = Math.round((t % 60) * 100) / 100; return Math.floor(t / 60) + ":" + (s < 10 ? "0" : "") + s; }
  function loadApi() {
    if (window.YT && window.YT.Player) return Promise.resolve();
    if (!yt.api) yt.api = new Promise(function (res, rej) {
      var prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = function () { if (prev) prev(); res(); };
      var s = el("script", { src: "https://www.youtube.com/iframe_api" });
      s.onerror = function () { yt.api = null; s.remove(); rej(new Error("Couldn't reach YouTube.")); };
      document.head.appendChild(s);
    });
    return yt.api;
  }
  function ytPlayer(id) {
    return loadApi().then(function () {
      if (yt.player) { yt.player.cueVideoById(id); return; }
      if (!yt.ready) yt.ready = new Promise(function (res) {
        var d = el("div"); $("mrYt").appendChild(d);
        var p = new window.YT.Player(d, {
          width: "100%", height: "100%", videoId: id, host: "https://www.youtube-nocookie.com", playerVars: { playsinline: 1, rel: 0 },
          events: {
            onReady: function () { yt.player = p; res(); },
            onError: function (e) {
              stopAll();
              say("mrMsg", e.data === 101 || e.data === 150 ? "This video's owner doesn't let it play on other sites." : "YouTube couldn't play that video.", true);
            }
          }
        });
      });
      return yt.ready.then(function () { if (yt.player.getVideoData().video_id !== id) yt.player.cueVideoById(id); });
    });
  }
  function openYt() {
    if (busy()) return;
    var id = ytId($("mrYtUrl").value), a = parseTime($("mrYtStart").value), b = parseTime($("mrYtEnd").value);
    if (!id) { say("mrStatus", "That doesn't look like a YouTube link.", true); $("mrYtUrl").focus(); return; }
    if (a === null || b === null) { say("mrStatus", "Give both times, like 1:23.5 or 83.5.", true); $(a === null ? "mrYtStart" : "mrYtEnd").focus(); return; }
    if (b - a < 0.3) { say("mrStatus", "The end has to be after the start.", true); $("mrYtEnd").focus(); return; }
    var seq = ++loadSeq;
    say("mrStatus", "Loading the video…");
    audio(); $("mrYt").hidden = false; $("mrEmpty").hidden = true; $("mrWork").hidden = false;
    if (src && src.kind === "yt" && src.id === id && yt.player) { ytGo(); return; }
    stopAll();
    ytPlayer(id).then(ytGo, function (e) { if (seq === loadSeq) say("mrStatus", e.message, true); });
    function ytGo() {
      if (seq !== loadSeq || rec) return;
      var d = yt.player.getVideoData && yt.player.getVideoData();
      loaded({ kind: "yt", title: (d && d.title) || "YouTube video", sub: fmtTime(a) + " to " + fmtTime(b), id: id, start: a, end: b });
      markClip();
    }
  }
  function ytPlay() { yt.state = "seek"; ytSeek(src.start); yt.timer = setInterval(ytTick, 25); }
  function ytSeek(t) { yt.player.seekTo(t, true); yt.player.playVideo(); yt.asked = ctx.currentTime; }
  function ytTick() {
    var now = ctx.currentTime, t = yt.player.getCurrentTime(), on = yt.player.getPlayerState() === 1;
    if (yt.state === "seek") {
      if (on && t > src.start - 0.3 && t < src.end) {   // running: work out when it passed the start
        yt.state = "on"; reps++;
        yt.p = { at: now - Math.max(0, t - src.start), len: src.end - src.start, yt: src };
        plays.push(yt.p);
      }
    } else if (yt.state === "on") {
      if (t >= src.end - 0.02 || (on && t < src.start - 1)) {
        yt.player.pauseVideo(); yt.p.len = Math.min(yt.p.len, now - yt.p.at);
        yt.state = "gap"; yt.resume = now + set.gap;
      }
    } else if (now >= yt.resume) { yt.state = "seek"; ytSeek(src.start); }
    if (!rec) plays = plays.filter(function (p) { return p.at + p.len > now; });
  }
  function ytStop() {
    clearInterval(yt.timer); yt.player.pauseVideo();
    if (yt.state === "on") yt.p.len = Math.min(yt.p.len, ctx.currentTime - yt.p.at);
    yt.state = "";
  }

  // ---- recording ----
  var rec = null, take = null;
  function openMic() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.AudioWorkletNode)
      return Promise.reject(new Error("This browser can't record here."));
    // the browser's call-style processing would delay and thin out the voice, and duck it under the clip
    var c = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 };
    if (set.mic) c.deviceId = { ideal: set.mic };
    return audio().then(function () { return navigator.mediaDevices.getUserMedia({ audio: c }); }).then(function (stream) {
      listMics();
      if (!ctx.recorder) ctx.recorder = ctx.audioWorklet.addModule(root.dataset.worklet);
      return ctx.recorder.then(function () { return stream; }, function (e) { ctx.recorder = null; stopStream(stream); throw e; });
    }, function (e) {
      throw new Error(e.name === "NotAllowedError" ? "The microphone is blocked. Allow it for this site in your browser, then try again."
        : e.name === "NotFoundError" ? "No microphone found." : "Couldn't open the microphone (" + (e.message || e.name) + ").");
    });
  }
  function stopStream(s) { s.getTracks().forEach(function (t) { t.stop(); }); }
  // start capturing; resolves to a capture whose stop() resolves to {from, data, inLat}
  function capture(stream) {
    var node = new AudioWorkletNode(ctx, "mirror-recorder", { channelCount: 1, channelCountMode: "explicit" });
    var input = ctx.createMediaStreamSource(stream), mute = ctx.createGain(), blocks = [];
    mute.gain.value = 0; input.connect(node).connect(mute).connect(ctx.destination);
    var done, ended = new Promise(function (r) { done = r; });
    var cap = { level: 0, blocks: blocks, lost: null, stop: function () {
      var tr = stream.getAudioTracks()[0], inLat = (tr && tr.getSettings && tr.getSettings().latency) || 0.01;
      node.port.postMessage("stop"); setTimeout(done, 600);
      return ended.then(function () {
        input.disconnect(); node.disconnect(); mute.disconnect(); stopStream(stream);
        if (!blocks.length) return null;
        var from = blocks[0].at, last = blocks[blocks.length - 1], data = new Float32Array(last.at + last.data.length - from);
        blocks.forEach(function (b) { data.set(b.data, b.at - from); });
        return { from: from / ctx.sampleRate, data: data, inLat: inLat };
      });
    } };
    node.port.onmessage = function (e) {
      if (e.data.end) { done(); return; }
      blocks.push(e.data);
      var m = 0, d = e.data.data; for (var i = 0; i < d.length; i++) m = Math.max(m, Math.abs(d[i]));
      cap.level = m;
    };
    stream.getAudioTracks()[0].addEventListener("ended", function () { if (cap.lost) cap.lost(); });
    return cap;
  }
  function startRec() {
    if (rec || !src) return;
    stopListen(); say("mrMsg", "");
    var r = rec = { on: false, from: 0 };
    paintRecBtn();
    openMic().then(function (stream) {
      if (rec !== r) { stopStream(stream); return; }
      r.cap = capture(stream); r.on = true; r.from = ctx.currentTime;
      r.cap.lost = function () { if (rec === r) stopRec("The microphone was disconnected."); };
      paintRecBtn(); frame();
      if (set.muteRec && !playing) { r.ran = true; play(); }   // silent, so the line on the waveform is the cue
    }).catch(function (e) { if (rec === r) { rec = null; paintRecBtn(); say("mrMsg", e.message, true); } });
  }
  function stopRec(why) {
    var r = rec; if (!r) return;
    if (!r.on) { rec = null; paintRecBtn(); return; }   // still waiting for the microphone
    if (r.stopping) return; r.stopping = true;
    var outLat = ctx.outputLatency || ctx.baseLatency || 0;
    r.cap.stop().then(function (got) {
      if (r.ran) stopPlay();   // before the sound comes back
      rec = null; paintRecBtn(); say("mrMsg", why || "");
      if (!got) { say("mrMsg", "Nothing came through from the microphone.", true); return; }
      var end = got.from + got.data.length / ctx.sampleRate;
      var heard = plays.filter(function (p) { return p.at + p.len > got.from && p.at < end; }).map(function (p) {
        return { at: p.at - got.from, len: Math.min(p.len, end - p.at), buf: p.buf, yt: p.yt };
      });
      if (!heard.length && src.kind === "buf")   // recorded without the clip: line it up from the top
        for (var t = 0; t < end - got.from; t += src.buf.duration + set.gap) heard.push({ at: t, len: src.buf.duration, buf: src.buf });
      var buf = ctx.createBuffer(1, got.data.length, ctx.sampleRate); buf.copyToChannel(got.data, 0);
      var peak = got.data.reduce(function (m, x) { return Math.max(m, Math.abs(x)); }, 0);
      take = { buf: buf, plays: heard, est: outLat + got.inLat, nudge: 0, name: src.name || src.title, isYt: heard.some(function (p) { return p.yt; }), pos: 0, peaks: peaksOf(buf, 200) };
      $("mrTake").hidden = false;
      setNudge(0); view = 0; paintTake(); paintLat();
      say("mrTakeMsg", peak < 0.003 ? "That recording is almost silent. Check that the right microphone is chosen below." : "", true);
    });
  }
  function paintRecBtn() {
    var b = $("mrRec"); b.classList.toggle("on", !!rec);
    b.textContent = !rec ? "Record" : rec.on ? "Stop recording" : "Waiting for mic";
    levels();
  }
  function paintRec() {
    if (!rec.on || rec.stopping) return;
    var n = Math.min(12, Math.round(Math.sqrt(rec.cap.level) * 14));
    say("mrMsg", (muted() ? "Recording, clip muted " : "Recording ") + mmss(ctx.currentTime - rec.from) + "  " + "▮".repeat(n) + "▯".repeat(12 - n));
  }
  function listMics() {
    navigator.mediaDevices.enumerateDevices().then(function (d) {
      d = d.filter(function (x) { return x.kind === "audioinput" && x.deviceId; });
      var s = $("mrMic"); s.textContent = "";
      s.appendChild(el("option", { value: "", text: "Browser's default" }));
      d.forEach(function (x, i) { if (x.deviceId !== "default") s.appendChild(el("option", { value: x.deviceId, text: x.label || "Microphone " + (i + 1) })); });
      s.value = set.mic; if (s.selectedIndex < 0) s.value = "";
      $("mrMicWrap").hidden = !d.length;
    }, function () {});
  }

  // ---- the round-trip delay ----
  function latency() { return set.latency !== null ? set.latency : take ? take.est : 0; }
  function paintLat() {
    var ms = Math.round(latency() * 1000);
    $("mrLatNote").textContent = set.latency !== null ? "Your recordings are moved " + ms + " ms earlier, the delay you measured."
      : take ? "Your recordings are moved " + ms + " ms earlier, the delay your browser reports. Bluetooth headphones often add more than it says."
      : "Recordings are moved earlier to make up for the delay your speakers and mic add.";
    $("mrLatAuto").hidden = set.latency === null;
  }
  function latChanged() { save(); paintLat(); if (take) { relisten(); drawMix(); } }
  function measure() {
    if (busy()) return;
    stopAll();
    var btn = $("mrMeasure"); btn.disabled = true; say("mrLatMsg", "Listening for the clicks…");
    openMic().then(function (stream) {
      var cap = capture(stream), sr = ctx.sampleRate, click = ctx.createBuffer(1, Math.round(sr * 0.004), sr), d = click.getChannelData(0), at = [];
      for (var i = 0; i < d.length; i++) d[i] = Math.sin(2 * Math.PI * 2500 * i / sr) * (1 - i / d.length);
      for (var k = 0; k < 5; k++) {
        var n = ctx.createBufferSource(); n.buffer = click; n.connect(ctx.destination);
        at.push(ctx.currentTime + 0.6 + k * 0.7); n.start(at[k]);
      }
      return new Promise(function (r) { setTimeout(r, 4300); }).then(cap.stop).then(function (got) {
        if (!got) throw new Error("Nothing came through from the microphone.");
        // each click: the loudest sample after it, against the noise just before it
        var lags = [];
        at.forEach(function (t) {
          var a = Math.round((t - got.from) * sr), noise = 0, top = 0, where = 0, j;
          for (j = Math.max(0, a - sr * 0.1 | 0); j < a; j++) noise = Math.max(noise, Math.abs(got.data[j] || 0));
          for (j = a; j < a + sr * 0.6; j++) { var v = Math.abs(got.data[j] || 0); if (v > top) { top = v; where = j; } }
          if (top > 0.004 && top > noise * 4) {
            for (j = a; j < where && Math.abs(got.data[j]) < top * 0.4; j++) { /* the click's front edge */ }
            lags.push((j - a) / sr);
          }
        });
        lags.sort(function (x, y) { return x - y; });
        var mid = lags[lags.length >> 1], good = lags.filter(function (x) { return Math.abs(x - mid) < 0.008; });
        if (good.length < 3) throw new Error("The mic didn't hear the clicks clearly. Turn the volume up, hold the headphones right against the mic and try again.");
        set.latency = mid; latChanged();
        say("mrLatMsg", "Measured " + Math.round(mid * 1000) + " ms.");
      });
    }).catch(function (e) { say("mrLatMsg", e.message, true); }).then(function () { btn.disabled = false; });
  }

  // ---- listening back ----
  // The take's timeline is the recording's own, 0 = its first sample. The clip sits where it was
  // scheduled; the voice starts at shift() (negative = its first moments fall before 0).
  var listen = null;
  function shift() { return take.nudge / 1000 - latency(); }
  function takeEnd() { return Math.max(0.1, take.buf.duration + Math.max(0, shift())); }
  function listenPos() { return listen.from + Math.max(0, ctx.currentTime - listen.t0); }
  function startListen(from) {
    if (!take || rec) return;
    stopListen(); stopPlay();
    var tk = take;
    audio().then(function () {
      if (listen || tk !== take) return;
      var end = takeEnd(); if (!(from >= 0 && from < end - 0.05)) from = 0;
      listen = { t0: ctx.currentTime + 0.08, from: from, end: end, nodes: [] };
      levels();
      part(take.buf, shift(), take.buf.duration, voiceGain);
      take.plays.forEach(function (p) { if (p.buf) part(p.buf, p.at, p.len, clipGain); });
      if (take.isYt) listen.timer = setInterval(ytFollow, 30);
      paintTake(); frame();
      function part(buf, at, len, to) {
        var skip = Math.max(0, from - at); if (skip >= len) return;
        var n = ctx.createBufferSource(); n.buffer = buf; n.connect(to);
        n.start(listen.t0 + Math.max(0, at - from), skip, len - skip); listen.nodes.push(n);
      }
    });
  }
  // a YouTube take: steer the video to where it was, as closely as the player allows
  function ytFollow() {
    var pos = listenPos(), p = $("mrWith").checked && take.plays.find(function (x) { return x.yt && x.at <= pos + 0.12 && pos < x.at + x.len; });
    if (!yt.player || !src || src.kind !== "yt") return;
    if (p && p.yt.id === src.id) { if (listen.p !== p) { listen.p = p; ytSeek(p.yt.start + Math.max(0, pos - p.at)); } }
    else if (listen.p) { listen.p = null; yt.player.pauseVideo(); }
  }
  function stopListen(finished) {
    if (!listen) return;
    var l = listen; take.pos = finished ? 0 : listenPos(); listen = null;
    l.nodes.forEach(function (n) { try { n.stop(); } catch (e) { /* done */ } });
    if (l.timer) { clearInterval(l.timer); if (yt.player) yt.player.pauseVideo(); }
    levels(); paintTake();
  }
  function relisten() { if (listen) { var p = listenPos(); startListen(p); } }
  function paintTake() {
    if (!take) return;
    $("mrListen").textContent = listen ? "Stop" : "Listen back"; $("mrListen").classList.toggle("on", !!listen);
    $("mrDur").textContent = "of " + mmss(take.buf.duration);
    var L = $("mrEarL"), R = $("mrEarR"), sw = $("mrSwap"); sw.hidden = !set.split || take.isYt;
    L.textContent = set.swap ? "You" : "Clip"; R.textContent = set.swap ? "Clip" : "You";
    L.classList.toggle("you", set.swap); R.classList.toggle("you", !set.swap);
    sw.title = "Swap ears"; sw.setAttribute("aria-label", "Swap ears. Now " + (set.swap ? "you're in the left ear and the clip is in the right" : "the clip is in the left ear and you're in the right"));
    $("mrSplit").disabled = take.isYt; $("mrSplit").checked = set.split && !take.isYt;
    $("mrDlMix").disabled = take.isYt; $("mrDlMix").title = take.isYt ? "YouTube's sound can't be saved from here" : "";
    drawMix();
  }
  function setNudge(ms) {
    take.nudge = clamp(Math.round(ms) || 0, -3000, 3000);
    $("mrNudge").value = take.nudge; if (document.activeElement !== $("mrNudgeN")) $("mrNudgeN").value = take.nudge;
    drawMix();
  }

  // ---- saving ----
  function download(blob, name) {
    var u = URL.createObjectURL(blob), a = el("a", { download: name }); a.href = u;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(u); }, 60000);
  }
  // fill(block, start) writes interleaved floats for the frames from `start`
  function wav(frames, ch, rate, fill) {
    var h = new DataView(new ArrayBuffer(44)), bytes = frames * ch * 2, out = new Int16Array(frames * ch), N = 65536;
    var str = function (o, s) { for (var i = 0; i < s.length; i++) h.setUint8(o + i, s.charCodeAt(i)); };
    str(0, "RIFF"); h.setUint32(4, 36 + bytes, true); str(8, "WAVEfmt "); h.setUint32(16, 16, true); h.setUint16(20, 1, true); h.setUint16(22, ch, true);
    h.setUint32(24, rate, true); h.setUint32(28, rate * ch * 2, true); h.setUint16(32, ch * 2, true); h.setUint16(34, 16, true); str(36, "data"); h.setUint32(40, bytes, true);
    for (var s = 0; s < frames; s += N) {
      var b = new Float32Array(Math.min(N, frames - s) * ch); fill(b, s);
      for (var i = 0; i < b.length; i++) out[s * ch + i] = clamp(b[i], -1, 1) * 32767;
    }
    return new Blob([h, out], { type: "audio/wav" });
  }
  function bufWav(buf, gain) {
    var c = []; for (var i = 0; i < buf.numberOfChannels; i++) c.push(buf.getChannelData(i));
    return wav(buf.length, c.length, buf.sampleRate, function (b, s) {
      for (var i = 0; i < b.length; i++) b[i] = c[i % c.length][s + (i / c.length | 0)] * gain;
    });
  }
  // what listening back with the clip sounds like now: same positions, volumes and sides
  function mixWav() {
    var sr = take.buf.sampleRate, parts = [], side = set.split ? (set.swap ? 1 : -1) : 0;
    var add = function (buf, at, len, gain, pan) {
      var L = buf.getChannelData(0), R = buf.numberOfChannels > 1 ? buf.getChannelData(1) : null;
      parts.push({ a: Math.round(at * sr), n: Math.min(buf.length, Math.round(len * sr)), L: L, R: R, g: gain, pan: pan });
    };
    add(take.buf, shift(), take.buf.duration, set.volV, -side);
    take.plays.forEach(function (p) { if (p.buf) add(p.buf, p.at, p.len, set.volC, side); });
    return wav(Math.ceil(takeEnd() * sr), 2, sr, function (b, s) {
      parts.forEach(function (p) {
        for (var i = Math.max(0, p.a - s), e = Math.min(b.length / 2, p.a + p.n - s); i < e; i++) {
          var k = s + i - p.a, l = p.L[k], r = p.R ? p.R[k] : l;
          // the panner's own sums: hard to one side puts both channels there; mono in the middle is 3 dB down
          if (p.pan) b[2 * i + (p.pan > 0 ? 1 : 0)] += (p.R ? l + r : l) * p.g;
          else { var g = p.R ? p.g : p.g * Math.SQRT1_2; b[2 * i] += l * g; b[2 * i + 1] += r * g; }
        }
      });
    });
  }

  // ---- cutting ----
  function slice(buf, keep) {   // keep: [[from, to], …] in samples, joined with short fades
    var n = keep.reduce(function (t, k) { return t + k[1] - k[0]; }, 0), out = ctx.createBuffer(buf.numberOfChannels, n, buf.sampleRate), f = Math.round(FADE * buf.sampleRate);
    for (var c = 0; c < buf.numberOfChannels; c++) {
      var a = buf.getChannelData(c), b = out.getChannelData(c), o = 0;
      keep.forEach(function (k) {
        var len = k[1] - k[0], i, m = Math.min(f, len >> 1);
        b.set(a.subarray(k[0], k[1]), o);
        for (i = 0; i < m; i++) { if (k[0] > 0) b[o + i] *= i / m; if (k[1] < buf.length) b[o + len - 1 - i] *= i / m; }
        o += len;
      });
    }
    return out;
  }
  function edit(only) {
    if (!sel || !src || src.kind !== "buf") return;
    var b = src.buf, a = Math.round(sel[0] * b.sampleRate), z = Math.min(b.length, Math.round(sel[1] * b.sampleRate));
    var keep = (only ? [[a, z]] : [[0, a], [z, b.length]]).filter(function (k) { return k[1] > k[0]; });
    if (keep.reduce(function (t, k) { return t + k[1] - k[0]; }, 0) < 0.1 * b.sampleRate) { say("mrMsg", "That would leave almost nothing. Select a smaller part.", true); return; }
    src.undo.push(b); swapBuf(slice(b, keep));
  }
  function swapBuf(b) {
    stopPreview(); src.buf = b; sel = null; peaks = null; say("mrMsg", "");
    reschedule(true); paintEdit(); drawWave();
  }
  function paintEdit() {
    if (!src || src.kind !== "buf") { $("mrDlEdit").hidden = true; return; }
    var d = src.buf.duration, a = $("mrSelA"), b = $("mrSelB");
    a.max = b.max = d.toFixed(2);
    if (document.activeElement !== a) a.value = sel ? sel[0].toFixed(2) : "";
    if (document.activeElement !== b) b.value = sel ? sel[1].toFixed(2) : "";
    ["mrSelPlay", "mrCutOut", "mrKeep"].forEach(function (i) { $(i).disabled = !sel; });
    $("mrUndo").disabled = !src.undo.length; $("mrReset").disabled = src.buf === src.orig;
    $("mrDlEdit").hidden = src.buf === src.orig;
  }
  function stopPreview() { if (preview) { try { preview.stop(); } catch (e) { /* done */ } preview = null; } }
  function hearSel() {
    if (!sel) return;
    stopListen(); stopPlay();
    var s = sel, b = src.buf;
    audio().then(function () { stopPreview(); levels(); preview = ctx.createBufferSource(); preview.buffer = b; preview.connect(clipGain); preview.start(0, s[0], s[1] - s[0]); });
  }

  // ---- drawing ----
  function peaksOf(buf, perSec) {   // loudest sample per step
    var step = Math.max(1, Math.floor(buf.sampleRate / perSec)), d = buf.getChannelData(0), out = new Float32Array(Math.ceil(d.length / step));
    for (var i = 0; i < d.length; i++) { var v = Math.abs(d[i]), k = i / step | 0; if (v > out[k]) out[k] = v; }
    out.perSec = buf.sampleRate / step; out.max = out.reduce(function (m, x) { return Math.max(m, x); }, 0.01);
    return out;
  }
  var colors = null;
  function col() {
    if (!colors) { var s = getComputedStyle(document.body), v = function (n) { return s.getPropertyValue(n).trim(); }; colors = { a: v("--fz-accent"), m: v("--fz-muted"), t: v("--text-color") || s.color, soft: v("--fz-accent-soft"), line: v("--fz-line") }; }
    return colors;
  }
  function canvas(id) {
    var c = $(id), w = c.clientWidth, h = c.clientHeight, r = window.devicePixelRatio || 1;
    if (!w) return null;
    if (c.width !== Math.round(w * r) || c.height !== Math.round(h * r)) { c.width = Math.round(w * r); c.height = Math.round(h * r); }
    var g = c.getContext("2d"); g.setTransform(r, 0, 0, r, 0, 0); g.clearRect(0, 0, w, h);
    return { g: g, w: w, h: h };
  }
  // one waveform: `pk` placed at x0 with `pps` pixels a second, centred on y
  function bars(k, pk, x0, pps, len, y, half, color) {
    k.g.fillStyle = color;
    for (var x = Math.max(0, Math.floor(x0)), e = Math.min(k.w, x0 + len * pps); x < e; x++) {
      var a = Math.max(0, Math.floor((x - x0) / pps * pk.perSec)), b = Math.max(a + 1, Math.floor((x + 1 - x0) / pps * pk.perSec)), v = 0;
      for (var i = a; i < b && i < pk.length; i++) if (pk[i] > v) v = pk[i];
      var p = Math.max(0.5, v / pk.max * half); k.g.fillRect(x, y - p, 1, 2 * p);
    }
  }
  function clipPeaks(b) { return b.mrPeaks || (b.mrPeaks = peaksOf(b, b.duration > 60 ? 100 : 1000)); }
  function drawWave() {
    if (!src || src.kind !== "buf") return;
    var k = canvas("mrWave"); if (!k) return;
    var d = src.buf.duration, pps = k.w / d;
    if (sel) { k.g.fillStyle = col().soft; k.g.fillRect(sel[0] * pps, 0, (sel[1] - sel[0]) * pps, k.h); }
    bars(k, clipPeaks(src.buf), 0, pps, d, k.h / 2, k.h / 2 - 8, col().a);
    if (sel) { k.g.fillStyle = col().t; k.g.fillRect(sel[0] * pps - 1, 0, 2, k.h); k.g.fillRect(sel[1] * pps - 1, 0, 2, k.h); }
    if (playing) {
      var now = ctx.currentTime - (ctx.outputLatency || 0), p = nodes.find(function (x) { return x.p.at <= now && now < x.p.at + x.p.len; });
      if (p) { k.g.fillStyle = col().t; k.g.fillRect((now - p.p.at) * pps, 0, 2, k.h); }
    }
  }
  var view = 0, LABEL = 18;
  function span() {   // seconds on screen: about two repeats
    var p = take.plays, one = p.length > 1 ? p[1].at - p[0].at : p.length ? p[0].len + 1 : 5;
    return clamp(one * 2, 3, 20);
  }
  function drawMix() {
    if (!take || $("mrTake").hidden) return;
    var k = canvas("mrMix"); if (!k) return;
    var w = span(), end = takeEnd(), most = Math.max(0, end - w); view = clamp(view, 0, most);
    var pps = k.w / w, mid = k.h / 2, pos = listen ? listenPos() : take.pos || 0, s = $("mrScroll");
    s.max = most; s.hidden = most <= 0; if (document.activeElement !== s || listen) s.value = view;
    take.plays.forEach(function (p) {
      var x = (p.at - view) * pps; if (x > k.w || x + p.len * pps < 0) return;
      if (p.buf) bars(k, clipPeaks(p.buf), x, pps, p.len, LABEL + (mid - LABEL) / 2, (mid - LABEL) / 2 - 3, col().m);
      else { k.g.fillStyle = col().line; k.g.fillRect(x, LABEL + 6, p.len * pps, mid - LABEL - 12); }
    });
    bars(k, take.peaks, (shift() - view) * pps, pps, take.buf.duration, mid + LABEL + (mid - LABEL) / 2, (mid - LABEL) / 2 - 3, col().a);
    k.g.fillStyle = col().line; k.g.fillRect(0, mid, k.w, 1);
    k.g.fillStyle = col().t; k.g.font = "12px " + getComputedStyle(document.body).fontFamily;
    k.g.fillText("Clip", 6, 13); k.g.fillText("You", 6, mid + 14);
    k.g.fillRect((pos - view) * pps - 1, 0, 2, k.h);
    $("mrPos").textContent = mmss(pos);
  }
  function follow() { var p = listenPos(), w = span(); if (p < view || p > view + w * 0.95) view = p - w * 0.05; }

  // ---- pointer: select on the clip, seek or drag on the recording ----
  function at(c, e) { var r = c.getBoundingClientRect(); return { x: clamp((e.clientX - r.left) / r.width, 0, 1), y: (e.clientY - r.top) / r.height }; }
  function drag(id, down) {
    var c = $(id), d = null;
    c.addEventListener("pointerdown", function (e) { if (e.button) return; d = down(at(c, e)); if (d) c.setPointerCapture(e.pointerId); });
    c.addEventListener("pointermove", function (e) { if (d) d.move(at(c, e)); });
    ["pointerup", "pointercancel"].forEach(function (n) { c.addEventListener(n, function () { if (d) { var x = d; d = null; x.up(); } }); });
  }
  drag("mrWave", function (p) {
    if (!src || src.kind !== "buf") return null;
    var d = src.buf.duration, a = p.x * d, moved = false, near = 8 / $("mrWave").clientWidth * d;
    if (sel && Math.abs(a - sel[0]) < near) a = sel[1]; else if (sel && Math.abs(a - sel[1]) < near) a = sel[0];   // grab an edge
    return {
      move: function (q) { var b = q.x * d; if (!moved && Math.abs(b - p.x * d) < near / 3) return; moved = true; sel = b < a ? [b, a] : [a, b]; if (sel[1] - sel[0] < 0.01) sel = null; paintEdit(); drawWave(); },
      up: function () { if (moved) $("mrCut").open = true; else { sel = null; paintEdit(); drawWave(); } }
    };
  });
  drag("mrMix", function (p) {
    if (!take) return null;
    var w = span(), from = take.nudge, moved = false, voice = p.y > 0.5;
    return {
      move: function (q) { if (!moved && Math.abs(q.x - p.x) * $("mrMix").clientWidth < 4) return; moved = true; if (voice) setNudge(from + (q.x - p.x) * w * 1000); },
      up: function () {
        if (moved) { if (voice) relisten(); return; }
        var t = clamp(view + p.x * w, 0, takeEnd());
        if (listen) startListen(t); else { take.pos = t; drawMix(); }
      }
    };
  });

  // ---- reports ----
  var ANON = "fz-clip-report-anon", me = null, sent = null;
  try { $("mrRepAnon").checked = localStorage.getItem(ANON) === "1"; } catch (e) { /* storage blocked */ }
  function closeReport() { $("mrReport").hidden = true; $("mrReportBtn").setAttribute("aria-expanded", "false"); $("mrRepBody").value = ""; sent = null; paintWho(); }
  function paintWho() {
    var named = me && me.user, anon = $("mrRepAnon").checked, body = $("mrRepBody");
    $("mrRepAnonWrap").hidden = !named; body.disabled = false;
    $("mrRepSend").disabled = !body.value.trim(); $("mrRepSend").textContent = "Send report";
    say("mrRepNote", named ? (anon ? "Your name won't be attached." : "Sent as " + me.user.name + ".") : "You're not logged in, so it's sent anonymously.");
  }
  function sendReport() {
    var body = $("mrRepBody").value.trim(), c = src && src.clip; if (!body || !c || sent) return;
    var r = sent = {}; $("mrRepSend").disabled = true; $("mrRepSend").textContent = "Sending…";
    F.api("/v1/clips/reports", { method: "POST", body: { clip: c.id, sentence: c.s.clips[c.i][0], body: body, anonymous: !(me && me.user) || $("mrRepAnon").checked } }).then(function () {
      if (sent !== r) return;
      $("mrRepBody").disabled = true; $("mrRepSend").textContent = "Sent"; say("mrRepNote", "Thanks! I'll check the clip.");
      if (me && F.isStaff(me.user)) loadReports();
    }, function (e) {
      if (sent !== r) return;
      sent = null; $("mrRepSend").disabled = false; $("mrRepSend").textContent = "Send report";
      say("mrRepNote", e.status === 429 ? "Too many reports for now, try again later." : "Couldn't send it: " + e.message, true);
    });
  }
  var reports = [];
  function hashId() { var m = location.hash.match(/^#report-(\d+)$/); return m ? +m[1] : 0; }
  function loadReports() {
    return F.api("/v1/clips/reports").then(function (d) { reports = d.reports || []; paintReports(); }, function (e) {
      $("mrRepList").textContent = "Couldn't load the reports: " + e.message;
    });
  }
  function paintReports() {
    var list = $("mrRepList"), hl = hashId(), shown = reports.filter(function (r) { return !r.resolved || r.id === hl || $("mrRepAll").checked; });
    list.textContent = shown.length ? "" : "No open reports.";
    shown.forEach(function (r) {
      var act = function (opts) {
        return function (e) {
          if (opts.method === "DELETE" && !confirm("Delete this report?")) return;
          e.target.disabled = true;
          F.api("/v1/clips/reports/" + r.id, opts).then(function (d) { if (d && typeof d.unread === "number") F.setUnread(d.unread); return loadReports(); },
            function (x) { e.target.disabled = false; alert("Couldn't do that: " + x.message); });
        };
      };
      list.appendChild(el("div", { class: "mr-rep" + (r.resolved ? " resolved" : "") + (r.id === hl ? " hl" : ""), id: "report-" + r.id },
        el("div", null, el("b", { text: r.user ? r.user.name : "Anonymous" }), " ", F.timeEl(r.created), " · " + r.clip + " · ", el("span", { lang: "ja", text: r.sentence })),
        el("p", { text: r.body }),
        el("div", { class: "mr-row" },
          el("button", { type: "button", class: "mr-btn", text: "Open clip", onclick: function () { openById(r.clip); } }),
          el("button", { type: "button", class: "mr-btn", text: r.resolved ? "Reopen" : "Resolve", onclick: act({ method: "POST", body: { resolved: !r.resolved } }) }),
          el("button", { type: "button", class: "mr-btn", text: "Delete", onclick: act({ method: "DELETE" }) }))));
    });
  }
  function openById(id) {
    var m = id.split("-"), s = speakers.find(function (x) { return x.id === m[0]; }), i = +m[1] - 1;
    if (!s || !s.clips[i]) { say("mrStatus", "That clip isn't here any more.", true); return; }
    audio(); setTab("clips"); speaker = s; pickGroup(s.group); pickClip(s, i);
    $("mrTitle").scrollIntoView({ block: "center" });
  }
  function toReport() { paintReports(); var n = $("report-" + hashId()); if (n) n.scrollIntoView({ block: "center" }); }
  F.me().then(function (m) {
    me = m; paintWho(); paintDone();
    if (m.user) F.api("/v1/clips/done").then(function (d) { d.clips.forEach(function (c) { done[c.clip] = true; }); paintDone(); },
      function (e) { say("mrStatus", "Couldn't load the clips you've done: " + e.message, true); });
    if (!F.isStaff(m.user)) return;
    $("mrReports").hidden = false;
    loadReports().then(toReport);
    window.addEventListener("hashchange", function () { if (hashId()) loadReports().then(toReport); });
  });

  // ---- wiring ----
  function setTab(t) {
    press(".mr-tabs button", function (b) { return b.dataset.tab === t; });
    root.querySelectorAll("[data-panel]").forEach(function (p) { p.hidden = p.dataset.panel !== t; });
    say("mrStatus", "");
  }
  function on(id, ev, fn) { $(id).addEventListener(ev, fn); }
  root.querySelector(".mr-tabs").addEventListener("click", function (e) { var b = e.target.closest("button"); if (b) setTab(b.dataset.tab); });
  $("mrGroups").addEventListener("click", function (e) { var b = e.target.closest("button"); if (b) pickGroup(b.dataset.group); });
  on("mrYtForm", "submit", function (e) { e.preventDefault(); openYt(); });
  on("mrYtUrl", "change", function () {   // a link with a time in it fills in the start
    var m = this.value.match(/[?&#](?:t|start)=([\dhms.]+)/), t = m && parseTime(m[1]);
    if (t !== null && !$("mrYtStart").value) { $("mrYtStart").value = fmtTime(t); if (!$("mrYtEnd").value) $("mrYtEnd").value = fmtTime(t + 3); }
  });
  on("mrFile", "change", function () { openFile(this.files[0]); this.value = ""; });
  var drop = $("mrDrop");
  ["dragover", "dragleave", "drop"].forEach(function (n) {
    drop.addEventListener(n, function (e) { e.preventDefault(); drop.classList.toggle("over", n === "dragover"); if (n === "drop") openFile(e.dataTransfer.files[0]); });
  });

  function togglePlay() { if (playing) stopPlay(); else play(); }
  function toggleRec() { if (rec) stopRec(); else startRec(); }
  function toggleListen() { if (listen) stopListen(); else if (take) startListen(take.pos || 0); }
  on("mrPlay", "click", togglePlay); on("mrRec", "click", toggleRec); on("mrListen", "click", toggleListen);
  on("mrPrev", "click", function () { step(-1); }); on("mrNext", "click", function () { step(1); });
  on("mrTimeReset", "click", resetTime);
  on("mrDone", "click", toggleDone); $("mrDoneLogin").href = F.loginHref();
  $("mrHide").checked = set.hideDone; on("mrHide", "change", function () { set.hideDone = this.checked; save(); paintDone(); });

  function gap(v, from) {
    if (!isFinite(v)) return;
    set.gap = clamp(v, 0, 60); save();
    if (from !== "mrGap") $("mrGap").value = set.gap;
    if (from !== "mrGapN") $("mrGapN").value = set.gap;
    if (ctx) reschedule(false);
  }
  on("mrGap", "input", function () { gap(parseFloat(this.value), "mrGap"); });
  on("mrGapN", "input", function () { gap(parseFloat(this.value), "mrGapN"); });
  on("mrGapN", "change", function () { this.value = set.gap; });

  function typedSel() {
    var a = parseFloat($("mrSelA").value), b = parseFloat($("mrSelB").value), d = src.buf.duration;
    a = isFinite(a) ? clamp(a, 0, d) : 0; b = isFinite(b) ? clamp(b, 0, d) : d;
    sel = b - a >= 0.01 ? [a, b] : null; paintEdit(); drawWave();
  }
  on("mrSelA", "input", typedSel); on("mrSelB", "input", typedSel); on("mrSelPlay", "click", hearSel);
  on("mrCutOut", "click", function () { edit(false); }); on("mrKeep", "click", function () { edit(true); });
  on("mrUndo", "click", function () { if (src.undo.length) swapBuf(src.undo.pop()); });
  on("mrReset", "click", function () { src.undo.push(src.buf); swapBuf(src.orig); });
  on("mrDlEdit", "click", function () { download(bufWav(src.buf, 1), src.name + " (edited).wav"); });

  $("mrMuteRec").checked = set.muteRec; on("mrMuteRec", "change", function () { set.muteRec = this.checked; save(); levels(); });
  on("mrWith", "change", function () { levels(); });
  on("mrSplit", "change", function () { set.split = this.checked; save(); levels(); paintTake(); });
  on("mrSwap", "click", function () { set.swap = !set.swap; save(); levels(); paintTake(); });
  [["mrVolC", "volC"], ["mrVolV", "volV"]].forEach(function (x) { $(x[0]).value = set[x[1]]; on(x[0], "input", function () { set[x[1]] = +this.value; save(); levels(); }); });
  on("mrNudge", "input", function () { setNudge(+this.value); }); on("mrNudge", "change", relisten);
  on("mrNudgeN", "input", function () { if (this.value !== "" && isFinite(this.value)) setNudge(+this.value); });
  on("mrNudgeN", "change", function () { this.value = take.nudge; relisten(); });
  on("mrNudge0", "click", function () { setNudge(0); $("mrNudgeN").value = 0; relisten(); });
  on("mrScroll", "input", function () { view = +this.value; drawMix(); });
  on("mrDlMe", "click", function () { download(bufWav(take.buf, 1), "My recording - " + take.name + ".wav"); });
  on("mrDlMix", "click", function () { download(mixWav(), "Me and the clip - " + take.name + ".wav"); });

  on("mrMic", "change", function () { set.mic = this.value; save(); });
  on("mrMeasure", "click", measure);
  on("mrLatAuto", "click", function () { set.latency = null; say("mrLatMsg", ""); latChanged(); });

  on("mrReportBtn", "click", function () { var f = $("mrReport"); if (f.hidden) { f.hidden = false; this.setAttribute("aria-expanded", "true"); $("mrRepBody").focus(); } else closeReport(); });
  on("mrRepBody", "input", function () { $("mrRepSend").disabled = !this.value.trim(); });
  on("mrRepAnon", "change", function () { try { localStorage.setItem(ANON, this.checked ? "1" : "0"); } catch (e) { /* ignore */ } paintWho(); });
  on("mrReport", "submit", function (e) { e.preventDefault(); sendReport(); });
  on("mrRepAll", "change", paintReports);

  window.addEventListener("beforeunload", function (e) { if (rec && rec.on) e.preventDefault(); });
  if (window.ResizeObserver) new ResizeObserver(function () { drawWave(); drawMix(); }).observe(root);
  new MutationObserver(function () { colors = null; drawWave(); drawMix(); }).observe(document.body, { attributes: true, attributeFilter: ["class"] });
  if (window.FazonWide) {
    FazonWide.key("p", "Play or stop the clip", togglePlay);
    FazonWide.key("r", "Record or stop recording", toggleRec);
    FazonWide.key("l", "Listen back or stop", toggleListen);
    FazonWide.key("n", "Next clip", function () { step(1); });
    FazonWide.key("b", "Previous clip", function () { step(-1); });
    FazonWide.key("d", "Mark the clip as done or not done", toggleDone);
  }
  gap(set.gap); paintLat(); paintEdit();
})();
