/* ===== [dbo].[tr_Audit_PenerimaanSTPembelian_PO] ON [dbo].[PenerimaanSTPembelian_PO] ===== */
CREATE OR ALTER TRIGGER [dbo].[tr_Audit_PenerimaanSTPembelian_PO]
ON [dbo].[PenerimaanSTPembelian_PO]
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

    -- Satu penerimaan per statement; baris diaudit sebagai penerimaan tersebut.
    DECLARE @pk nvarchar(200) = (
      SELECT TOP 1 CONCAT('{"NoPenerimaanST":"', NoPenerimaanST, '"}')
      FROM (SELECT NoPenerimaanST FROM inserted UNION SELECT NoPenerimaanST FROM deleted) x
    );
    IF @pk IS NULL RETURN;

    DECLARE @action varchar(10) =
      CASE
        WHEN NOT EXISTS (SELECT 1 FROM deleted) THEN 'INSERT'
        WHEN NOT EXISTS (SELECT 1 FROM inserted) THEN 'DELETE'
        ELSE 'UPDATE'
      END;

    DECLARE @old nvarchar(max) = (
      SELECT NoPenerimaanST, NoPO FROM deleted ORDER BY NoPenerimaanST, NoPO FOR JSON PATH, INCLUDE_NULL_VALUES);
    DECLARE @new nvarchar(max) = (
      SELECT NoPenerimaanST, NoPO FROM inserted ORDER BY NoPenerimaanST, NoPO FOR JSON PATH, INCLUDE_NULL_VALUES);

    IF @action = 'UPDATE' AND @old = @new RETURN;

    INSERT dbo.AuditTrail(Action, TableName, Actor, RequestId, PK, OldData, NewData)
    VALUES (@action, 'PenerimaanSTPembelian_PO', @actor, @rid, @pk, @old, @new);
  END TRY
  BEGIN CATCH
    PRINT CONCAT('[AUDIT_WARN][tr_Audit_PenerimaanSTPembelian_PO] ', ERROR_MESSAGE());
  END CATCH
END;
