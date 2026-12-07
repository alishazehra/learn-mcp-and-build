CREATE UNIQUE INDEX import_rows_import_row_unique
  ON public.import_rows (import_id, row_number);
