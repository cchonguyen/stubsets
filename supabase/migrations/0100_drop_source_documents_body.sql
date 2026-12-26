-- Pass 2 P2.1 final drop:
-- All source_documents rows (308/308 as of 2026-12-26) are offloaded to Cloudflare R2
-- with r2_key populated and body IS NULL. Assert zero remaining inline bodies and zero
-- missing r2_key values before dropping the legacy partial index and body column.

do $$
declare
  v_body_not_null bigint;
  v_missing_r2 bigint;
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'source_documents' and column_name = 'body'
  ) then
    select
      count(*) filter (where body is not null),
      count(*) filter (where r2_key is null)
    into v_body_not_null, v_missing_r2
    from public.source_documents;

    if v_body_not_null > 0 then
      raise exception '0100: % source_documents rows still have body IS NOT NULL', v_body_not_null;
    end if;
    if v_missing_r2 > 0 then
      raise exception '0100: % source_documents rows are missing r2_key', v_missing_r2;
    end if;
  end if;
end;
$$;

drop index if exists public.source_documents_pending_r2_idx;
alter table public.source_documents drop column if exists body;
