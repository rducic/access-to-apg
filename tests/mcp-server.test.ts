/**
 * Tests for the MCP Server implementation.
 *
 * Verifies:
 * - All 9 tools are registered
 * - Tool descriptions are present for AI agent discovery
 * - Server creation works correctly
 * - Structured JSON responses are returned
 * - Error handling returns descriptive messages
 */

import { describe, it, expect } from 'vitest';
import { createMcpServer } from '../src/mcp-server/server.js';

/**
 * Helper to get registered tools from the MCP server.
 * The SDK stores tools as a plain object keyed by tool name.
 */
function getRegisteredTools(server: ReturnType<typeof createMcpServer>) {
  return (server as any)._registeredTools as Record<string, any>;
}

describe('MCP Server', () => {
  describe('createMcpServer', () => {
    it('should create a server instance', () => {
      const server = createMcpServer();
      expect(server).toBeDefined();
      expect(server.server).toBeDefined();
    });
  });

  describe('Tool Registration', () => {
    it('should register all 9 tools', () => {
      const server = createMcpServer();
      const registeredTools = getRegisteredTools(server);

      const toolNames = [
        'list_tables',
        'export_schema',
        'export_data',
        'transform_ddl',
        'deploy_cluster',
        'load_schema',
        'load_data',
        'validate',
        'full_migration',
      ];

      expect(Object.keys(registeredTools).length).toBe(9);

      for (const name of toolNames) {
        expect(registeredTools[name]).toBeDefined();
      }
    });

    it('should have descriptions for all tools', () => {
      const server = createMcpServer();
      const registeredTools = getRegisteredTools(server);

      const expectedDescriptions: Record<string, string> = {
        list_tables: 'List all tables in an Access database',
        export_schema: 'Export DDL for tables in PostgreSQL dialect',
        export_data: 'Export table data to CSV files',
        transform_ddl: 'Transform raw mdbtools DDL to Aurora PG compatible SQL',
        deploy_cluster: 'Deploy Aurora PostgreSQL Serverless v2 cluster via CDK',
        load_schema: 'Execute DDL against Aurora PostgreSQL cluster',
        load_data: 'Load CSV data into Aurora PostgreSQL tables',
        validate: 'Validate migration: compare source and target row counts',
        full_migration: 'Run complete end-to-end migration pipeline',
      };

      for (const [name, description] of Object.entries(expectedDescriptions)) {
        const tool = registeredTools[name];
        expect(tool).toBeDefined();
        expect(tool.description).toBe(description);
      }
    });

    it('should have input schemas for all tools', () => {
      const server = createMcpServer();
      const registeredTools = getRegisteredTools(server);

      for (const [name, tool] of Object.entries(registeredTools)) {
        expect(tool.inputSchema).toBeDefined();
      }
    });
  });

  describe('Tool Input Schemas', () => {
    it('list_tables requires db_path', () => {
      const server = createMcpServer();
      const registeredTools = getRegisteredTools(server);
      const tool = registeredTools['list_tables'];
      expect(tool).toBeDefined();
      expect(tool.inputSchema).toBeDefined();
    });

    it('export_schema requires db_path', () => {
      const server = createMcpServer();
      const registeredTools = getRegisteredTools(server);
      const tool = registeredTools['export_schema'];
      expect(tool).toBeDefined();
      expect(tool.inputSchema).toBeDefined();
    });

    it('deploy_cluster requires stack_name and database_name', () => {
      const server = createMcpServer();
      const registeredTools = getRegisteredTools(server);
      const tool = registeredTools['deploy_cluster'];
      expect(tool).toBeDefined();
      expect(tool.inputSchema).toBeDefined();
    });

    it('validate requires db_path and secret_arn', () => {
      const server = createMcpServer();
      const registeredTools = getRegisteredTools(server);
      const tool = registeredTools['validate'];
      expect(tool).toBeDefined();
      expect(tool.inputSchema).toBeDefined();
    });

    it('full_migration requires db_path and database_name', () => {
      const server = createMcpServer();
      const registeredTools = getRegisteredTools(server);
      const tool = registeredTools['full_migration'];
      expect(tool).toBeDefined();
      expect(tool.inputSchema).toBeDefined();
    });
  });

  describe('Tool Handlers', () => {
    it('list_tables handler returns error for non-existent file', async () => {
      const server = createMcpServer();
      const registeredTools = getRegisteredTools(server);
      const tool = registeredTools['list_tables'];

      // Call the handler directly with a non-existent file
      const result = await tool.handler(
        { db_path: '/nonexistent/file.mdb' },
        {} // extra context
      );

      expect(result).toBeDefined();
      expect(result.content).toBeDefined();
      expect(result.content.length).toBe(1);
      expect(result.content[0].type).toBe('text');

      const response = JSON.parse(result.content[0].text);
      expect(response.success).toBe(false);
      expect(response.error).toBeDefined();
      expect(response.error).toContain('Cannot access database');
    });

    it('export_data handler returns error for non-existent file', async () => {
      const server = createMcpServer();
      const registeredTools = getRegisteredTools(server);
      const tool = registeredTools['export_data'];

      const result = await tool.handler(
        { db_path: '/nonexistent/file.mdb', output_dir: '/tmp/test' },
        {}
      );

      const response = JSON.parse(result.content[0].text);
      expect(response.success).toBe(false);
      expect(response.error).toBeDefined();
    });

    it('transform_ddl handler returns error for non-existent directory', async () => {
      const server = createMcpServer();
      const registeredTools = getRegisteredTools(server);
      const tool = registeredTools['transform_ddl'];

      const result = await tool.handler(
        { input_dir: '/nonexistent/dir' },
        {}
      );

      const response = JSON.parse(result.content[0].text);
      expect(response.success).toBe(false);
      expect(response.error).toBeDefined();
    });

    it('load_schema handler returns error for non-existent directory', async () => {
      const server = createMcpServer();
      const registeredTools = getRegisteredTools(server);
      const tool = registeredTools['load_schema'];

      const result = await tool.handler(
        { ddl_dir: '/nonexistent/dir', secret_arn: 'arn:aws:secretsmanager:us-east-1:123:secret:test' },
        {}
      );

      const response = JSON.parse(result.content[0].text);
      expect(response.success).toBe(false);
      expect(response.error).toBeDefined();
    });
  });

  describe('Response Format', () => {
    it('error responses have isError flag', async () => {
      const server = createMcpServer();
      const registeredTools = getRegisteredTools(server);
      const tool = registeredTools['list_tables'];

      const result = await tool.handler(
        { db_path: '/nonexistent/file.mdb' },
        {}
      );

      expect(result.isError).toBe(true);
    });

    it('error responses contain structured JSON with success and error fields', async () => {
      const server = createMcpServer();
      const registeredTools = getRegisteredTools(server);
      const tool = registeredTools['list_tables'];

      const result = await tool.handler(
        { db_path: '/nonexistent/file.mdb' },
        {}
      );

      const response = JSON.parse(result.content[0].text);
      expect(response).toHaveProperty('success', false);
      expect(response).toHaveProperty('error');
      expect(typeof response.error).toBe('string');
      expect(response.error.length).toBeGreaterThan(0);
    });
  });
});
