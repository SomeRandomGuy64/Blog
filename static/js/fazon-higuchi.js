// /kaede/, /mana/ and /meika/ (layouts/higuchi/section.html): the private zatsudan + members watch lists,
// one per page; data-list on #hg says which. Everything
// on the page comes from the API, which only answers for the owner account; ticks are saved to
// the account, so they follow you between browsers. The counters follow the Show filter.
// "Edit list" adds a form to add or edit a video and a remove button on each row; the same rows
// can be changed with SQL on the server (fazond sql, see the backend README).
// Needs js/fazon-api.js. API, with {list} = kaede, mana or meika: GET /v1/{list}/videos,
// POST /v1/{list}/videos/{id}/watched {watched}, POST /v1/{list}/videos (add),
// POST /v1/{list}/videos/{id} (edit), DELETE /v1/{list}/videos/{id}.
(function () {
  "use strict";
  var F = window.Fazon, el = F && F.el, root = document.getElementById("hg");
  if (!F || !root) return;
  var LIST = root.dataset.list, API = "/v1/" + LIST + "/videos";
  var MENGEN = LIST === "kaede";   // her members titles are "mengenYYYYMMDD", which the editor can read

  function msg() {
    root.textContent = "";
    root.appendChild(el.apply(null, ["p", { class: "hg-msg" }].concat([].slice.call(arguments))));
  }

  function hm(sec) {
    var min = Math.round(sec / 60);
    return Math.floor(min / 60) + "h " + String(min % 60).padStart(2, "0") + "m";
  }

  function len(sec) {
    if (!sec) return "–";   // not known yet: a stream that was still live when it was added
    return Math.round(sec / 60) < 60 ? Math.round(sec / 60) + "m" : hm(sec);
  }

  // Length as typed in the editor: "2:14:17", "2:14" (h:mm), "2h14m", "134m", "134" (minutes) or
  // blank (0 = not known yet). NaN if it can't be read.
  function parseLen(s) {
    s = String(s || "").trim().toLowerCase();
    if (!s) return 0;
    var p = s.split(":");
    if (p.length > 1) {
      if (p.length > 3 || p.some(function (x) { return !/^\d+$/.test(x); })) return NaN;
      return (+p[0]) * 3600 + (+p[1]) * 60 + (p.length === 3 ? +p[2] : 0);
    }
    if (/^\d+(\.\d+)?$/.test(s)) return Math.round(parseFloat(s) * 60);
    var m = /^(?:(\d+)\s*h)?\s*(?:(\d+)\s*m(?:in)?)?\s*(?:(\d+)\s*s)?$/.exec(s);
    if (!m || !(m[1] || m[2] || m[3])) return NaN;
    return (+(m[1] || 0)) * 3600 + (+(m[2] || 0)) * 60 + (+(m[3] || 0));
  }

  function fmtLen(sec) {
    if (!sec) return "";
    return Math.floor(sec / 3600) + ":" + String(Math.floor(sec / 60) % 60).padStart(2, "0") + ":" + String(sec % 60).padStart(2, "0");
  }

  F.me().then(function (m) {
    if (m.offline) return msg("Couldn't reach the server. Try again in a moment.");
    if (!m.user) return msg(el("a", { href: F.loginHref(), text: "Log in" }), " to see this page.");
    F.api(API).then(init, function (e) {
      if (e.status === 403) msg(el("b", { text: "Not allowed." }));
      else msg(e.message);
    });
  });

  // What survives wide flipping: init() rebuilds the page from this and the server's ticks.
  var ui = { filter: "", hide: false, sort: "", dir: 1, sel: "", edit: false, editing: "" };
  var isWide = function () { return !!(window.FazonWide && FazonWide.active()); };
  var insp3 = window.matchMedia("(min-width: 2300px)");
  var cur = null, booted = false, formNote = null;

  function init(data) {
    var wide = isWide();
    if (!booted) {
      booted = true;
      document.addEventListener("fz-layout", function () { init(data); });
      if (window.FazonWide) {
        FazonWide.key("j", "Next video", function () { if (cur) cur.step(1); });
        FazonWide.key("k", "Previous video", function () { if (cur) cur.step(-1); });
        FazonWide.key("x", "Tick the selected video", function () { if (cur) cur.tick(); });
        FazonWide.key("Enter", "Open the selected video", function () { if (cur) cur.open(); });
        FazonWide.key("n", "Next unwatched", function () { if (cur) cur.next(); });
      }
    }
    var videos = data.videos, watched = new Set(data.watched);
    var num = function () { return el("b"); }, label = function () { return el("span"); };
    var sWatched = num(), sWatchedN = label(), sLeft = num(), sLeftN = label(), sPct = num(), sTotal = label();
    var fill = el("i", { class: "hg-fill" });
    var filter = el("select", { "aria-label": "Show" },
      el("option", { value: "", text: "Everything" }),
      el("option", { value: "z", text: "Zatsudan" }),
      el("option", { value: "m", text: "Members" }));
    filter.value = ui.filter;
    var hide = el("input", { type: "checkbox" });
    hide.checked = ui.hide;
    var next = el("button", { type: "button", class: "fz-btn", text: "Next unwatched" });
    var err = el("p", { class: "hg-err", role: "alert" });
    var body = el("tbody");

    // ---- editor: shown with "Edit list"; adds/edits/removes videos, then reloads the list ----
    function reload(note) {
      return F.api(API, { cache: "reload" }).then(function (d) {
        data.videos = d.videos;
        data.watched = d.watched;
        init(data);
        if (note && formNote) formNote.textContent = note;
      });
    }
    var editBtn = el("button", { type: "button", class: "fz-btn hg-edit-btn", text: "Edit list", "aria-pressed": String(ui.edit) });
    editBtn.addEventListener("click", function () {
      ui.edit = !ui.edit;
      ui.editing = "";
      init(data);
    });
    var form = null, fNote = null;
    formNote = null;
    if (ui.edit) {
      var editing = videos.find(function (v) { return v.id === ui.editing; }) || null;
      var field = function (lbl, input, hint) {
        return el("label", { class: "hg-f" }, el("span", { text: lbl }), input, hint ? el("small", { text: hint }) : null);
      };
      var fId = el("input", { class: "fz-input", name: "id", required: true, autocomplete: "off", spellcheck: "false",
        placeholder: "https://www.youtube.com/watch?v=…" });
      var fDate = el("input", { class: "fz-input", name: "date", type: "date", required: true });
      var fLen = el("input", { class: "fz-input", name: "dur", autocomplete: "off", placeholder: "2:14:17" });
      var fTitle = el("input", { class: "fz-input", name: "title", required: true, maxlength: "300", autocomplete: "off" });
      var fRo = el("input", { class: "fz-input", name: "ro", maxlength: "300", autocomplete: "off" });
      var fSrc = el("select", { class: "fz-input", name: "src" },
        el("option", { value: "m", text: "Members" }), el("option", { value: "z", text: "Zatsudan" }));
      if (!MENGEN) fSrc.value = "z";
      var tags = {};
      videos.forEach(function (v) { if (v.tag) tags[v.tag] = 1; });
      var tagList = el.apply(null, ["datalist", { id: "hg-tags" }].concat(Object.keys(tags).sort().map(function (t) {
        return el("option", { value: t });
      })));
      var fTag = el("input", { class: "fz-input", name: "tag", list: "hg-tags", maxlength: "60", autocomplete: "off", placeholder: MENGEN ? "zatsudan" : "asakatsu" });
      var save = el("button", { type: "submit", class: "fz-btn primary", text: editing ? "Save" : "Add video" });
      var cancel = editing ? el("button", { type: "button", class: "fz-btn", text: "Cancel" }) : null;
      fNote = el("p", { class: "hg-f-note", role: "status" });
      formNote = fNote;
      if (editing) {
        fId.value = editing.id; fId.readOnly = true;
        fDate.value = editing.date; fLen.value = fmtLen(editing.dur);
        fTitle.value = editing.title; fRo.value = editing.ro; fSrc.value = editing.src; fTag.value = editing.tag;
      }
      // A members title like "mengen20261212【…】" fills in the rest while those fields are empty.
      fTitle.addEventListener("input", function () {
        var m = /^mengen(\d{4})(\d{2})(\d{2})/i.exec(fTitle.value.trim());
        if (!MENGEN || !m || editing) return;
        if (!fDate.value) fDate.value = m[1] + "-" + m[2] + "-" + m[3];
        if (!fRo.value) fRo.value = "Mengen" + m[1] + m[2] + m[3];
        if (!fTag.value) fTag.value = "zatsudan";
        fSrc.value = "m";
      });
      form = el("form", { class: "hg-form", "aria-label": editing ? "Edit video" : "Add a video" },
        el("h2", { class: "hg-form-h", text: editing ? "Edit " + editing.id : "Add a video" }),
        el("div", { class: "hg-form-grid" },
          field("YouTube link or id", fId, editing ? "Can't change; remove and add again instead" : null),
          field("Title", fTitle, editing || !MENGEN ? null : "A mengenYYYYMMDD title fills in the rest"),
          field("Romanized title", fRo, "Optional"),
          field("Date (JST)", fDate),
          field("Length", fLen, "h:mm:ss, or blank while live"),
          field("Type", fSrc),
          field("Tag", fTag, MENGEN ? "Optional: zatsudan, apex, nijikou…" : "Optional: asakatsu, apex, game…")),
        tagList,
        el("div", { class: "hg-form-btns" }, save, cancel, fNote));
      if (cancel) cancel.addEventListener("click", function () { ui.editing = ""; init(data); });
      form.addEventListener("submit", function (e) {
        e.preventDefault();
        var dur = parseLen(fLen.value);
        if (isNaN(dur)) { fNote.textContent = "Length: use h:mm:ss, like 2:14:17."; fLen.focus(); return; }
        var v = { date: fDate.value, dur: dur, title: fTitle.value, ro: fRo.value, src: fSrc.value, tag: fTag.value };
        var req = editing
          ? F.api(API + "/" + encodeURIComponent(editing.id), { method: "POST", body: v })
          : F.api(API, { method: "POST", body: Object.assign({ id: fId.value }, v) });
        save.disabled = true;
        fNote.textContent = "Saving…";
        req.then(function (got) {
          ui.editing = "";
          ui.sel = got.id;
          return reload((editing ? "Saved " : "Added ") + got.title + ".");
        }).catch(function (e) {
          save.disabled = false;
          fNote.textContent = "Not saved: " + e.message;
        });
      });
    }
    function rowTools(v) {
      var ed = el("button", { type: "button", class: "fz-btn sm", text: "Edit", "aria-label": "Edit " + v.title });
      var rm = el("button", { type: "button", class: "fz-btn sm hg-danger", text: "Remove", "aria-label": "Remove " + v.title });
      ed.addEventListener("click", function () {
        ui.editing = v.id;
        init(data);
        var f = root.querySelector(".hg-form");
        if (f) { f.scrollIntoView({ block: "start", behavior: "smooth" }); f.querySelector("[name=date]").focus({ preventScroll: true }); }
      });
      rm.addEventListener("click", function () {
        if (!window.confirm("Remove “" + v.title + "” from the list?" + (watched.has(v.id) ? " Its watched tick goes too." : ""))) return;
        rm.disabled = true;
        F.api(API + "/" + encodeURIComponent(v.id), { method: "DELETE" }).then(function () {
          if (ui.editing === v.id) ui.editing = "";
          return reload("Removed " + v.title + ".");
        }).catch(function (e) {
          rm.disabled = false;
          err.textContent = "Not removed: " + e.message;
        });
      });
      return el("td", { class: "hg-ed" }, el("div", { class: "hg-ed-btns" }, ed, rm));
    }

    function stats() {
      var scope = videos.filter(function (v) { return !filter.value || v.src === filter.value; });
      var seen = scope.filter(function (v) { return watched.has(v.id); });
      var sum = function (l) { return l.reduce(function (a, v) { return a + v.dur; }, 0); };
      var total = sum(scope), done = sum(seen), pct = total ? done / total * 100 : 0;
      sWatched.textContent = hm(done);
      sWatchedN.textContent = "watched, " + seen.length + " of " + scope.length + " videos";
      sLeft.textContent = hm(total - done);
      sLeftN.textContent = "left, " + (scope.length - seen.length) + " videos";
      sPct.textContent = pct.toFixed(1) + "%";
      sTotal.textContent = "of " + hm(total) + " total";
      fill.style.width = pct + "%";
      if (wide) {
        [[sWatched, sWatchedN], [sLeft, sLeftN], [sPct, sTotal]].forEach(function (p) {
          p[0].parentNode.setAttribute("data-tip", p[0].textContent + " " + p[1].textContent);
        });
        paintInsp();
      }
    }

    function visible() {
      videos.forEach(function (v) {
        v.row.hidden = !!(filter.value && v.src !== filter.value) || (hide.checked && watched.has(v.id));
      });
    }

    function mark(v, on) {
      if (on) watched.add(v.id); else watched.delete(v.id);
      data.watched = Array.from(watched);
      v.box.checked = on;
      v.row.classList.toggle("done", on);
      stats();
    }

    videos.forEach(function (v, i) {
      v.box = el("input", { type: "checkbox", "aria-label": "Watched: " + v.title });
      v.box.checked = watched.has(v.id);
      v.box.addEventListener("change", function () {
        var on = v.box.checked;
        err.textContent = "";
        mark(v, on);
        F.api(API + "/" + encodeURIComponent(v.id) + "/watched", { method: "POST", body: { watched: on } })
          .catch(function (e) {
            mark(v, !on);
            err.textContent = "Not saved: " + e.message;
          });
      });
      v.n = i + 1;
      v.row = el("tr", { class: watched.has(v.id) ? "done" : "", "data-id": v.id },
        el("td", { class: "hg-n", text: String(i + 1) }),
        el("td", { class: "hg-w" }, v.box),
        el("td", { class: "hg-date", text: v.date }),
        el("td", {}, el("div", { class: "hg-src " + v.src, text: v.src === "z" ? "Zatsudan" : "Members" }, el("small", { text: v.tag }))),
        el("td", { class: "hg-t" },
          el("a", { href: "https://www.youtube.com/watch?v=" + v.id, target: "_blank", rel: "noopener", text: v.title }),
          el("div", { class: "hg-ro", text: v.ro })),
        el("td", { class: "hg-len", text: len(v.dur), title: v.dur ? null : "Length not known yet" }),
        ui.edit ? rowTools(v) : null);
      if (ui.edit && v.id === ui.editing) v.row.classList.add("editing");
      body.appendChild(v.row);
    });

    filter.addEventListener("change", function () { ui.filter = filter.value; stats(); visible(); });
    hide.addEventListener("change", function () { ui.hide = hide.checked; visible(); });
    next.addEventListener("click", goNext);
    function goNext() {
      var v = shown().find(function (v) { return !watched.has(v.id); });
      if (!v) return;
      if (wide) select(v);
      v.row.scrollIntoView({ block: "center", behavior: "smooth" });
      v.box.focus({ preventScroll: true });
    }

    // ---- wide: filter as a segmented control, sortable heads, row selection, an inspector ----
    function shown() {
      var rows = Array.prototype.slice.call(body.children), by = {};
      videos.forEach(function (v) { by[v.id] = v; });
      return rows.map(function (r) { return by[r.dataset.id]; }).filter(function (v) { return !v.row.hidden; });
    }
    function selected() { return videos.find(function (v) { return v.id === ui.sel; }); }
    function select(v, scroll) {
      ui.sel = v ? v.id : "";
      videos.forEach(function (x) { x.row.setAttribute("aria-selected", String(x === v)); });
      if (v && scroll) v.row.scrollIntoView({ block: "nearest" });
      paintInsp();
    }
    var insp = wide ? el("aside", { class: "w-pane hg-insp", "aria-label": "Selected video" }) : null;
    function paintInsp() {
      if (!insp || !insp3.matches) return;
      var v = selected(), sum = function (l) { return l.reduce(function (a, x) { return a + x.dur; }, 0); };
      insp.textContent = "";
      if (v) {
        var fact = function (k, val) { return el("tr", {}, el("th", { text: k }), el("td", { text: val })); };
        insp.append(el("div", { class: "w-sec" },
          el("h2", { class: "w-sec-h", text: "Selected" }),
          el("p", { class: "hg-i-t" }, el("a", { href: "https://www.youtube.com/watch?v=" + v.id, target: "_blank", rel: "noopener", text: v.title })),
          v.ro ? el("p", { class: "hg-ro", text: v.ro }) : null,
          el("table", { class: "hg-facts" }, el("tbody", {},
            fact("Number", String(v.n)), fact("Date", v.date), fact("Type", (v.src === "z" ? "Zatsudan" : "Members") + (v.tag ? ", " + v.tag : "")),
            fact("Length", len(v.dur)), fact("Watched", watched.has(v.id) ? "Yes" : "No")))));
      } else insp.append(el("p", { class: "w-empty", text: "Select a video to see its details." }));
      var rows = [["z", "Zatsudan"], ["m", "Members"]].map(function (s) {
        var all = videos.filter(function (x) { return x.src === s[0]; });
        var total = sum(all), done = sum(all.filter(function (x) { return watched.has(x.id); }));
        return { key: s[0], name: s[1], total: total, done: done };
      });
      var max = Math.max.apply(null, rows.map(function (r) { return r.total; }).concat(1));
      insp.append(el("div", { class: "w-sec" }, el("h2", { class: "w-sec-h", text: "Hours by source" }),
        el.apply(null, ["div", { class: "hg-src-chart" }].concat(rows.map(function (r) {
          return el("div", { class: "hg-sc", "data-tip": r.name + ": " + hm(r.done) + " watched of " + hm(r.total) },
            el("div", { class: "hg-sc-l" }, el("span", { text: r.name }), el("span", { text: hm(r.done) + " of " + hm(r.total) })),
            el("div", { class: "hg-sc-track", style: "width:" + (100 * r.total / max) + "%" },
              el("i", { class: r.key, style: "width:" + (r.total ? 100 * r.done / r.total : 0) + "%" })));
        })))));
    }
    var SORTS = { "#": ["n", 1], Date: ["date", 1], Title: ["title", 1], Length: ["dur", -1] };
    function sortRows() {
      var k = ui.sort, order = videos.slice();
      if (k) order.sort(function (a, b) {
        var c = a[k] < b[k] ? -1 : a[k] > b[k] ? 1 : 0;
        return c * ui.dir || a.n - b.n;
      });
      order.forEach(function (v) { body.appendChild(v.row); });
    }
    function wideHeads(head) {
      Array.prototype.forEach.call(head.querySelectorAll("th"), function (th) {
        var s = SORTS[th.textContent];
        if (!s) return;
        var paint = function () {
          th.setAttribute("aria-sort", ui.sort === s[0] ? (ui.dir > 0 ? "ascending" : "descending") : "none");
        };
        var go = function () {
          if (ui.sort === s[0]) ui.dir = -ui.dir; else { ui.sort = s[0]; ui.dir = s[1]; }
          Array.prototype.forEach.call(head.querySelectorAll("th"), function (t) { if (t._paint) t._paint(); });
          sortRows();
        };
        th._paint = paint; paint();
        th.tabIndex = 0;
        th.addEventListener("click", go);
        th.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); } });
      });
    }

    var table = el("table", { class: wide ? "w-table" : null },
      el("thead", {}, el("tr", {},
        el("th", { class: "hg-n", text: "#" }),
        el("th", { class: "hg-w", text: "Watched" }),
        el("th", { text: "Date" }),
        el("th", { text: "Type" }),
        el("th", { text: "Title" }),
        el("th", { class: "hg-len", text: "Length" }),
        ui.edit ? el("th", { class: "hg-ed", text: "Edit" }) : null)),
      body);

    root.textContent = "";
    if (window.FazonWide) FazonWide.tools().textContent = "";
    if (wide) {
      var seg = el("div", { class: "w-seg", role: "group", "aria-label": "Show" });
      [["", "All"], ["z", "Zatsudan"], ["m", "Members"]].forEach(function (o) {
        var b = el("button", { type: "button", text: o[1], "aria-pressed": String(ui.filter === o[0]) });
        b.addEventListener("click", function () {
          filter.value = o[0];
          filter.dispatchEvent(new Event("change"));
          Array.prototype.forEach.call(seg.children, function (x) { x.setAttribute("aria-pressed", String(x === b)); });
        });
        seg.append(b);
      });
      next.className = "w-btn";
      FazonWide.tools().append(
        el("div", { class: "hg-bar-stats" },
          el("span", { class: "hg-stat" }, sWatched, " ", sWatchedN),
          el("span", { class: "hg-stat" }, sLeft, " ", sLeftN),
          el("span", { class: "hg-stat" }, sPct, " ", sTotal)),
        seg, el("label", { class: "hg-hide" }, hide, " Hide watched"), next, editBtn);
      editBtn.className = "w-btn hg-edit-btn";
      root.append(el("div", { class: "w-panes hg-panes" },
        el("div", { class: "w-pane hg-main" }, el("div", { class: "hg-bar" }, fill), form, err, table), insp));
      wideHeads(table);
      videos.forEach(function (v) { v.row.querySelector(".hg-t").title = v.ro ? v.title + " / " + v.ro : v.title; });
      sortRows();
      body.addEventListener("click", function (e) {
        if (e.target.closest("a, input, button")) return;
        var tr = e.target.closest("tr");
        if (tr) select(videos.find(function (v) { return v.id === tr.dataset.id; }));
      });
      insp3.addEventListener("change", paintInsp);
      select(selected());
      cur = {
        step: function (by) {
          var list = shown(), i = list.indexOf(selected());
          var v = list[i < 0 ? 0 : Math.max(0, Math.min(list.length - 1, i + by))];
          if (v) select(v, true);
        },
        tick: function () { var v = selected(); if (v) v.box.click(); },
        open: function () {
          var t = document.activeElement;     // Enter on a focused control does what it always does
          if (t && t.closest && t.closest("a, button, summary, th")) { t.click(); return; }
          var v = selected(); if (v) window.open("https://www.youtube.com/watch?v=" + v.id, "_blank", "noopener");
        },
        next: goNext
      };
      visible();
      stats();
      return;
    }
    cur = null;
    root.append(
      el("div", { class: "hg-head" },
        el("div", { class: "hg-stats" },
          el("div", { class: "hg-stat" }, sWatched, sWatchedN),
          el("div", { class: "hg-stat" }, sLeft, sLeftN),
          el("div", { class: "hg-stat" }, sPct, sTotal)),
        el("div", { class: "hg-bar" }, fill),
        el("div", { class: "hg-tools" },
          el("label", {}, "Show ", filter),
          el("label", {}, hide, " Hide watched"),
          next, editBtn),
        err),
      form || "",
      table);
    visible();
    stats();
  }
})();
