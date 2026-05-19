# Access to Aurora PostgreSQL Migration Tool

Migrate Microsoft Access databases (.mdb/.accdb) to Amazon Aurora PostgreSQL — including schema, data, and optionally converting the Access front-end to use ODBC-linked tables pointing at PostgreSQL.

## What This Does

1. **Extracts** table schemas and data from an Access database
2. **Transforms** Access DDL to PostgreSQL-compatible SQL
3. **Deploys** an Aurora PostgreSQL Serverless v2 cluster (via AWS CDK)
4. **Loads** schema + data into Aurora
5. **Validates** row counts match between source and target
6. **(Optional)** Converts the Access front-end to use linked tables via ODBC

Works on **Linux/macOS** (via mdbtools) and **Windows** (via ADODB/ACE OLEDB driver).

## Quick Start

### 1. Prerequisites

| Requirement | Linux/macOS | Windows |
|-------------|-------------|---------|
| Node.js 20+ | `brew install node` / `apt install nodejs` | [nodejs.org](https://nodejs.org/) |
| Access DB extraction | `apt install mdbtools` / `brew install mdbtools` | Microsoft 365 Access **or** [Access Database Engine x64](https://www.microsoft.com/en-us/download/details.aspx?id=54920) |
| AWS CLI | [Install guide](https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html) | Same |
| PostgreSQL ODBC driver (for linked tables only) | N/A | [psqlodbc downloads](https://www.postgresql.org/ftp/odbc/releases/) |

### 2. Install Dependencies

```bash
git clone https://github.com/your-org/access-to-apg.git
cd access-to-apg
npm install
```

### 3. Configure Environment

```bash
cp .env.example .env
```

Edit `.env` with your values:

```env
ACCESS_DB_PATH=D:\path\to\your\database.accdb
PG_HOST=your-cluster.cluster-xxxxx.us-east-1.rds.amazonaws.com
PG_PORT=5432
PG_DATABASE=your_database
PG_USER=postgres
PG_SCHEMA=access_migration
AWS_REGION=us-east-1
SECRET_ARN=arn:aws:secretsmanager:REGION:ACCOUNT:secret:your-secret
S3_BUCKET=your-migration-bucket
```

### 4. Extract and Transform (Local)

```bash
# Set your database path
export ACCESS_DB_PATH="/path/to/your/database.accdb"  # Linux/macOS
set ACCESS_DB_PATH=D:\path\to\database.accdb          # Windows

# Run extraction + transformation
npx tsx scripts/test-full-pipeline.ts
```

This produces:
- `migrations/ddl/` — Raw Access DDL (one .sql per table)
- `migrations/transformed/` — PostgreSQL-compatible DDL
- `migrations/data/` — CSV data files (one per table)

**Windows batch mode** (faster, single PowerShell session):
```powershell
powershell -ExecutionPolicy Bypass -File scripts/extract-all.ps1 `
  -DbPath "D:\path\to\database.accdb" `
  -OutputDir ".\migrations"
```

### 5. Deploy Aurora Cluster

```bash
cd infra
npm install
npx cdk deploy -c databaseName=your_database_name
```

This creates:
- VPC with isolated subnets
- Aurora PostgreSQL Serverless v2 cluster
- Secrets Manager secret with credentials
- Security group (port 5432 open within VPC)

### 6. Load Data

**Option A: From EC2 in same VPC (recommended, fastest)**

```bash
# Copy migrate.example.sh to migrate.sh, fill in your values
cp scripts/migrate.example.sh scripts/migrate.sh
# Edit with your cluster endpoint, secret ARN, S3 bucket
vim scripts/migrate.sh

# Upload Access DB to S3
aws s3 cp your-database.accdb s3://your-bucket/

# Run on EC2 instance in same VPC
./scripts/migrate.sh
```

**Option B: From local machine (slower, requires public access)**

```bash
# Add your IP to the Aurora security group
aws ec2 authorize-security-group-ingress \
  --group-id sg-YOUR-SG-ID \
  --protocol tcp --port 5432 \
  --cidr $(curl -s checkip.amazonaws.com)/32

# Use the loader scripts
npx tsx scripts/load-to-aurora.ts
```

### 7. Post-Migration: Fix PostgreSQL for Access Compatibility

If you plan to use Access linked tables, run these fixes on your PostgreSQL database:

```sql
-- 1. Add primary keys to all tables (required for read/write ODBC access)
-- Use scripts/add-primary-keys.ts as a template

-- 2. Add defaults to NOT NULL boolean columns
ALTER TABLE your_schema."your_table"
  ALTER COLUMN your_bool_column SET DEFAULT false;

-- 3. Ensure VARCHAR columns are 255 (match Access TEXT(255))
ALTER TABLE your_schema."your_table"
  ALTER COLUMN your_text_column TYPE VARCHAR(255);
```

### 8. (Optional) Create Access Linked Tables

Convert your Access front-end from local tables to ODBC-linked tables:

```powershell
# Copy and configure the linking script
cp scripts/create-linked-access.example.ps1 scripts/create-linked-access.ps1
# Edit with your PostgreSQL connection details

# Run it
powershell -ExecutionPolicy Bypass -File scripts/create-linked-access.ps1
```

This creates a copy of your Access database where all local tables are replaced with ODBC-linked tables pointing at PostgreSQL. Forms, queries, and VBA code continue to work unchanged.

**Requirements for linked tables:**
- PostgreSQL ODBC driver installed (`psqlodbc_x64.msi`)
- All PostgreSQL tables must have primary keys
- NOT NULL boolean columns need `DEFAULT false`
- VARCHAR columns should be 255 to match Access TEXT(255)
- Security group must allow your IP on port 5432

## Run Tests

```bash
npm test
```

220 unit tests covering extraction, transformation, export, loading, and validation.

## Architecture

```
┌─────────────────┐     ┌──────────────────┐     ┌─────────────────────┐
│  Access DB      │────▶│  mdbtools (Linux) │────▶│  PostgreSQL DDL     │
│  (.mdb/.accdb)  │     │  ADODB (Windows)  │     │  + CSV Data Files   │
└─────────────────┘     └──────────────────┘     └─────────┬───────────┘
                                                           │
                                                           ▼
┌─────────────────┐                             ┌─────────────────────┐
│  Access App     │◀──── ODBC Linked Tables ───▶│  Aurora PostgreSQL  │
│  (forms/VBA)    │                             │  Serverless v2      │
└─────────────────┘                             └─────────────────────┘
```

## Project Structure

```
├── src/
│   ├── extractor/       # mdbtools wrapper + Windows ADODB extractor
│   ├── transformer/     # DDL transformation (types, snake_case, reserved words)
│   ├── exporter/        # CSV post-processing (boolean normalization, encoding)
│   ├── loader/          # Schema + data loading (Secrets Manager, transactions)
│   ├── validator/       # Row/column count comparison
│   └── mcp-server/      # MCP server with 9 migration tools
├── infra/               # AWS CDK stack (Aurora Serverless v2)
├── scripts/
│   ├── extract-all.ps1                    # Windows batch extraction (PowerShell)
│   ├── run-pipeline-windows.ts            # Windows pipeline orchestrator
│   ├── test-full-pipeline.ts              # Cross-platform extraction + transform
│   ├── migrate.example.sh                 # EC2 migration template
│   └── create-linked-access.example.ps1   # Access linked tables template
├── tests/               # Unit tests (vitest, 220 tests)
├── specs/               # Requirements, design, steering docs
└── migrations/          # Output directory (generated, gitignored)
    ├── ddl/             # Raw Access DDL
    ├── transformed/     # PostgreSQL-compatible DDL
    └── data/            # CSV data files
```

## MCP Server

The MCP server exposes 9 tools for AI-agent orchestration:

| Tool | Description |
|------|-------------|
| `list_tables` | List all tables in an Access database |
| `export_schema` | Export DDL in PostgreSQL dialect |
| `export_data` | Export table data to CSV |
| `transform_ddl` | Transform DDL for Aurora compatibility |
| `deploy_cluster` | Deploy Aurora cluster via CDK |
| `load_schema` | Execute DDL against Aurora |
| `load_data` | Load CSV data into Aurora |
| `validate` | Compare source and target row counts |
| `full_migration` | Run end-to-end migration pipeline |

```bash
# stdio transport (local)
node dist/mcp-server/index.js

# SSE transport (remote)
node dist/mcp-server/index.js --sse --port 3001
```

## Lessons Learned

- mdbtools v1.0+ outputs clean PG-compatible DDL (lowercased, IF NOT EXISTS, proper types)
- Set `maxBuffer: 50MB` for large tables in Node.js child_process
- Table names with special characters (`$`, `~`, spaces) need quoted identifiers
- `\copy` from EC2 in same VPC is 100x faster than batch INSERT over internet
- **Windows**: Use batch PowerShell script (single ADODB connection) — per-table spawning is 10x slower
- **Linked tables**: PostgreSQL tables MUST have primary keys or Access treats them as read-only
- **Linked tables**: Save password in connection (`dbAttachSavePWD`) or forms fail on load
- **Linked tables**: Add `DEFAULT false` to NOT NULL boolean columns — Access expects auto-defaults
- **Linked tables**: Ensure VARCHAR(255) matches original Access TEXT(255) field sizes
- **Linked tables**: Kill all MSACCESS.EXE processes before recreating linked databases

## Troubleshooting

| Error | Cause | Fix |
|-------|-------|-----|
| `Error 3027: Cannot update. Database or object is read-only` | Table has no primary key in PostgreSQL | Add a PRIMARY KEY to the table |
| `Error 3155: ODBC insert on linked table failed` | NOT NULL column without DEFAULT | Add `DEFAULT false` (boolean) or `DEFAULT 0` (integer) |
| `Automation Error` | ODBC password not saved in connection | Recreate linked tables with `dbAttachSavePWD` |
| `Error accessing file. Network connection may have been lost` | Stale Access process holding lock | Kill all MSACCESS.EXE in Task Manager, reopen |
| `value too long for type character varying(N)` | VARCHAR column too short | `ALTER COLUMN ... TYPE VARCHAR(255)` |

## License

MIT
