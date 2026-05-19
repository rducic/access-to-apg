# Requirements: Access DB to Aurora PostgreSQL Migration

## Functional Requirements

### FR-1: Schema Extraction

- **FR-1.1**: The system SHALL enumerate all tables in a given Access database file using `mdb-tables`.
- **FR-1.2**: The system SHALL export DDL for each table in PostgreSQL dialect using `mdb-schema -T <table> <dbfile> postgres`.
- **FR-1.3**: The system SHALL handle Access data type mappings:
  | Access Type | PostgreSQL Type |
  |-------------|-----------------|
  | Text/Short Text | VARCHAR(n) |
  | Memo/Long Text | TEXT |
  | Number (Byte) | SMALLINT |
  | Number (Integer) | SMALLINT |
  | Number (Long Integer) | INTEGER |
  | Number (Single) | REAL |
  | Number (Double) | DOUBLE PRECISION |
  | Currency | NUMERIC(19,4) |
  | AutoNumber | SERIAL / BIGSERIAL |
  | Date/Time | TIMESTAMP |
  | Yes/No | BOOLEAN |
  | OLE Object | BYTEA |
  | Hyperlink | TEXT |
  | Attachment | BYTEA |
  | Decimal | NUMERIC(p,s) |

- **FR-1.4**: The system SHALL preserve primary key constraints.
- **FR-1.5**: The system SHALL preserve NOT NULL constraints.
- **FR-1.6**: The system SHALL generate CREATE INDEX statements for indexed columns.

### FR-2: Data Export

- **FR-2.1**: The system SHALL export each table's data to CSV using `mdb-export`.
- **FR-2.2**: CSV files SHALL use UTF-8 encoding.
- **FR-2.3**: The system SHALL handle NULL values correctly (empty fields).
- **FR-2.4**: The system SHALL escape special characters (quotes, newlines) per RFC 4180.
- **FR-2.5**: Date/time values SHALL be exported in ISO 8601 format (`YYYY-MM-DD HH:MM:SS`).
- **FR-2.6**: Boolean values SHALL be exported as `true`/`false`.

### FR-3: DDL Transformation

- **FR-3.1**: The system SHALL post-process mdbtools DDL output to fix known compatibility issues.
- **FR-3.2**: The system SHALL add `IF NOT EXISTS` clauses to CREATE TABLE statements.
- **FR-3.3**: The system SHALL convert table/column names to lowercase (PostgreSQL convention).
- **FR-3.4**: The system SHALL quote reserved words used as identifiers.
- **FR-3.5**: The system SHALL generate foreign key constraints where detectable.

### FR-4: Aurora PostgreSQL Cluster

- **FR-4.1**: The system SHALL provision an Aurora PostgreSQL Serverless v2 cluster.
- **FR-4.2**: The cluster SHALL use PostgreSQL engine version 16.x.
- **FR-4.3**: The system SHALL create a dedicated database for the migrated Access data.
- **FR-4.4**: The system SHALL store credentials in AWS Secrets Manager.
- **FR-4.5**: The cluster SHALL be deployed in a private VPC subnet.
- **FR-4.6**: The system SHALL configure minimum ACU = 0.5, maximum ACU = 16.

### FR-5: Data Loading

- **FR-5.1**: The system SHALL execute DDL against the Aurora cluster via `psql`.
- **FR-5.2**: The system SHALL load CSV data using PostgreSQL `\copy` command.
- **FR-5.3**: The system SHALL load tables in dependency order (foreign keys).
- **FR-5.4**: The system SHALL disable triggers/constraints during bulk load for performance.
- **FR-5.5**: The system SHALL re-enable constraints and run ANALYZE after loading.

### FR-6: Validation

- **FR-6.1**: The system SHALL compare row counts between Access source and Aurora target.
- **FR-6.2**: The system SHALL report any count mismatches as errors.
- **FR-6.3**: The system SHALL verify column count parity per table.
- **FR-6.4**: The system SHALL optionally compute MD5 checksums on exported vs. loaded data.

### FR-7: MCP Server

- **FR-7.1**: The server SHALL expose tools via the Model Context Protocol (MCP) specification.
- **FR-7.2**: The server SHALL implement the following tools:
  - `list_tables` — enumerate tables in an Access DB
  - `export_schema` — extract DDL for one or all tables
  - `export_data` — export table data to CSV
  - `transform_ddl` — post-process DDL for PostgreSQL compatibility
  - `deploy_cluster` — provision Aurora PG cluster via CDK
  - `load_schema` — execute DDL on Aurora
  - `load_data` — load CSV files into Aurora
  - `validate` — run validation checks
  - `full_migration` — orchestrate end-to-end migration
- **FR-7.3**: Each tool SHALL return structured JSON responses with status, errors, and metadata.
- **FR-7.4**: The server SHALL support `stdio` transport for local development.
- **FR-7.5**: The server SHALL support `sse` transport for remote access.

## Non-Functional Requirements

### NFR-1: Performance
- Schema extraction SHALL complete in < 60 seconds for databases with ≤ 500 tables.
- Data export SHALL process at minimum 100 MB/minute.
- Data loading SHALL process at minimum 50 MB/minute via `\copy`.

### NFR-2: Reliability
- The system SHALL retry failed operations up to 3 times with exponential backoff.
- The system SHALL produce detailed error logs for all failures.
- Partial failures SHALL NOT corrupt the target database (transactional DDL).

### NFR-3: Security
- Database credentials SHALL NOT be stored in plaintext.
- All connections to Aurora SHALL use SSL/TLS.
- The MCP server SHALL not expose credentials in tool responses.

### NFR-4: Observability
- Each migration step SHALL log start time, end time, and outcome.
- The system SHALL produce a migration report summarizing all steps.

### NFR-5: Portability
- The extraction pipeline SHALL run on Linux and macOS.
- The MCP server SHALL run on Node.js 20+ or Python 3.11+.
