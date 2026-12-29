"use strict";
// Web UI of the Botić thermostat, in the look of its screen. Talks to it over MQTT (WSS); weather comes from Open-Meteo
// for the place chosen on the thermostat. All broker data is rendered with textContent only.
const $ = (id) => document.getElementById(id);
const DAY_SHORT = ["ned", "pon", "uto", "sri", "čet", "pet", "sub"];
const DAY_FULL = ["Nedjelja", "Ponedjeljak", "Utorak", "Srijeda", "Četvrtak", "Petak", "Subota"];
const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];
const MODE_NAME = ["Isključeno", "Ručno", "Raspored"];
const MAXB = 6;
const STORE = "botic_";  // the home thermostat's app may share the same web address

let client = null, base = "", online = false;
let st = null, sched = null, presets = null, hist = null, histH = null, histX = null, stats = null, place = null;
let wx = null, past = null;
let curDay = new Date().getDay(), sel = 0, draft = null, copyMask = 0, statTab = 0, pick = null;  // pick = picked sample time (ms)

function toast(msg) { const t = $("toast"); t.textContent = msg; t.classList.add("show"); setTimeout(() => t.classList.remove("show"), 2200); }
const pad = (n) => String(n).padStart(2, "0");
const hm = (m) => pad(Math.floor(m / 60)) + ":" + pad(m % 60);
const num = (v, d = 1) => v.toFixed(d).replace(".", ",");
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; }
function svg(parent, name, attrs, text) {
  const e = document.createElementNS("http://www.w3.org/2000/svg", name);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  if (text !== undefined) e.textContent = text;
  parent.append(e);
  return e;
}
const line = (s, x1, y1, x2, y2, stroke) => svg(s, "line", { x1, y1, x2, y2, stroke });
const COL = { fg: "#F4F5F7", heat: "#F0983E", cool: "#6CC8FA", line: "#3A3E48", bar: "#4A5060" };
function skyIcon(c) { return c <= 0 ? "☀" : c <= 2 ? "⛅" : c === 3 ? "☁" : c <= 48 ? "🌫" : (c >= 71 && c <= 77) || c === 85 || c === 86 ? "🌨" : c >= 95 ? "⛈" : "🌧"; }

// ---------- schedule wire format: "min:temp,min:temp;..." (7 days, Sunday first) ----------
function parseSched(s) {
  const days = s.split(";");
  if (days.length !== 7) return null;
  const out = days.map((d) => d.split(",").map((x) => { const [m, t] = x.split(":").map(Number); return { m, t }; }));
  return out.every((d) => d.every((b) => Number.isInteger(b.m) && b.t >= 5 && b.t <= 30)) ? out : null;
}
const formatSched = (s) => s.map((d) => d.map((b) => b.m + ":" + b.t.toFixed(1)).join(",")).join(";");
function nextBlock(now) {
  const min = now.getHours() * 60 + now.getMinutes(), day = now.getDay();
  return sched[day].find((b) => b.m > min) || sched[(day + 1) % 7][0];
}

// ---------- connection ----------
function pub(sub, payload) {
  if (!client || !client.connected || !online) { toast("Termostat nije dostupan"); return false; }
  client.publish(base + "/cmd/" + sub, String(payload), { qos: 1, retain: false });
  return true;
}

function showLogin(err) { $("login").hidden = false; $("app").hidden = true; if (err) $("loginErr").textContent = err; }

function connect(url, user, pass, id) {
  base = "termostat/" + id;
  st = sched = presets = hist = histH = histX = stats = place = wx = past = draft = null;
  $("loginErr").textContent = "";
  if (client) client.end(true);
  if (!/^wss:\/\//.test(url) && !/^ws:\/\/(localhost|127\.0\.0\.1)/.test(url)) return showLogin("Dopušten je samo wss://");
  client = mqtt.connect(url, { username: user, password: pass, clientId: "web-" + Math.random().toString(16).slice(2, 10), reconnectPeriod: 3000, connectTimeout: 10000, clean: true });
  client.on("connect", () => {
    client.subscribe(base + "/#", { qos: 1 });
    $("login").hidden = true; $("app").hidden = false;
    try { sessionStorage.setItem(STORE + "pass", pass); } catch (e) { /* storage unavailable */ }
    render();
  });
  client.on("error", (e) => { if (!client.connected) showLogin("Greška: " + e.message); });
  client.on("close", () => { render(); });
  setTimeout(() => { if (client && !client.connected && $("app").hidden) showLogin($("loginErr").textContent || "Nema veze s brokerom"); }, 8000);
  client.on("message", (topic, payload) => onMessage(topic.slice(base.length + 1), payload.toString()));
}

function series(msg, f = Number) { const v = msg.split(","); return { ts: Number(v[0]) * 1000, v: v.slice(1).map(f) }; }

function onMessage(sub, msg) {
  try {
    if (sub === "status") online = msg === "online";
    else if (sub === "state") st = JSON.parse(msg);
    else if (sub === "sched") { const s = parseSched(msg); if (s) sched = s; }
    else if (sub === "presets") { const p = msg.split(",").map(Number); if (p.length === 3) presets = p; }
    else if (sub === "hist") hist = series(msg);
    else if (sub === "histh") histH = series(msg);
    else if (sub === "histx") histX = series(msg, (x) => x.split(":").map(Number));
    else if (sub === "stats") stats = msg.split(",").map(Number);
    else if (sub === "runs") {
      const heat = msg.split(";").map((r) => r.split(",")[4]);
      $("runLine").textContent = "Zabilježeno: " + heat.filter((h) => h === "1").length + " grijanja i " + heat.filter((h) => h === "0").length + " hlađenja";
    } else if (sub === "place") {
      const p = JSON.parse(msg);
      if (typeof p.lat === "number" && typeof p.lon === "number" && Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180) {
        place = { lat: p.lat, lon: p.lon, name: String(p.name) }; fetchWeather();
      }
    } else return;
    render();
  } catch (e) { /* ignore malformed message */ }
}

// ---------- weather ----------
async function getJson(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error("HTTP " + r.status);
  return r.json();
}
async function fetchWeather() {
  const p = place;
  if (!p) return;
  const url = "https://api.open-meteo.com/v1/forecast?timezone=auto&latitude=" + p.lat + "&longitude=" + p.lon;
  try {
    const w = await getJson(url + "&current=temperature_2m,weather_code&hourly=temperature_2m&forecast_hours=12&daily=weather_code,temperature_2m_max,temperature_2m_min&forecast_days=5");
    const h = await getJson(url + "&daily=temperature_2m_mean&past_days=7&forecast_days=1");
    if (p !== place) return;
    wx = w; past = h.daily.temperature_2m_mean;  // oldest first, last = today
    render();
  } catch (e) { /* keep the previous data */ }
}

// the thermostat stores the chosen place and publishes it back; its name field holds 39 bytes
function shortName(name) {
  let n = name.replace(/["\\]/g, "");
  while (new TextEncoder().encode(n).length > 39) n = n.slice(0, -1);
  return n;
}
async function searchPlace(q) {
  const list = $("placeList");
  list.replaceChildren(el("p", "dim", "Tražim…"));
  try {
    const found = (await getJson("https://geocoding-api.open-meteo.com/v1/search?count=5&language=hr&name=" + encodeURIComponent(q))).results || [];
    list.replaceChildren(...found.map((p) => {
      const b = el("button", "btn", p.name + (p.admin1 ? ", " + p.admin1 : "") + (p.country_code ? " (" + p.country_code + ")" : ""));
      b.onclick = () => { if (pub("place", p.latitude.toFixed(4) + "," + p.longitude.toFixed(4) + "," + shortName(p.name))) { list.replaceChildren(); $("placeQuery").value = ""; toast("Mjesto poslano termostatu"); } };
      return b;
    }));
    if (!found.length) list.replaceChildren(el("p", "dim", "Nema takvog mjesta"));
  } catch (e) { list.replaceChildren(el("p", "bad", "Pretraga nije uspjela")); }
}

// ---------- pages ----------
function render() {
  const up = client && client.connected;
  $("conn").textContent = !up ? "○ nema veze" : online ? "● spojen" : "○ termostat nije spojen";
  renderHome(); renderWx(); renderSched(); renderStats(); renderSet();
}

function statusText() {
  if (!st.sensor) return "Senzor ne radi";
  if (!st.act) return "Relej ne odgovara";
  if (st.norise) return "Grije, a temperatura ne raste";
  const h = st.heat ? "Grije" : "Miruje";
  if (st.mode === 0) return "Isključeno";
  if (st.boost > 0) return "Pojačanje još " + st.boost + " min";
  if (st.away > 0) return st.away === 4294967295 ? "Odsutan" : "Odsutan do " + new Date(st.away * 1000).toLocaleDateString("hr");
  if (st.mode === 1) return h + ", ručno";
  if (!sched) return h;
  return (st.pre ? "Predgrijavanje" : h + (st.ov ? ", privremeno" : ", raspored")) + " do " + hm(nextBlock(new Date()).m);
}

const SKY_NAME = (c) => c <= 0 ? "Vedro" : c <= 2 ? "Djelomice oblačno" : c === 3 ? "Oblačno" : c <= 48 ? "Magla" : (c >= 71 && c <= 77) || c === 85 || c === 86 ? "Snijeg" : c >= 95 ? "Grmljavina" : "Kiša";
// 270° scale from 10 to 30 °C, as on the thermostat: the arc is the room, the dot is the target
function drawDial(temp, target, color) {
  const s = $("dial"); s.replaceChildren();
  const at = (v) => (135 + 270 * (clamp(v, 10, 30) - 10) / 20) * Math.PI / 180;
  const xy = (a) => (140 + 125 * Math.cos(a)).toFixed(1) + " " + (135 + 125 * Math.sin(a)).toFixed(1);
  const arc = (v, stroke, width, opacity) => svg(s, "path", { d: "M" + xy(at(10)) + "A125 125 0 " + (at(v) - at(10) > Math.PI ? 1 : 0) + " 1 " + xy(at(v)), fill: "none", stroke, "stroke-width": width, "stroke-linecap": "round", opacity });
  arc(30, "#2D3139", 16, 1);
  if (temp !== null) { arc(temp, color, 30, 0.16); arc(temp, color, 16, 1); }
  if (target !== null) { const [cx, cy] = xy(at(target)).split(" "); svg(s, "circle", { cx, cy, r: 13, fill: COL.heat }); }
}

function renderHome() {
  const now = new Date();
  $("clock").textContent = hm(now.getHours() * 60 + now.getMinutes());
  $("date").textContent = DAY_FULL[now.getDay()] + ", " + now.toLocaleDateString("hr", { day: "numeric", month: "long" });
  if (wx) {
    $("outNow").textContent = skyIcon(wx.current.weather_code) + " " + Math.round(wx.current.temperature_2m) + "°";
    $("outPlace").textContent = place.name;
    $("sky").textContent = SKY_NAME(wx.current.weather_code);
    $("outRange").textContent = Math.round(wx.daily.temperature_2m_max[0]) + "° / " + Math.round(wx.daily.temperature_2m_min[0]) + "°";
  }
  if (!st) { drawDial(null, null); return; }
  $("temp").textContent = st.sensor ? num(st.t) + "°" : "--";
  $("hum").textContent = st.sensor ? st.h + " % vlage" : "nema senzora";
  const bad = !st.sensor || !st.act || st.norise, hot = st.heat && !bad;
  const s = $("status"); s.textContent = statusText(); s.className = bad ? "bad" : "";
  const chip = $("chip"); chip.textContent = bad ? "PROVJERI" : st.mode === 0 ? "ISKLJUČENO" : hot ? "GRIJE" : "MIRUJE";
  chip.className = hot ? "hot" : bad ? "bad" : "";
  drawDial(st.sensor ? st.t : null, st.mode === 0 ? null : st.target, hot ? COL.heat : COL.cool);
  $("target").textContent = st.mode === 0 ? "–" : num(st.target) + "°";
  const adj = st.mode === 1 || (st.mode === 2 && !st.boost && !st.away);
  $("minus").disabled = $("plus").disabled = !adj;
  const tile = (id, text, on) => { $(id).querySelector("span").textContent = text; $(id).classList.toggle("on", on); };
  tile("boost", st.boost > 0 ? "Prekini" : "Pojačaj 1 h", st.boost > 0);
  tile("away", st.away > 0 ? "Vratio sam se" : "Odsutan", st.away > 0);
  tile("modeBtn", MODE_NAME[st.mode], false);
  document.querySelectorAll("#modeBox button").forEach((b) => b.classList.toggle("on", Number(b.dataset.mode) === st.mode));
  let next = "–";
  if (st.mode === 0) next = "Grijanje je isključeno";
  else if (st.boost > 0) next = "Kraj pojačanja";
  else if (st.away > 0) next = "Nema dok ste odsutni";
  else if (st.mode === 1) next = "Nema, ručni način";
  else if (sched) { const b = nextBlock(now); next = "u " + hm(b.m) + " na " + num(b.t) + "°"; }
  $("next").textContent = next;
}

function renderWx() {
  const s = $("wxSvg"); s.replaceChildren(); const days = $("wxDays"); days.replaceChildren();
  if (!wx) { $("wxTitle").textContent = place ? "Prognoza se preuzima…" : "Mjesto se bira na termostatu"; return; }
  $("wxTitle").textContent = place.name + ", sljedećih 12 sati";
  const v = wx.hourly.temperature_2m, lo = Math.min(...v), hi = Math.max(lo + 4, ...v);
  const x = (i) => 14 + i * 27.4, y = (t) => 100 - (t - lo) * 70 / (hi - lo);
  svg(s, "polyline", { points: v.map((t, i) => x(i) + "," + y(t)).join(" "), fill: "none", stroke: COL.cool, "stroke-width": 3 });
  v.forEach((t, i) => {
    if (i % 2) return;
    svg(s, "circle", { cx: x(i), cy: y(t), r: 3.5, fill: COL.cool });
    svg(s, "text", { x: x(i), y: y(t) - 10, "text-anchor": "middle", class: "val" }, Math.round(t) + "°");
    svg(s, "text", { x: x(i), y: 132, "text-anchor": "middle" }, wx.hourly.time[i].slice(11, 13) + " h");
  });
  const d = wx.daily;
  for (let i = 1; i < d.time.length; i++) {
    const row = el("div", "pan row");
    const temps = el("span", "", Math.round(d.temperature_2m_max[i]) + "° ");
    temps.append(el("span", "dim", Math.round(d.temperature_2m_min[i]) + "°"));
    row.append(el("span", "", DAY_FULL[new Date(d.time[i] + "T12:00").getDay()]), el("span", "", skyIcon(d.weather_code[i])), temps);
    days.append(row);
  }
}

const periodName = (m) => m < 300 ? "Noć" : m < 480 ? "Jutro" : m < 960 ? "Dan" : m < 1260 ? "Večer" : "Spavanje";
const endOf = (day, i) => i + 1 < day.length ? day[i + 1].m : 1440;
const copyOfSched = () => sched.map((d) => d.map((b) => ({ ...b })));
function closePanels() { draft = null; $("editor").hidden = true; $("copyBox").hidden = true; }
function renderSched() {
  const tabs = $("dayTabs"); tabs.replaceChildren();
  for (const d of DAY_ORDER) {
    const b = el("button", "btn" + (d === curDay ? " on" : ""), DAY_SHORT[d]);
    b.onclick = () => { curDay = d; closePanels(); renderSched(); };
    tabs.append(b);
  }
  const s = $("schedSvg"); s.replaceChildren();
  const list = $("periods"); list.replaceChildren();
  $("copyOpen").disabled = !sched;
  $("addBlock").disabled = !sched || sched[curDay].length >= MAXB;
  if (!sched) { list.append(el("p", "dim", "Čeka se raspored s termostata")); return; }
  const day = sched[curDay];
  day.forEach((b, i) => {
    const x = b.m * 330 / 1440, e = endOf(day, i) * 330 / 1440;
    svg(s, "rect", { x: x + 0.5, y: 4, width: Math.max(1, e - x - 2), height: 28, rx: 5, fill: COL.bar }).onclick = () => openEditor(i);
    if (e - x > 24) svg(s, "text", { x: (x + e) / 2, y: 22, "text-anchor": "middle", class: "val", "pointer-events": "none" }, Math.round(b.t * 10) / 10 + "°");
    const row = el("button", "btn period");
    row.append(el("span", "", periodName(b.m)), el("span", "", hm(b.m) + " – " + (endOf(day, i) === 1440 ? "24:00" : hm(endOf(day, i)))), el("span", "", num(b.t) + "°"));
    row.onclick = () => openEditor(i);
    list.append(row);
  });
  for (let h = 0; h <= 24; h += 6) svg(s, "text", { x: h * 330 / 24, y: 46, "text-anchor": h === 0 ? "start" : h === 24 ? "end" : "middle" }, pad(h));
}
function openEditor(i, from) {
  draft = from || copyOfSched(); sel = i;
  const day = draft[curDay], b = day[i], last = i === day.length - 1;
  $("copyBox").hidden = true; $("editor").hidden = false; $("edErr").textContent = "";
  $("edTitle").textContent = DAY_FULL[curDay] + " – " + periodName(b.m);
  $("edFrom").value = hm(b.m); $("edFrom").disabled = i === 0;
  $("edTo").value = last ? "" : hm(endOf(day, i)); $("edTo").disabled = last;
  $("edTemp").value = b.t.toFixed(1);
  $("edDel").disabled = i === 0;
  $("editor").scrollIntoView({ block: "nearest" });
}
const minutes = (v) => { const [h, m] = v.split(":").map(Number); return h * 60 + m; };
// same rules as setBlock() in the thermostat: "to" moves the start of the next period, neighbours must not overlap
function setBlock(day, i, from, to, t) {
  const last = i === day.length - 1;
  if (i === 0) from = 0; else if (!(from > day[i - 1].m)) return false;
  if (last) to = 1440; else if (!(to < (i + 2 < day.length ? day[i + 2].m : 1440))) return false;
  if (!(from < to) || !(t >= 5 && t <= 30)) return false;
  day[i] = { m: from, t };
  if (!last) day[i + 1].m = to;
  return true;
}
function sendSched(next) {
  if (!pub("sched", formatSched(next))) return false;
  sched = next; closePanels(); renderSched(); toast("Raspored spremljen");
  return true;
}
function paintCopy() {
  document.querySelectorAll("#copyDays button").forEach((b) => b.classList.toggle("on", !!(copyMask >> Number(b.dataset.day) & 1)));
}

function renderStats() {
  document.querySelectorAll("#statTabs button").forEach((b) => b.classList.toggle("on", Number(b.dataset.s) === statTab));
  for (let i = 0; i < 3; i++) $("stat" + i).hidden = i !== statTab;
  renderDay(); renderWeek();
  if (!st) return;
  $("lead").textContent = num(st.lead, 2) + "°";
  $("rate").textContent = num(st.rate, 2) + " °C/h";
  const m = Math.round(120 / st.rate);
  $("eta").textContent = st.rate > 0 ? "s 20° na 22° za otprilike " + Math.floor(m / 60) + " h " + pad(m % 60) + " min" : "";
}

const G = { l: 30, r: 298, t: 10, b: 230 };
const sampleTime = (i) => hist.ts - (hist.v.length - 1 - i) * 600000;
const gx = (ms) => Math.max(G.l, G.r - (hist.ts - ms) / 86400000 * (G.r - G.l));
function renderDay() {
  const s = $("histSvg"); s.replaceChildren();
  if (stats) $("today").textContent = "Danas grijanje " + Math.floor(stats[0] / 60) + " h " + pad(stats[0] % 60) + " min, " + (stats[8] ?? 0) + " paljenja";
  if (!hist || hist.v.length < 2) { svg(s, "text", { x: 60, y: 120 }, "Graf se pojavi nakon 20 minuta rada"); $("histCur").textContent = $("range").textContent = ""; return; }
  const n = hist.v.length;
  // the other series are used only when they match the temperature samples one to one
  const h = histH && histH.v.length === n ? histH.v : null, x = histX && histX.v.length === n ? histX.v : null;
  const all = hist.v.concat(x ? x.filter((p) => p[0]).map((p) => p[0] / 10) : []);
  const lo = Math.floor(Math.min(...all) - 0.5), hi = Math.ceil(Math.max(...all) + 0.5);
  const y = (t) => G.b - (t - lo) / (hi - lo) * (G.b - G.t);
  const step = (G.r - G.l) / 144;
  if (x) x.forEach((p, i) => { if (p[1]) { const px = gx(sampleTime(i)); svg(s, "rect", { x: Math.max(G.l, px - step), y: G.t, width: step + 0.3, height: G.b - G.t, fill: COL.heat, opacity: 0.18 }); } });
  for (let k = 0; k <= 4; k++) {
    const py = G.b - k * (G.b - G.t) / 4;
    line(s, G.l, py, G.r, py, COL.line);
    svg(s, "text", { x: 0, y: py + 4 }, num(lo + k * (hi - lo) / 4) + "°");
  }
  const d = new Date(sampleTime(0));
  for (d.setMinutes(60, 0, 0); +d <= hist.ts; d.setTime(+d + 3600000)) {
    if (d.getHours() % 6) continue;
    const px = gx(+d);
    line(s, px, G.b, px, G.b + 5, COL.line);
    svg(s, "text", { x: px, y: G.b + 18, "text-anchor": "middle" }, pad(d.getHours()) + " h");
  }
  const poly = (v, f, stroke, width) => svg(s, "polyline", { points: v.map((q, i) => gx(sampleTime(i)).toFixed(1) + "," + f(q).toFixed(1)).join(" "), fill: "none", stroke, "stroke-width": width });
  if (x) {
    let path = "";
    x.forEach((p, i) => {
      if (!p[0]) return;
      const px = gx(sampleTime(i)), py = y(p[0] / 10).toFixed(1);
      path += (i && x[i - 1][0] ? "L" : "M") + Math.max(G.l, px - step).toFixed(1) + " " + py + "L" + px.toFixed(1) + " " + py;
    });
    svg(s, "path", { d: path || "M0 0", fill: "none", stroke: COL.heat, "stroke-width": 2, "stroke-dasharray": "5 4" });
  }
  if (h) {
    const hlo = Math.floor(Math.min(...h) / 5) * 5 - 5, hhi = Math.ceil(Math.max(...h) / 5) * 5 + 5;
    const yh = (v) => G.b - (v - hlo) / (hhi - hlo) * (G.b - G.t);
    poly(h, yh, COL.cool, 2);
    for (let k = 0; k <= 4; k++) svg(s, "text", { x: G.r + 4, y: G.b - k * (G.b - G.t) / 4 + 4 }, Math.round(hlo + k * (hhi - hlo) / 4) + "%");
  }
  poly(hist.v, y, COL.fg, 2.5);
  const i = pick === null ? n - 1 : clamp(n - 1 - Math.round((hist.ts - pick) / 600000), 0, n - 1);
  const px = gx(sampleTime(i));
  if (pick !== null) line(s, px, G.t, px, G.b, COL.fg);
  svg(s, "circle", { cx: px, cy: y(hist.v[i]), r: 4, fill: COL.fg });
  const at = new Date(sampleTime(i));
  $("histCur").textContent = pad(at.getHours()) + ":" + pad(at.getMinutes()) + " · " + num(hist.v[i]) + "°" + (h ? " · " + h[i] + " %" : "");
  $("range").textContent = "24 h: " + num(Math.min(...hist.v)) + "–" + num(Math.max(...hist.v)) + "°";
}

function renderWeek() {
  const s = $("weekSvg"); s.replaceChildren();
  if (!stats) return;
  const today = new Date(st && st.ts > 1.7e9 ? st.ts * 1000 : Date.now()).getDay();
  const max = Math.max(60, ...stats.slice(0, 8));
  for (let c = 0; c < 8; c++) {
    const d = 7 - c, mins = stats[d] || 0, x = 21 + c * 41, h = Math.max(2, mins / max * 130);
    svg(s, "rect", { x: x - 15, y: 160 - h, width: 30, height: h, rx: 4, fill: d ? COL.cool : COL.heat });
    const text = (y, t, cls) => svg(s, "text", { x, y, "text-anchor": "middle", class: cls || "" }, t);
    text(153 - h, num(mins / 60), "val");
    text(178, d ? DAY_SHORT[(today - d + 7) % 7] : "danas");
    text(198, past && typeof past[c] === "number" ? Math.round(past[c]) + "°" : "–", "val");
    text(218, (stats[8 + d] ?? 0) + "×");
  }
}

let latest = null;  // version of the published thermostat program
async function fetchLatest() {
  try { latest = String((await (await fetch("firmware/version.json", { cache: "no-store" })).json()).fw); renderSet(); } catch (e) { /* none published */ }
}
function renderUpdate() {
  const busy = st.ota === "busy", newer = !!latest && st.fw !== latest;
  $("fwInfo").textContent = busy ? "nadogradnja u tijeku, pričekajte nekoliko minuta"
    : "verzija " + st.fw + (st.ota === "fail" ? " · nadogradnja nije uspjela" : st.ota === "rollback" ? " · nova verzija nije valjala, vraćena je prethodna" : newer ? " · dostupna " + latest : "");
  $("update").hidden = busy || !newer || st.ota === undefined;  // an old program has no remote update
}

function renderSet() {
  $("placeName").textContent = place ? place.name : "nije odabrano";
  $("frost").textContent = presets ? num(presets[2]) + "°" : "–";
  if (!st) return;
  $("corr").textContent = (st.tcor > 0 ? "+" : "") + num(st.tcor) + "°";
  $("preOn").textContent = st.preon ? "Uključeno" : "Isključeno"; $("preOn").classList.toggle("on", !!st.preon);
  const seen = st.ts > 1.7e9 ? "zadnje javljanje " + new Date(st.ts * 1000).toLocaleTimeString("hr") : "";
  renderUpdate();
  $("info").textContent = (online ? "spojen" : "nije spojen") + " · relej " + (st.act ? "spojen" : "ne odgovara") + " · Wi-Fi " + st.rssi + " dBm · " + seen;
}

// ---------- wiring ----------
$("placeForm").onsubmit = (e) => { e.preventDefault(); const q = $("placeQuery").value.trim(); if (q.length > 1) searchPlace(q); };
$("tabs").onclick = (e) => {
  const hit = e.target.closest("button"); if (!hit) return;
  const t = hit.dataset.tab;
  document.querySelectorAll("#tabs button").forEach((b) => b.classList.toggle("on", b === hit));
  for (const id of ["home", "wx", "sched", "stats", "set"]) $("tab-" + id).hidden = id !== t;
  window.scrollTo(0, 0);
};
$("statTabs").onclick = (e) => { const s = e.target.dataset.s; if (s !== undefined) { statTab = Number(s); renderStats(); } };
$("histSvg").onpointerdown = $("histSvg").onpointermove = (e) => {  // tap, or slide along the graph
  if (!hist) return;
  const r = $("histSvg").getBoundingClientRect(), x = clamp((e.clientX - r.left) * 330 / r.width, G.l, G.r);
  pick = hist.ts - (G.r - x) / (G.r - G.l) * 86400000;
  renderDay();
};
function nudge(d) {
  if (!st) return;
  const t = clamp((st.mode === 1 ? st.set : st.target) + d, 5, 30);
  if (!pub(st.mode === 1 ? "set" : "ov", t.toFixed(1))) return;
  st.target = t; if (st.mode === 1) st.set = t;
  renderHome();
}
$("minus").onclick = () => nudge(-0.5);
$("plus").onclick = () => nudge(0.5);
$("boost").onclick = () => { if (st) pub("boost", st.boost > 0 ? 0 : 60); };
$("away").onclick = () => { if (st && st.away > 0) pub("away", 0); else $("awayBox").hidden = !$("awayBox").hidden; };
$("awayInf").onclick = () => { if (pub("away", "inf")) $("awayBox").hidden = true; };
$("awayGo").onclick = () => {
  const v = $("awayDate").value; if (!v) return toast("Odaberite datum");
  const end = new Date(v + "T23:59:00"); if (end <= new Date()) return toast("Datum mora biti u budućnosti");
  if (pub("away", Math.floor(end.getTime() / 1000))) $("awayBox").hidden = true;
};
$("modeBtn").onclick = () => { $("modeBox").hidden = !$("modeBox").hidden; };
$("modeBox").onclick = (e) => { const m = e.target.dataset.mode; if (m !== undefined && pub("mode", m)) $("modeBox").hidden = true; };
for (let t = 5; t <= 30; t += 0.5) $("edTemp").append(new Option(num(t) + "°", t.toFixed(1)));
document.querySelectorAll("#editor [data-t]").forEach((b) => { b.onclick = () => { $("edTemp").value = Number(b.dataset.t).toFixed(1); }; });
$("edCancel").onclick = closePanels;
$("edSave").onclick = () => {
  const day = draft[curDay], last = sel === day.length - 1;
  const from = sel ? minutes($("edFrom").value) : 0, to = last ? 1440 : minutes($("edTo").value);
  if (!setBlock(day, sel, from, to, Number($("edTemp").value))) { $("edErr").textContent = "Vrijeme se preklapa sa susjednim razdobljem"; return; }
  sendSched(draft);
};
$("edDel").onclick = () => { if (sel > 0) { draft[curDay].splice(sel, 1); sendSched(draft); } };
$("addBlock").onclick = () => {  // splits the longest period in the middle
  const next = copyOfSched(), day = next[curDay];
  let best = 0;
  day.forEach((b, i) => { if (endOf(day, i) - b.m > endOf(day, best) - day[best].m) best = i; });
  const m = day[best].m + Math.floor((endOf(day, best) - day[best].m) / 10) * 5;
  if (m <= day[best].m) return toast("Nema mjesta za novo razdoblje");
  day.splice(best + 1, 0, { m, t: day[best].t });
  openEditor(best + 1, next);
};
$("copyOpen").onclick = () => {
  closePanels(); copyMask = 0;
  $("copyTitle").textContent = "Kopiraj " + DAY_SHORT[curDay] + " na:";
  const box = $("copyDays"); box.replaceChildren();
  for (const d of DAY_ORDER) {
    const b = el("button", "btn", DAY_SHORT[d]); b.dataset.day = d; b.disabled = d === curDay;
    b.onclick = () => { copyMask ^= 1 << d; paintCopy(); };
    box.append(b);
  }
  $("copyBox").hidden = false; $("copyBox").scrollIntoView({ block: "nearest" });
};
document.querySelectorAll("#copyBox [data-mask]").forEach((b) => { b.onclick = () => { copyMask = Number(b.dataset.mask) & ~(1 << curDay); paintCopy(); }; });
$("copyCancel").onclick = closePanels;
$("copyGo").onclick = () => {
  if (!copyMask) return toast("Odaberite barem jedan dan");
  const next = copyOfSched();
  for (let d = 0; d < 7; d++) if (copyMask >> d & 1) next[d] = next[curDay].map((b) => ({ ...b }));
  sendSched(next);
};
const corr = (d) => { if (st) { const v = clamp(Math.round((st.tcor + d) * 10) / 10, -5, 5); if (pub("tcor", v.toFixed(1))) { st.tcor = v; renderSet(); } } };
$("corrLess").onclick = () => corr(-0.1);
$("corrMore").onclick = () => corr(0.1);
const frost = (d) => { if (presets) { const p = [presets[0], presets[1], clamp(presets[2] + d, 5, 30)]; if (pub("presets", p.map((v) => v.toFixed(1)).join(","))) { presets = p; renderSet(); } } };
$("frostLess").onclick = () => frost(-0.5);
$("frostMore").onclick = () => frost(0.5);
$("preOn").onclick = () => { if (st && pub("preheat", st.preon ? 0 : 1)) { st.preon = !st.preon; renderSet(); } };
$("update").onclick = () => {
  if (confirm("Nadograditi program termostata? Grijanje je isključeno dok traje.") && pub("update", 1)) { st.ota = "busy"; renderSet(); }
};
$("logout").onclick = () => {
  if (client) client.end(true);
  try { localStorage.removeItem(STORE + "pass"); sessionStorage.removeItem(STORE + "pass"); } catch (e) { /* ignore */ }
  showLogin();
};
$("showPass").onchange = () => { $("pass").type = $("showPass").checked ? "text" : "password"; };
$("loginForm").onsubmit = (e) => {
  e.preventDefault();
  const url = $("url").value.trim(), user = $("user").value.trim(), pass = $("pass").value, id = $("devid").value.trim();
  if (!/^[A-Za-z0-9_-]{1,23}$/.test(id)) return showLogin("ID smije sadržavati slova, brojke, - i _");
  try {
    localStorage.setItem(STORE + "conn", JSON.stringify({ url, user, id }));
    if ($("remember").checked) localStorage.setItem(STORE + "pass", pass); else localStorage.removeItem(STORE + "pass");
  } catch (err) { /* storage unavailable */ }
  connect(url, user, pass, id);
};
setInterval(fetchWeather, 15 * 60000);
setInterval(fetchLatest, 10 * 60000); fetchLatest();
setInterval(renderHome, 15000);

(function init() {
  let c = null, p = "";
  try { c = JSON.parse(localStorage.getItem(STORE + "conn") || "null"); p = localStorage.getItem(STORE + "pass") || sessionStorage.getItem(STORE + "pass") || ""; } catch (e) { /* ignore */ }
  if (c) { $("url").value = c.url; $("user").value = c.user; $("devid").value = c.id; $("remember").checked = !!localStorage.getItem(STORE + "pass"); }
  if (c && p) { $("pass").value = p; connect(c.url, c.user, p, c.id); } else showLogin();
})();
