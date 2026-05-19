# Tasks: Access DB to Aurora PostgreSQL Migration

## Task Breakdown

### Phase 1: Extraction Pipeline

#### Task 1.1: mdbtools Wrapper
- **Priority**: P0
- **Estimate**: 2 hours
- **Requirements**: FR-1.1, FR-1.2, FR-2.1
- **Description**: Create TypeScript/Python wrapper around mdbtools CLI commands
- **Acceptance Criteria**:
  - [ ] `listTables()` returns array of table names from any .mdb/.accdb file
  - [ ] `exportSchema()` returns valid PostgreSQL DDL string
  - [ ] `exportData()` writes CSV file with correct encoding
  - [ ] Error handling for missing mdbtools binary
  - [ ] Error handling for corrupt/inaccessible database files
- **Implementation Notes**:
  ```bash
  # Key mdbtools commands
  mdb-tables -1 database.mdb          # list tables (one per line)
  mdb-schema -T TableName db.mdb postgres  # DDL for one table
  mdb-schema db.mdb postgres           # DDL for all tables
  mdb-export -D '%Y-%m-%d %H:%M:%S' -b strip db.mdb TableName  # CSV export
  ```

#### Task 1.2: DDL Transformer
- **Priority**: P0
- **Estimate**: 3 hours
- **Requirements**: FR-3.1 through FR-3.5
- **Description**: Transform mdbtools PostgreSQL DDL output into Aurora-compatible SQL
- **Acceptance Criteria**:
  - [ ] Converts identifiers to lowercase
  - [ ] Handles reserved word quoting
  - [ ] Converts COUNTER → SERIAL/IDENTITY
  - [ ] Adds IF NOT EXISTS
  - [ ] Generates proper indexes
  - [ ] Unit tests pass with sample DDL input
- **Test Input**:
  ```sql
  -- mdbtools output (before)
  CREATE TABLE "Orders" (
    "OrderID" COUNTER,
    "CustomerID" VARCHAR(5),
    "OrderDate" DATETIME,
    "ShipName" VARCHAR(40)
  );
  ```
  ```sql
  -- Expected output (after)
  CREATE TABLE IF NOT EXISTS orders (
    order_id SERIAL PRIMARY KEY,
    customer_id VARCHAR(5),
    order_date TIMESTAMP,
    ship_name VARCHAR(40)
  );
  ```

#### Task 1.3: Data Export Pipeline
- **Priority**: P0
- **Estimate**: 2 hours
- **Requirements**: FR-2.1 through FR-2.6
- **Description**: Export all tables to CSV with proper formatting
- **Acceptance Criteria**:
  - [ ] CSV files use UTF-8 encoding
  - [ ] Dates in ISO 8601 format
  - [ ] Booleans as true/false
  - [ ] NULLs as empty fields
  - [ ] Special characters properly escaped
  - [ ] File naming convention: `<table_name_lowercase>.csv`

---

### Phase 2: Infrastructure & Loading

#### Task 2.1: Aurora PostgreSQL CDK Stack
- **Priority**: P0
- **Estimate**: 3 hours
- **Requirements**: FR-4.1 through FR-4.6
- **Description**: CDK stack for Aurora PostgreSQL Serverless v2
- **Acceptance Criteria**:
  - [ ] VPC with private subnets created
  - [ ] Aurora Serverless v2 cluster with PG 16
  - [ ] Secrets Manager secret for credentials
  - [ ] Security group allowing 5432 from VPC CIDR
  - [ ] Parameter group with optimized settings
  - [ ] `cdk deploy` succeeds without errors
  - [ ] `cdk destroy` cleanly removes all resources
- **CDK Outputs**:
  - Cluster endpoint
  - Cluster port
  - Secret ARN
  - Database name
  - Security group ID

#### Task 2.2: Schema Loader
- **Priority**: P0
- **Estimate**: 2 hours
- **Requirements**: FR-5.1
- **Description**: Execute transformed DDL against Aurora cluster
- **Acceptance Criteria**:
  - [ ] Connects using Secrets Manager credentials
  - [ ] Executes DDL in correct dependency order
  - [ ] Reports success/failure per table
  - [ ] Uses transactions for atomicity
  - [ ] Handles existing objects gracefully (IF NOT EXISTS)

#### Task 2.3: Data Loader
- **Priority**: P0
- **Estimate**: 3 hours
- **Requirements**: FR-5.2 through FR-5.5
- **Description**: Load CSV data into Aurora using \copy
- **Acceptance Criteria**:
  - [ ] Disables triggers before load
  - [ ] Loads in foreign key dependency order
  - [ ] Uses \copy for performance
  - [ ] Re-enables triggers after load
  - [ ] Runs ANALYZE on loaded tables
  - [ ] Reports rows loaded per table
  - [ ] Handles load errors without corrupting other tables

---

### Phase 3: Validation & MCP Server

#### Task 3.1: Validation Suite
- **Priority**: P1
- **Estimate**: 2 hours
- **Requirements**: FR-6.1 through FR-6.4
- **Description**: Compare source Access DB against target Aurora PG
- **Acceptance Criteria**:
  - [ ] Row count comparison per table
  - [ ] Column count comparison per table
  - [ ] Reports mismatches with details
  - [ ] Optional checksum validation
  - [ ] Generates validation report (JSON + human-readable)

#### Task 3.2: MCP Server Implementation
- **Priority**: P0
- **Estimate**: 4 hours
- **Requirements**: FR-7.1 through FR-7.5
- **Description**: MCP server exposing migration pipeline as tools
- **Acceptance Criteria**:
  - [ ] Implements all 9 tools defined in design spec
  - [ ] Supports stdio transport
  - [ ] Supports SSE transport
  - [ ] Returns structured JSON responses
  - [ ] Handles errors gracefully with descriptive messages
  - [ ] Includes tool descriptions for AI agent discovery
  - [ ] Integration test with sample .mdb file
- **MCP Server Config** (for client integration):
  ```json
  {
    "mcpServers": {
      "access-to-postgres": {
        "command": "node",
        "args": ["src/mcp-server/index.js"],
        "env": {
          "AWS_REGION": "us-east-1"
        }
      }
    }
  }
  ```

#### Task 3.3: End-to-End Integration Test
- **Priority**: P1
- **Estimate**: 2 hours
- **Description**: Full pipeline test with Northwind sample database
- **Acceptance Criteria**:
  - [ ] Extract schema from Northwind.mdb
  - [ ] Transform DDL successfully
  - [ ] Export all table data to CSV
  - [ ] Load schema into local PostgreSQL (Docker)
  - [ ] Load all data successfully
  - [ ] Validation passes (all row counts match)
  - [ ] MCP server orchestrates full flow

---

### Phase 4: Documentation & Polish

#### Task 4.1: README & Usage Guide
- **Priority**: P1
- **Estimate**: 1 hour
- **Description**: Documentation for setup, usage, and troubleshooting

#### Task 4.2: Sample Migration Script
- **Priority**: P2
- **Estimate**: 1 hour
- **Description**: Shell script demonstrating full migration without MCP

---

## Dependency Graph

```
Task 1.1 (mdbtools wrapper)
   ├──▶ Task 1.2 (DDL transformer)
   │       └──▶ Task 2.2 (schema loader)
   │               └──▶ Task 2.3 (data loader)
   │                       └──▶ Task 3.1 (validation)
   ├──▶ Task 1.3 (data export)
   │       └──▶ Task 2.3 (data loader)
   └──▶ Task 3.2 (MCP server) [depends on all above]

Task 2.1 (CDK stack) — independent, can run in parallel
   └──▶ Task 2.2 (schema loader)
```

## Estimated Total Effort

| Phase | Tasks | Hours |
|-------|-------|-------|
| Phase 1 | 1.1, 1.2, 1.3 | 7 |
| Phase 2 | 2.1, 2.2, 2.3 | 8 |
| Phase 3 | 3.1, 3.2, 3.3 | 8 |
| Phase 4 | 4.1, 4.2 | 2 |
| **Total** | | **25 hours** |
