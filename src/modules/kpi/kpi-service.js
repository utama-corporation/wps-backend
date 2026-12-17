const { sql, poolPromise } = require("../../core/config/db");
const sawmill = require("../dashboard-sawmill/dashboard-sawmill-service");
const { REPORT_CONFIGS } = require("../produksi/produksi-report-service");
const { STAGES } = require("../dashboard-home/dashboard-stok-service");
const { PROSES, prosesSql } = require("../laporan/reproses-repair-report");

/* ============================================================
 * KPI & Rasio bulanan (menu KPI & Rasio di tablet).
 *
 * jenis "kpi"   = punya target, jadi ada status.
 * jenis "rasio" = belum punya target; hanya angka, rincian, dan tren.
 *
 *  - kayuBulat : kayu bulat masuk / target bulanan (MstTargetKayuBulat).
 *  - mesin     : output / (MstMesin.Target x hari produksi mesin itu). Target
 *                dipakai per hari seperti SPWps_LapProduksiSemuaMesin.
 *  - rendemen  : rumus Dashboard Sawmill; target dari env TARGET_RENDEMEN_*.
 *  - tahap     : output / input tiap proses (m3).
 *  - kualitas  : output afkir+repair+reproses / seluruh output, patokan
 *                checklist label (sama dengan Laporan Reproses dan Repair).
 *  - kd        : hari ruang terisi / hari tersedia (10 ruang).
 *  - umurStok  : stok akhir / rata-rata pemakaian per hari; angka utama Barang Jadi.
 *
 * Tiap indikator dihitung untuk 6 bulan sampai bulan terpilih. Galat satu
 * indikator tidak menggagalkan yang lain.
 * ==========================================================*/

const JUMLAH_BULAN = 6;
const RUANG_KD = 10;
const BATAS_MENDEKATI = 0.95;
const CACHE_MS = 10 * 60 * 1000;

const httpError = (statusCode, message) => Object.assign(new Error(message), { statusCode });
const pad = (n) => String(n).padStart(2, "0");
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const round = (v, n = 4) => Math.round((Number(v) || 0) * 10 ** n) / 10 ** n;
const rasio = (a, b, kali = 100) => (b > 0 ? round((a / b) * kali, 2) : null);
const jumlah = (rows, f) => rows.reduce((s, r) => s + (Number(f(r)) || 0), 0);

/** Kolom `date` dari mssql: Date UTC tengah malam, atau string. */
const tglDb = (v) => (v == null ? null : typeof v.toISOString === "function" ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));

/** 6 bulan berakhir di `bulan` (YYYY-MM); bulan berjalan dipotong di hari ini. */
function periode(bulan, today = new Date()) {
  const hariIni = ymd(today);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(bulan)) throw httpError(400, "Parameter bulan harus berformat YYYY-MM");
  if (bulan > hariIni.slice(0, 7)) throw httpError(400, "Bulan belum berjalan");
  const [y, m] = bulan.split("-").map(Number);
  return Array.from({ length: JUMLAH_BULAN }, (_, i) => {
    const awal = new Date(y, m - JUMLAH_BULAN + i, 1);
    const penuh = ymd(new Date(awal.getFullYear(), awal.getMonth() + 1, 0));
    const akhir = penuh < hariIni ? penuh : hariIni;
    return { bulan: ymd(awal).slice(0, 7), awal: ymd(awal), akhir, hari: Number(akhir.slice(8)), berjalan: penuh >= hariIni };
  });
}

const bulanBawaan = (today = new Date()) => ymd(new Date(today.getFullYear(), today.getMonth() - 1, 1)).slice(0, 7);

function status(nilai, target, kecilBaik = false) {
  if (nilai === null || !target) return null;
  if (kecilBaik ? nilai <= target : nilai >= target) return "tercapai";
  return (kecilBaik ? target / nilai : nilai / target) >= BATAS_MENDEKATI ? "mendekati" : "belum";
}

async function query(text, params = {}) {
  const pool = await poolPromise;
  const r = pool.request();
  for (const [k, v] of Object.entries(params)) r.input(k, sql.VarChar(10), v);
  return (await r.query(text)).recordset;
}

/** Bungkus hasil per bulan menjadi bentuk yang sama untuk semua indikator. */
function indikator(info, perBulan) {
  const akhir = perBulan[perBulan.length - 1];
  return {
    ...info,
    nilai: akhir.nilai,
    target: akhir.target ?? null,
    status: akhir.status === undefined ? status(akhir.nilai, akhir.target) : akhir.status,
    seri: perBulan.map((b) => ({ nilai: b.nilai, target: b.target ?? null })),
    rincian: akhir.rincian,
  };
}

const baris = (nama, a, b, target = null, kali = 100) => {
  const nilai = rasio(a, b, kali);
  return { nama, a: round(a, 2), b: round(b, 2), nilai, target, status: status(nilai, target) };
};

/* ---------------- KPI (ada target) ---------------- */

async function kayuBulat(bulan) {
  const target = await query(
    `SELECT CONVERT(varchar(7), T.Periode, 23) AS bulan, RTRIM(G.NamaGroup) AS jenis, SUM(T.TargetTon) AS ton
     FROM dbo.MstTargetKayuBulat T
     INNER JOIN dbo.MstTargetGroupingKayu_h G ON G.IdTargetGroupingKayu = T.IdTargetGroupingKayu
     WHERE T.Periode BETWEEN @f AND @t
     GROUP BY CONVERT(varchar(7), T.Periode, 23), RTRIM(G.NamaGroup)`,
    { f: bulan[0].awal, t: bulan[bulan.length - 1].akhir },
  );
  const perBulan = [];
  for (const b of bulan) {
    const masuk = new Map();
    for (const r of await sawmill.bahanBaku(b.awal, b.akhir)) masuk.set(r.jenis, (masuk.get(r.jenis) || 0) + (Number(r.bb) || 0));
    const tgt = new Map(target.filter((t) => t.bulan === b.bulan).map((t) => [t.jenis, Number(t.ton) || 0]));
    const rincian = [...new Set([...tgt.keys(), ...masuk.keys()])]
      // Target berlaku sebulan penuh, jadi bulan berjalan belum dinilai.
      .map((j) => ({ ...baris(j, masuk.get(j) || 0, tgt.get(j) || 0, tgt.get(j) ? 100 : null), ...(b.berjalan ? { status: null } : {}) }))
      .filter((r) => r.a || r.b)
      .sort((x, y) => y.b - x.b || y.a - x.a);
    const a = jumlah(rincian, (r) => r.a);
    const total = jumlah(rincian, (r) => r.b);
    const nilai = rasio(a, total);
    perBulan.push({ nilai, target: total ? 100 : null, status: b.berjalan ? null : status(nilai, 100), rincian, kosong: !total });
  }
  const akhir = perBulan[perBulan.length - 1];
  return indikator(
    {
      key: "kayuBulat", jenis: "kpi", nama: "Kayu bulat masuk", satuan: "%",
      rumus: "Kayu bulat masuk ÷ target bulanan",
      kolom: ["Jenis kayu", "Masuk (TON)", "Target (TON)"],
      catatan: akhir.kosong
        ? "Target kayu bulat bulan ini belum diisi di Master Target Kayu Bulat."
        : bulan[bulan.length - 1].berjalan ? "Bulan masih berjalan, jadi belum dinilai terhadap target sebulan penuh." : "",
    },
    perBulan,
  );
}

/** Master label tanpa kolom satuan: ukurannya selalu mm. */
const TANPA_SATUAN = new Set(["BarangJadi_h", "WIP_h"]);
const M3 = (master) =>
  `ROUND(D.Tebal*D.Lebar*D.Panjang*D.JmlhBatang/1000000000${
    TANPA_SATUAN.has(master)
      ? ""
      : ` * CASE WHEN H.IdUOMTblLebar = 3 THEN 645.16 ELSE 1 END * CASE WHEN H.IdUOMPanjang = 4 THEN 304.8 ELSE 1 END`
  }, 4, 1)`;

const aliranSql = (cfg, cabang) =>
  cabang
    .map(
      (c) => `
      SELECT P.NoProduksi, SUM(${M3(c.master)}) AS m3
      FROM dbo.${cfg.headerTable} P
      INNER JOIN dbo.${c.junction} A ON A.NoProduksi = P.NoProduksi
      INNER JOIN dbo.${c.master} H ON H.${c.col} = A.${c.col}
      INNER JOIN dbo.${c.detail} D ON D.${c.col} = H.${c.col}
      WHERE P.Tanggal BETWEEN @f AND @t GROUP BY P.NoProduksi`,
    )
    .join(" UNION ALL ");

/** Input dan output (m3) per proses, mesin, dan hari; dipakai KPI mesin dan rasio tahap. */
async function aliran(bulan) {
  const params = { f: bulan[0].awal, t: bulan[bulan.length - 1].akhir };
  const hasil = await Promise.all(
    Object.entries(REPORT_CONFIGS).map(async ([key, cfg]) => {
      const rows = await query(
        `WITH I AS (SELECT NoProduksi, SUM(m3) AS m3 FROM (${aliranSql(cfg, cfg.inputs)}) X GROUP BY NoProduksi),
              O AS (SELECT NoProduksi, SUM(m3) AS m3 FROM (${aliranSql(cfg, cfg.outputs)}) X GROUP BY NoProduksi)
         SELECT CONVERT(varchar(10), P.Tanggal, 23) AS tgl, P.IdMesin AS idMesin, RTRIM(M.NamaMesin) AS mesin,
                CAST(M.Target AS float) AS target, SUM(I.m3) AS masuk, SUM(O.m3) AS keluar
         FROM dbo.${cfg.headerTable} P
         LEFT JOIN dbo.MstMesin M ON M.IdMesin = P.IdMesin
         LEFT JOIN I ON I.NoProduksi = P.NoProduksi
         LEFT JOIN O ON O.NoProduksi = P.NoProduksi
         WHERE P.Tanggal BETWEEN @f AND @t
         GROUP BY P.Tanggal, P.IdMesin, M.NamaMesin, M.Target`,
        params,
      );
      return rows.map((r) => ({ ...r, proses: key, nama: cfg.nama }));
    }),
  );
  return hasil.flat();
}

const bulanIni = (rows, b) => rows.filter((r) => r.tgl.slice(0, 7) === b.bulan);

function mesin(bulan, rows) {
  const perBulan = bulan.map((b) => {
    const grup = new Map();
    for (const r of bulanIni(rows, b)) {
      if (!r.target) continue;
      const g = grup.get(r.idMesin) || { nama: r.mesin, output: 0, target: 0 };
      g.output += Number(r.keluar) || 0;
      g.target += r.target; // satu baris = satu hari produksi mesin
      grup.set(r.idMesin, g);
    }
    const rincian = [...grup.values()].map((g) => baris(g.nama, g.output, g.target, 100)).sort((x, y) => x.nilai - y.nilai);
    const nilai = rasio(jumlah(rincian, (r) => r.a), jumlah(rincian, (r) => r.b));
    return { nilai, target: nilai === null ? null : 100, rincian };
  });
  return indikator(
    {
      key: "mesin", jenis: "kpi", nama: "Output mesin", satuan: "%",
      rumus: "Output ÷ (target harian mesin × hari produksi)",
      kolom: ["Mesin", "Output (m³)", "Target (m³)"],
      catatan: "Bulan lalu dihitung dengan target mesin yang berlaku sekarang.",
    },
    perBulan,
  );
}

async function rendemen(bulan) {
  const target = await sawmill.targetRendemen();
  const perBulan = await Promise.all(
    bulan.map(async (b) => {
      const [bansaw, slp] = await Promise.all(["BANSAW", "SLP"].map((k) => sawmill.rendemen(k, b.awal, b.akhir)));
      const rincian = [["Bansaw", bansaw, target.bansaw], ["SLP", slp, target.slp]]
        .map(([nama, r, t]) => baris(nama, Number(r?.stTon) || 0, Number(r?.kbTon) || 0, t))
        .filter((r) => r.b > 0);
      const kb = jumlah(rincian, (r) => r.b);
      // Target gabungan = rata-rata target tertimbang kayu bulat; hanya bila semuanya diisi.
      const t = rincian.length && rincian.every((r) => r.target) ? round(jumlah(rincian, (r) => r.target * r.b) / kb, 2) : null;
      return { nilai: rasio(jumlah(rincian, (r) => r.a), kb), target: t, rincian };
    }),
  );
  return indikator(
    {
      key: "rendemen", jenis: "kpi", nama: "Rendemen sawmill", satuan: "%",
      rumus: "Sawn timber dihasilkan ÷ kayu bulat diolah",
      kolom: ["Kelompok", "Sawn timber (TON)", "Kayu bulat (TON)"],
      catatan: perBulan[perBulan.length - 1].target ? "" : "Target rendemen belum diisi di pengaturan server.",
    },
    perBulan,
  );
}

/* ---------------- Rasio (belum ada target) ---------------- */

const NAMA_TAHAP = { "finger-join": "Finger Joint", packing: "Packing" };

function tahap(bulan, rows) {
  const perBulan = bulan.map((b) => {
    const isi = bulanIni(rows, b);
    const rincian = Object.entries(REPORT_CONFIGS)
      .map(([key, cfg]) => {
        const r = isi.filter((x) => x.proses === key);
        return baris(NAMA_TAHAP[key] || cfg.nama, jumlah(r, (x) => x.keluar), jumlah(r, (x) => x.masuk));
      })
      .filter((r) => r.a || r.b);
    return { nilai: rasio(jumlah(rincian, (r) => r.a), jumlah(rincian, (r) => r.b)), rincian };
  });
  const lebih = perBulan[perBulan.length - 1].rincian.filter((r) => r.nilai > 100).map((r) => r.nama);
  return indikator(
    {
      key: "tahap", jenis: "rasio", nama: "Rendemen per tahap", satuan: "%",
      rumus: "Output ÷ input tiap tahap",
      kolom: ["Tahap", "Output (m³)", "Input (m³)"],
      catatan: lebih.length ? `Di atas 100%: ${lebih.join(", ")}. Input yang tercatat lebih kecil dari output, jadi perlu dicek.` : "",
    },
    perBulan,
  );
}

async function kualitas(bulan) {
  const pool = await poolPromise;
  const data = await Promise.all(
    Object.values(PROSES).map(async (p) => {
      const res = await pool.request().input("awal", sql.Date, bulan[0].awal).input("akhir", sql.Date, bulan[bulan.length - 1].akhir).query(prosesSql(p));
      return { nama: p.nama, rows: res.recordset };
    }),
  );
  const perBulan = bulan.map((b) => {
    const rincian = data
      .map(({ nama, rows }) => {
        const isi = rows.filter((r) => r.Tanggal.slice(0, 7) === b.bulan);
        return baris(nama, jumlah(isi.filter((r) => r.Kelompok !== "Bagus"), (r) => r.Kubik), jumlah(isi, (r) => r.Kubik));
      })
      .filter((r) => r.b);
    return { nilai: rasio(jumlah(rincian, (r) => r.a), jumlah(rincian, (r) => r.b)), rincian };
  });
  return indikator(
    {
      key: "kualitas", jenis: "rasio", nama: "Afkir, repair, reproses", satuan: "%", kecilBaik: true,
      rumus: "Output afkir + repair + reproses ÷ seluruh output",
      kolom: ["Tahap", "Tidak bagus (m³)", "Seluruh output (m³)"],
      catatan: "Dihitung dari checklist di label. Checklist repair baru dipakai sejak 20 Oktober dan reproses sejak 24 November 2026.",
    },
    perBulan,
  );
}

async function kd(bulan) {
  const rows = (
    await query(
      `SELECT NoRuangKD AS ruang, TglMasuk AS masuk, TglKeluar AS keluar FROM dbo.KD_h
       WHERE TglMasuk <= @t AND (TglKeluar IS NULL OR TglKeluar >= @f)`,
      { f: bulan[0].awal, t: bulan[bulan.length - 1].akhir },
    )
  ).map((r) => ({ ruang: Number(r.ruang), masuk: tglDb(r.masuk), keluar: tglDb(r.keluar) }));
  const perBulan = bulan.map((b) => {
    const rincian = Array.from({ length: RUANG_KD }, (_, i) => {
      const isi = rows.filter((r) => r.ruang === i + 1);
      let terisi = 0;
      for (let h = 1; h <= b.hari; h++) {
        const tgl = `${b.bulan}-${pad(h)}`;
        // Hari keluar tidak dihitung terisi.
        if (isi.some((r) => r.masuk <= tgl && (r.keluar === null || r.keluar > tgl))) terisi++;
      }
      return baris(`KD ${pad(i + 1)}`, terisi, b.hari);
    });
    return { nilai: rasio(jumlah(rincian, (r) => r.a), jumlah(rincian, (r) => r.b)), rincian };
  });
  return indikator(
    {
      key: "kd", jenis: "rasio", nama: "Pemakaian KD", satuan: "%",
      rumus: "Hari ruang terisi ÷ hari tersedia",
      kolom: ["Ruang", "Hari terisi", "Hari tersedia"], catatan: "", desimal: 0,
    },
    perBulan,
  );
}

async function umurStok(bulan) {
  // ALIVE memakai DateUsage > @from, jadi mulai sehari sebelum bulan pertama.
  const [y, m] = bulan[0].bulan.split("-").map(Number);
  const from = ymd(new Date(y, m - 1, 0));
  const data = await Promise.all(
    STAGES.map(async (s) => ({
      s,
      rows: (await query(s.query, { from, to: bulan[bulan.length - 1].akhir })).map((r) => ({
        masuk: tglDb(r.DateCreate), keluar: tglDb(r.DateUsage), vol: Number(r.Vol) || 0,
      })),
    })),
  );
  const perBulan = bulan.map((b) => {
    const rincian = data.map(({ s, rows }) => {
      const stok = jumlah(rows.filter((r) => r.masuk <= b.akhir && (r.keluar === null || r.keluar > b.akhir)), (r) => r.vol);
      const pakai = jumlah(rows.filter((r) => r.keluar !== null && r.keluar >= b.awal && r.keluar <= b.akhir), (r) => r.vol) / b.hari;
      const r = baris(`${s.label} (${s.unit === "M3" ? "m³" : s.unit})`, stok, pakai, null, 1);
      return { ...r, key: s.key };
    });
    return { nilai: rincian.find((r) => r.key === "bj")?.nilai ?? null, rincian };
  });
  return indikator(
    {
      key: "umurStok", jenis: "rasio", nama: "Umur stok Barang Jadi", satuan: "hari", kecilBaik: true,
      rumus: "Stok akhir ÷ rata-rata pemakaian per hari",
      kolom: ["Tahap", "Stok akhir", "Pemakaian per hari"],
      catatan: "Perkiraan berapa hari stok cukup bila pemakaian tetap seperti bulan ini.",
    },
    perBulan,
  );
}

/* ---------------- penyusun ---------------- */

const cache = new Map();

async function hitung(bulan) {
  const bersama = aliran(bulan);
  bersama.catch(() => {});
  const daftar = [
    ["kayuBulat", "kpi", "Kayu bulat masuk", () => kayuBulat(bulan)],
    ["mesin", "kpi", "Output mesin", async () => mesin(bulan, await bersama)],
    ["rendemen", "kpi", "Rendemen sawmill", () => rendemen(bulan)],
    ["tahap", "rasio", "Rendemen per tahap", async () => tahap(bulan, await bersama)],
    ["kualitas", "rasio", "Afkir, repair, reproses", () => kualitas(bulan)],
    ["kd", "rasio", "Pemakaian KD", () => kd(bulan)],
    ["umurStok", "rasio", "Umur stok Barang Jadi", () => umurStok(bulan)],
  ];
  return Promise.all(
    daftar.map(async ([key, jenis, nama, fn]) => {
      try {
        return await fn();
      } catch (err) {
        console.error(`Error KPI ${key}:`, err);
        return { key, jenis, nama, error: "Data belum dapat dimuat." };
      }
    }),
  );
}

async function getKpi({ bulan, today = new Date() }) {
  const daftar = periode(bulan || bulanBawaan(today), today);
  const akhir = daftar[daftar.length - 1];
  const key = `${akhir.bulan}:${akhir.akhir}`;
  const hit = cache.get(key);
  let promise = hit && Date.now() - hit.at < CACHE_MS ? hit.promise : null;
  if (!promise) {
    promise = hitung(daftar);
    cache.set(key, { at: Date.now(), promise });
    // Hasil yang sebagian gagal tidak disimpan.
    promise.then((items) => items.some((i) => i.error) && cache.delete(key), () => cache.delete(key));
  }
  return {
    bulan: akhir.bulan, sampai: akhir.akhir, berjalan: akhir.berjalan,
    daftarBulan: daftar.map((b) => b.bulan),
    generatedAt: new Date().toISOString(),
    items: await promise,
  };
}

module.exports = { getKpi, mesin, tahap, periode, bulanBawaan, status, clearCache: () => cache.clear() };
