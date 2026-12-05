"""Fichas de empresa: estados financieros (SEC XBRL), precio y capitalización (Nasdaq), bono a 10 años (Tesoro).

Genera:
- docs/data/emp/<TICKER>.json  ficha completa por empresa (se carga al abrirla)
- docs/data/empresas.json      índice con nombre, sector, valoración, puntaje según docs/criterios.json
                               y medianas por sector, industria y universo
"""
import csv
import io
import json
import math
import os
import statistics
from datetime import date, datetime, timedelta

from comun import DATOS, Cliente, ahora_iso, guardar, leer, log

CARPETA = DATOS / "emp"
VERSION_FICHA = 6        # súbelo si cambian los conceptos extraídos: obliga a volver a bajar todas las fichas
CRITERIOS = json.loads((DATOS.parent / "criterios.json").read_text(encoding="utf-8"))
REFRESCO_DIAS = 7        # cada cuántos días se vuelven a bajar los estados financieros
MAX_SEC_POR_CORRIDA = 1500
SP500_CSV = "https://raw.githubusercontent.com/datasets/s-and-p-500-companies/main/data/constituents.csv"
NASDAQ_SCREENER = "https://api.nasdaq.com/api/screener/stocks?tableonly=true&limit=10000&download=true"
FRED_10Y = "https://fred.stlouisfed.org/graph/fredgraph.csv?id=DGS10"

FLUJOS = {  # conceptos de periodo (se suman en el año)
    "rev": ["Revenues", "RevenueFromContractWithCustomerExcludingAssessedTax",
            "RevenueFromContractWithCustomerIncludingAssessedTax", "SalesRevenueNet", "SalesRevenueGoodsNet",
            "RevenuesNetOfInterestExpense"],
    "gp": ["GrossProfit"],
    "cogs": ["CostOfRevenue", "CostOfGoodsAndServicesSold", "CostOfGoodsSold"],
    "oi": ["OperatingIncomeLoss"],
    "ni": ["NetIncomeLoss", "ProfitLoss"],
    "ocf": ["NetCashProvidedByUsedInOperatingActivities",
            "NetCashProvidedByUsedInOperatingActivitiesContinuingOperations"],
    "capex": ["PaymentsToAcquirePropertyPlantAndEquipment", "PaymentsToAcquireProductiveAssets",
              "PaymentsToAcquireOtherPropertyPlantAndEquipment",            # Lilly
              "PaymentsToAcquireOilAndGasPropertyAndEquipment",              # petroleras
              "PaymentsToExploreAndDevelopOilAndGasProperties",
              "PaymentsForConstructionInProcess",                            # eléctricas
              "PaymentsForCapitalImprovements", "PaymentsToDevelopRealEstateAssets"],  # REIT
    "sbc": ["ShareBasedCompensation", "AllocatedShareBasedCompensationExpense"],
    "div": ["PaymentsOfDividends", "PaymentsOfDividendsCommonStock", "PaymentsOfOrdinaryDividends",
            "DividendsCommonStockCash"],  # Pfizer, J&J, Colgate...
    "rec": ["PaymentsForRepurchaseOfCommonStock"],
    "eps": ["EarningsPerShareDiluted", "EarningsPerShareBasic"],
    "shw": ["WeightedAverageNumberOfDilutedSharesOutstanding", "WeightedAverageNumberOfSharesOutstandingBasic"],
    "da": ["DepreciationDepletionAndAmortization", "DepreciationAmortizationAndAccretionNet",
           "DepreciationAndAmortization", "Depreciation"],
    "pti": ["IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest",
            "IncomeLossFromContinuingOperationsBeforeIncomeTaxesMinorityInterestAndIncomeLossFromEquityMethodInvestments"],
    "int": ["InterestExpense", "InterestExpenseNonoperating", "InterestExpenseDebt", "InterestAndDebtExpense",
            "InterestPaidNet"],
}
SALDOS = {  # conceptos de saldo (a una fecha)
    "cash": ["CashAndCashEquivalentsAtCarryingValue",
             "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents", "Cash"],
    "sti": ["ShortTermInvestments", "MarketableSecuritiesCurrent", "AvailableForSaleSecuritiesDebtSecuritiesCurrent"],
    "eq": ["StockholdersEquity", "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest"],
    "assets": ["Assets"],
    "ca": ["AssetsCurrent"],
    "cl": ["LiabilitiesCurrent"],
    "liab": ["Liabilities"],
    "gw": ["Goodwill"],
}
ANUAL = ("10-K", "10-K/A", "10-KT", "10-KT/A")
# Deuda: las empresas usan etiquetas distintas; se calculan varios totales posibles y se toma el mayor.
DEUDA_TOTAL = ["LongTermDebt", "DebtLongtermAndShorttermCombinedAmount", "DebtInstrumentCarryingAmount",
               "LongTermDebtAndCapitalLeaseObligationsIncludingCurrentMaturities", "DebtAndCapitalLeaseObligations",
               "NotesPayable"]
DEUDA_PARTES = ["SeniorNotes", "SecuredDebt", "UnsecuredDebt", "OtherNotesPayable"]  # REIT: se suman
DEUDA_LARGO = ["LongTermDebtNoncurrent", "LongTermDebtAndCapitalLeaseObligations", "LongTermNotesAndLoans", "LongTermNotesPayable",
               "SeniorLongTermNotes", "ConvertibleDebtNoncurrent", "ConvertibleNotesPayable", "OtherLongTermDebtNoncurrent"]
DEUDA_CORRIENTE = ["LongTermDebtCurrent", "LongTermDebtAndCapitalLeaseObligationsCurrent", "NotesPayableCurrent",
                   "ConvertibleNotesPayableCurrent"]
PRESTAMOS_CORTO = ["ShortTermBorrowings", "CommercialPaper"]
ETIQUETAS_DEUDA = DEUDA_TOTAL + DEUDA_PARTES + DEUDA_LARGO + DEUDA_CORRIENTE + PRESTAMOS_CORTO + ["DebtCurrent"]


def norm(tk):
    return (tk or "").strip().upper().replace("/", ".").replace("-", ".")


def _d(s):
    return datetime.strptime(s, "%Y-%m-%d").date()


def _unidades(hecho):
    u = hecho.get("units", {})
    return u.get("USD") or u.get("USD/shares") or u.get("shares") or []


MAYOR = {"capex"}  # conceptos con etiquetas parciales (EOG: PP&E general + petróleo y gas): gana la mayor


def serie_anual(gaap, nombres, mayor=False):
    """{fecha_fin_año: valor} combinando varios conceptos (las empresas cambian de etiqueta con los años)."""
    out = {}
    for nombre in nombres:
        h = gaap.get(nombre)
        if not h:
            continue
        mejor = {}
        for it in _unidades(h):
            if it.get("form") not in ANUAL or not it.get("start"):
                continue
            dur = (_d(it["end"]) - _d(it["start"])).days
            if not 340 <= dur <= 390:
                continue
            prev = mejor.get(it["end"])
            if prev is None or it.get("filed", "") > prev.get("filed", ""):
                mejor[it["end"]] = it
        for fin, it in mejor.items():
            if mayor and fin in out:
                out[fin] = max(out[fin], it["val"])
            else:
                out.setdefault(fin, it["val"])
    return out


def ttm(gaap, nombres, anual):
    """Últimos 12 meses = último año fiscal + acumulado del año en curso - mismo acumulado del año anterior."""
    if not anual:
        return None, None
    fin_fy = max(anual)
    base = anual[fin_fy]
    e = _d(fin_fy)
    # primero la etiqueta que dio el valor del último año (así el acumulado del año en curso es comparable)
    nombres = sorted(nombres, key=lambda n: serie_anual(gaap, [n]).get(fin_fy) != base)
    for nombre in nombres:
        h = gaap.get(nombre)
        if not h:
            continue
        items = [it for it in _unidades(h) if it.get("start") and it.get("form", "").startswith("10-Q")]
        ytd = [it for it in items if it["end"] > fin_fy and abs((_d(it["start"]) - e).days - 1) <= 10]
        if not ytd:
            continue
        actual = max(ytd, key=lambda it: (it["end"], it.get("filed", "")))
        q_fin = _d(actual["end"])
        inicio_prev = e - timedelta(days=365)
        previo = [it for it in items
                  if abs((_d(it["start"]) - inicio_prev).days - 1) <= 12
                  and abs((_d(it["end"]) - (q_fin - timedelta(days=365))).days) <= 12]
        if not previo:
            continue
        p = max(previo, key=lambda it: it.get("filed", ""))
        return base + actual["val"] - p["val"], actual["end"]
    return base, fin_fy


def indexar_saldos(gaap, etiquetas):
    """{etiqueta: {fecha: valor}} con el valor presentado más recientemente para cada fecha (10-K y 10-Q)."""
    out = {}
    for t in etiquetas:
        h = gaap.get(t)
        if not h:
            continue
        mejor = {}
        for it in _unidades(h):
            if it.get("start") or it.get("form", "")[:4] not in ("10-K", "10-Q"):
                continue
            prev = mejor.get(it["end"])
            if prev is None or it.get("filed", "") > prev.get("filed", ""):
                mejor[it["end"]] = it
        out[t] = {e: it["val"] for e, it in mejor.items()}
    return out


def saldos_en(idx, fecha):
    """Saldos a una fecha exacta (así no se cuela un valor viejo de una etiqueta que la empresa dejó de usar)."""
    v = lambda t: (idx.get(t) or {}).get(fecha)
    primero = lambda tags: next((v(t) for t in tags if v(t) is not None), None)
    s = {k: primero(tags) for k, tags in SALDOS.items()}
    corto = max(v(t) or 0 for t in PRESTAMOS_CORTO)
    totales = [corto]
    if v("LongTermDebt") is not None:
        totales.append(v("LongTermDebt") + corto)
    largo, corr, dc = primero(DEUDA_LARGO), primero(DEUDA_CORRIENTE), v("DebtCurrent")
    if largo is not None or corr is not None or dc is not None:
        # DebtCurrent ya incluye préstamos de corto plazo y la porción corriente de la deuda larga
        totales.append((largo or 0) + (dc if dc is not None else (corr or 0) + corto))
    totales += [v(t) for t in DEUDA_TOTAL[1:] if v(t) is not None]
    if any(v(t) is not None for t in DEUDA_PARTES):
        totales.append(sum(v(t) or 0 for t in DEUDA_PARTES))
    # sin ninguna etiqueta de deuda: None (desconocida). metricas() la trata como 0 solo si no paga intereses
    s["deuda"] = max(totales) if any(v(t) is not None for t in ETIQUETAS_DEUDA) else None
    s["cash_total"] = (s["cash"] or 0) + (s["sti"] or 0) if s["cash"] is not None or s["sti"] is not None else None
    return s


def ajustar_splits(acc, eps=None):
    """Corrige splits en las series anuales de acciones y BPA.

    Los 10-K viejos no se reexpresan: si hubo un split 4 por 1, los años anteriores muestran 4 veces menos
    acciones y 4 veces más BPA. Se detecta un salto de un año a otro cercano a un entero (2, 3, 4, 10...) y,
    si hay BPA, que el BPA haya caído en la proporción inversa (así no se confunde con una fusión).
    """
    acc = list(acc or [])
    eps = list(eps) if eps else [None] * len(acc)
    for i in range(len(acc) - 1, 0, -1):
        a, b = acc[i - 1], acc[i]
        if not a or not b or a <= 0 or b <= 0:
            continue
        r = b / a
        f = None
        if r >= 1.8:
            k = round(r)
            if abs(r / k - 1) <= 0.08:
                f = k
        elif r <= 0.56:
            k = round(1 / r)
            if abs((1 / r) / k - 1) <= 0.08:
                f = 1 / k
        if not f:
            continue
        ea, eb = eps[i - 1], eps[i]
        if ea and eb and ea > 0 and eb > 0:
            q = eb / ea  # en un split el BPA cae en la proporción inversa
            if abs(math.log(q * f)) >= abs(math.log(q)):
                continue
        acc[:i] = [x * f if x is not None else None for x in acc[:i]]
        eps[:i] = [x / f if x is not None else None for x in eps[:i]]
    return acc, eps


def acciones_en_circulacion(facts):
    dei = facts.get("facts", {}).get("dei", {}).get("EntityCommonStockSharesOutstanding")
    if not dei:
        return None
    items = dei.get("units", {}).get("shares", [])
    if not items:
        return None
    ult = max(it.get("filed", "") for it in items)
    del_ultimo = [it for it in items if it.get("filed", "") == ult]
    fin = max(it["end"] for it in del_ultimo)
    return sum(it["val"] for it in del_ultimo if it["end"] == fin)  # suma clases (ej. GOOGL + GOOG)


def extraer(facts):
    gaap = facts.get("facts", {}).get("us-gaap", {})
    if not gaap:
        return None  # empresas extranjeras (IFRS / 20-F) no tienen us-gaap
    anual = {k: serie_anual(gaap, v, k in MAYOR) for k, v in FLUJOS.items()}
    if not anual["gp"] and anual["rev"] and anual["cogs"]:
        anual["gp"] = {f: anual["rev"][f] - anual["cogs"][f] for f in anual["rev"] if f in anual["cogs"]}
    fines = sorted(set(anual["rev"]) | set(anual["ni"]) | set(anual["ocf"]))[-11:]
    a = {k: [anual[k].get(f) for f in fines] for k in FLUJOS if k != "cogs"}
    t, t_fin = {}, None
    a["shw"], a["eps"] = ajustar_splits(a["shw"], a["eps"])
    for k in ("rev", "gp", "oi", "ni", "ocf", "capex", "sbc", "div", "rec", "eps", "da", "int", "pti"):
        v, fin = ttm(gaap, FLUJOS[k], anual[k])
        t[k] = v
        if k == "rev" and fin:
            t_fin = fin
    if t.get("gp") is None and t.get("rev") is not None:
        cogs, _ = ttm(gaap, FLUJOS["cogs"], anual["cogs"])
        if cogs is not None:
            t["gp"] = t["rev"] - cogs
    idx = indexar_saldos(gaap, [t for tags in SALDOS.values() for t in tags] + ETIQUETAS_DEUDA)
    fecha = max(idx.get("Assets") or {"": 0})  # último balance presentado
    s = saldos_en(idx, fecha) if fecha else {k: None for k in SALDOS} | {"deuda": 0, "cash_total": None}
    acc = acciones_en_circulacion(facts) or (a["shw"][-1] if a["shw"] and a["shw"][-1] else None)
    # saldos al cierre de cada año (para ROIC histórico)
    sa = [saldos_en(idx, f) for f in fines]
    b_anual = {"cash": [x["cash_total"] for x in sa], "deuda": [x["deuda"] for x in sa], "eq": [x["eq"] for x in sa]}
    return {
        "v": VERSION_FICHA, "fy": fines, "a": a, "b": b_anual, "ttm": t, "ttm_fin": t_fin,
        "bal": {"cash": s["cash_total"] or 0, "deuda": s["deuda"], "eq": s["eq"], "assets": s["assets"],
                "ca": s["ca"], "cl": s["cl"], "liab": s["liab"], "gw": s["gw"], "fecha": fecha or None},
        "acc": acc,
    }


# ---------- métricas ----------
def cagr(serie, años):
    v = [x for x in serie if x is not None]
    if len(v) <= años or v[-1 - años] is None or v[-1 - años] <= 0 or v[-1] <= 0:
        return None
    return (v[-1] / v[-1 - años]) ** (1 / años) - 1


def vp_dcf(fcf0, g, r, n=10, gt=0.025):
    vp, f = 0.0, fcf0
    for t in range(1, n + 1):
        f *= 1 + g
        vp += f / (1 + r) ** t
    return vp + f * (1 + gt) / (r - gt) / (1 + r) ** n


def crecimiento_implicito(ev, fcf0, r, n=10, gt=0.025):
    """Crecimiento anual de FCF que justifica el valor empresa actual (DCF inverso)."""
    if not ev or not fcf0 or fcf0 <= 0 or ev <= 0 or r <= gt:
        return None
    lo, hi = -0.5, 1.0
    if vp_dcf(fcf0, hi, r, n, gt) < ev:
        return hi
    if vp_dcf(fcf0, lo, r, n, gt) > ev:
        return lo
    for _ in range(80):
        m = (lo + hi) / 2
        if vp_dcf(fcf0, m, r, n, gt) < ev:
            lo = m
        else:
            hi = m
    return round((lo + hi) / 2, 4)


BASE = ("mb", "mo", "mn", "mfcf", "roe", "roic", "roce", "c_rev5", "c_rev10", "c_fcf5", "c_eps5", "c_eps10",
        "dil", "acc10", "dn_fcf", "dn_ebitda", "fcf", "ebitda", "fcf_ebitda", "cobertura", "current", "endeud",
        "cash_ratio", "sbc_rev", "sbc_fcf", "capex_rev", "payout", "eps_vs_rev", "roic_hist", "roic_n", "gw_act")
VAL = ("pe", "pfcf", "fcfy", "ev_ebit", "ev", "g_impl", "ps", "ev_ebitda", "ev_fcf", "dy")
SIN_DEUDA = 999  # cobertura de intereses cuando la empresa prácticamente no tiene deuda


def rd(x):
    """Redondeo para que los JSON no crezcan con decimales inútiles."""
    if isinstance(x, float):
        if math.isnan(x) or math.isinf(x):
            return None
        return round(x) if abs(x) >= 1e5 else round(x, 4)
    return x


def es_financiera(f):
    return (f.get("sector") or "") == "Finance" or any(x in (f.get("ind") or "").lower() for x in ("bank", "insurance"))


def ebit(oi, pti, intereses, financiera):
    """EBIT = utilidad operativa; si la empresa no la reporta (Lilly, Merck, IBM, Chevron...), utilidad antes de
    impuestos + intereses (la definición del Excel). En bancos y aseguradoras no se aproxima."""
    if oi is not None or financiera or pti is None:
        return oi
    return pti + (intereses or 0)


def ebit_anual(f):
    a, fin = f.get("a", {}), es_financiera(f)
    oi, pti, it = a.get("oi") or [], a.get("pti") or [], a.get("int") or []
    n = max(len(oi), len(pti))
    g = lambda l, i: l[i] if i < len(l) else None
    return [ebit(g(oi, i), g(pti, i), g(it, i), fin) for i in range(n)]


def roic_anual(f):
    """ROIC de cada año fiscal y cuántos años superó el 15%."""
    a, b = f.get("a", {}), f.get("b") or {}
    oi, eq, de, ca = ebit_anual(f), b.get("eq") or [], b.get("deuda") or [], b.get("cash") or []
    serie, ok, tot = [], 0, 0
    intereses = a.get("int") or []
    for i, o in enumerate(oi):
        e = eq[i] if i < len(eq) else None
        deuda_desc = (de[i] if i < len(de) else None) is None and ((intereses[i] if i < len(intereses) else 0) or 0) > 0
        if o is None or e is None or deuda_desc:
            serie.append(None)
            continue
        cap = e + ((de[i] if i < len(de) else 0) or 0) - ((ca[i] if i < len(ca) else 0) or 0)
        if cap > 0:
            v = o * 0.79 / cap
            serie.append(round(v, 4))
            tot += 1
            ok += v >= 0.15
        else:
            serie.append(None)
            if o > 0:  # casi sin capital invertido y con utilidad: rentabilidad altísima
                tot += 1
                ok += 1
    return serie[-10:], ok if tot else None, tot


def metricas(f, r):
    t, b, a = f.get("ttm", {}), f.get("bal", {}), f.get("a", {})
    rev, ni, gp = t.get("rev"), t.get("ni"), t.get("gp")
    oi = ebit(t.get("oi"), t.get("pti"), t.get("int"), es_financiera(f))
    fcf = (t.get("ocf") or 0) - (t.get("capex") or 0) if t.get("ocf") is not None else None
    da = t.get("da")
    ebitda = oi + da if oi is not None and da is not None else None
    mcap = f.get("mcap")
    # deuda desconocida: la empresa paga intereses pero no usa etiquetas estándar de deuda (ej. GM, Ford, Caterpillar)
    deuda_desc = b.get("deuda") is None and (t.get("int") or 0) > 0
    deuda, caja = b.get("deuda") or 0, b.get("cash") or 0
    dn = None if deuda_desc else deuda - caja
    ev = mcap + dn if mcap and dn is not None else None
    cap_inv = None if deuda_desc else (b.get("eq") or 0) + deuda - caja
    neg = []

    def div(x, y):
        return x / y if x is not None and y not in (None, 0) else None

    def pos(x, y, k):  # razones que solo tienen sentido con denominador positivo (si no, se marcan "negativo")
        if x is None or y is None:
            return None
        if y <= 0:
            neg.append(k)
            return None
        return x / y

    shw, eps = ajustar_splits(a.get("shw", []), a.get("eps", []))
    con_acc = [x for x in shw if x]
    n_acc = min(10, len(con_acc) - 1)
    fcf_a = [(o - (c or 0)) if o is not None else None for o, c in zip(a.get("ocf", []), a.get("capex", []))]
    c_rev5, c_eps5 = cagr(a.get("rev", []), 5), cagr(eps, 5)

    intr = t.get("int")
    if intr and intr > 0:
        cobertura = oi / intr if oi is not None else None
    elif b.get("assets") and not deuda_desc and deuda <= 0.01 * b["assets"]:
        cobertura = SIN_DEUDA
    else:
        cobertura = None

    if ebitda is None or dn is None:
        dn_ebitda = None
    elif ebitda > 0:
        dn_ebitda = dn / ebitda
    else:
        dn_ebitda = None
        neg.append("dn_ebitda")

    liab = b.get("liab")
    if liab is None and b.get("assets") and b.get("eq") is not None:
        liab = b["assets"] - b["eq"]
    cl = b.get("cl")
    dv = t.get("div") or 0
    if dv == 0:
        payout = 0.0
    elif ni and ni > 0:
        payout = dv / ni
    else:
        payout = None
        neg.append("payout")
    _, r_ok, r_tot = roic_anual(f)

    m = {
        "mb": div(gp, rev), "mo": div(oi, rev), "mn": div(ni, rev), "mfcf": div(fcf, rev),
        "roe": pos(ni, b.get("eq"), "roe"),
        "roic": oi * 0.79 / cap_inv if oi is not None and cap_inv and cap_inv > 0 else None,
        "roce": pos(oi, b["assets"] - cl, "roce") if b.get("assets") and cl is not None else None,
        "c_rev5": c_rev5, "c_rev10": cagr(a.get("rev", []), 10),
        "c_fcf5": cagr(fcf_a, 5), "c_eps5": c_eps5, "c_eps10": cagr(eps, 10),
        "eps_vs_rev": c_eps5 - c_rev5 if c_eps5 is not None and c_rev5 is not None else None,
        "dil": cagr(shw, 3) if shw else None,
        "acc10": cagr(shw, n_acc) if n_acc >= 5 else None,
        "dn_fcf": pos(dn, fcf, "dn_fcf") if dn is not None else None, "dn_ebitda": dn_ebitda,
        "fcf": fcf, "ebitda": ebitda, "fcf_ebitda": pos(fcf, ebitda, "fcf_ebitda"),
        "cobertura": cobertura,
        "current": div(b.get("ca"), cl) if cl and cl > 0 else None,
        "endeud": div(liab, b.get("assets")),
        "cash_ratio": caja / cl if cl and cl > 0 else None,
        "sbc_rev": div(t.get("sbc"), rev),
        "sbc_fcf": pos(t.get("sbc"), fcf, "sbc_fcf") if t.get("sbc") is not None else None,
        "capex_rev": div(t.get("capex"), rev),
        "payout": payout,
        "roic_hist": r_ok / r_tot if r_tot >= 3 else None, "roic_n": [r_ok, r_tot] if r_tot >= 3 else None,
        "gw_act": div(b.get("gw"), b.get("assets")),
        # valoración (depende del precio)
        "pe": pos(mcap, ni, "pe"), "pfcf": pos(mcap, fcf, "pfcf"),
        "fcfy": div(fcf, mcap) if mcap else None,
        "ev_ebit": pos(ev, oi, "ev_ebit"), "ev": ev,
        "ps": pos(mcap, rev, "ps"), "ev_ebitda": pos(ev, ebitda, "ev_ebitda"), "ev_fcf": pos(ev, fcf, "ev_fcf"),
        "dy": dv / mcap if mcap else None,
        "g_impl": crecimiento_implicito(ev, fcf, r),
    }
    m = {k: rd(v) for k, v in m.items()}
    m["neg"] = sorted(set(neg))
    return m


# ---------- puntaje según docs/criterios.json ----------
def evaluar(v, c):
    """1 = cumple, 0.5 = cerca, 0 = no cumple, None = sin dato."""
    if v is None:
        return None
    lo, hi = c.get("min"), c.get("max")
    if (lo is None or v >= lo) and (hi is None or v <= hi):
        return 1.0
    tol = lambda x: c["tol"] if "tol" in c else abs(x) * 0.2
    if lo is not None and lo - tol(lo) <= v < lo:
        return 0.5
    if hi is not None and hi < v <= hi + tol(hi):
        return 0.5
    return 0.0


def puntaje(m, neg):
    cats = {c["id"]: [] for c in CRITERIOS["categorias"]}
    for c in CRITERIOS["metricas"]:
        e = 0.0 if c["k"] in neg else evaluar(m.get(c["k"]), c)
        if e is not None:
            cats[c["cat"]].append(e)
    todos = [e for l in cats.values() for e in l]
    pc = [round(100 * sum(l) / len(l)) if l else None for l in cats.values()]
    pt = round(100 * sum(todos) / len(todos)) if len(todos) >= 8 else None
    return pt, pc, len(todos)


CLAVES_MEDIANA = sorted({c["k"] for c in CRITERIOS["metricas"]} | {"mb", "mo", "mfcf", "c_fcf5", "fcfy", "g_impl", "pt"})


def medianas(filas):
    out = {}
    for k in CLAVES_MEDIANA:
        v = [x[k] for x in filas if isinstance(x.get(k), (int, float)) and not isinstance(x.get(k), bool)]
        if len(v) >= 5:
            out[k] = rd(float(statistics.median(v)))
    return out


# ---------- fuentes ----------
def universo(cli_web, extra):
    tks = set()
    try:
        r = cli_web.get(SP500_CSV)
        r.raise_for_status()
        for fila in csv.DictReader(io.StringIO(r.text)):
            tks.add(norm(fila.get("Symbol")))
        log(f"  S&P 500: {len(tks)} empresas")
    except Exception as e:
        log(f"  (no se pudo leer la lista del S&P 500: {e})")
    return {t for t in tks | {norm(x) for x in extra} if t}


def tickers_radar():
    out = set()
    lim = (date.today() - timedelta(days=60)).isoformat()
    for f in leer("insiders_compras.json", {}).get("filas", []):
        if f.get("fr", "") >= lim and not f.get("dudoso"):
            out.add(f["tk"])
    for f in leer("congreso.json", {}).get("filas", []):
        if f.get("tk"):
            out.add(f["tk"])
    for f in leer("rtat.json", {}).get("filas", []):
        out.add(f["tk"])
    for f in leer("retail.json", {}).get("filas", [])[:100]:
        out.add(f["tk"])
    return out


def precios_nasdaq(cli_web):
    r = cli_web.get(NASDAQ_SCREENER, headers={"Accept": "application/json, text/plain, */*",
                                              "Origin": "https://www.nasdaq.com", "Referer": "https://www.nasdaq.com/"},
                    timeout=90)
    r.raise_for_status()
    filas = (r.json().get("data") or {}).get("rows") or []
    out = {}
    num = lambda s: float(str(s).replace("$", "").replace(",", "")) if s not in (None, "", "NA") else None
    for x in filas:
        try:
            out[norm(x["symbol"])] = {"p": num(x.get("lastsale")), "mcap": num(x.get("marketCap")),
                                      "sector": x.get("sector") or "", "ind": x.get("industry") or "",
                                      "n": x.get("name") or ""}
        except (ValueError, KeyError):
            continue
    log(f"  Nasdaq: precios de {len(out)} acciones")
    return out


def bono_10y(cli_web):
    """Rendimiento del bono del Tesoro a 10 años: Tesoro de EE. UU. y, si falla, FRED."""
    año = date.today().year
    for y in (año, año - 1):
        try:
            url = ("https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/"
                   f"{y}/all?type=daily_treasury_yield_curve&field_tdr_date_value={y}&page&_format=csv")
            r = cli_web.get(url, reintentos=1, timeout=30)
            filas = list(csv.DictReader(io.StringIO(r.text)))
            if filas and filas[0].get("10 Yr"):
                f = filas[0]  # la primera fila es la más reciente
                m, d, yy = f["Date"].split("/")
                return float(f["10 Yr"]) / 100, f"{yy}-{m}-{d}"
        except Exception as e:
            log(f"  (Tesoro no disponible: {e})")
    try:
        r = cli_web.get(FRED_10Y, reintentos=1, timeout=20)
        filas = [l.split(",") for l in r.text.strip().splitlines()[1:]]
        filas = [f for f in filas if len(f) == 2 and f[1] not in (".", "")]
        return float(filas[-1][1]) / 100, filas[-1][0]
    except Exception as e:
        log(f"  (FRED no disponible: {e})")
    previo = leer("empresas.json", {}) or {}
    return previo.get("bono10"), previo.get("bono10_fecha")  # se conserva el último valor conocido


def ejecutar(dias=3):
    ua = os.environ.get("SEC_USER_AGENT", "").strip()
    if "@" not in ua:
        raise RuntimeError("Falta el secreto SEC_USER_AGENT")
    sec = Cliente(ua, por_segundo=8)
    web = Cliente("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) "
                  "Chrome/130.0 Safari/537.36", por_segundo=2)
    CARPETA.mkdir(parents=True, exist_ok=True)

    r = sec.get("https://www.sec.gov/files/company_tickers.json")
    r.raise_for_status()
    ciks = {norm(v["ticker"]): (int(v["cik_str"]), v["title"]) for v in r.json().values()}
    try:
        precios = precios_nasdaq(web)
    except Exception as e:
        log(f"  (precios de Nasdaq no disponibles: {e})")
        precios = {}
    t10, t10_fecha = bono_10y(web)
    tasa = max(0.08, (t10 or 0.042) + 0.045)  # tasa de descuento por defecto: bono + 4.5% de prima

    tks = sorted(t for t in universo(web, tickers_radar()) if t in ciks)
    hoy = date.today()
    fichas = {}
    vencidas = []
    for tk in tks:
        f = leer(f"emp/{tk}.json")
        fichas[tk] = f
        if not f or f.get("v", 1) < VERSION_FICHA or f.get("act", "") < (hoy - timedelta(days=REFRESCO_DIAS)).isoformat():
            vencidas.append(tk)
    vencidas.sort(key=lambda t: (fichas[t] is not None, (fichas[t] or {}).get("v", 1) >= VERSION_FICHA,
                                 (fichas[t] or {}).get("act", "")))
    log(f"  universo {len(tks)} empresas; {len(vencidas)} con estados financieros por actualizar")

    bajadas = errores = 0
    for n, tk in enumerate(vencidas[:MAX_SEC_POR_CORRIDA], 1):
        cik, titulo = ciks[tk]
        try:
            rr = sec.get(f"https://data.sec.gov/api/xbrl/companyfacts/CIK{cik:010d}.json", timeout=60)
            if rr.status_code != 200:
                errores += 1
                continue
            datos = extraer(rr.json())
        except Exception as e:
            errores += 1
            log(f"  {tk}: {e}")
            continue
        bajadas += 1
        base = {"tk": tk, "n": titulo, "cik": cik, "act": hoy.isoformat(), "v": VERSION_FICHA}
        fichas[tk] = {**base, **datos} if datos else {**base, "sin_datos": True}
        if n % 100 == 0:
            log(f"  estados financieros {n}/{min(len(vencidas), MAX_SEC_POR_CORRIDA)}")

    indice = construir_indice(tks, fichas, precios, tasa, set(vencidas[:MAX_SEC_POR_CORRIDA]))
    grupos = agrupar(indice, fichas)
    guardar("empresas.json", {"actualizado": ahora_iso(), "precio_fecha": hoy.isoformat(), "bono10": t10, "bono10_fecha": t10_fecha,
                              "tasa": tasa, **grupos, "empresas": indice})
    msg = f"{len(indice)} empresas; {bajadas} estados financieros actualizados ({errores} errores); bono 10 años {t10}"
    log("  " + msg)
    return {"filas": len(indice), "msg": msg}


def construir_indice(tks, fichas, precios, tasa, actualizadas, escribir=True):
    """Índice diario: precio, valoración y puntaje de cada empresa. Reescribe solo las fichas que cambiaron."""
    indice = {}
    for tk in tks:
        f = fichas.get(tk)
        if not f:
            continue
        p = precios.get(tk, {})
        sector_nuevo = p.get("sector") and (f.get("sector"), f.get("ind")) != (p["sector"], p["ind"])
        if sector_nuevo:
            f["sector"], f["ind"] = p["sector"], p["ind"]
        if not f.get("sin_datos"):
            m = metricas(f, tasa)  # métricas del negocio (no dependen del precio)
            f["m"] = {k: m.get(k) for k in BASE}
            f["m"]["neg"] = [k for k in m["neg"] if k in BASE]
        # la ficha solo se reescribe cuando cambian sus datos (así el repositorio no crece cada día)
        if escribir and (tk in actualizadas or sector_nuevo):
            for k in ("precio", "precio_fecha", "mcap"):
                f.pop(k, None)
            (CARPETA / f"{tk}.json").write_text(json.dumps(f, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        precio = p.get("p")
        mcap = precio * f["acc"] if precio and f.get("acc") else p.get("mcap")
        val, ng = {}, []
        if not f.get("sin_datos") and mcap:
            mm = metricas({**f, "mcap": mcap}, tasa)
            val = {k: mm.get(k) for k in VAL}
            ng = [k for k in mm["neg"] if k in VAL]
        fm = f.get("m") or {}
        fila = {"n": f.get("n"), "s": f.get("sector", ""), "i": f.get("ind", ""), "p": precio, "mcap": rd(mcap),
                **{k: fm.get(k) for k in ("mo", "mn", "mfcf", "roic", "c_rev5", "dn_ebitda")}, **val,
                "sd": bool(f.get("sin_datos"))}
        if ng:
            fila["ng"] = ng
        if not f.get("sin_datos"):
            pt, pc, nc = puntaje({**fm, **val}, set(fm.get("neg") or []) | set(ng))
            fila.update({"pt": pt, "pc": pc, "nc": nc})
        indice[tk] = fila
    return indice


def agrupar(indice, fichas_emp):
    """Medianas por sector, por industria (si tiene 5 o más empresas) y de todo el universo."""
    fichas = {tk: {**((fichas_emp.get(tk) or {}).get("m") or {}), **x} for tk, x in indice.items() if not x.get("sd")}
    sectores, industrias = {}, {}
    for x in fichas.values():
        if x.get("s"):
            sectores.setdefault(x["s"], []).append(x)
        if x.get("i"):
            industrias.setdefault(x["i"], []).append(x)
    return {
        "universo": {"n": len(fichas), "m": medianas(list(fichas.values()))},
        "sectores": {s: {"n": len(l), "m": medianas(l)} for s, l in sorted(sectores.items()) if len(l) >= 5},
        "industrias": {s: {"n": len(l), "m": medianas(l)} for s, l in sorted(industrias.items()) if len(l) >= 5},
    }
