import * as cdk from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as rds from 'aws-cdk-lib/aws-rds';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import { Construct } from 'constructs';

export interface AuroraStackProps extends cdk.StackProps {
  /** Name of the database to create */
  databaseName: string;
  /** Optional existing VPC ID. If not provided, a new VPC is created */
  vpcId?: string;
  /** Enable deletion protection (default: true) */
  deletionProtection?: boolean;
  /** Minimum ACU capacity (default: 0.5) */
  minCapacity?: number;
  /** Maximum ACU capacity (default: 16) */
  maxCapacity?: number;
}

export class AuroraPostgresStack extends cdk.Stack {
  public readonly cluster: rds.DatabaseCluster;
  public readonly secret: secretsmanager.ISecret;
  public readonly vpc: ec2.IVpc;
  public readonly securityGroup: ec2.SecurityGroup;

  constructor(scope: Construct, id: string, props: AuroraStackProps) {
    super(scope, id, props);

    const {
      databaseName,
      vpcId,
      deletionProtection = true,
      minCapacity = 0.5,
      maxCapacity = 16,
    } = props;

    // VPC: use existing or create new with isolated subnets
    if (vpcId) {
      this.vpc = ec2.Vpc.fromLookup(this, 'Vpc', { vpcId });
    } else {
      this.vpc = new ec2.Vpc(this, 'AuroraVpc', {
        maxAzs: 2,
        natGateways: 0,
        subnetConfiguration: [
          {
            name: 'isolated',
            subnetType: ec2.SubnetType.PRIVATE_ISOLATED,
            cidrMask: 24,
          },
        ],
      });
    }

    // Security Group allowing PostgreSQL port from within VPC
    this.securityGroup = new ec2.SecurityGroup(this, 'AuroraSecurityGroup', {
      vpc: this.vpc,
      description: 'Security group for Aurora PostgreSQL cluster',
      allowAllOutbound: true,
    });

    this.securityGroup.addIngressRule(
      ec2.Peer.ipv4(this.vpc.vpcCidrBlock),
      ec2.Port.tcp(5432),
      'Allow PostgreSQL access from within VPC'
    );

    // Secrets Manager secret for database credentials
    const secret = new secretsmanager.Secret(this, 'AuroraSecret', {
      secretName: `${id}/aurora-credentials`,
      description: `Credentials for Aurora PostgreSQL cluster ${id}`,
      generateSecretString: {
        secretStringTemplate: JSON.stringify({ username: 'postgres' }),
        generateStringKey: 'password',
        excludePunctuation: true,
        passwordLength: 30,
      },
    });
    this.secret = secret;

    // Parameter Group with optimized settings
    const parameterGroup = new rds.ParameterGroup(this, 'AuroraParameterGroup', {
      engine: rds.DatabaseClusterEngine.auroraPostgres({
        version: rds.AuroraPostgresEngineVersion.VER_16_2,
      }),
      description: 'Optimized parameter group for Access migration workload',
      parameters: {
        'shared_preload_libraries': 'pg_stat_statements',
        'max_connections': '1000',
        'work_mem': '65536',           // 64MB in KB
        'maintenance_work_mem': '524288', // 512MB in KB
      },
    });

    // Aurora Serverless v2 Cluster
    this.cluster = new rds.DatabaseCluster(this, 'AuroraCluster', {
      engine: rds.DatabaseClusterEngine.auroraPostgres({
        version: rds.AuroraPostgresEngineVersion.VER_16_2,
      }),
      credentials: rds.Credentials.fromSecret(secret),
      defaultDatabaseName: databaseName,
      vpc: this.vpc,
      vpcSubnets: {
        subnetType: ec2.SubnetType.PRIVATE_ISOLATED,
      },
      securityGroups: [this.securityGroup],
      parameterGroup,
      serverlessV2MinCapacity: minCapacity,
      serverlessV2MaxCapacity: maxCapacity,
      writer: rds.ClusterInstance.serverlessV2('writer', {
        enablePerformanceInsights: true,
      }),
      storageEncrypted: true,
      deletionProtection,
      backup: {
        retention: cdk.Duration.days(7),
      },
      removalPolicy: deletionProtection
        ? cdk.RemovalPolicy.RETAIN
        : cdk.RemovalPolicy.DESTROY,
    });

    // CloudFormation Outputs
    new cdk.CfnOutput(this, 'ClusterEndpoint', {
      value: this.cluster.clusterEndpoint.hostname,
      description: 'Aurora cluster writer endpoint',
      exportName: `${id}-ClusterEndpoint`,
    });

    new cdk.CfnOutput(this, 'ClusterPort', {
      value: this.cluster.clusterEndpoint.port.toString(),
      description: 'Aurora cluster port',
      exportName: `${id}-ClusterPort`,
    });

    new cdk.CfnOutput(this, 'SecretArn', {
      value: secret.secretArn,
      description: 'Secrets Manager ARN for database credentials',
      exportName: `${id}-SecretArn`,
    });

    new cdk.CfnOutput(this, 'DatabaseName', {
      value: databaseName,
      description: 'Database name',
      exportName: `${id}-DatabaseName`,
    });

    new cdk.CfnOutput(this, 'SecurityGroupId', {
      value: this.securityGroup.securityGroupId,
      description: 'Security group ID for the Aurora cluster',
      exportName: `${id}-SecurityGroupId`,
    });
  }
}
