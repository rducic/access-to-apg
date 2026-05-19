# Steering Document: Microsoft Access to Aurora PostgreSQL Migration

## Overview

This project provides an automated pipeline to migrate Microsoft Access databases (.mdb/.accdb) to Amazon Aurora PostgreSQL using **mdbtools** for schema and data extraction, an **MCP server** for AI-assisted orchestration, and **AWS CDK/CloudFormation** for provisioning the Aurora PostgreSQL cluster.

## Goals

1. **Extract** DDL (schema) and data from Access databases using `mdb-schema` and `mdb-export`
2. **Transform** Access SQL dialect to PostgreSQL-compatible DDL and CSV data
3. **Provision** an Aurora PostgreSQL cluster via Infrastructure as Code
4. **Load** transformed schema and data into Aurora PostgreSQL
5. **Validate** data integrity post-migration (row counts, checksums)
6. **Expose** the workflow as an MCP server for AI-agent-driven migration orchestration

## Architecture

```
┌─────────────────┐     ┌──────────────────┐     ┌─────────────────────┐
│  Access DB      │────▶│  mdbtools CLI    │────▶│  PostgreSQL DDL     │
│  (.mdb/.accdb)  │     │  mdb-schema      │     │  + CSV Data Files   │
└─────────────────┘     │  mdb-tables      │     └─────────┬───────────┘
                        │  mdb-export      │               │
                        └──────────────────┘               ▼
                                                ┌─────────────────────┐
┌─────────────────┐                             │  Aurora PostgreSQL  │
│  MCP Server     │◀───────────────────────────▶│  (AWS CDK/CFN)     │
│  (orchestrator) │                             │  \copy / psql      │
└─────────────────┘                             └─────────────────────┘
```

## Workstreams

| # | Workstream | Description | Deliverable |
|---|-----------|-------------|-------------|
| 1 | Schema Extraction | Use mdb-schema to export DDL in postgres dialect | `ddl/*.sql` |
| 2 | Data Export | Use mdb-export to produce CSV files per table | `data/*.csv` |
| 3 | DDL Transformation | Post-process DDL for Aurora PG compatibility | `transformed/*.sql` |
| 4 | Aurora PG Cluster | CDK stack for Aurora PostgreSQL Serverless v2 | `infra/` |
| 5 | Data Loading | psql \copy scripts to load CSV into Aurora | `scripts/load.sh` |
| 6 | Validation | Row count + checksum comparison | `scripts/validate.sh` |
| 7 | MCP Server | Tool server exposing migration steps as MCP tools | `src/mcp-server/` |

## Success Criteria

- [ ] All tables extracted from Access DB with correct column types
- [ ] DDL executes cleanly on Aurora PostgreSQL 16+
- [ ] All rows loaded with zero data loss
- [ ] Validation script confirms row count parity
- [ ] MCP server exposes at least: `list_tables`, `export_schema`, `export_data`, `deploy_cluster`, `load_data`, `validate`
- [ ] End-to-end migration completes in under 30 minutes for databases ≤ 1GB

## Constraints

- mdbtools supports `.mdb` (Jet3/Jet4) and `.accdb` (ACE) formats
- Access queries/forms/macros are NOT migrated (schema + data only)
- Access-specific data types (OLE Object, Hyperlink, Attachment) require manual mapping
- Aurora PostgreSQL Serverless v2 used for cost efficiency (scales to zero)

## Timeline

| Phase | Duration | Milestone |
|-------|----------|-----------|
| Sprint 1 | Week 1 | Schema + Data extraction pipeline working |
| Sprint 2 | Week 2 | Aurora cluster provisioned, data loaded |
| Sprint 3 | Week 2 | MCP server operational, validation passing |

## Dependencies

- `mdbtools` (v1.0+) installed on extraction host (Linux/macOS)
- **Windows alternative**: Microsoft ACE OLEDB 16.0 driver (via Microsoft 365 Access or Access Database Engine)
- AWS account with permissions for Aurora, VPC, Secrets Manager
- PostgreSQL client (`psql`) for loading
- Node.js 20+ for TypeScript pipeline and MCP server
- PostgreSQL ODBC driver (for Access linked tables)

## Lessons Learned

### mdbtools v1.0+ Output Format

mdbtools v1.0.1 already produces clean PostgreSQL-compatible DDL. Key observations:

- **Table/column names are already lowercased** — no CamelCase → snake_case conversion needed
- **`IF NOT EXISTS` is already included** in CREATE TABLE statements
- **Types are already mapped** — SERIAL, TIMESTAMP WITHOUT TIME ZONE, BOOLEAN, etc.
- **Indexes and primary keys are included** as ALTER TABLE / CREATE INDEX statements
- **Relationship comments** are included but not enforced (foreign keys noted as comments)

The transformer layer adds less value than originally expected when using mdbtools v1.0+. The raw DDL is directly executable on Aurora PostgreSQL.

### Windows Extraction (ADODB/ACE OLEDB)

When mdbtools is unavailable (Windows without WSL), the ADODB extractor uses PowerShell COM automation with `Microsoft.ACE.OLEDB.16.0`:

- **Performance**: Spawning individual `powershell.exe` processes per table is extremely slow (~5s per table). Use a **single batch PowerShell script** that opens one connection and iterates all tables (~4 minutes for 71 tables vs 30+ minutes with per-table spawning).
- **OpenSchema(4)** (adSchemaColumns) may throw "Object or provider is not capable" on some ACE versions. Use `SELECT TOP 1 *` and inspect `Fields` properties instead.
- **Autoincrement detection**: Check `Field.Properties("ISAUTOINCREMENT")` on a `SELECT TOP 1` recordset.
- **CSV export**: Use `StringBuilder` and write directly to file to avoid PowerShell output buffer limits.
- **BOM**: PowerShell's `[System.IO.File]::WriteAllText()` with UTF8 encoding adds a BOM. Strip it when parsing CSVs.

### Access Linked Tables (ODBC to PostgreSQL)

Converting an Access front-end from local tables to ODBC-linked tables pointing at PostgreSQL:

1. **Primary keys are mandatory** — ODBC-linked tables without a PK in PostgreSQL are **read-only** in Access. Access cannot identify unique rows for UPDATE/INSERT/DELETE without a PK.
2. **Save password in connection** — Use `TableDef.Attributes = 0x20000` (dbAttachSavePWD) when creating linked tables, otherwise Access prompts for credentials on every form load.
3. **Boolean defaults** — Access Yes/No fields default to `False` automatically. PostgreSQL NOT NULL boolean columns need explicit `DEFAULT false` or inserts from Access will fail with constraint violations.
4. **VARCHAR lengths** — Access TEXT(255) fields must map to `VARCHAR(255)` in PostgreSQL. If the migration creates shorter varchar columns, Access ODBC inserts will fail with "value too long" errors.
5. **Column name case** — The PostgreSQL ODBC driver is case-sensitive. Table and column names in PG must match exactly what the ODBC driver expects (typically lowercase).
6. **Connection string format**: `ODBC;DRIVER={PostgreSQL Unicode(x64)};SERVER=host;PORT=5432;DATABASE=db;UID=user;PWD=pass;SSLMode=require;Schema=schema_name`
7. **Stale Access processes** — Always kill all `MSACCESS.EXE` processes before recreating linked databases. Lock files (`.laccdb`) prevent file replacement.
8. **Tables without natural PKs** — For tables with no unique column, add a `_rowid SERIAL PRIMARY KEY` column. This makes them writable via ODBC without affecting existing queries.

### Buffer Size for Large Tables

Node.js `child_process.execFile` defaults to a 1MB stdout buffer. Access databases with large tables (10K+ rows) will exceed this. Set `maxBuffer: 50 * 1024 * 1024` (50MB) to handle tables with hundreds of thousands of rows.

### Table Names with Special Characters

Access databases commonly have table names with spaces, dashes, dollar signs, and tildes (e.g., `APW - Facility Check`, `Sheet3$_ImportErrors`, `~TMPCLP519821`). Key findings:

- mdbtools handles these correctly by quoting identifiers in the DDL output
- The `$` character in table names causes mdbtools `mdb-schema -T` to fail (known limitation)
- When loading data, always use quoted identifiers: `"schema"."table_name"`
- The transformer's `toSnakeCase` conversion can create mismatches between DDL table names and CSV filenames — prefer using the raw mdbtools table names with quotes

### Aurora Express Clusters

Aurora Express clusters (created via MCP power with `with_express_configuration: true`) provision in ~10 seconds vs 5-10 minutes for regular clusters. Key differences:

- Use IAM authentication (no Secrets Manager secret)
- Use `pgwire_iam` connection method
- Cannot run `CREATE DATABASE` via pgwire (transaction block limitation) — use schemas instead
- Data API requires explicit enablement via `modify-db-cluster --enable-http-endpoint`
- Default master username is `postgres`

### Data Loading Performance

For a 1.27M row database (71 tables):
- **Extraction (mdbtools on Linux)**: ~9 seconds
- **Extraction (ADODB on Windows, batch mode)**: ~287 seconds
- **Loading via `\copy` from EC2 in same VPC**: Fast (network-local)
- **Loading via batch INSERT over internet**: ~10 minutes (50-row batches)

Recommendations for faster loading:
- Use `\copy` from an EC2 instance in the same VPC as Aurora
- For Windows extraction, always use the batch PowerShell script (single connection)
- Consider using Aurora's S3 import (`aws_s3.table_import_from_s3`) for very large tables

### CDK Bootstrap Permissions

CDK deployment requires the `cdk-hnb659fds-cfn-exec-role` IAM role to exist. If the IAM user lacks permissions to assume this role, CDK deploy will fail silently. The Aurora MCP power's `create_cluster` is a simpler alternative for provisioning when CDK permissions are constrained.

### Boolean Handling

Access stores booleans as `-1` (true) and `0` (false). mdbtools v1.0+ maps these to PostgreSQL BOOLEAN type and exports them correctly in DDL. However, CSV exports may still contain `-1`/`0` values that need normalization to `true`/`false` before loading.

### Validation Approach

`pg_stat_user_tables.n_live_tup` provides estimated row counts (updated by ANALYZE). For exact validation, use `SELECT COUNT(*)` per table. The estimated counts are sufficient for quick sanity checks but may lag behind actual counts until ANALYZE runs.
