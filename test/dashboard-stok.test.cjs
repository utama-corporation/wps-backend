// Tes stok akhir per proses untuk Dashboard tablet (tanpa database).
const fs = require("fs");
const vm = require("vm");
const path = require("path");
const assert = require("node:assert/strict");

const root = path.resolve(__dirname, "..");

function fakeDb(byTable, failTable) {
  const queries = [];
  class Request {
    constructor() {
      this.params = {};
    }
    input(k, _t, v) {
      this.params[k] = v;
      return this;
    }
    async query(q) {
      queries.push({ q, params: this.params });
      if (failTable && q.includes(`dbo.${failTable} H`)) throw new Error("boom");
      const t = Object.keys(byTable).find((k) => q.includes(`dbo.${k} H`));
      return { recordset: t ? byTable[t] : [] };
    }
  }
  const sql = { VarChar: () => "VarChar" };
  return { queries, db: { sql, poolPromise: Promise.resolve({ request: () => new Request() }) } };
}

function load(file, db) {
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(root, file), "utf8"), {
    module,
    exports: module.exports,
    console: { ...console, error: () => {} },
    require: (name) =>
      name.includes("/db") ? db
      : name.includes("dashboard-stok-service") ? stokSvc
      : name.includes("dashboard-home-service") ? { RANGES: [7, 14, 30, 90] }
      : require(name),
  });
  return module.exports;
}
let stokSvc;

const L = (no, jenis, grade, create, usage, vol) => ({
  NoLabel: no,
  Jenis: jenis,
  Grade: grade,
  DateCreate: new Date(`${create}T00:00:00Z`),
  DateUsage: usage ? new Date(`${usage}T00:00:00Z`) : null,
  Vol: vol,
});

(async () => {
  const today = new Date(2026, 11, 14);

  // Tren harian mengikuti aturan SP: DateCreate <= d dan (DateUsage kosong atau > d).
  {
    const h = fakeDb({
      S4S_h: [
        L("R.1", "JABON", "A/B", "2026-12-01", null, 1.5),
        L("R.2", "JABON", "C", "2026-12-12", "2026-12-13", 2),
        L("R.3", "PULAI", "A/B", "2026-12-13", null, 0.25),
        L("R.4", "JABON", "A/B", "2026-12-14", null, 0.5),
      ],
    });
    const svc = load("src/modules/dashboard-home/dashboard-stok-service.js", h.db);
    svc.clearCache();
    const r = JSON.parse(JSON.stringify(await svc.getStok({ permissions: new Set(["label_s4s:read"]), range: 7, today })));
    assert.equal(r.from, "2026-12-08");
    assert.equal(r.to, "2026-12-14");
    assert.equal(r.items.length, 1, "hanya proses yang diizinkan");
    const s = r.items[0];
    assert.equal(s.key, "s4s");
    assert.equal(s.unit, "M3");
    assert.deepEqual(
      s.series.map((x) => x.value),
      [1.5, 1.5, 1.5, 1.5, 3.5, 1.75, 2.25],
      "label dipakai tgl 13 tidak dihitung tgl 13",
    );
    assert.equal(s.value, 2.25);
    assert.equal(s.labels, 3);
    assert.deepEqual(s.delta, { value: 50, unit: "pct", direction: "up" });
    assert.equal(s.breakdown[0].jenis, "JABON");
    assert.equal(s.breakdown[0].value, 2);
    assert.deepEqual(s.breakdown[0].grades, [{ grade: "A/B", value: 2, labels: 2 }]);
    assert.equal(s.breakdown[1].jenis, "PULAI");
    const q = h.queries[0];
    assert.equal(q.params.from, "2026-12-08");
    assert.equal(q.params.to, "2026-12-14");
    assert(q.q.includes("H.DateCreate <= @to AND (H.DateUsage IS NULL OR H.DateUsage > @from)"));
    assert(q.q.includes("645.16") && q.q.includes("304.8"), "konversi UOM seperti SP");
    console.log("PASS stok s4s: tren, angka hari ini, rincian, izin");
  }

  // ST dalam Ton tanpa label upah; pembanding nol -> delta null; galat satu proses tidak menggagalkan lainnya.
  {
    const h = fakeDb({ ST_h: [L("A.1", "JABON", null, "2026-12-14", null, 3)] }, "BarangJadi_h");
    const svc = load("src/modules/dashboard-home/dashboard-stok-service.js", h.db);
    svc.clearCache();
    const r = JSON.parse(JSON.stringify(await svc.getStok({ permissions: new Set(["*"]), range: 7, today })));
    assert.equal(r.items.length, 8, "semua proses untuk *");
    const st = r.items.find((x) => x.key === "st");
    assert.equal(st.unit, "TON");
    assert.equal(st.value, 3);
    assert.equal(st.delta, null);
    assert.deepEqual(st.breakdown[0].grades, [], "ST tanpa grade");
    const stQ = h.queries.find((x) => x.q.includes("dbo.ST_h H")).q;
    assert(stQ.includes("(H.IsUpah IS NULL OR H.IsUpah != 1)"), "label upah dikecualikan");
    assert(stQ.includes("215.2542") && stQ.includes("7200.8"), "rumus ton SP");
    const bj = r.items.find((x) => x.key === "bj");
    assert.equal(bj.error, "Data belum dapat dimuat.");
    assert.equal(r.items.find((x) => x.key === "fj").value, 0);
    console.log("PASS stok st/bj: ton tanpa upah, galat terisolasi");
  }

  // Controller: range divalidasi.
  {
    const h = fakeDb({});
    stokSvc = load("src/modules/dashboard-home/dashboard-stok-service.js", h.db);
    const ctrl = load("src/modules/dashboard-home/dashboard-home-controller.js", h.db);
    const res = { code: 200, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
    await ctrl.stok({ query: { range: "5" }, userPermissions: new Set() }, res);
    assert.equal(res.code, 400);
    const ok = { code: 200, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
    await ctrl.stok({ query: {}, userPermissions: new Set() }, ok);
    assert.equal(ok.code, 200);
    assert.equal(ok.body.data.rangeDays, 30, "bawaan 30 hari");
    assert.equal(ok.body.data.items.length, 0);
    console.log("PASS stok controller: validasi range, bawaan 30");
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
