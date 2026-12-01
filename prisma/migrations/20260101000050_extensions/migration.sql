-- PostgreSQL extensions required by later migrations.
--
-- `CREATE EXTENSION` for pgvector requires SUPERUSER on a plain local
-- PostgreSQL, so on a hosted instance (Supabase, RDS, Neon) you will have
-- already created it via the dashboard or supabase/setup.sql. Each block
-- below therefore:
--
--   1. does nothing when the extension is already installed, and
--   2. otherwise creates it without pinning a schema, so it lands wherever
--      this database resolves extensions from (`public` locally, `extensions`
--      on Supabase).
--
-- The later migrations reference `vector` and `gin_trgm_ops` unqualified, so
-- they resolve through search_path and work in either layout.
--
-- If this migration fails with
--   ERROR: permission denied to create extension "vector"
-- the extension is not installed and the current role is not a superuser.
-- Run one of these once, as an administrator, then re-run the migration:
--   psql -U postgres -d chatapp -c "CREATE EXTENSION vector;"
--   psql -U postgres -d chatapp -c "CREATE EXTENSION pg_trgm;"
--   psql -U postgres -d chatapp -c "CREATE EXTENSION \"uuid-ossp\";"

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'vector') THEN
    CREATE EXTENSION vector;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') THEN
    CREATE EXTENSION pg_trgm;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'uuid-ossp') THEN
    CREATE EXTENSION "uuid-ossp";
  END IF;
EXCEPTION
  WHEN insufficient_privilege THEN
    RAISE EXCEPTION
      E'This database is missing a required PostgreSQL extension and the role in DATABASE_URL cannot install it (pgvector needs superuser).\n'
      '  Run these once as a database administrator:\n'
      '    psql -U postgres -d <your_db> -c "CREATE EXTENSION vector;"\n'
      '    psql -U postgres -d <your_db> -c "CREATE EXTENSION pg_trgm;"\n'
      '    psql -U postgres -d <your_db> -c %L;\n'
      '  Then run the migration again. On Supabase, enable "vector" under Database > Extensions.\n'
      '  Using Docker? The pgvector/pgvector:pg17 image already includes all three.',
      'CREATE EXTENSION "uuid-ossp"';
END
$$;
