// Tes KPI & Rasio (tanpa database).
const Module = require("module");
const path = require("path");
const assert = require("node:assert/strict");
const root = path.resolve(__dirname, "..");
let gagalKd = false;
class Request {
  input() { return this; }
  async query(q) {
    if (q.includes("MstTargetKayuBulat"))
      return { recordset: [{ bulan: "2026-11", jenis: "RAMBUNG", ton: 100 }, { bulan: "2026-11", jenis: "PULAI", ton: 100 }] };
    if (q.includes("FROM dbo.KD_h")) {
      if (gagalKd) throw new Error("boom");
      return { recordset: [{ ruang: 1, masuk: new Date("2026-11-21T00:00:00Z"), keluar: null }, { ruang: 2, masuk: "2026-11-01", keluar: "2026-11-04" }] };
    }
    if (q.includes("BarangJadi_h H") && q.includes("AS NoLabel"))
      return { recordset: [
        { DateCreate: "2026-11-01", DateUsage: null, Vol: 60 },
        { DateCreate: "2026-11-01", DateUsage: "2026-11-30", Vol: 30 },
        { DateCreate: "2026-11-01", DateUsage: "2026-12-02", Vol: 5 },
      ] };
    return { recordset: [] };
  }
}
const sawmill = {
  bahanBaku: async () => [{ jenis: "RAMBUNG", bb: 97 }, { jenis: "PULAI", bb: 20 }],
  rendemen: async (k) => (k === "SLP" ? { kbTon: 0, stTon: 0 } : { kbTon: 100, stTon: 21 }),
  targetRendemen: async () => ({ bansaw: 22, slp: null }),
};
const load = Module._load;
Module._load = function (req, ...rest) {
  if (/config\/db(\.js)?$/.test(req)) return { sql: { VarChar: () => "v", Date: "d" }, poolPromise: Promise.resolve({ request: () => new Request() }) };
  if (req.endsWith("dashboard-sawmill-service")) return sawmill;
  return load.call(this, req, ...rest);
};
const kpi = require(path.join(root, "src/modules/kpi/kpi-service.js"));
console.error = () => {};

(async () => {
  const today = new Date(2026, 11, 17);
  assert.equal(kpi.bulanBawaan(today), "2026-11");
  assert.equal(kpi.bulanBawaan(new Date(2027, 0, 5)), "2026-12");
  const p = kpi.periode("2026-12", today);
  assert.deepEqual(p.map((b) => b.bulan), ["2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"]);
  assert.deepEqual([p[5].akhir, p[5].hari, p[5].berjalan, p[4].hari, p[4].berjalan], ["2026-12-17", 17, true, 30, false]);
  for (const b of ["2027-01", "2026-13", "x"]) assert.throws(() => kpi.periode(b, today), (e) => e.statusCode === 400);
  console.log("PASS periode");

  assert.deepEqual([kpi.status(100, 100), kpi.status(95, 100), kpi.status(94, 100), kpi.status(null, 100), kpi.status(5, null)], ["tercapai", "mendekati", "belum", null, null]);
  assert.deepEqual([kpi.status(3, 3, true), kpi.status(3.1, 3, true), kpi.status(4, 3, true)], ["tercapai", "mendekati", "belum"]);
  console.log("PASS status");

  const r = await kpi.getKpi({ today });
  const by = Object.fromEntries(r.items.map((i) => [i.key, i]));
  assert.deepEqual(r.items.map((i) => i.jenis), ["kpi", "kpi", "kpi", "rasio", "rasio", "rasio", "rasio"]);
  assert.equal(by.kayuBulat.nilai, 58.5);
  assert.deepEqual(by.kayuBulat.rincian.map((x) => [x.nama, x.nilai, x.status]), [["RAMBUNG", 97, "mendekati"], ["PULAI", 20, "belum"]]);
  assert.deepEqual([by.rendemen.nilai, by.rendemen.target, by.rendemen.status, by.rendemen.rincian.length], [21, 22, "mendekati", 1]);
  assert.deepEqual([by.kd.rincian[0].a, by.kd.rincian[1].a, by.kd.nilai], [10, 3, 4.33], "hari keluar tidak dihitung terisi");
  // Stok akhir 60+5 (keluar 2 Des masih stok 30 Nov); pemakaian 30/30 hari = 1 per hari.
  assert.equal(by.umurStok.nilai, 65);
  console.log("PASS indikator");

  const des = await kpi.getKpi({ bulan: "2026-12", today });
  const kb = des.items[0];
  assert.deepEqual([kb.nilai, kb.status], [null, null]);
  assert.ok(kb.catatan.includes("belum diisi"));
  console.log("PASS target kosong");

  const bulan = kpi.periode("2026-11", today);
  const row = (tgl, keluar, masuk = 10) => ({ tgl, idMesin: 17, mesin: "MOULDING 1", target: 9, masuk, keluar, proses: "moulding" });
  const m = kpi.mesin(bulan, [row("2026-11-02", 9), row("2026-11-03", 4.5), row("2026-10-03", 9)]);
  assert.deepEqual([m.nilai, m.seri[4].nilai, m.rincian[0].b], [75, 100, 18]);
  assert.ok(kpi.tahap(bulan, [row("2026-11-02", 12)]).catatan.includes("Moulding"));
  console.log("PASS mesin dan tahap");

  kpi.clearCache();
  gagalKd = true;
  const g = await kpi.getKpi({ today });
  assert.ok(g.items.find((i) => i.key === "kd").error && g.items.find((i) => i.key === "rendemen").nilai);
  gagalKd = false;
  assert.ok(!(await kpi.getKpi({ today })).items.find((i) => i.key === "kd").error, "hasil gagal tidak disimpan");
  console.log("PASS galat terisolasi");
  assert.ok(require("fs").readFileSync(path.join(root, "src/app.js"), "utf8").includes('app.use("/api/dashboard/kpi", kpiRoutes)'));
  console.log("PASS route");
  process.exit();
})().catch((e) => { console.log("FAIL", e); process.exit(1); });
