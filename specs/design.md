# Design: Access DB to Aurora PostgreSQL Migration

## System Components

### 1. Extraction Layer (`src/extractor/`)

Wraps mdbtools CLI commands in a programmatic interface.

```typescript
interface Extractor {
  listTables(dbPath: string): Promise<string[]>;
  exportSchema(dbPath: string, table: string): Promise<string>;
  exportAllSchemas(dbPath: string): Promise<Map<string, string>>;
  exportData(dbPath: string, table: string, outputDir: string): Promise<string>;
  exportAllData(dbPath: string, outputDir: string): Promise<string[]>;
}
```

**Implementation Details:**
- Uses `child_process.execFile` (Node.js) or `subprocess.run` (Python) to invoke mdbtools
- `mdb-tables -1 <dbfile>` → one table per line
- `mdb-schema -T <table> <dbfile> postgres` → DDL for single table
- `mdb-export -D '%Y-%m-%d %H:%M:%S' -b strip <dbfile> <table>` → CSV with ISO dates

### 2. Transformer Layer (`src/transformer/`)

Post-processes mdbtools DDL output for Aurora PostgreSQL compatibility.

```typescript
interface Transformer {
  transformDDL(rawDDL: string): string;
  inferForeignKeys(allDDL: Map<string, string>): string[];
  generateLoadOrder(tables: string[], foreignKeys: ForeignKey[]): string[];
}
```

**Transformation Rules:**
1. Lowercase all identifiers (table names, column names)
2. Replace `Long Integer` autonum → `SERIAL` or `GENERATED ALWAYS AS IDENTITY`
3. Add `IF NOT EXISTS` to CREATE TABLE
4. Quote PostgreSQL reserved words (`user`, `order`, `group`, etc.)
5. Convert `COUNTER` type → `SERIAL`
6. Remove Access-specific clauses not supported in PostgreSQL
7. Add `CREATE SCHEMA IF NOT EXISTS access_migration;` prefix
8. Generate `COMMENT ON TABLE` with original Access table name

### 3. Infrastructure Layer (`infra/`)

AWS CDK stack for Aurora PostgreSQL Serverless v2.

```typescript
// infra/lib/aurora-stack.ts
class AuroraPostgresStack extends cdk.Stack {
  cluster: rds.DatabaseCluster;
  secret: secretsmanager.Secret;
  
  constructor(scope: Construct, id: string, props: AuroraStackProps) {
    // VPC with isolated subnets
    // Aurora Serverless v2 cluster (PG 16)
    // Secrets Manager for credentials
    // Security Group (port 5432)
    // Parameter Group with optimized settings
  }
}
```

**Cluster Configuration:**
```yaml
Engine: aurora-postgresql
EngineVersion: "16.4"
ServerlessV2ScalingConfiguration:
  MinCapacity: 0.5
  MaxCapacity: 16
StorageEncrypted: true
DeletionProtection: true
BackupRetentionPeriod: 7
EnablePerformanceInsights: true
ParameterGroup:
  shared_preload_libraries: "pg_stat_statements"
  max_connections: 1000
  work_mem: "64MB"
  maintenance_work_mem: "512MB"
```

### 4. Loader Layer (`src/loader/`)

Handles schema execution and data loading into Aurora.

```typescript
interface Loader {
  executeSchema(ddlFiles: string[], connectionString: string): Promise<LoadResult>;
  loadData(csvFiles: string[], connectionString: string): Promise<LoadResult[]>;
  disableConstraints(tables: string[]): Promise<void>;
  enableConstraints(tables: string[]): Promise<void>;
  analyze(tables: string[]): Promise<void>;
}
```

**Loading Strategy:**
1. Execute DDL (CREATE TABLE statements) in dependency order
2. Disable foreign key constraints: `ALTER TABLE ... DISABLE TRIGGER ALL`
3. Load CSV via `\copy <table> FROM '<file>' WITH (FORMAT csv, HEADER true, NULL '')`
4. Re-enable constraints: `ALTER TABLE ... ENABLE TRIGGER ALL`
5. Run `ANALYZE` on all tables
6. Validate constraint integrity

### 5. Validator Layer (`src/validator/`)

```typescript
interface Validator {
  compareRowCounts(accessDb: string, pgConnection: string): Promise<ValidationReport>;
  compareColumnCounts(accessDb: string, pgConnection: string): Promise<ValidationReport>;
  checksumTable(table: string, pgConnection: string): Promise<string>;
}
```

### 6. MCP Server (`src/mcp-server/`)

Exposes the entire pipeline as MCP tools for AI-agent orchestration.

```typescript
// Tool definitions
const tools = [
  {
    name: "list_tables",
    description: "List all tables in an Access database",
    inputSchema: {
      type: "object",
      properties: {
        db_path: { type: "string", description: "Path to .mdb/.accdb file" }
      },
      required: ["db_path"]
    }
  },
  {
    name: "export_schema",
    description: "Export DDL for tables in PostgreSQL dialect",
    inputSchema: {
      type: "object",
      properties: {
        db_path: { type: "string" },
        tables: { type: "array", items: { type: "string" }, description: "Tables to export (empty = all)" },
        output_dir: { type: "string" }
      },
      required: ["db_path"]
    }
  },
  {
    name: "export_data",
    description: "Export table data to CSV files",
    inputSchema: {
      type: "object",
      properties: {
        db_path: { type: "string" },
        tables: { type: "array", items: { type: "string" } },
        output_dir: { type: "string" }
      },
      required: ["db_path"]
    }
  },
  {
    name: "transform_ddl",
    description: "Transform raw mdbtools DDL to Aurora PG compatible SQL",
    inputSchema: {
      type: "object",
      properties: {
        input_dir: { type: "string", description: "Directory containing raw DDL files" },
        output_dir: { type: "string" }
      },
      required: ["input_dir"]
    }
  },
  {
    name: "deploy_cluster",
    description: "Deploy Aurora PostgreSQL Serverless v2 cluster via CDK",
    inputSchema: {
      type: "object",
      properties: {
        stack_name: { type: "string" },
        database_name: { type: "string" },
        vpc_id: { type: "string", description: "Optional existing VPC ID" }
      },
      required: ["stack_name", "database_name"]
    }
  },
  {
    name: "load_schema",
    description: "Execute DDL against Aurora PostgreSQL cluster",
    inputSchema: {
      type: "object",
      properties: {
        ddl_dir: { type: "string" },
        secret_arn: { type: "string", description: "Secrets Manager ARN for DB credentials" }
      },
      required: ["ddl_dir", "secret_arn"]
    }
  },
  {
    name: "load_data",
    description: "Load CSV data into Aurora PostgreSQL tables",
    inputSchema: {
      type: "object",
      properties: {
        csv_dir: { type: "string" },
        secret_arn: { type: "string" },
        batch_size: { type: "number", default: 10000 }
      },
      required: ["csv_dir", "secret_arn"]
    }
  },
  {
    name: "validate",
    description: "Validate migration: compare source and target row counts",
    inputSchema: {
      type: "object",
      properties: {
        db_path: { type: "string" },
        secret_arn: { type: "string" }
      },
      required: ["db_path", "secret_arn"]
    }
  },
  {
    name: "full_migration",
    description: "Run complete end-to-end migration pipeline",
    inputSchema: {
      type: "object",
      properties: {
        db_path: { type: "string" },
        database_name: { type: "string" },
        stack_name: { type: "string" },
        output_dir: { type: "string" }
      },
      required: ["db_path", "database_name"]
    }
  }
];
```

## Data Flow

```
1. list_tables(db_path)
   └─▶ mdb-tables -1 <db_path>
   └─▶ returns: ["Customers", "Orders", "Products", ...]

2. export_schema(db_path, tables)
   └─▶ for each table: mdb-schema -T <table> <db_path> postgres
   └─▶ writes: output_dir/ddl/<table>.sql

3. export_data(db_path, tables)
   └─▶ for each table: mdb-export -D '%Y-%m-%d %H:%M:%S' <db_path> <table>
   └─▶ writes: output_dir/data/<table>.csv

4. transform_ddl(input_dir)
   └─▶ reads raw DDL, applies transformation rules
   └─▶ writes: output_dir/transformed/<table>.sql

5. deploy_cluster(stack_name, database_name)
   └─▶ cdk deploy --stack <stack_name>
   └─▶ returns: { endpoint, port, secret_arn }

6. load_schema(ddl_dir, secret_arn)
   └─▶ psql -f <combined.sql> using credentials from Secrets Manager
   └─▶ returns: { tables_created: N, errors: [] }

7. load_data(csv_dir, secret_arn)
   └─▶ for each CSV: \copy <table> FROM <file> ...
   └─▶ returns: { tables_loaded: N, rows_loaded: M }

8. validate(db_path, secret_arn)
   └─▶ compare mdb-export row counts vs SELECT COUNT(*)
   └─▶ returns: { passed: bool, details: [...] }
```

## Error Handling

| Error Scenario | Handling |
|---------------|----------|
| mdbtools not installed | Check on startup, provide install instructions |
| Corrupt .mdb file | Catch mdbtools exit code ≠ 0, report table name |
| DDL execution failure | Log error, skip table, continue, report at end |
| CSV encoding issues | Attempt latin1 → utf8 conversion, log warnings |
| Aurora connection timeout | Retry 3x with exponential backoff (1s, 2s, 4s) |
| CDK deployment failure | Return CloudFormation error events |
| Insufficient IAM permissions | Surface specific missing permissions |

## File Structure

```
week2/
├── specs/
│   ├── steering.md
│   ├── requirements.md
│   ├── design.md
│   └── tasks.md
├── src/
│   ├── extractor/
│   │   ├── index.ts
│   │   └── mdbtools-wrapper.ts
│   ├── transformer/
│   │   ├── index.ts
│   │   └── rules.ts
│   ├── loader/
│   │   ├── index.ts
│   │   └── psql-runner.ts
│   ├── validator/
│   │   ├── index.ts
│   │   └── comparisons.ts
│   └── mcp-server/
│       ├── index.ts
│       ├── tools.ts
│       └── server.ts
├── infra/
│   ├── lib/
│   │   └── aurora-stack.ts
│   ├── bin/
│   │   └── app.ts
│   ├── cdk.json
│   └── package.json
├── scripts/
│   ├── extract.sh
│   ├── load.sh
│   └── validate.sh
├── migrations/
│   ├── ddl/
│   ├── data/
│   └── transformed/
├── tests/
│   ├── extractor.test.ts
│   ├── transformer.test.ts
│   └── validator.test.ts
├── samples/
│   └── northwind.mdb
├── package.json
├── tsconfig.json
└── README.md
```
