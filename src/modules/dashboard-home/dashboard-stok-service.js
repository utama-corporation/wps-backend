const { sql, poolPromise } = require("../../core/config/db");

/* ============================================================
 * Stok akhir per proses produksi untuk Dashboard tablet.
 *
 * Aturan stok sama dengan SP resmi SPWps_LapRekapStockOnHand_Sub*:
 * label termasuk stok pada tanggal d bila DateCreate <= d dan
 * (DateUsage kosong atau DateUsage > d). Volume per baris detail memakai
 * rumus SP yang sama (ROUND(..., 4, 1) = dipotong 4 desimal):
 *  - ST: Ton, label upah (IsUpah = 1) tidak dihitung.
 *  - S4S/FJ/Moulding/Laminating/CC Akhir/Sanding: m³ dengan konversi UOM,
 *    hanya label yang punya grade (SP menggabung per grade).
 *  - Barang Jadi: m³ tanpa konversi UOM, "grade" = nama barang jadi.
 *
 * Satu query per proses mengambil label yang hidup di dalam rentang,
 * lalu tren harian dan rincian per jenis/grade disusun di JS.
 * ==========================================================*/

const RANGES = [7, 14, 30, 90];
const CACHE_MS = 3 * 60 * 1000;

const M3 = `ROUND(D.Tebal*D.Lebar*D.Panjang*D.JmlhBatang/1000000000 *
      CASE WHEN H.IdUOMTblLebar = 3 AND H.IdUOMPanjang = 4 THEN 645.16 ELSE 1 END *
      CASE WHEN H.IdUOMTblLebar = 1 AND H.IdUOMPanjang = 4 THEN 304.8 ELSE 1 END, 4, 1)`;

const ST_TON = `CASE
      WHEN H.IdUOMTblLebar = 1 AND H.IdUOMPanjang = 4
        THEN ROUND((D.Tebal*D.Lebar*D.Panjang*D.JmlhBatang*215.2542/100000)/10000, 4, 1)
      WHEN H.IdUOMTblLebar = 3 AND H.IdUOMPanjang = 4
        THEN ROUND((D.Tebal*D.Lebar*D.Panjang*D.JmlhBatang/7200.8*10000)/10000, 4, 1)
    END`;

const ALIVE = "H.DateCreate <= @to AND (H.DateUsage IS NULL OR H.DateUsage > @from)";

function gradedQuery(h, d, no) {
  return `
    SELECT H.${no} AS NoLabel, J.Jenis, G.NamaGrade AS Grade, H.DateCreate, H.DateUsage,
           SUM(${M3}) AS Vol
    FROM dbo.${h} H
    INNER JOIN dbo.MstJenisKayu J ON J.IdJenisKayu = H.IdJenisKayu
    INNER JOIN dbo.MstGrade G ON G.IdGrade = H.IdGrade
    INNER JOIN dbo.${d} D ON D.${no} = H.${no}
    WHERE ${ALIVE}
    GROUP BY H.${no}, J.Jenis, G.NamaGrade, H.DateCreate, H.DateUsage`;
}

const STAGES = [
  {
    key: "st",
    label: "ST",
    unit: "TON",
    perm: "label_st:read",
    query: `
    SELECT H.NoST AS NoLabel, J.Jenis, NULL AS Grade, H.DateCreate, H.DateUsage,
           SUM(${ST_TON}) AS Vol
    FROM dbo.ST_h H
    INNER JOIN dbo.MstJenisKayu J ON J.IdJenisKayu = H.IdJenisKayu
    INNER JOIN dbo.ST_d D ON D.NoST = H.NoST
    WHERE (H.IsUpah IS NULL OR H.IsUpah != 1) AND ${ALIVE}
    GROUP BY H.NoST, J.Jenis, H.DateCreate, H.DateUsage`,
  },
  { key: "s4s", label: "S4S", unit: "M3", perm: "label_s4s:read", query: gradedQuery("S4S_h", "S4S_d", "NoS4S") },
  { key: "fj", label: "Finger Joint", unit: "M3", perm: "label_fj:read", query: gradedQuery("FJ_h", "FJ_d", "NoFJ") },
  {
    key: "moulding",
    label: "Moulding",
    unit: "M3",
    perm: "label_mld:read",
    query: gradedQuery("Moulding_h", "Moulding_d", "NoMoulding"),
  },
  {
    key: "laminating",
    label: "Laminating",
    unit: "M3",
    perm: "label_lmt:read",
    query: gradedQuery("Laminating_h", "Laminating_d", "NoLaminating"),
  },
  {
    key: "ccakhir",
    label: "CC Akhir",
    unit: "M3",
    perm: "label_cca:read",
    query: gradedQuery("CCAkhir_h", "CCAkhir_d", "NoCCAkhir"),
  },
  {
    key: "sanding",
    label: "Sanding",
    unit: "M3",
    perm: "label_snd:read",
    query: gradedQuery("Sanding_h", "Sanding_d", "NoSanding"),
  },
  {
    key: "bj",
    label: "Barang Jadi",
    unit: "M3",
    perm: "label_bj:read",
    query: `
    SELECT H.NoBJ AS NoLabel, J.Jenis, B.NamaBarangJadi AS Grade, H.DateCreate, H.DateUsage,
           SUM(ROUND(D.Tebal*D.Lebar*D.Panjang*D.JmlhBatang/1000000000, 4, 1)) AS Vol
    FROM dbo.BarangJadi_h H
    INNER JOIN dbo.MstJenisKayu J ON J.IdJenisKayu = H.IdJenisKayu
    INNER JOIN dbo.MstBarangJadi B ON B.IdBarangJadi = H.IdBarangJadi
    INNER JOIN dbo.BarangJadi_d D ON D.NoBJ = H.NoBJ
    WHERE ${ALIVE}
    GROUP BY H.NoBJ, J.Jenis, B.NamaBarangJadi, H.DateCreate, H.DateUsage`,
  },
];

const can = (perms, p) => perms.has("*") || perms.has(p);

const pad = (n) => String(n).padStart(2, "0");
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

/** Kolom `date` dari mssql datang sebagai Date UTC tengah malam; string dibiarkan. */
function dbDate(v) {
  if (v === null || v === undefined) return null;
  if (typeof v.toISOString === "function") return v.toISOString().slice(0, 10);
  return String(v).slice(0, 10);
}

const round4 = (v) => Math.round((Number(v) || 0) * 10000) / 10000;

/** Hari-hari rentang: `range` hari s.d. hari ini (stok hari ini ikut). */
function days(range, today = new Date()) {
  return Array.from({ length: range }, (_, i) => ymd(addDays(today, i - (range - 1))));
}

/** Tren, angka hari ini, dan rincian dari baris label mentah. */
function summarize(rows, dayList) {
  const labels = rows.map((r) => ({
    jenis: r.Jenis || "-",
    grade: r.Grade ?? null,
    create: dbDate(r.DateCreate),
    usage: dbDate(r.DateUsage),
    vol: Number(r.Vol) || 0,
  }));
  const alive = (l, d) => l.create <= d && (l.usage === null || l.usage > d);

  const series = dayList.map((d) => {
    let v = 0;
    for (const l of labels) if (alive(l, d)) v += l.vol;
    return { tgl: d, value: round4(v) };
  });

  const last = dayList[dayList.length - 1];
  const now = labels.filter((l) => alive(l, last));
  const byJenis = new Map();
  for (const l of now) {
    const j = byJenis.get(l.jenis) || { jenis: l.jenis, value: 0, labels: 0, grades: new Map() };
    j.value += l.vol;
    j.labels += 1;
    if (l.grade !== null) {
      const g = j.grades.get(l.grade) || { grade: l.grade, value: 0, labels: 0 };
      g.value += l.vol;
      g.labels += 1;
      j.grades.set(l.grade, g);
    }
    byJenis.set(l.jenis, j);
  }
  const desc = (a, b) => b.value - a.value || String(a.jenis ?? a.grade).localeCompare(String(b.jenis ?? b.grade));
  const breakdown = [...byJenis.values()]
    .map((j) => ({
      jenis: j.jenis,
      value: round4(j.value),
      labels: j.labels,
      grades: [...j.grades.values()].map((g) => ({ ...g, value: round4(g.value) })).sort(desc),
    }))
    .sort(desc);

  const first = series[0]?.value || 0;
  const value = series[series.length - 1]?.value || 0;
  const pct = first ? Math.round(((value - first) / first) * 1000) / 10 : null;
  return {
    value,
    labels: now.length,
    delta:
      pct === null ? null : { value: pct, unit: "pct", direction: pct > 0 ? "up" : pct < 0 ? "down" : "flat" },
    series,
    breakdown,
  };
}

async function fetchStage(stage, from, to) {
  const pool = await poolPromise;
  const res = await pool
    .request()
    .input("from", sql.VarChar(10), from)
    .input("to", sql.VarChar(10), to)
    .query(stage.query);
  return res.recordset;
}

const cache = new Map();

function cachedStage(stage, dayList, now = Date.now()) {
  const from = dayList[0];
  const to = dayList[dayList.length - 1];
  const key = `${stage.key}:${from}:${to}`;
  const hit = cache.get(key);
  if (hit && now - hit.at < CACHE_MS) return hit.promise;
  const promise = fetchStage(stage, from, to).then((rows) => summarize(rows, dayList));
  cache.set(key, { at: now, promise });
  promise.catch(() => cache.delete(key));
  return promise;
}

function clearCache() {
  cache.clear();
}

/** Stok akhir tiap proses yang boleh dilihat pengguna; galat per proses tidak menggagalkan yang lain. */
async function getStok({ permissions, range, today = new Date() }) {
  const dayList = days(range, today);
  const allowed = STAGES.filter((s) => can(permissions, s.perm));
  const items = await Promise.all(
    allowed.map(async (s) => {
      const base = { key: s.key, label: s.label, unit: s.unit };
      try {
        return { ...base, ...(await cachedStage(s, dayList)) };
      } catch (err) {
        console.error(`Error dashboard stok ${s.key}:`, err);
        return { ...base, error: "Data belum dapat dimuat." };
      }
    }),
  );
  return {
    rangeDays: range,
    from: dayList[0],
    to: dayList[dayList.length - 1],
    generatedAt: new Date().toISOString(),
    items,
  };
}

module.exports = { RANGES, STAGES, M3, ST_TON, days, summarize, getStok, clearCache };
