#!/usr/bin/env node
import 'source-map-support/register';
import * as cdk from 'aws-cdk-lib';
import { AuroraPostgresStack } from '../lib/aurora-stack';

const app = new cdk.App();

const databaseName = app.node.tryGetContext('databaseName') || 'access_migration';
const vpcId = app.node.tryGetContext('vpcId') || undefined;
const deletionProtection = app.node.tryGetContext('deletionProtection') !== 'false';

new AuroraPostgresStack(app, 'AccessMigrationAurora', {
  databaseName,
  vpcId,
  deletionProtection,
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: process.env.CDK_DEFAULT_REGION || 'us-east-1',
  },
  description: 'Aurora PostgreSQL Serverless v2 cluster for Access DB migration',
});

app.synth();
