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
const r = (NoProduksi, NoSPK, Kelompok, Jenis, Pcs, Kubik, NoLabel = "T.1") => ({
  NoLabel, NoSPK, NoProduksi, Tanggal: "2026-12-16", Kelompok, Jenis, Grade: NoLabel && "A/B", Tebal: 18, Lebar: 48, Panjang: 2560, Pcs, Kubik,
});
const rows = [
  // Satu SPK: bagus / (bagus + afkir + repair + reproses) = 70,46%.
  r("TA.003469", "2026-62", "Bagus", "RAMBUNG", 640, 2.3529),
  r("TA.003469", "2026-62", "Bagus", "RAMBUNG", 180, 0.8712, "T.033025"),
  r("TA.003469", "2026-62", "Reproses", "RAMBUNG", 371, 1.3428),
  r("TA.003469", null, "Afkir", null, 6, 0.0088, null),
  // Dua SPK dalam satu produksi: afkirnya tidak bisa dipastikan milik SPK mana.
  r("TA.003467", "2026-62", "Bagus", "RAMBUNG", 10, 3),
  r("TA.003467", "2026-62", "Reproses", "RAMBUNG", 10, 1),
  r("TA.003467", "LOKAL", "Bagus", "JABON", 10, 2),
  r("TA.003467", null, "Afkir", null, 24, 0.5, null),
];
const data = lap.susun(rows);
const t = Object.fromEntries(data.tabel.map((x) => [x.nama, x]));
const spk = (box, no) => t[box].spk.find((s) => s.no === no);
const prod = (box, no, p) => spk(box, no).produksi.find((g) => g.noProduksi === p);
assert.deepEqual(data.tabel.map((x) => x.nama), ["Bagus", "Reproses", "Repair", "Afkir"]);
assert.deepEqual(t.Bagus.spk.map((s) => s.no), ["2026-62", "LOKAL"], "tabel per SPK di dalam box");
assert.equal(prod("Bagus", "2026-62", "TA.003469").persen.toFixed(2), "70.46");
assert.equal(prod("Bagus", "2026-62", "TA.003467").persen, 75, "hanya output SPK itu di produksi tersebut");
assert.equal(spk("Bagus", "LOKAL").persen, 100);
assert.equal(spk("Bagus", "2026-62").persen.toFixed(4), ((6.2241 / 8.5757) * 100).toFixed(4), "persen SPK terhadap output SPK");
for (const s of data.spk.filter((x) => x.no !== "Tanpa SPK"))
  assert.ok(Math.abs(s.kelompok.reduce((a, k) => a + k.persen, 0) - 100) < 1e-9, `${s.no} berjumlah 100%`);
console.log("PASS persentase per SPK dan produksi");

assert.equal(prod("Afkir", "2026-62", "TA.003469").baris[0].jenis, "RAMBUNG", "afkir ikut SPK dan jenis bila produksinya satu SPK");
assert.equal(prod("Afkir", "Tanpa SPK", "TA.003467").persen, null);
assert.deepEqual([prod("Bagus", "2026-62", "TA.003469").baris[0].grade, prod("Afkir", "2026-62", "TA.003469").baris[0].grade], ["A/B", "-"]);
assert.equal(prod("Afkir", "Tanpa SPK", "TA.003467").baris[0].noLabel, "-");
assert.equal(data.spk.at(-1).no, "Tanpa SPK");
assert.ok(Math.abs(data.kubik - rows.reduce((a, x) => a + x.Kubik, 0)) < 1e-9);
assert.ok(Math.abs(data.tabel.reduce((a, x) => a + x.kubik, 0) - data.kubik) < 1e-9, "tidak ada baris hilang atau dobel");
console.log("PASS afkir tanpa SPK");

const buyer = new Map([["2026-62", "DT, FRANCE"]]);
const html = lap.buildHtml({ awal: "2026-12-16", akhir: "2026-12-16", proses: [{ nama: "Moulding", data, buyer }] });
for (const x of ["Total TA.003469", "70,46%", "T.033025", "Total SPK 2026-62", "SPK LOKAL", "DT, FRANCE", "<th>Grade</th>", "A/B", "BAGUS", "REPAIR", "Tidak ada data.", "Proses Moulding", "16 Desember 2026"])
  assert.ok(html.includes(x), x);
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
  // Grade hanya ditampilkan; pengelompokan tetap dari checklist label.
  assert.ok(!/G\.Is(Afkir|Reproses)/.test(lap.prosesSql(p)), "grade tidak ikut menentukan kelompok");
}
assert.equal(require(path.join(root, "src/modules/laporan/kategori-map.js"))["reproses-repair"], "management");
assert.ok(require("fs").readFileSync(path.join(root, "src/modules/laporan/laporan-controller.js"), "utf8").includes('"reproses-repair": {'));
console.log("PASS SQL dan pendaftaran laporan");
