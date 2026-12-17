// Tes Laporan Reproses dan Repair (tanpa database).
const Module = require("module");
const path = require("path");
const assert = require("node:assert/strict");
const root = path.resolve(__dirname, "..");
const load = Module._load;
Module._load = function (req, ...rest) {
  if (/config\/db(\.js)?$/.test(req)) return { sql: {}, poolPromise: Promise.resolve({}) };
  return load.call(this, req, ...rest);
};
const lap = require(path.join(root, "src/modules/laporan/reproses-repair-report.js"));
const r = (NoProduksi, Kelompok, Jenis, Panjang, Pcs, Kubik, NoLabel = "T.1") => ({
  NoLabel, NoSPK: NoLabel && "2026-62", NoProduksi, Tanggal: "2026-12-16", Kelompok, Jenis, Tebal: 18, Lebar: 48, Panjang, Pcs, Kubik,
});
// Angka TA.003469: bagus / (bagus + afkir + repair + reproses).
const rows = [
  r("TA.003469", "Bagus", "RAMBUNG", 2560, 640, 2.3529),
  r("TA.003469", "Bagus", "RAMBUNG", 1880, 180, 0.8712, "T.033025"),
  r("TA.003469", "Reproses", "RAMBUNG", 2560, 371, 1.3428),
  r("TA.003469", "Afkir", null, 2560, 6, 0.0088, null),
  r("TA.003470", "Repair", "JABON", 2560, 10, 1),
];
const data = lap.susun(rows);
const t = Object.fromEntries(data.tabel.map((x) => [x.nama, x]));
assert.deepEqual(data.tabel.map((x) => x.nama), ["Bagus", "Afkir", "Repair", "Reproses"]);
assert.equal(t.Bagus.produksi[0].persen.toFixed(2), ((3.2241 / 4.5757) * 100).toFixed(2));
const sum = ["Bagus", "Afkir", "Repair", "Reproses"].reduce(
  (s, n) => s + (t[n].produksi.find((g) => g.noProduksi === "TA.003469")?.persen || 0), 0);
assert.ok(Math.abs(sum - 100) < 1e-9, "satu produksi berjumlah 100%");
assert.equal(t.Repair.produksi[0].persen, 100, "persen per nomor produksi, bukan seluruh periode");
assert.equal(t.Afkir.produksi[0].baris[0].jenis, "RAMBUNG", "jenis afkir dari label produksi yang sama");
assert.ok(Math.abs(data.tabel.reduce((s, x) => s + x.persen, 0) - 100) < 1e-9);
assert.deepEqual(t.Bagus.produksi[0].baris.map((b) => b.noLabel), ["T.1", "T.033025"]);
assert.equal(t.Afkir.produksi[0].baris[0].noLabel, "-", "afkir tanpa nomor label");
assert.deepEqual([t.Bagus, t.Afkir].map((x) => x.produksi[0].baris[0].noSpk), ["2026-62", "-"]);
console.log("PASS persentase per produksi dan periode");

const html = lap.buildHtml({ awal: "2026-12-16", akhir: "2026-12-16", proses: [{ nama: "Moulding", data }] });
for (const s of ["Total TA.003469", "70,46%", "T.033025", "No. Label", "<th>No. SPK</th>", "2026-62", "Proses Moulding", "16 Desember 2026"]) assert.ok(html.includes(s), s);
assert.ok(lap.buildHtml({ awal: "2026-12-16", akhir: "2026-12-16", proses: [] }).includes("Tidak ada produksi"));
console.log("PASS tampilan");

const f = (q) => lap.bacaFilter({ start_date: "2026-12-01", end_date: "2026-12-16", ...q });
assert.equal(f({}).kunci.length, 7);
assert.deepEqual(f({ proses: "moulding" }).kunci, ["moulding"]);
for (const q of [{ proses: "x" }, { proses: "constructor" }, { start_date: "" }, { start_date: "2026-12-17" }, { start_date: "2025-01-01" }])
  assert.throws(() => f(q), (e) => e.statusCode === 422, JSON.stringify(q));
console.log("PASS filter");

for (const p of Object.values(lap.PROSES)) {
  assert.ok(lap.prosesSql(p).includes(`${p.prefix}_Reject`));
  assert.ok(!lap.prosesSql(p).includes("MstGrade"), "hanya checklist label yang menentukan, bukan grade");
}
assert.equal(require(path.join(root, "src/modules/laporan/kategori-map.js"))["reproses-repair"], "management");
assert.ok(require("fs").readFileSync(path.join(root, "src/modules/laporan/laporan-controller.js"), "utf8").includes('"reproses-repair": {'));
console.log("PASS SQL dan pendaftaran laporan");
