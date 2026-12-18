/* Reject produksi: tambah pilihan No SPK di 7 tabel <Proses>Produksi_Reject (lanjutan V18).
 * NULL = tanpa SPK. Kunci unik ikut NoSPK, sehingga SPK berbeda tidak digabung.
 * Collation kolom disamakan dengan MstSPK_h.NoSPK agar FK bisa dibuat. Aman dijalankan berulang.
 */
SET XACT_ABORT ON;
BEGIN TRANSACTION;

DECLARE @t sysname, @sql nvarchar(max), @coll sysname;
SELECT @coll = collation_name FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.MstSPK_h') AND name = N'NoSPK';

DECLARE c CURSOR LOCAL FAST_FORWARD FOR
  SELECT t FROM (VALUES (N'S4SProduksi_Reject'), (N'FJProduksi_Reject'), (N'MouldingProduksi_Reject'), (N'LaminatingProduksi_Reject'), (N'CCAkhirProduksi_Reject'), (N'SandingProduksi_Reject'), (N'PackingProduksi_Reject')) AS v(t);
OPEN c;
FETCH NEXT FROM c INTO @t;
WHILE @@FETCH_STATUS = 0
BEGIN
  IF COL_LENGTH(N'dbo.' + @t, 'NoSPK') IS NULL
  BEGIN
    SET @sql = N'ALTER TABLE dbo.' + QUOTENAME(@t) + N' ADD NoSPK varchar(20) COLLATE ' + @coll + N' NULL;';
    EXEC (@sql);
  END;

  -- Kunci unik V18 (tanpa NoSPK) diganti kunci dengan NoSPK.
  IF EXISTS (SELECT 1 FROM sys.key_constraints WHERE parent_object_id = OBJECT_ID(N'dbo.' + @t) AND name = N'UQ_' + @t)
     AND NOT EXISTS (
       SELECT 1
       FROM sys.key_constraints kc
       JOIN sys.index_columns ic ON ic.object_id = kc.parent_object_id AND ic.index_id = kc.unique_index_id
       JOIN sys.columns col ON col.object_id = ic.object_id AND col.column_id = ic.column_id
       WHERE kc.parent_object_id = OBJECT_ID(N'dbo.' + @t) AND kc.name = N'UQ_' + @t AND col.name = N'NoSPK')
  BEGIN
    SET @sql = N'ALTER TABLE dbo.' + QUOTENAME(@t) + N' DROP CONSTRAINT ' + QUOTENAME(N'UQ_' + @t) + N';';
    EXEC (@sql);
  END;

  IF NOT EXISTS (SELECT 1 FROM sys.key_constraints WHERE parent_object_id = OBJECT_ID(N'dbo.' + @t) AND name = N'UQ_' + @t)
  BEGIN
    SET @sql = N'ALTER TABLE dbo.' + QUOTENAME(@t) + N' ADD CONSTRAINT ' + QUOTENAME(N'UQ_' + @t)
      + N' UNIQUE CLUSTERED (NoProduksi, Tebal, Lebar, Panjang, IdUOMTblLebar, IdUOMPanjang, IdJenisKayu, IdGrade, NoSPK);';
    EXEC (@sql);
  END;

  IF OBJECT_ID(N'dbo.FK_' + @t + N'_SPK', 'F') IS NULL
  BEGIN
    SET @sql = N'ALTER TABLE dbo.' + QUOTENAME(@t) + N' ADD CONSTRAINT ' + QUOTENAME(N'FK_' + @t + N'_SPK')
      + N' FOREIGN KEY (NoSPK) REFERENCES dbo.MstSPK_h (NoSPK);';
    EXEC (@sql);
  END;

  FETCH NEXT FROM c INTO @t;
END;
CLOSE c;
DEALLOCATE c;

COMMIT TRANSACTION;
GO
