const { sql, poolPromise } = require("../../core/config/db");
const sawmill = require("../dashboard-sawmill/dashboard-sawmill-service");
const { SNAPSHOT_RACIPAN } = require("../stock-opname-web/stock-opname-web-create-service");
const { M3, ST_TON } = require("./dashboard-stok-service");
const { periods, saldoKbSekarang, RANGES } = require("./dashboard-home-service");

/* ============================================================
 * Panel ringkasan Dashboard tablet (versi 2):
 *  - kbJenis   : saldo kayu bulat per jenis saat ini, termasuk penerimaan hari ini.
 *  - racip     : saldo racipan per jenis hari ini (rumus snapshot SO Racipan
 *                = laporan Mutasi Racipan Detail, kolom Akhir).
 *  - kualitas  : kubik output Bagus/Reproses/Repair/Afkir per proses produksi hari
 *                kemarin saja, hari lengkap terakhir (p.to dari periods()),
 *                tidak ikut `range` (rumus Laporan Reproses dan Repair), urut proses.
 *  - kd        : status 10 ruang KD hari ini (rumus Dashboard Sawmill) dan ton
 *                isinya (rumus SP_LapRekapKamarKD).
 *  - spk       : SPK aktif (MstSPK_h.Enable = 1) dan yang terbaru.
 *  - penjualan : volume per buyer dalam periode (sama dengan kartu domain:
 *                `range` hari s.d. kemarin). Lokal = Penjualan_h (ST dalam
 *                TON, label lain M3). Barang jadi = BJJual_h lewat SPK,
 *                dipisah export (MstBuyer.IsExport = 1) dan lokal.
 *  - exportBulanan: barang jadi ke buyer export per bulan, 6 bulan terakhir
 *                termasuk bulan berjalan (tidak ikut `range`).
 *  - stockOpname: SO terbaru (StockOpname_h) dengan jenis yang di-opname.
 *                Tabel SO tidak menyimpan status, jadi tidak ada kolom status.
 * Setiap panel hanya dihitung bila pengguna berizin; galat satu panel tidak
 * menggagalkan panel lain. Cache singkat per (panel, range, hari).
 * ==========================================================*/

const CACHE_MS = 3 * 60 * 1000;
const MAKS_SPK = 5;

const can = (perms, ...any) => perms.has("*") || any.some((p) => perms.has(p));
const round = (v, n = 4) => {
  const f = 10 ** n;
  return Math.round((Number(v) || 0) * f) / f;
};

async function request(params = {}) {
  const pool = await poolPromise;
  const r = pool.request();
  for (const [k, v] of Object.entries(params)) r.input(k, sql.VarChar(13), v);
  return r;
}

/* ---------------- sumber data ---------------- */

async function kbJenis(p) {
  const rows = await saldoKbSekarang(p.today);
  const items = rows
    .map((r) => ({ jenis: r.jenis, ton: round(r.saldoAwal) }))
    .filter((r) => r.ton !== 0)
    .sort((a, b) => b.ton - a.ton);
  return { total: round(items.reduce((s, x) => s + x.ton, 0)), items };
}

/** SQL snapshot SO racipan, ditulis ke tabel sementara lalu dijumlah per jenis. */
const RACIP_SQL = `
  CREATE TABLE #R (
    NoSO varchar(13), Jenis varchar(100), Tebal float, Lebar float, Panjang float,
    Sawal decimal(18,4), SawalJlhBtg int, Masuk decimal(18,4), MskJlhBtg int,
    AdjusmentOutput decimal(18,4), AdjOutJlhBtg int, Keluar decimal(18,4), KeluarJlhBtg int,
    AdjusmentInput decimal(18,4), AdjInJlhBtg int, Akhir decimal(18,4), AkhirJlhBtg int
  );
  ${SNAPSHOT_RACIPAN.replace("[dbo].[StockOpnameRacipan]", "#R")};
  SELECT Jenis AS jenis, SUM(Akhir) AS ton, SUM(AkhirJlhBtg) AS batang
  FROM #R GROUP BY Jenis HAVING SUM(Akhir) <> 0
  ORDER BY SUM(Akhir) DESC;
  DROP TABLE #R;`;

async function racip(p) {
  const r = await request({ NoSO: "DASHBOARD", Tgl: p.today });
  const res = await r.query(RACIP_SQL);
  const rows = res.recordsets?.length ? res.recordsets[res.recordsets.length - 1] : res.recordset;
  const items = (rows || []).map((x) => ({
    jenis: String(x.jenis || "").trim(),
    ton: round(x.ton),
    batang: Number(x.batang) || 0,
  }));
  return { total: round(items.reduce((s, x) => s + x.ton, 0)), items };
}

/**
 * Ton sawn timber per ruang KD: proses terakhir yang masih di dalam pada @t
 * (keluar hari itu masih dihitung, sama dengan status ruangnya).
 */
async function kdTon(today) {
  const r = await request({ t: today });
  const res = await r.query(`
    WITH P AS (
      SELECT NoProcKD, NoRuangKD,
             ROW_NUMBER() OVER (PARTITION BY NoRuangKD ORDER BY TglMasuk DESC, NoProcKD DESC) AS rn
      FROM dbo.KD_h
      WHERE TglMasuk <= CAST(@t AS DATE) AND (TglKeluar IS NULL OR TglKeluar >= CAST(@t AS DATE))
    )
    SELECT P.NoRuangKD AS ruang, SUM(${ST_TON}) AS ton
    FROM P
    INNER JOIN dbo.KD_d K ON K.NoProcKD = P.NoProcKD
    INNER JOIN dbo.ST_h H ON H.NoST = K.NoST
    INNER JOIN dbo.ST_d D ON D.NoST = H.NoST
    WHERE P.rn = 1
    GROUP BY P.NoRuangKD`);
  return new Map(res.recordset.map((x) => [`KD ${String(x.ruang).padStart(2, "0")}`, round(x.ton)]));
}

async function kd(p) {
  const [rows, tonRuang] = await Promise.all([sawmill.kd(p.today), kdTon(p.today)]);
  const ruang = rows.map((r) => {
    const isi = String(r.nilai || "").replace(/^[<>]/, "").trim();
    return {
      ruang: r.ruang,
      isi,
      aktif: isi !== "",
      ton: isi ? tonRuang.get(r.ruang) || 0 : 0,
      status: String(r.nilai || "").startsWith(">") ? "masuk" : String(r.nilai || "").startsWith("<") ? "keluar" : isi ? "proses" : "kosong",
      hari: Number(r.totalHari) || 0,
    };
  });
  return { aktif: ruang.filter((x) => x.aktif).length, total: ruang.length, ton: round(ruang.reduce((s, x) => s + x.ton, 0)), ruang };
}

async function spk() {
  const r = await request();
  const res = await r.query(`
    SELECT COUNT(1) AS aktif FROM MstSPK_h WHERE ISNULL([Enable], 0) = 1;
    SELECT TOP (${MAKS_SPK}) H.NoSPK AS noSpk, CONVERT(varchar(10), H.Tanggal, 23) AS tanggal,
           B.Buyer AS buyer, B.IsExport AS isExport, H.Tujuan AS tujuan,
           CONVERT(varchar(10), TRY_CONVERT(date, H.ShipmentPlan), 23) AS shipmentPlan
    FROM MstSPK_h H
    LEFT JOIN MstBuyer B ON B.IdBuyer = H.IdBuyer
    WHERE ISNULL(H.[Enable], 0) = 1
    ORDER BY H.Tanggal DESC, H.NoSPK DESC;
  `);
  const [count, list] = res.recordsets;
  return {
    aktif: Number(count?.[0]?.aktif) || 0,
    terbaru: (list || []).map((x) => ({
      noSpk: x.noSpk,
      tanggal: x.tanggal,
      buyer: x.buyer || "-",
      export: Boolean(x.isExport),
      tujuan: x.tujuan || "",
      shipmentPlan: x.shipmentPlan || null,
    })),
  };
}

/** Volume per label terjual di Penjualan_h: ST dalam TON, lainnya M3. */
const LOKAL_PARTS = [
  { link: "PenjualanST", h: "ST_h", d: "ST_d", no: "NoST", vol: ST_TON, unit: "ton" },
  { link: "PenjualanMoulding", h: "Moulding_h", d: "Moulding_d", no: "NoMoulding", vol: M3, unit: "m3" },
  { link: "PenjualanCCAkhir", h: "CCAkhir_h", d: "CCAkhir_d", no: "NoCCAkhir", vol: M3, unit: "m3" },
  { link: "PenjualanSanding", h: "Sanding_h", d: "Sanding_d", no: "NoSanding", vol: M3, unit: "m3" },
  { link: "PenjualanS4S", h: "S4S_h", d: "S4S_d", no: "NoS4S", vol: M3, unit: "m3" },
  { link: "PenjualanFJ", h: "FJ_h", d: "FJ_d", no: "NoFJ", vol: M3, unit: "m3" },
  { link: "PenjualanLaminating", h: "Laminating_h", d: "Laminating_d", no: "NoLaminating", vol: M3, unit: "m3" },
];

function addBuyer(map, buyer, isExport, unit, value) {
  const key = buyer || "Tanpa buyer";
  const b = map.get(key) || { buyer: key, export: Boolean(isExport), ton: 0, m3: 0 };
  b[unit] += Number(value) || 0;
  map.set(key, b);
}

const sortBuyers = (map) =>
  [...map.values()]
    .map((b) => ({ ...b, ton: round(b.ton), m3: round(b.m3) }))
    .filter((b) => b.ton || b.m3)
    .sort((a, b) => b.ton + b.m3 - (a.ton + a.m3) || a.buyer.localeCompare(b.buyer));

async function penjualanLokal(p) {
  const r = await request({ f: p.from, t: p.to });
  const parts = LOKAL_PARTS.map(
    (x) => `
      SELECT B.Buyer AS buyer, B.IsExport AS isExport, '${x.unit}' AS unit, SUM(${x.vol}) AS vol
      FROM dbo.Penjualan_h P
      INNER JOIN dbo.${x.link} L ON L.NoJual = P.NoJual
      INNER JOIN dbo.${x.h} H ON H.${x.no} = L.${x.no}
      INNER JOIN dbo.${x.d} D ON D.${x.no} = H.${x.no}
      LEFT JOIN dbo.MstBuyer B ON B.IdBuyer = P.IdBuyer
      WHERE P.TglJual BETWEEN CAST(@f AS DATE) AND CAST(@t AS DATE)
      GROUP BY B.Buyer, B.IsExport`,
  );
  const res = await r.query(parts.join(" UNION ALL "));
  const map = new Map();
  for (const row of res.recordset) addBuyer(map, row.buyer, row.isExport, row.unit, row.vol);
  return sortBuyers(map);
}

async function penjualanBj(p) {
  const r = await request({ f: p.from, t: p.to });
  const res = await r.query(`
    SELECT B.Buyer AS buyer, B.IsExport AS isExport,
           SUM(ROUND(D.Tebal*D.Lebar*D.Panjang*D.JmlhBatang/1000000000, 4, 1)) AS vol
    FROM dbo.BJJual_h J
    INNER JOIN dbo.BJJual_d L ON L.NoBJJual = J.NoBJJual
    INNER JOIN dbo.BarangJadi_d D ON D.NoBJ = L.NoBJ
    LEFT JOIN dbo.MstSPK_h S ON S.NoSPK = J.NoSPK
    LEFT JOIN dbo.MstBuyer B ON B.IdBuyer = ISNULL(J.IdBuyer, S.IdBuyer)
    WHERE J.TglJual BETWEEN CAST(@f AS DATE) AND CAST(@t AS DATE)
    GROUP BY B.Buyer, B.IsExport`);
  const map = new Map();
  for (const row of res.recordset) addBuyer(map, row.buyer, row.isExport, "m3", row.vol);
  return sortBuyers(map);
}

const BULAN_EXPORT = 6;

/** Daftar bulan 'YYYY-MM' berurutan, berakhir di bulan dari `today` (YYYY-MM-DD). */
function bulanTerakhir(today, n = BULAN_EXPORT) {
  const [y, m] = today.split("-").map(Number);
  return Array.from({ length: n }, (_, i) => {
    const idx = y * 12 + (m - 1) - (n - 1) + i;
    return `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, "0")}`;
  });
}

async function exportBulanan(p) {
  const bulan = bulanTerakhir(p.today);
  const r = await request({ f: `${bulan[0]}-01`, t: p.today });
  const res = await r.query(`
    SELECT CONVERT(varchar(7), J.TglJual, 23) AS bulan, B.Buyer AS buyer,
           SUM(ROUND(D.Tebal*D.Lebar*D.Panjang*D.JmlhBatang/1000000000, 4, 1)) AS vol
    FROM dbo.BJJual_h J
    INNER JOIN dbo.BJJual_d L ON L.NoBJJual = J.NoBJJual
    INNER JOIN dbo.BarangJadi_d D ON D.NoBJ = L.NoBJ
    INNER JOIN dbo.MstSPK_h S ON S.NoSPK = J.NoSPK
    INNER JOIN dbo.MstBuyer B ON B.IdBuyer = ISNULL(J.IdBuyer, S.IdBuyer) AND B.IsExport = 1
    WHERE J.TglJual BETWEEN CAST(@f AS DATE) AND CAST(@t AS DATE)
    GROUP BY CONVERT(varchar(7), J.TglJual, 23), B.Buyer`);
  const total = bulan.map(() => 0);
  const map = new Map();
  for (const row of res.recordset) {
    const i = bulan.indexOf(row.bulan);
    if (i < 0) continue;
    const key = row.buyer || "Tanpa buyer";
    const m3 = map.get(key) || bulan.map(() => 0);
    m3[i] += Number(row.vol) || 0;
    total[i] += Number(row.vol) || 0;
    map.set(key, m3);
  }
  const items = [...map]
    .map(([buyer, m3]) => ({ buyer, total: round(m3.reduce((a, b) => a + b, 0)), m3: m3.map((v) => round(v)) }))
    .filter((b) => b.total > 0)
    .sort((a, b) => b.total - a.total || a.buyer.localeCompare(b.buyer));
  return { bulan, total: total.map((v) => round(v)), items };
}

/** Kolom penanda jenis di StockOpname_h -> label tampilan. */
const SO_JENIS = [
  ["IsKB", "Kayu Bulat"],
  ["IsRacipan", "Racipan"],
  ["IsSTBasah", "ST Basah"],
  ["IsSTKering", "ST Kering"],
  ["IsST", "ST"],
  ["IsS4S", "S4S"],
  ["IsFJ", "FJ"],
  ["IsMoulding", "Moulding"],
  ["IsLaminating", "Laminating"],
  ["IsCCAkhir", "CC Akhir"],
  ["IsSanding", "Sanding"],
  ["IsReproses", "Reproses"],
  ["IsWIP", "WIP"],
  ["IsBJ", "Barang Jadi"],
  ["IsAscend", "Ascend"],
];
const MAKS_SO = 8;

async function stockOpname() {
  const r = await request();
  const res = await r.query(`
    SELECT TOP (${MAKS_SO}) NoSO, CONVERT(varchar(10), Tgl, 23) AS Tgl, ${SO_JENIS.map(([c]) => c).join(", ")}
    FROM StockOpname_h
    ORDER BY Tgl DESC, NoSO DESC`);
  return res.recordset.map((x) => ({
    noSo: x.NoSO,
    tanggal: x.Tgl,
    jenis: SO_JENIS.filter(([c]) => x[c] === true || x[c] === 1).map(([, l]) => l),
  }));
}

const KELOMPOK_KUALITAS = ["Bagus", "Reproses", "Repair", "Afkir"];

/** Output per proses (S4S s/d Packing) dibagi empat kelompok, dalam m3.
 *  Hanya kemarin (p.to = hari terakhir periode menurut periods()), tidak ikut range. */
async function kualitas(p) {
  // Dimuat di sini supaya modul laporan (puppeteer) tidak ikut termuat bila panel ini tidak diminta.
  const { PROSES, prosesSql } = require("../laporan/reproses-repair-report");
  const pool = await poolPromise;
  return Promise.all(
    Object.entries(PROSES).map(async ([key, proses]) => {
      const res = await pool
        .request()
        .input("awal", sql.Date, p.to)
        .input("akhir", sql.Date, p.to)
        .query(prosesSql(proses));
      const kubik = Object.fromEntries(KELOMPOK_KUALITAS.map((k) => [k, 0]));
      for (const r of res.recordset) kubik[r.Kelompok] = (kubik[r.Kelompok] || 0) + (Number(r.Kubik) || 0);
      return {
        key,
        nama: proses.nama,
        total: round(Object.values(kubik).reduce((a, b) => a + b, 0)),
        kelompok: KELOMPOK_KUALITAS.map((nama) => ({ nama, m3: round(kubik[nama]) })),
      };
    }),
  );
}

const SOURCES = { kualitas, kbJenis, racip, kd, spk, penjualanLokal, penjualanBj, exportBulanan, stockOpname };

/* ---------------- cache ---------------- */

const cache = new Map();

function cached(name, range, p, now = Date.now()) {
  // Kualitas hanya kemarin, jadi kunci cache-nya tidak bergantung pada range.
  const key = `${name}:${name === "kualitas" ? 0 : range}:${p.today}`;
  const hit = cache.get(key);
  if (hit && now - hit.at < CACHE_MS) return hit.promise;
  const promise = SOURCES[name](p);
  cache.set(key, { at: now, promise });
  promise.catch(() => cache.delete(key));
  return promise;
}

function clearCache() {
  cache.clear();
}

/** Izin tiap panel; satu daftar supaya tes dan service tidak berbeda. */
function needs(perms) {
  return {
    kbJenis: can(perms, "penerimaan_kayu_bulat:read", "dashboard_sawmill:read"),
    racip: can(perms, "dashboard_sawmill:read"),
    kd: can(perms, "dashboard_sawmill:read"),
    spk: can(perms, "spk:read", "datamaster_spk:read", "dashboard_sawmill:read"),
    penjualanLokal: can(perms, "penjualan_st_snd:read"),
    penjualanBj: can(perms, "penjualan_bj:read"),
    exportBulanan: can(perms, "penjualan_bj:read"),
    stockOpname: can(perms, "stock_opname:read"),
    kualitas: can(perms, "dashboard_sawmill:read", "kpi:read", "laporan:read", "laporan:management:read"),
  };
}

async function getPanels({ permissions, range, today = new Date() }) {
  const p = periods(range, today);
  const need = needs(permissions);
  const names = Object.keys(need).filter((n) => need[n]);
  const out = {
    range_days: range,
    from: p.from,
    to: p.to,
    today: p.today,
    generated_at: new Date().toISOString(),
  };
  await Promise.all(
    names.map(async (n) => {
      try {
        out[n] = { data: await cached(n, range, p) };
      } catch (err) {
        console.error(`Error dashboard panel ${n}:`, err);
        out[n] = { data: null, error: "Data belum dapat dimuat." };
      }
    }),
  );
  return out;
}

module.exports = { getPanels, needs, clearCache, RANGES, RACIP_SQL, LOKAL_PARTS, SO_JENIS, bulanTerakhir };
