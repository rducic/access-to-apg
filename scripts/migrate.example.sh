#!/bin/bash
set -e

# =============================================================================
# TPM Database Migration Script (Template)
# Copy to migrate.sh and fill in your values.
# Run from an EC2 instance in the same VPC as your Aurora cluster.
# =============================================================================

echo "=== TPM Database Migration Script ==="

# Variables - FILL THESE IN
DB_FILE="/tmp/YOUR_DATABASE.accdb"
CLUSTER_ENDPOINT="your-cluster.cluster-xxxxx.region.rds.amazonaws.com"
DB_NAME="your_database"
DB_USER="postgres"
SCHEMA="access_migration"
REGION="us-east-1"
SECRET_ARN="arn:aws:secretsmanager:REGION:ACCOUNT_ID:secret:your-secret"
S3_BUCKET="your-migration-bucket"

# Install dependencies
dnf install -y mdbtools postgresql16 jq 2>/dev/null || apt-get install -y mdbtools postgresql-client jq

# Download Access DB from S3
aws s3 cp "s3://$S3_BUCKET/$(basename $DB_FILE)" "$DB_FILE" --region $REGION

# Get password from Secrets Manager
DB_PASS=$(aws secretsmanager get-secret-value --secret-id "$SECRET_ARN" --query SecretString --output text --region $REGION | jq -r '.password')
export PGPASSWORD="$DB_PASS"

# Create schema
psql -h "$CLUSTER_ENDPOINT" -p 5432 -U "$DB_USER" -d "$DB_NAME" -c "CREATE SCHEMA IF NOT EXISTS $SCHEMA;"

# Get table list
TABLES=$(mdb-tables -1 "$DB_FILE")

# Load DDL and data for each table
while IFS= read -r TABLE; do
  [ -z "$TABLE" ] && continue
  
  # Export and load DDL
  DDL=$(mdb-schema -T "$TABLE" "$DB_FILE" postgres 2>/dev/null) || continue
  CREATE_STMT=$(echo "$DDL" | sed -n '/CREATE TABLE/,/;/p' | head -50)
  SCHEMA_DDL=$(echo "$CREATE_STMT" | sed "s/CREATE TABLE IF NOT EXISTS \"/CREATE TABLE IF NOT EXISTS ${SCHEMA}.\"/")
  psql -h "$CLUSTER_ENDPOINT" -p 5432 -U "$DB_USER" -d "$DB_NAME" -c "$SCHEMA_DDL" 2>/dev/null || true
  
  # Load data via COPY
  PG_TABLE=$(echo "$TABLE" | tr '[:upper:]' '[:lower:]')
  psql -h "$CLUSTER_ENDPOINT" -p 5432 -U "$DB_USER" -d "$DB_NAME" -c "ALTER TABLE ${SCHEMA}.\"${PG_TABLE}\" DISABLE TRIGGER ALL;" 2>/dev/null || true
  mdb-export -D '%Y-%m-%d %H:%M:%S' -b strip "$DB_FILE" "$TABLE" 2>/dev/null | \
    psql -h "$CLUSTER_ENDPOINT" -p 5432 -U "$DB_USER" -d "$DB_NAME" -c "\copy ${SCHEMA}.\"${PG_TABLE}\" FROM STDIN WITH (FORMAT csv, HEADER true, NULL '')" 2>/dev/null || true
  psql -h "$CLUSTER_ENDPOINT" -p 5432 -U "$DB_USER" -d "$DB_NAME" -c "ALTER TABLE ${SCHEMA}.\"${PG_TABLE}\" ENABLE TRIGGER ALL;" 2>/dev/null || true
  
done <<< "$TABLES"

# Run ANALYZE
psql -h "$CLUSTER_ENDPOINT" -p 5432 -U "$DB_USER" -d "$DB_NAME" -c "ANALYZE;"

echo "=== Migration Complete ==="
