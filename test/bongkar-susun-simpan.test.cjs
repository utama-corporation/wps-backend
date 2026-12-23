// Aturan output Bongkar Susun: batang per ukuran harus sama dengan input. Tanpa database.
const fs = require("fs");
const vm = require("vm");
const path = require("path");
const assert = require("node:assert/strict");

const dir = path.resolve(__dirname, "../src/modules/bongkar-susun");
const muat = (file, lain) => {
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(dir, file), "utf8"), {
    module, exports: module.exports, console, Error, Map, Set,
    require: (n) => lain[Object.keys(lain).find((k) => n.includes(k))] ?? {},
  });
  return module.exports;
};
const db = { "/db": { sql: {}, poolPromise: null } };
const dasar = muat("bongkar-susun-service.js", db);
const svc = muat("bongkar-susun-output-service.js", { ...db, "bongkar-susun-service": dasar });

const kelompok = (spk = { "R.000001": "2026-37" }) => [{
  tipe: "s4s", kunci: "2|21", jenis: "JABON",
  ukuran: new Map([["23x22x330", { tebal: 23, lebar: 22, panjang: 330, input: 100, output: 20 }]]),
  batangPerLabel: new Map(Object.keys(spk).map((l) => [l, 100])),
  spkLabel: new Map(Object.entries(spk)),
}];
const output = (batang, lain = {}) => ({
  tipe: "s4s", kunci: "2|21", ukuran: [{ tebal: 23, lebar: 22, panjang: 330, batang }], ...lain,
});
const tolak = (daftar, pola) =>
  assert.throws(() => svc.cocokkan(kelompok(), daftar), (e) => e.status === 400 && pola.test(e.message));

assert.equal(svc.cocokkan(kelompok(), [output(50), output(30)]).length, 2);
tolak([], /kurang 80 batang/);
tolak([output(79)], /kurang 1 batang/);
tolak([output(81)], /lebih 1 batang/);
tolak([output(0), output(80)], /bilangan bulat/);
tolak([output(79.5)], /bilangan bulat/);
tolak([output(80, { kunci: "2|22" })], /grade output tidak ada di input/);
tolak([output(80, { ukuran: [{ tebal: 24, lebar: 22, panjang: 330, batang: 80 }] })], /tidak ada di input JABON/);
tolak([output(80), output(80, { ukuran: [] })], /belum diisi/);
console.log("PASS output harus sama dengan input: jumlah, ukuran, jenis/grade");

// SPK dipilih per label output.
{
  const campur = { "R.000001": "2026-37", "R.000002": "2026-38" };
  const spk = (asal, pilihan) => svc.cocokkan(kelompok(asal), [output(80, pilihan)], ["2026-46"])[0].spk;
  const gagal = (asal, pilihan, pola) =>
    assert.throws(() => spk(asal, pilihan), (e) => e.status === 400 && pola.test(e.message));
  assert.equal(spk(campur, { spk: "2026-38" }), "2026-38"); // SPK input walau tidak aktif
  assert.equal(spk(campur, { spk: "2026-46" }), "2026-46"); // SPK aktif lain
  assert.equal(spk(undefined, {}), "2026-37"); // tablet lama, satu SPK
  assert.equal(spk({ "R.000001": "" }, { spk: "" }), null);
  gagal(campur, {}, /Perbarui aplikasi/);
  gagal(campur, { spk: "" }, /belum dipilih/);
  gagal(campur, { spk: "2020-01" }, /tidak aktif/);
  console.log("PASS SPK output: dipilih user, tablet lama tetap jalan bila satu SPK");
}

assert.deepEqual([...svc.rapikanInput({ st: [" e.000001 ", "E.000001"] }).st], ["E.000001"]);
assert.throws(() => svc.rapikanInput({ st: ["R.000001"] }), /tidak sesuai/);
console.log("PASS label input dirapikan dan tipenya dicek");
