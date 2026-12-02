/* ===== [dbo].[tr_Audit_PenerimaanSTPembelian_d] ON [dbo].[PenerimaanSTPembelian_d] =====
 * Hanya mencatat baris yang berkaitan dengan PO (NoPO terisi atau berubah), supaya
 * penambahan/penghapusan label biasa (termasuk dari tablet) tidak membanjiri audit.
 * PK memakai NoST agar muncul di riwayat label (/audit/pk/:NoST). */
CREATE OR ALTER TRIGGER [dbo].[tr_Audit_PenerimaanSTPembelian_d]
ON [dbo].[PenerimaanSTPembelian_d]
AFTER INSERT, UPDATE, DELETE
AS
BEGIN
  SET NOCOUNT ON;

  BEGIN TRY
    DECLARE @actor nvarchar(128) = LEFT(COALESCE(
      CONVERT(nvarchar(128), TRY_CONVERT(int, SESSION_CONTEXT(N'actor_id'))),
      CAST(SESSION_CONTEXT(N'actor') AS nvarchar(128)),
      SUSER_SNAME()), 128);
    DECLARE @rid nvarchar(64) = LEFT(CAST(SESSION_CONTEXT(N'request_id') AS nvarchar(64)), 64);

    DECLARE @action varchar(10) =
      CASE
        WHEN NOT EXISTS (SELECT 1 FROM deleted) THEN 'INSERT'
        WHEN NOT EXISTS (SELECT 1 FROM inserted) THEN 'DELETE'
        ELSE 'UPDATE'
      END;

    -- Baris yang relevan untuk PO.
    DECLARE @rel TABLE (NoST nvarchar(13) PRIMARY KEY);
    INSERT @rel (NoST)
    SELECT NoST FROM (
      SELECT i.NoST FROM inserted i LEFT JOIN deleted d ON d.NoST = i.NoST
        WHERE i.NoPO IS NOT NULL AND (d.NoST IS NULL OR ISNULL(d.NoPO, '') <> ISNULL(i.NoPO, ''))
      UNION
      SELECT d.NoST FROM deleted d LEFT JOIN inserted i ON i.NoST = d.NoST
        WHERE d.NoPO IS NOT NULL AND (i.NoST IS NULL OR ISNULL(i.NoPO, '') <> ISNULL(d.NoPO, ''))
    ) x;
    IF NOT EXISTS (SELECT 1 FROM @rel) RETURN;

    DECLARE @pk nvarchar(200) = (
      SELECT CASE WHEN COUNT(1) = 1 THEN CONCAT('{"NoST":"', MAX(NoST), '"}')
                  ELSE CONCAT('{"PKListSummary":{"Count":', COUNT(1), ',"FirstNoST":"', MIN(NoST), '","LastNoST":"', MAX(NoST), '"}}') END
      FROM @rel);

    DECLARE @old nvarchar(max) = (
      SELECT d.NoPenerimaanST, d.NoST, d.NoPO FROM deleted d INNER JOIN @rel r ON r.NoST = d.NoST
      ORDER BY d.NoST FOR JSON PATH, INCLUDE_NULL_VALUES);
    DECLARE @new nvarchar(max) = (
      SELECT i.NoPenerimaanST, i.NoST, i.NoPO FROM inserted i INNER JOIN @rel r ON r.NoST = i.NoST
      ORDER BY i.NoST FOR JSON PATH, INCLUDE_NULL_VALUES);

    INSERT dbo.AuditTrail(Action, TableName, Actor, RequestId, PK, OldData, NewData)
    VALUES (@action, 'PenerimaanSTPembelian_d', @actor, @rid, @pk, @old, @new);
  END TRY
  BEGIN CATCH
    PRINT CONCAT('[AUDIT_WARN][tr_Audit_PenerimaanSTPembelian_d] ', ERROR_MESSAGE());
  END CATCH
END;
