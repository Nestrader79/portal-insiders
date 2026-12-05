"use strict";
// Comparar empresas con los coeficientes ideales (criterios.json), frente a la mediana de su sector,
// ranking de todo el universo y vista por sectores. Se carga DESPUÉS de app.js y analizar.js y usa sus globales
// ($, esc, dinero, pct, tabla, activar, E, ficha, analizar).
const C = { crit: null, vista: "comparar", ref: "", hist: "rev", rank: { s: "", cap: 0, q: "", completos: true } };
const SERIES = ["var(--s1)", "var(--s2)", "var(--s3)", "var(--s4)", "var(--s5)"];
const SEC_ES = {
  "Technology": "Tecnología", "Health Care": "Salud", "Finance": "Finanzas", "Consumer Discretionary": "Consumo discrecional",
  "Consumer Staples": "Consumo básico", "Industrials": "Industria", "Energy": "Energía", "Utilities": "Servicios públicos",
  "Real Estate": "Inmobiliario", "Basic Materials": "Materiales", "Telecommunications": "Telecomunicaciones", "Miscellaneous": "Otros",
};
const secEs = (s) => SEC_ES[s] || s || "—";

async function asegurarCriterios() {
  if (!C.crit) { try { C.crit = await (await fetch("criterios.json?v=" + Date.now())).json(); } catch { C.crit = { categorias: [], metricas: [] }; } }
  return C.crit;
}

// ---------- evaluación (misma lógica que scripts/fundamentales.py) ----------
function evaluar(v, c) {
  if (v == null || isNaN(v)) return null;
  const lo = c.min, hi = c.max;
  if ((lo == null || v >= lo) && (hi == null || v <= hi)) return 1;
  const tol = (x) => (c.tol != null ? c.tol : Math.abs(x) * 0.2);
  if (lo != null && v < lo && v >= lo - tol(lo)) return 0.5;
  if (hi != null && v > hi && v <= hi + tol(hi)) return 0.5;
  return 0;
}
const esNeg = (m, k) => (m?.neg || []).includes(k);
const estado = (m, c) => (esNeg(m, c.k) ? 0 : evaluar(m?.[c.k], c));
function puntajes(m) {
  const cats = {}, todos = [];
  C.crit.categorias.forEach((c) => (cats[c.id] = []));
  C.crit.metricas.forEach((c) => { const e = estado(m, c); if (e != null) { cats[c.cat].push(e); todos.push(e); } });
  const prom = (l) => (l.length ? Math.round((100 * l.reduce((a, b) => a + b, 0)) / l.length) : null);
  return { cats: Object.fromEntries(Object.entries(cats).map(([k, l]) => [k, prom(l)])), total: todos.length >= 8 ? prom(todos) : null,
    cumple: todos.filter((e) => e === 1).length, n: todos.length };
}
function fmtVal(v, c, m) {
  if (esNeg(m, c.k)) return `<span class="venta">negativo</span>`;
  if (v == null || isNaN(v)) return "—";
  switch (c.fmt) {
    case "x": if (c.k === "cobertura" && v >= 999) return "sin deuda"; if (c.k === "dn_ebitda" && v < 0) return "caja neta"; return v.toFixed(1) + "x";
    case "r": return v.toFixed(2);
    case "pp": return (v > 0 ? "+" : "") + (v * 100).toFixed(1) + " pp";
    case "anios": return m?.roic_n && m.roic_n[1] ? `${m.roic_n[0]} de ${m.roic_n[1]} años` : pct(v, 0) + " de los años";
    default: return pct(v);
  }
}
const ICONO = { 1: "✓", 0.5: "≈", 0: "✗" }, CLASE = { 1: "ok", 0.5: "cerca", 0: "no" }, TEXTO = { 1: "cumple", 0.5: "cerca", 0: "no cumple" };

// ---------- referencia (mediana de un grupo) ----------
function opcionesRef(f0) {
  const g = E.grupos || {}, o = [];
  if (f0?.sector && g.sectores?.[f0.sector]) o.push([`sec:${f0.sector}`, `Sector de ${f0.tk}: ${secEs(f0.sector)}`]);
  if (f0?.ind && g.industrias?.[f0.ind]) o.push([`ind:${f0.ind}`, `Industria de ${f0.tk}: ${f0.ind}`]);
  Object.keys(g.sectores || {}).filter((s) => s !== f0?.sector).forEach((s) => o.push([`sec:${s}`, `Sector: ${secEs(s)}`]));
  o.push(["uni", "Todo el universo (S&P 500 + radar)"]);
  return o;
}
function referencia(clave) {
  const g = E.grupos || {};
  if (clave.startsWith("sec:")) { const s = clave.slice(4), x = g.sectores?.[s]; return x && { nombre: `Mediana ${secEs(s)}`, corto: "Sector", ...x }; }
  if (clave.startsWith("ind:")) { const s = clave.slice(4), x = g.industrias?.[s]; return x && { nombre: `Mediana ${s}`, corto: "Industria", ...x }; }
  return g.universo && { nombre: "Mediana del universo", corto: "Universo", ...g.universo };
}

// ---------- gráficos ----------
function radar(series, tam = 340) {
  const cats = C.crit.categorias, k = cats.length, cx = tam / 2, cy = tam / 2 - 4, R = tam / 2 - 78;
  const ang = (i) => -Math.PI / 2 + (i * 2 * Math.PI) / k;
  const P = (i, v) => [cx + Math.cos(ang(i)) * R * v / 100, cy + Math.sin(ang(i)) * R * v / 100];
  const anillo = (v) => `<polygon points="${cats.map((_, i) => P(i, v).join(",")).join(" ")}" fill="none" stroke="var(--linea)"/>`;
  const ejes = cats.map((c, i) => {
    const [x, y] = P(i, 100), [lx, ly] = P(i, 122), cos = Math.cos(ang(i));
    return `<line x1="${cx}" y1="${cy}" x2="${x}" y2="${y}" stroke="var(--linea)"/>
      <text x="${lx}" y="${ly + 4}" font-size="11.5" text-anchor="${Math.abs(cos) < 0.2 ? "middle" : cos > 0 ? "start" : "end"}" fill="var(--suave)">${esc(c.n)}</text>`;
  }).join("");
  const polis = series.map((s) => {
    const pts = cats.map((c, i) => P(i, s.v[c.id] ?? 0));
    return `<polygon points="${pts.map((p) => p.join(",")).join(" ")}" fill="${s.ref ? "none" : s.c}" fill-opacity="0.13" stroke="${s.ref ? "var(--suave)" : s.c}" stroke-width="2" ${s.ref ? 'stroke-dasharray="5 4"' : ""} stroke-linejoin="round"/>` +
      pts.map((p, i) => `<circle cx="${p[0]}" cy="${p[1]}" r="${s.ref ? 3 : 4}" fill="${s.ref ? "var(--suave)" : s.c}" stroke="var(--papel)" stroke-width="2"><title>${esc(s.n)} · ${esc(cats[i].n)}: ${s.v[cats[i].id] ?? "sin datos"}</title></circle>`).join("");
  }).join("");
  return `<svg viewBox="0 0 ${tam} ${tam - 10}" class="radar" role="img" aria-label="Puntaje por categoría">${[25, 50, 75, 100].map(anillo).join("")}${ejes}${polis}</svg>`;
}

function tira(c, puntos, ref) {
  const W = 240, H = 30, pad = 10, yc = 15;
  const thr = [c.min, c.max].filter((x) => x != null);
  const vals = puntos.map((p) => p.v).concat(ref != null ? [ref] : []).filter((x) => x != null && isFinite(x) && x < 999);
  if (!vals.length) return "";
  const esc0 = Math.max(...thr.map(Math.abs), 0) || 0.1;
  let lo = Math.min(...thr, ...vals), hi = Math.max(...thr, ...vals);
  lo = Math.max(lo, Math.min(...thr) - 2.5 * esc0); hi = Math.min(hi, Math.max(...thr) + 2.5 * esc0);
  if (hi - lo < 1e-9) { lo -= esc0; hi += esc0; }
  const mg = (hi - lo) * 0.06; lo -= mg; hi += mg;
  const X = (v) => pad + ((Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo)) * (W - 2 * pad);
  const z1 = X(c.min ?? lo), z2 = X(c.max ?? hi);
  const marca = (v, color, titulo, r = 5) => {
    const fuera = v > hi ? 1 : v < lo ? -1 : 0, x = X(v);
    if (fuera) return `<path d="M${x + fuera * 2} ${yc}l${-fuera * 8} -6v12z" fill="${color}" stroke="var(--papel)" stroke-width="1.5"><title>${titulo}</title></path>`;
    return `<circle cx="${x}" cy="${yc}" r="${r}" fill="${color}" stroke="var(--papel)" stroke-width="2"><title>${titulo}</title></circle>`;
  };
  const refM = ref != null ? (() => { const x = X(ref); return `<path d="M${x} ${yc - 7}l6 7l-6 7l-6 -7z" fill="none" stroke="var(--suave)" stroke-width="2"><title>Mediana de referencia</title></path>`; })() : "";
  return `<svg width="${W}" height="${H}" class="tira"><rect x="${z1}" y="${yc - 7}" width="${Math.max(z2 - z1, 1)}" height="14" rx="4" fill="var(--verde-f)"><title>Zona ideal: ${esc(c.txt)}</title></rect>
    <line x1="${pad}" x2="${W - pad}" y1="${yc}" y2="${yc}" stroke="var(--linea)"/>${refM}${puntos.filter((p) => p.v != null).map((p) => marca(p.v, p.c, p.t)).join("")}</svg>`;
}

// EBIT de cada año: utilidad operativa o, si no la reporta, utilidad antes de impuestos + intereses (igual que fundamentales.py)
function ebitAnual(f) {
  const a = f.a || {}, fin = f.sector === "Finance" || /bank|insurance/i.test(f.ind || "");
  const n = Math.max((a.oi || []).length, (a.pti || []).length);
  return Array.from({ length: n }, (_, i) => a.oi?.[i] ?? (fin || a.pti?.[i] == null ? null : a.pti[i] + (a.int?.[i] || 0)));
}
function pasoBonito(r) { const p = Math.pow(10, Math.floor(Math.log10(r || 1))), n = r / p; return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p; }
function historia(fs, tipo) {
  const defs = {
    rev: { n: "Ventas (año inicial = 100)", base: true, f: (f) => f.a?.rev },
    eps: { n: "BPA (año inicial = 100)", base: true, f: (f) => f.a?.eps },
    mn: { n: "Margen neto", meta: 0.10, f: (f) => (f.a?.rev || []).map((r, i) => (r > 0 && f.a.ni?.[i] != null ? f.a.ni[i] / r : null)) },
    mfcf: { n: "Margen de flujo libre", f: (f) => (f.a?.rev || []).map((r, i) => { const o = f.a.ocf?.[i]; return r > 0 && o != null ? (o - (f.a.capex?.[i] || 0)) / r : null; }) },
    roic: { n: "ROIC", meta: 0.15, f: (f) => ebitAnual(f).map((o, i) => { const e = f.b?.eq?.[i]; if (o == null || e == null || (f.b.deuda?.[i] == null && (f.a.int?.[i] || 0) > 0)) return null; const cap = e + (f.b.deuda?.[i] || 0) - (f.b.cash?.[i] || 0); return cap > 0 ? (o * 0.79) / cap : null; }) },
    acc: { n: "Acciones en circulación (año inicial = 100)", base: true, f: (f) => f.a?.shw },
  };
  const d = defs[tipo];
  const años = [...new Set(fs.flatMap((f) => (f.fy || []).map((x) => +x.slice(0, 4))))].sort((a, b) => a - b).slice(-11);
  const series = fs.map((f, j) => {
    const raw = d.f(f) || [], porAño = {};
    (f.fy || []).forEach((x, i) => (porAño[+x.slice(0, 4)] = raw[i]));
    let v = años.map((a) => porAño[a] ?? null);
    if (d.base) { const b = v.find((x) => x != null); v = b > 0 ? v.map((x) => (x == null ? null : (x / b) * 100)) : v.map(() => null); }
    return { tk: f.tk, c: SERIES[j], v };
  });
  const todos = series.flatMap((s) => s.v.filter((x) => x != null && isFinite(x)));
  if (!todos.length) return `<div class="vacio">Sin datos para este gráfico${tipo === "roic" ? " (el ROIC histórico aparece cuando se renueven los estados financieros, en la próxima actualización)" : ""}.</div>`;
  const W = 760, H = 250, ml = 52, mr = 14, mt = 10, mb = 26;
  let mn = Math.min(...todos, d.base ? 100 : 0, d.meta ?? 0), mx = Math.max(...todos, d.base ? 100 : 0, d.meta ?? 0);
  const paso = pasoBonito((mx - mn) / 4 || 1); mn = Math.floor(mn / paso) * paso; mx = Math.ceil(mx / paso) * paso;
  const X = (i) => ml + (años.length < 2 ? 0 : (i / (años.length - 1)) * (W - ml - mr)), Y = (v) => mt + ((mx - v) / (mx - mn || 1)) * (H - mt - mb);
  const fmtY = (v) => (d.base ? Math.round(v) : Math.round(v * 100) + "%");
  let ejes = "";
  for (let v = mn; v <= mx + paso / 2; v += paso) ejes += `<line x1="${ml}" x2="${W - mr}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--linea)" ${Math.abs(v - (d.base ? 100 : 0)) < 1e-9 ? 'stroke-width="1.5"' : 'stroke-dasharray="2 4"'}/><text x="${ml - 6}" y="${Y(v) + 4}" font-size="11" text-anchor="end" fill="var(--suave)">${fmtY(v)}</text>`;
  if (d.meta != null) ejes += `<line x1="${ml}" x2="${W - mr}" y1="${Y(d.meta)}" y2="${Y(d.meta)}" stroke="var(--verde)" stroke-width="1.5" stroke-dasharray="6 4"/><text x="${W - mr}" y="${Y(d.meta) - 5}" font-size="11" text-anchor="end" fill="var(--verde)">tu mínimo ideal ${Math.round(d.meta * 100)}%</text>`;
  ejes += años.map((a, i) => `<text x="${X(i)}" y="${H - 6}" font-size="11" text-anchor="middle" fill="var(--suave)">${a}</text>`).join("");
  const lineas = series.map((s) => {
    const segs = []; let cur = [];
    s.v.forEach((v, i) => { if (v == null || !isFinite(v)) { if (cur.length) segs.push(cur); cur = []; } else cur.push(`${X(i)},${Y(v)}`); });
    if (cur.length) segs.push(cur);
    return segs.map((p) => `<polyline fill="none" stroke="${s.c}" stroke-width="2" stroke-linejoin="round" points="${p.join(" ")}"/>`).join("") +
      s.v.map((v, i) => (v == null || !isFinite(v) ? "" : `<circle cx="${X(i)}" cy="${Y(v)}" r="3" fill="${s.c}" stroke="var(--papel)" stroke-width="1.5"/>`)).join("");
  }).join("");
  const anchoCol = años.length > 1 ? (W - ml - mr) / (años.length - 1) : W;
  const hits = años.map((a, i) => `<rect x="${X(i) - anchoCol / 2}" y="${mt}" width="${anchoCol}" height="${H - mt - mb}" fill="transparent" class="hit"><title>${a}\n${series.map((s) => `${s.tk}: ${s.v[i] == null ? "—" : d.base ? Math.round(s.v[i]) : pct(s.v[i])}`).join("\n")}</title></rect>`).join("");
  return `<svg viewBox="0 0 ${W} ${H}" class="hist" role="img" aria-label="${esc(d.n)}">${ejes}${lineas}${hits}</svg>`;
}
const leyenda = (fs, ref) => `<div class="leyenda">${fs.map((f, i) => `<span><i style="background:${SERIES[i]}"></i>${esc(f.tk)}</span>`).join("")}${ref ? `<span><i class="ref"></i>${esc(ref)}</span>` : ""}</div>`;

// ---------- bloque de criterios (lo usan Comparar y Analizar empresa) ----------
function bloqueCriterios(fs, ref, { titulo = true } = {}) {
  const ps = fs.map((f) => puntajes(f.m || {})), pr = ref ? puntajes(ref.m || {}) : null;
  const cats = C.crit.categorias;
  const tarjetas = fs.map((f, i) => {
    const p = ps[i];
    return `<div class="tarjeta-p"><div class="tp-cab"><i style="background:${SERIES[i]}"></i><b>${esc(f.tk)}</b><span>${esc((f.n || "").slice(0, 30))}</span></div>
      <div class="tp-num">${p.total ?? "—"}<small>/100</small></div>
      <div class="ayuda" style="margin:0 0 6px">cumple ${p.cumple} de ${p.n} criterios con datos</div>
      ${cats.map((c) => { const v = p.cats[c.id]; return `<div class="tp-cat"><span>${esc(c.n)}</span><div class="barra-g"><div class="${v == null ? "" : v >= 67 ? "b-ok" : v >= 34 ? "b-cerca" : "b-no"}" style="width:${v ?? 0}%"></div></div><b>${v ?? "—"}</b></div>`; }).join("")}</div>`;
  }).join("");
  const tarjRef = ref ? `<div class="tarjeta-p ref"><div class="tp-cab"><i class="ref"></i><b>${esc(ref.corto)}</b><span>${esc(ref.nombre)} · ${ref.n} empresas</span></div>
      <div class="tp-num">${pr.total ?? "—"}<small>/100</small></div><div class="ayuda" style="margin:0 0 6px">la empresa "típica" del grupo</div>
      ${cats.map((c) => { const v = pr.cats[c.id]; return `<div class="tp-cat"><span>${esc(c.n)}</span><div class="barra-g"><div class="b-ref" style="width:${v ?? 0}%"></div></div><b>${v ?? "—"}</b></div>`; }).join("")}</div>` : "";
  const series = fs.map((f, i) => ({ n: f.tk, c: SERIES[i], v: ps[i].cats })).concat(ref ? [{ n: ref.nombre, ref: true, v: pr.cats }] : []);
  const tablas = cats.map((cat) => {
    const ms = C.crit.metricas.filter((c) => c.cat === cat.id);
    const filas = ms.map((c) => {
      const vals = fs.map((f) => (esNeg(f.m, c.k) ? null : f.m?.[c.k]));
      const oks = vals.map((v, i) => (estado(fs[i].m, c) === 1 && v != null && v < 999 ? v : null)).filter((v) => v != null);
      const mejor = fs.length > 1 && c.dir && oks.length > 1 && new Set(oks.map((v) => v.toFixed(4))).size > 1 ? (c.dir > 0 ? Math.max(...oks) : Math.min(...oks)) : null;
      const celdas = fs.map((f, i) => {
        const e = estado(f.m, c), v = vals[i];
        const exc = c.exc != null && v != null && v >= c.exc ? ` <span class="exc" title="Excelente">★</span>` : "";
        return `<td class="num ev ${e == null ? "" : CLASE[e]}" title="${e == null ? "sin dato" : TEXTO[e]}">${e == null ? "" : `<span class="ic">${ICONO[e]}</span>`}${mejor != null && v === mejor ? "<b>" : ""}${fmtVal(f.m?.[c.k], c, f.m)}${mejor != null && v === mejor ? "</b>" : ""}${exc}</td>`;
      }).join("");
      const rv = ref?.m?.[c.k];
      return `<tr><td><span class="crit-n" title="${esc(c.formula)}. ${esc(c.para)}">${esc(c.n)}</span></td><td class="ayuda ideal">${esc(c.txt)}</td>${celdas}
        ${ref ? `<td class="num ref-c">${rv == null ? "—" : fmtVal(rv, c, null)}</td>` : ""}
        <td class="tira-c">${tira(c, fs.map((f, i) => ({ v: esNeg(f.m, c.k) ? null : f.m?.[c.k], c: SERIES[i], t: `${f.tk}: ${fmtVal(f.m?.[c.k], c, f.m).replace(/<[^>]+>/g, "")}` })), rv)}</td></tr>`;
    }).join("");
    return `<div class="cat-bloque"><h3>${esc(cat.n)} <span class="ayuda">· ${esc(cat.d)}</span></h3>
      <div class="envoltura"><table class="crit fija" style="min-width:${380 + fs.length * 112 + (ref ? 90 : 0) + 260}px"><colgroup><col style="width:200px"><col style="width:180px">${fs.map(() => '<col style="width:112px">').join("")}${ref ? '<col style="width:90px">' : ""}<col></colgroup><thead><tr><th>Coeficiente</th><th>Ideal</th>${fs.map((f, i) => `<th class="num"><i class="pt-color" style="background:${SERIES[i]}"></i>${esc(f.tk)}</th>`).join("")}${ref ? `<th class="num">${esc(ref.corto)}</th>` : ""}<th>Dónde queda cada una <span class="ayuda">(verde = zona ideal, ◇ = ${ref ? "mediana" : "—"})</span></th></tr></thead><tbody>${filas}</tbody></table></div></div>`;
  }).join("");
  return `${titulo ? "" : ""}<div class="puntaje-zona"><div class="radar-c">${radar(series)}${leyenda(fs, ref?.nombre)}</div><div class="tarjetas-p">${tarjetas}${tarjRef}</div></div>
    <p class="ayuda">Puntaje = % de tus criterios que cumple (✓ vale 1, ≈ cerca vale ½, ✗ vale 0). Los criterios sin datos no cuentan. Pasa el mouse sobre el nombre de un coeficiente para ver su fórmula.</p>
    ${tablas}`;
}

// ---------- vista Comparación ----------
let compTks = [];
try { compTks = JSON.parse(localStorage.getItem("comparar") || "[]"); } catch {}
function agregarAComparar(t) { t = (t || "").trim().toUpperCase(); if (t && !compTks.includes(t) && compTks.length < 5) compTks.push(t); }

async function comparar() {
  await asegurarCriterios();
  try { localStorage.setItem("comparar", JSON.stringify(compTks)); } catch {}
  document.querySelectorAll("#cmp-vistas button").forEach((b) => b.classList.toggle("activo", b.dataset.v === C.vista));
  ["comparar", "ranking", "sectores", "criterios"].forEach((v) => ($("#cmp-v-" + v).hidden = v !== C.vista));
  $("#cmp-barra").hidden = C.vista !== "comparar";
  if (C.vista === "ranking") return ranking();
  if (C.vista === "sectores") return sectores();
  if (C.vista === "criterios") return misCriterios();
  $("#cmp-chips").innerHTML = compTks.map((t, i) => `<span class="chip a"><i class="pt-color" style="background:${SERIES[i]}"></i>${esc(t)} <a href="#" data-q="${esc(t)}" title="Quitar">✕</a></span>`).join("");
  $("#cmp-chips").querySelectorAll("[data-q]").forEach((a) => (a.onclick = (e) => { e.preventDefault(); compTks = compTks.filter((x) => x !== a.dataset.q); comparar(); }));
  const res = $("#cmp-v-comparar");
  const fs = (await Promise.all(compTks.map(ficha))).filter((f) => f && !f.sin_datos);
  const faltan = compTks.filter((t) => !fs.some((f) => f.tk === t));
  if (!fs.length) {
    res.innerHTML = `<div class="vacio">Agrega de 2 a 5 empresas para compararlas (por ejemplo V, MA y PYPL), o busca candidatas en la pestaña <a href="#" data-vista="ranking">Ranking</a>.</div>`;
    res.querySelectorAll("[data-vista]").forEach((a) => (a.onclick = (e) => { e.preventDefault(); C.vista = "ranking"; comparar(); }));
    return;
  }
  const ops = opcionesRef(fs[0]);
  if (!ops.some(([k]) => k === C.ref)) C.ref = ops[0][0];
  const ref = referencia(C.ref);
  const financieras = fs.filter((f) => /financ|bank|insur|real estate/i.test((f.sector || "") + " " + (f.ind || ""))).map((f) => f.tk);
  res.innerHTML = `
    ${faltan.length ? `<div class="demo">Sin estados financieros para: ${faltan.map(esc).join(", ")} (empresa extranjera que reporta con IFRS o fuera del universo).</div>` : ""}
    ${financieras.length ? `<div class="demo">${financieras.join(", ")}: banco, aseguradora o inmobiliaria. Varios coeficientes (EBITDA, current ratio, flujo libre) no se interpretan igual en estas empresas.</div>` : ""}
    <div class="panel"><div class="cab"><div><h2>¿Cuál cumple mejor tus criterios?</h2>
      <p class="ayuda">Los valores ideales vienen de tu Excel de coeficientes. Compara cada empresa con ellos y con la empresa típica de su grupo.</p></div>
      <label class="ref-sel">Comparar contra <select id="cmp-ref">${ops.map(([k, n]) => `<option value="${esc(k)}" ${k === C.ref ? "selected" : ""}>${esc(n)}</option>`).join("")}</select></label></div>
      ${bloqueCriterios(fs, ref)}
    </div>
    <div class="panel"><h2>Historia de 10 años</h2>
      <div class="seg" id="cmp-hist">${[["rev", "Ventas"], ["eps", "BPA"], ["mn", "Margen neto"], ["mfcf", "Margen flujo libre"], ["roic", "ROIC"], ["acc", "Acciones"]].map(([k, n]) => `<button data-h="${k}" class="${k === C.hist ? "activo" : ""}">${n}</button>`).join("")}</div>
      <p class="ayuda" id="cmp-hist-nota" style="margin-top:8px"></p>
      <div id="cmp-hist-g"></div>${leyenda(fs)}
    </div>
    <div class="panel"><h2>Otros datos</h2>${otrosDatos(fs)}</div>`;
  $("#cmp-ref").onchange = (e) => { C.ref = e.target.value; comparar(); };
  const pintarHist = () => {
    $("#cmp-hist-g").innerHTML = historia(fs, C.hist);
    $("#cmp-hist-nota").textContent = { rev: "Ventas de cada año, con el primer año = 100: así se comparan empresas de distinto tamaño.", eps: "Utilidad por acción (ajustada por splits), primer año = 100.", mn: "Utilidad neta / ventas de cada año. La línea verde es tu mínimo ideal (10%).", mfcf: "Flujo de caja libre / ventas de cada año.", roic: "Retorno sobre el capital invertido de cada año. La línea verde es tu mínimo ideal (15%).", acc: "Acciones diluidas, primer año = 100. Si baja, la empresa recompra acciones; si sube, diluye." }[C.hist];
    $("#cmp-hist").querySelectorAll("button").forEach((b) => b.classList.toggle("activo", b.dataset.h === C.hist));
  };
  $("#cmp-hist").querySelectorAll("button").forEach((b) => (b.onclick = () => { C.hist = b.dataset.h; pintarHist(); }));
  pintarHist();
  res.querySelectorAll("[data-ana]").forEach((b) => (b.onclick = () => analizar(b.dataset.ana)));
}

function otrosDatos(fs) {
  const filas = [
    ["Precio", (f) => (f.precio ? "$" + f.precio.toFixed(2) : "—")],
    ["Capitalización", (f) => dinero(f.mcap)],
    ["Sector", (f) => esc(secEs(f.sector))],
    ["Industria", (f) => esc(f.ind || "—")],
    ["Ventas (12 meses)", (f) => dinero(f.ttm?.rev)],
    ["Margen bruto", (f) => pct(f.m?.mb)],
    ["Margen operativo", (f) => pct(f.m?.mo)],
    ["Margen de flujo libre", (f) => pct(f.m?.mfcf)],
    ["Deuda / caja", (f) => `${deudaDesc(f) ? "desconocida" : dinero(f.bal?.deuda)} / ${dinero(f.bal?.cash)}`],
    ["Goodwill / activos", (f) => pct(f.m?.gw_act)],
    ["Rendimiento del flujo libre", (f) => pct(f.m?.fcfy) + (E.bono != null && f.m?.fcfy != null ? ` <span class="ayuda">(${f.m.fcfy > E.bono ? "mayor" : "menor"} que el bono ${pct(E.bono)})</span>` : "")],
    ["Crecimiento que exige el precio", (f) => pct(f.m?.g_impl)],
    ["Datos hasta", (f) => esc(f.ttm_fin || "—")],
  ];
  return `<div class="envoltura"><table class="cmp"><thead><tr><th></th>${fs.map((f, i) => `<th class="num"><i class="pt-color" style="background:${SERIES[i]}"></i>${esc(f.tk)}</th>`).join("")}</tr></thead>
    <tbody>${filas.map(([n, g]) => `<tr><td>${n}</td>${fs.map((f) => `<td class="num">${g(f)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>
    <p class="ayuda">"Crecimiento que exige el precio" es el DCF inverso (tasa ${pct(E.tasa)}, 10 años, 2.5% perpetuo): menos es mejor.</p>
    <div class="filtros">${fs.map((f) => `<button class="mas" data-ana="${esc(f.tk)}" style="margin:0">Analizar ${esc(f.tk)} →</button>`).join("")}</div>`;
}

// ---------- vista Ranking ----------
function filasRanking() {
  const r = C.rank, q = r.q.trim().toUpperCase();
  return Object.entries(E.indice).filter(([t, x]) => !x.sd && x.pt != null && (!r.s || x.s === r.s) && (x.mcap || 0) >= r.cap && (!r.completos || x.nc >= 18) &&
    (!q || t.includes(q) || (x.n || "").toUpperCase().includes(q)))
    .map(([t, x]) => ({ tk: t, n: x.n || "", s: secEs(x.s), pt: x.pt, nc: x.nc, ...Object.fromEntries(C.crit.categorias.map((c, i) => [c.id, x.pc?.[i] ?? null])),
      pe: x.pe, ng: x.ng || [], roic: x.roic, c_rev5: x.c_rev5, mcap: x.mcap }));
}
const celdaCat = (v) => (v == null ? "—" : `<span class="heat ${v >= 67 ? "ok" : v >= 34 ? "cerca" : "no"}">${v}</span>`);
function ranking() {
  const r = C.rank, cont = $("#cmp-v-ranking");
  if (!cont.dataset.listo) {
    cont.dataset.listo = 1;
    cont.innerHTML = `<p class="ayuda">Todas las empresas del universo (S&amp;P 500 + las que aparecen en el radar) ordenadas por cuántos de tus criterios cumplen. Es un punto de partida para investigar, no una recomendación.</p>
      <div class="filtros"><input id="rk-q" placeholder="Ticker o empresa" value="${esc(r.q)}">
        <select id="rk-s"><option value="">Todos los sectores</option>${Object.keys(E.grupos?.sectores || {}).map((s) => `<option value="${esc(s)}">${esc(secEs(s))}</option>`).join("")}</select>
        <select id="rk-cap"><option value="0">Cualquier tamaño</option><option value="2e9">Capitalización ≥ $2 mil M</option><option value="1e10">≥ $10 mil M</option><option value="5e10">≥ $50 mil M</option></select>
        <label class="chk"><input type="checkbox" id="rk-c" ${r.completos ? "checked" : ""}> Solo con datos suficientes (18 o más criterios)</label></div>
      <div id="rk-tabla"></div>`;
    const leer = () => { r.q = $("#rk-q").value; r.s = $("#rk-s").value; r.cap = +$("#rk-cap").value; r.completos = $("#rk-c").checked; pintarRanking(true); };
    ["#rk-q", "#rk-s", "#rk-cap", "#rk-c"].forEach((s) => $(s).addEventListener("input", leer));
    cont.addEventListener("click", (e) => {
      const b = e.target.closest("[data-add]"); if (!b) return;
      agregarAComparar(b.dataset.add); C.vista = "comparar"; comparar();
    });
  }
  $("#rk-s").value = r.s;
  pintarRanking(true);
}
function pintarRanking(reset) {
  const cats = C.crit.categorias;
  tabla("#rk-tabla", [
    { k: "tk", t: "Empresa", f: (x) => `${tk(x.tk)} <span class="ayuda">${esc(x.n.slice(0, 30))}</span>` },
    { k: "s", t: "Sector" },
    { k: "pt", t: "Puntaje", n: 1, f: (x) => `<span class="pt-barra"><span style="width:${x.pt}%"></span></span> <b>${x.pt}</b>` },
    ...cats.map((c) => ({ k: c.id, t: c.n.split(" ")[0], n: 1, f: (x) => celdaCat(x[c.id]) })),
    { k: "pe", t: "PER", n: 1, f: (x) => (x.pe != null ? x.pe.toFixed(1) : x.ng.includes("pe") ? `<span class="venta">neg.</span>` : "—") },
    { k: "roic", t: "ROIC", n: 1, f: (x) => pct(x.roic) },
    { k: "c_rev5", t: "Crec. ventas", n: 1, f: (x) => pct(x.c_rev5) },
    { k: "mcap", t: "Capitalización", n: 1, f: (x) => dinero(x.mcap) },
    { k: "add", t: "", f: (x) => `<button class="mini" data-add="${esc(x.tk)}" ${compTks.includes(x.tk) || compTks.length >= 5 ? "disabled" : ""}>+ Comparar</button>` },
  ], filasRanking(), { orden: "pt", lim: 100, reset, vacio: "Ninguna empresa con estos filtros." });
}

// ---------- vista Sectores ----------
function sectores() {
  const g = E.grupos || {}, claves = ["pe", "ev_fcf", "mn", "roic", "c_rev5", "c_eps5", "dn_ebitda", "dy", "payout"];
  const crit = Object.fromEntries(C.crit.metricas.map((c) => [c.k, c]));
  const filas = [["", "Todo el universo", g.universo], ...Object.entries(g.sectores || {}).map(([s, x]) => [s, secEs(s), x])].filter(([, , x]) => x);
  $("#cmp-v-sectores").innerHTML = `<p class="ayuda">Mediana de cada sector: la empresa "típica". Sirve para saber si un PER de 30 es caro (en servicios públicos) o normal (en tecnología). El color indica si la mediana cumple tu valor ideal. Haz clic en un sector para ver su ranking.</p>
    <div class="envoltura"><table class="crit"><thead><tr><th>Sector</th><th class="num">Empresas</th><th class="num">Puntaje mediano</th>${claves.map((k) => `<th class="num" title="Ideal: ${esc(crit[k].txt)}">${esc(crit[k].n)}</th>`).join("")}</tr></thead>
    <tbody>${filas.map(([s, n, x]) => `<tr><td><a href="#" data-sec="${esc(s)}">${esc(n)}</a></td><td class="num">${x.n}</td><td class="num">${celdaCat(x.m.pt != null ? Math.round(x.m.pt) : null)}</td>
      ${claves.map((k) => { const e = evaluar(x.m[k], crit[k]); return `<td class="num ev ${e == null ? "" : CLASE[e]}">${fmtVal(x.m[k], crit[k], null)}</td>`; }).join("")}</tr>`).join("")}
      <tr><td class="ayuda">Tu valor ideal</td><td></td><td></td>${claves.map((k) => `<td class="num ayuda envuelve-c">${esc(crit[k].txt)}</td>`).join("")}</tr></tbody></table></div>`;
  $("#cmp-v-sectores").querySelectorAll("[data-sec]").forEach((a) => (a.onclick = (e) => { e.preventDefault(); C.rank.s = a.dataset.sec; C.vista = "ranking"; comparar(); }));
}

// ---------- vista Mis criterios ----------
function misCriterios() {
  const cr = C.crit;
  $("#cmp-v-criterios").innerHTML = `<p class="ayuda">Los coeficientes y valores ideales de tu Excel. Son los que usan el puntaje, la comparación y el ranking. Para cambiarlos se edita el archivo <code>docs/criterios.json</code> del repositorio.</p>
    ${cr.categorias.map((cat) => `<div class="cat-bloque"><h3>${esc(cat.n)} <span class="ayuda">· ${esc(cat.d)}</span></h3><div class="envoltura"><table class="crit"><thead><tr><th>Coeficiente</th><th>Ideal</th><th>Fórmula</th><th>Para qué sirve</th></tr></thead><tbody>
      ${cr.metricas.filter((c) => c.cat === cat.id).map((c) => `<tr><td><b>${esc(c.n)}</b></td><td>${esc(c.txt)}</td><td class="ayuda envuelve">${esc(c.formula)}</td><td class="envuelve">${esc(c.para)}</td></tr>`).join("")}</tbody></table></div></div>`).join("")}
    ${(cr.no_disponibles || []).map((x) => `<div class="demo"><b>${esc(x.n)}</b> (${esc(x.txt)}): ${esc(x.por_que)}</div>`).join("")}`;
}

// ---------- Analizar empresa: ¿cumple tus criterios? ----------
async function criteriosEmpresa(f, cont) {
  await asegurarCriterios();
  const ops = opcionesRef(f), clave = ops[0]?.[0] || "uni";
  const pintar = (k) => {
    cont.innerHTML = `<div class="cab"><div><h2>3 · ¿Cumple tus criterios?</h2><p class="ayuda">Los coeficientes de tu Excel, frente a la empresa típica de su grupo.</p></div>
      <label class="ref-sel">Comparar contra <select>${ops.map(([o, n]) => `<option value="${esc(o)}" ${o === k ? "selected" : ""}>${esc(n)}</option>`).join("")}</select></label></div>
      ${bloqueCriterios([f], referencia(k))}
      <div class="filtros"><button class="mas" style="margin:0" data-cmp="${esc(f.tk)}">Comparar ${esc(f.tk)} con otras empresas →</button></div>`;
    cont.querySelector("select").onchange = (e) => pintar(e.target.value);
    cont.querySelector("[data-cmp]").onclick = () => { agregarAComparar(f.tk); C.vista = "comparar"; activar("comparar"); comparar(); };
  };
  pintar(clave);
}

// ---------- eventos ----------
const agregarComp = () => { agregarAComparar($("#cmp-tk").value); $("#cmp-tk").value = ""; comparar(); };
$("#cmp-add").onclick = agregarComp;
$("#cmp-tk").addEventListener("keydown", (e) => { if (e.key === "Enter") agregarComp(); });
document.querySelectorAll("#cmp-vistas button").forEach((b) => (b.onclick = () => { C.vista = b.dataset.v; comparar(); }));
document.querySelectorAll('nav button[data-tab="comparar"]').forEach((b) => b.addEventListener("click", comparar));
