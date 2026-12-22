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

const kelompok = () => [{
  tipe: "s4s", kunci: "2|21|2026-37", jenis: "JABON",
  ukuran: new Map([["23x22x330", { tebal: 23, lebar: 22, panjang: 330, input: 100, output: 20 }]]),
  batangPerLabel: new Map([["R.000001", 100]]),
}];
const output = (batang, lain = {}) => ({
  tipe: "s4s", kunci: "2|21|2026-37", ukuran: [{ tebal: 23, lebar: 22, panjang: 330, batang }], ...lain,
});
const tolak = (daftar, pola) =>
  assert.throws(() => svc.cocokkan(kelompok(), daftar), (e) => e.status === 400 && pola.test(e.message));

assert.equal(svc.cocokkan(kelompok(), [output(50), output(30)]).length, 2);
tolak([], /kurang 80 batang/);
tolak([output(79)], /kurang 1 batang/);
tolak([output(81)], /lebih 1 batang/);
tolak([output(0), output(80)], /bilangan bulat/);
tolak([output(79.5)], /bilangan bulat/);
tolak([output(80, { kunci: "2|21|2026-38" })], /SPK output tidak ada di input/);
tolak([output(80, { ukuran: [{ tebal: 24, lebar: 22, panjang: 330, batang: 80 }] })], /tidak ada di input JABON/);
tolak([output(80), output(80, { ukuran: [] })], /belum diisi/);
console.log("PASS output harus sama dengan input: jumlah, ukuran, jenis/grade/SPK");

assert.deepEqual([...svc.rapikanInput({ st: [" e.000001 ", "E.000001"] }).st], ["E.000001"]);
assert.throws(() => svc.rapikanInput({ st: ["R.000001"] }), /tidak sesuai/);
console.log("PASS label input dirapikan dan tipenya dicek");
