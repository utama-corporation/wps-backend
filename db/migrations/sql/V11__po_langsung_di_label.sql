/* PO dipilih langsung di Label ST (PenerimaanSTPembelian_d.NoPO), bukan di Penerimaan.
 * Tabel penghubung PenerimaanSTPembelian_PO dihapus.
 * Aman dijalankan ulang. */

/* 1) Pertahankan hitungan lama: label yang belum punya PO pada penerimaan yang hanya memakai
 *    SATU PO (mis. label tablet) dikunci ke PO itu, karena aturan "ikut PO tunggal" dihapus. */
IF OBJECT_ID(N'dbo.PenerimaanSTPembelian_PO', N'U') IS NOT NULL
BEGIN
  EXEC(N'
    UPDATE d
    SET NoPO = (SELECT TOP 1 j.NoPO FROM dbo.PenerimaanSTPembelian_PO j WHERE j.NoPenerimaanST = d.NoPenerimaanST)
    FROM dbo.PenerimaanSTPembelian_d d
    WHERE d.NoPO IS NULL
      AND (SELECT COUNT(1) FROM dbo.PenerimaanSTPembelian_PO j WHERE j.NoPenerimaanST = d.NoPenerimaanST) = 1;
  ');
END
GO

/* 2) Label menunjuk PO langsung (bukan lewat penghubung). */
IF EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'FK_PenerimaanSTPembelian_d_PO')
  ALTER TABLE dbo.PenerimaanSTPembelian_d DROP CONSTRAINT FK_PenerimaanSTPembelian_d_PO;
GO

IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'FK_PenerimaanSTPembelian_d_POSupplier')
  ALTER TABLE dbo.PenerimaanSTPembelian_d
    ADD CONSTRAINT FK_PenerimaanSTPembelian_d_POSupplier FOREIGN KEY (NoPO) REFERENCES dbo.POSupplierST_h (NoPO);
GO

/* 3) Hapus penghubung beserta trigger auditnya. */
IF OBJECT_ID(N'dbo.tr_Audit_PenerimaanSTPembelian_PO', N'TR') IS NOT NULL
  DROP TRIGGER dbo.tr_Audit_PenerimaanSTPembelian_PO;
GO

IF OBJECT_ID(N'dbo.PenerimaanSTPembelian_PO', N'U') IS NOT NULL
  DROP TABLE dbo.PenerimaanSTPembelian_PO;
GO
