// Tes panel ringkasan Dashboard tablet v2 (tanpa database).
const Module = require("module");
const path = require("path");
const assert = require("node:assert/strict");

const root = path.resolve(__dirname, "..");
const queries = [];
const kualitasInputs = [];
let failOn = null;

class Request {
  input(k, _t, v) {
    if (k === "awal" || k === "akhir") kualitasInputs.push([k, v]);
    return this;
  }
  async query(q) {
    queries.push(q);
    if (failOn && q.includes(failOn)) throw new Error("boom");
    if (q.includes("FROM MstSPK_h WHERE")) {
      return {
        recordsets: [
          [{ aktif: 7 }],
          [{ noSpk: "2026-43", tanggal: "2026-06-10", buyer: "DHB", isExport: true, tujuan: "BELGIUM", shipmentPlan: null }],
        ],
      };
    }
    if (q.includes("CREATE TABLE #R")) {
      const rows = [{ jenis: "ST RACIP JABON ", ton: 8.13141, batang: 390 }];
      return { recordsets: [rows], recordset: rows };
    }
    if (q.includes("FROM dbo.KD_h")) {
      return { recordset: [{ ruang: 1, ton: 22.60481 }, { ruang: 2, ton: 5 }, { ruang: 3, ton: 9 }] };
    }
    if (q.includes("FROM StockOpname_h")) {
      return {
        recordset: [
          { NoSO: "Q.000271", Tgl: "2026-12-11", IsRacipan: true, IsKB: false },
          { NoSO: "Q.000266", Tgl: "2026-12-03", IsS4S: true, IsFJ: 1, IsBJ: true, IsKB: null },
        ],
      };
    }
    if (q.includes("AS bulan")) {
      return {
        recordset: [
          { bulan: "2026-07", buyer: "ITS", vol: 10 },
          { bulan: "2026-12", buyer: "DT", vol: 39.07705 },
          { bulan: "2026-07", buyer: "DT", vol: 5 },
          { bulan: "2026-06", buyer: "DHB", vol: 99 },
        ],
      };
    }
    if (q.includes("FROM dbo.BJJual_h")) {
      return {
        recordset: [
          { buyer: "SS", isExport: true, vol: 10 },
          { buyer: "DT", isExport: true, vol: 20 },
          { buyer: null, isExport: null, vol: 1 },
        ],
      };
    }
    if (q.includes("FROM dbo.Penjualan_h")) {
      return {
        recordset: [
          { buyer: "AGAM", isExport: false, unit: "ton", vol: 2 },
          { buyer: "AGAM", isExport: false, unit: "m3", vol: 0.5 },
          { buyer: "GSU", isExport: false, unit: "m3", vol: 0 },
        ],
      };
    }
    return { recordset: [] };
  }
}

const fakeDb = { sql: { VarChar: () => "VarChar" }, poolPromise: Promise.resolve({ request: () => new Request() }) };
const tanggalSaldo = [];
const fakeSawmill = {
  saldoKb: async (tgl) => (tanggalSaldo.push(tgl), [
    { jenis: "PULAI", saldoAwal: 3, ut: 4 },
    { jenis: "JABON", saldoAwal: 2, ut: 1 },
    { jenis: "AFKIR", saldoAwal: 0, ut: 0 },
  ]),
  kd: async () => [
    { ruang: "KD 01", nilai: "RB-44", totalHari: 15 },
    { ruang: "KD 02", nilai: ">JB-25", totalHari: 1 },
    { ruang: "KD 03", nilai: "", totalHari: 9 },
  ],
};

const load = Module._load;
Module._load = function (req, ...rest) {
  if (/config\/db(\.js)?$/.test(req)) return fakeDb;
  if (req.endsWith("dashboard-sawmill-service")) return fakeSawmill;
  return load.call(this, req, ...rest);
};
const svc = require(path.join(root, "src/modules/dashboard-home/dashboard-panel-service.js"));
console.error = () => {};

(async () => {
  // Izin: tanpa izin apa pun tidak ada panel yang dihitung.
  {
    svc.clearCache();
    queries.length = 0;
    const r = await svc.getPanels({ permissions: new Set(), range: 7, today: new Date(2026, 11, 15) });
    assert.deepEqual(Object.keys(r).sort(), ["from", "generated_at", "range_days", "to", "today"]);
    assert.equal(queries.length, 0);
    assert.equal(r.from, "2026-12-08");
    assert.equal(r.to, "2026-12-14");
    const op = svc.needs(new Set(["penjualan_bj:read"]));
    assert.deepEqual(
      Object.keys(op).filter((k) => op[k]),
      ["penjualanBj", "exportBulanan"],
    );
    const kpi = svc.needs(new Set(["kpi:read"]));
    assert.deepEqual(Object.keys(kpi).filter((k) => kpi[k]), ["kualitas"]);
    console.log("PASS izin: panel hanya untuk yang berizin");
  }

  // Semua panel: bentuk data.
  {
    svc.clearCache();
    kualitasInputs.length = 0;
    const r = await svc.getPanels({ permissions: new Set(["*"]), range: 30, today: new Date(2026, 11, 15) });
    // Kualitas hanya kemarin (today 15 Des 2026 -> to 14 Des 2026), walau range 30.
    assert.equal(kualitasInputs.length, 14, "7 proses x (awal, akhir)");
    assert.ok(
      kualitasInputs.every(([k, v]) => v === "2026-12-14"),
      `awal/akhir kualitas harus kemarin semua: ${JSON.stringify(kualitasInputs)}`,
    );
    // Kualitas: 7 proses urut S4S s/d Packing, empat kelompok urut Bagus s/d Afkir.
    assert.deepEqual(r.kualitas.data.map((x) => x.nama), ["S4S", "Finger Joint", "Moulding", "Laminating", "Cross Cut Akhir", "Sanding", "Packing"]);
    assert.deepEqual(r.kualitas.data[0].kelompok.map((k) => k.nama), ["Bagus", "Reproses", "Repair", "Afkir"]);
    assert.deepEqual(r.kbJenis.data, {
      total: 5,
      items: [
        { jenis: "PULAI", ton: 3 },
        { jenis: "JABON", ton: 2 },
      ],
    });
    assert.equal(tanggalSaldo.at(-1), "2026-12-16", "saldo awal besok = saldo sekarang, penerimaan hari ini ikut");
    const { saldoKbSekarang } = require(path.join(root, "src/modules/dashboard-home/dashboard-home-service.js"));
    await saldoKbSekarang("2026-12-31");
    assert.equal(tanggalSaldo.at(-1), "2027-01-01");
    assert.deepEqual(r.racip.data, { total: 8.1314, items: [{ jenis: "ST RACIP JABON", ton: 8.1314, batang: 390 }] });
    assert.equal(r.kd.data.aktif, 2);
    assert.deepEqual(r.kd.data.ruang[1], { ruang: "KD 02", isi: "JB-25", aktif: true, ton: 5, status: "masuk", hari: 1 });
    assert.equal(r.kd.data.ruang[2].status, "kosong");
    assert.equal(r.kd.data.ruang[2].ton, 0, "ruang kosong tidak punya ton");
    assert.equal(r.kd.data.ton, 27.6048);
    assert.equal(r.spk.data.aktif, 7);
    assert.equal(r.spk.data.terbaru[0].export, true);
    assert.deepEqual(
      r.penjualanBj.data.map((b) => [b.buyer, b.m3, b.export]),
      [["DT", 20, true], ["SS", 10, true], ["Tanpa buyer", 1, false]],
    );
    assert.deepEqual(r.penjualanLokal.data, [{ buyer: "AGAM", export: false, ton: 2, m3: 0.5 }]);
    assert.deepEqual(r.stockOpname.data, [
      { noSo: "Q.000271", tanggal: "2026-12-11", jenis: ["Racipan"] },
      { noSo: "Q.000266", tanggal: "2026-12-03", jenis: ["S4S", "FJ", "Barang Jadi"] },
    ]);
    assert.deepEqual(r.exportBulanan.data, {
      bulan: ["2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"],
      total: [15, 0, 0, 0, 0, 39.0771],
      items: [
        { buyer: "DT", total: 44.0771, m3: [5, 0, 0, 0, 0, 39.0771] },
        { buyer: "ITS", total: 10, m3: [10, 0, 0, 0, 0, 0] },
      ],
    });
    assert.deepEqual(svc.bulanTerakhir("2027-02-10", 4), ["2026-11", "2026-12", "2027-01", "2027-02"]);
    console.log("PASS panel: saldo KB, racip, KD, SPK, penjualan, SO");
  }

  // Galat satu panel tidak menggagalkan yang lain; galat tidak di-cache.
  {
    svc.clearCache();
    failOn = "CREATE TABLE #R";
    const r = await svc.getPanels({ permissions: new Set(["*"]), range: 7 });
    assert.equal(r.racip.data, null);
    assert.ok(r.racip.error);
    assert.ok(r.kd.data);
    failOn = null;
    const again = await svc.getPanels({ permissions: new Set(["*"]), range: 7 });
    assert.ok(again.racip.data);
    console.log("PASS galat: terisolasi per panel");
  }

  // SQL: racip memakai tabel sementara, bukan tabel SO; penjualan lokal per tipe label.
  {
    assert.ok(svc.RACIP_SQL.includes("INSERT INTO #R"));
    assert.ok(!svc.RACIP_SQL.includes("[dbo].[StockOpnameRacipan]"));
    assert.equal(svc.LOKAL_PARTS.find((x) => x.link === "PenjualanST").unit, "ton");
    console.log("PASS SQL: racip ke #R, ST dalam ton");
  }

  // Route terdaftar.
  {
    const src = require("fs").readFileSync(path.join(root, "src/modules/dashboard-home/dashboard-home-routes.js"), "utf8");
    assert.ok(src.includes('router.get("/panel", ctrl.panel)'));
    console.log("PASS route: /panel");
  }
})().catch((e) => {
  console.log("FAIL", e);
  process.exit(1);
});
