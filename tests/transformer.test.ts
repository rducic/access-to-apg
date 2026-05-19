import { describe, it, expect, beforeEach } from 'vitest';
import {
  Transformer,
  toSnakeCase,
  quoteIfReserved,
  mapDataType,
  RESERVED_WORDS,
  inferForeignKeysFromDDL,
} from '../src/transformer/index.js';

describe('toSnakeCase', () => {
  it('converts PascalCase to snake_case', () => {
    expect(toSnakeCase('OrderID')).toBe('order_id');
    expect(toSnakeCase('CustomerID')).toBe('customer_id');
    expect(toSnakeCase('OrderDate')).toBe('order_date');
    expect(toSnakeCase('ShipName')).toBe('ship_name');
  });

  it('converts camelCase to snake_case', () => {
    expect(toSnakeCase('orderDate')).toBe('order_date');
    expect(toSnakeCase('shipName')).toBe('ship_name');
  });

  it('handles consecutive uppercase letters (acronyms)', () => {
    expect(toSnakeCase('HTMLParser')).toBe('html_parser');
    expect(toSnakeCase('getHTTPResponse')).toBe('get_http_response');
  });

  it('handles already snake_case identifiers', () => {
    expect(toSnakeCase('order_id')).toBe('order_id');
    expect(toSnakeCase('customer_name')).toBe('customer_name');
  });

  it('handles single word identifiers', () => {
    expect(toSnakeCase('Orders')).toBe('orders');
    expect(toSnakeCase('id')).toBe('id');
  });

  it('removes surrounding quotes', () => {
    expect(toSnakeCase('"OrderID"')).toBe('order_id');
    expect(toSnakeCase('"ShipName"')).toBe('ship_name');
  });

  it('replaces spaces with underscores', () => {
    expect(toSnakeCase('Order Details')).toBe('order_details');
    expect(toSnakeCase('My Table Name')).toBe('my_table_name');
  });

  it('collapses multiple underscores', () => {
    expect(toSnakeCase('Order__Details')).toBe('order_details');
  });
});

describe('quoteIfReserved', () => {
  it('quotes PostgreSQL reserved words', () => {
    expect(quoteIfReserved('user')).toBe('"user"');
    expect(quoteIfReserved('order')).toBe('"order"');
    expect(quoteIfReserved('group')).toBe('"group"');
    expect(quoteIfReserved('table')).toBe('"table"');
    expect(quoteIfReserved('column')).toBe('"column"');
  });

  it('does not quote non-reserved words', () => {
    expect(quoteIfReserved('customers')).toBe('customers');
    expect(quoteIfReserved('orders')).toBe('orders');
    expect(quoteIfReserved('product_name')).toBe('product_name');
  });

  it('is case-insensitive for reserved word detection', () => {
    expect(quoteIfReserved('User')).toBe('"User"');
    expect(quoteIfReserved('ORDER')).toBe('"ORDER"');
  });
});

describe('mapDataType', () => {
  it('maps COUNTER to SERIAL', () => {
    expect(mapDataType('COUNTER')).toBe('SERIAL');
    expect(mapDataType('counter')).toBe('SERIAL');
  });

  it('maps DATETIME to TIMESTAMP', () => {
    expect(mapDataType('DATETIME')).toBe('TIMESTAMP');
    expect(mapDataType('datetime')).toBe('TIMESTAMP');
  });

  it('maps Long Integer to INTEGER', () => {
    expect(mapDataType('Long Integer')).toBe('INTEGER');
    expect(mapDataType('long integer')).toBe('INTEGER');
  });

  it('maps Currency to NUMERIC(19,4)', () => {
    expect(mapDataType('Currency')).toBe('NUMERIC(19,4)');
  });

  it('maps Yes/No to BOOLEAN', () => {
    expect(mapDataType('Yes/No')).toBe('BOOLEAN');
  });

  it('maps Memo to TEXT', () => {
    expect(mapDataType('Memo')).toBe('TEXT');
  });

  it('maps OLE Object to BYTEA', () => {
    expect(mapDataType('OLE Object')).toBe('BYTEA');
  });

  it('preserves VARCHAR(n) as-is', () => {
    expect(mapDataType('VARCHAR(5)')).toBe('VARCHAR(5)');
    expect(mapDataType('VARCHAR(255)')).toBe('VARCHAR(255)');
  });

  it('converts TEXT(n) to VARCHAR(n)', () => {
    expect(mapDataType('TEXT(50)')).toBe('VARCHAR(50)');
    expect(mapDataType('text(100)')).toBe('VARCHAR(100)');
  });

  it('preserves NUMERIC with precision', () => {
    expect(mapDataType('NUMERIC(10,2)')).toBe('NUMERIC(10,2)');
    expect(mapDataType('DECIMAL(8,4)')).toBe('DECIMAL(8,4)');
  });

  it('maps ReplicationID to UUID', () => {
    expect(mapDataType('ReplicationID')).toBe('UUID');
  });

  it('returns uppercase for unknown types', () => {
    expect(mapDataType('BIGINT')).toBe('BIGINT');
    expect(mapDataType('integer')).toBe('INTEGER');
  });
});

describe('Transformer', () => {
  let transformer: Transformer;

  beforeEach(() => {
    transformer = new Transformer();
  });

  describe('transformDDL', () => {
    it('transforms the sample Orders table from task spec', () => {
      const input = `CREATE TABLE "Orders" (
  "OrderID" COUNTER,
  "CustomerID" VARCHAR(5),
  "OrderDate" DATETIME,
  "ShipName" VARCHAR(40)
);`;

      const result = transformer.transformDDL(input);

      expect(result).toContain('CREATE SCHEMA IF NOT EXISTS access_migration;');
      expect(result).toContain('CREATE TABLE IF NOT EXISTS orders (');
      expect(result).toContain('order_id SERIAL PRIMARY KEY');
      expect(result).toContain('customer_id VARCHAR(5)');
      expect(result).toContain('order_date TIMESTAMP');
      expect(result).toContain('ship_name VARCHAR(40)');
      expect(result).toContain("COMMENT ON TABLE orders IS 'Migrated from Access table: Orders';");
    });

    it('adds IF NOT EXISTS to CREATE TABLE', () => {
      const input = `CREATE TABLE "Products" (
  "ProductID" COUNTER,
  "ProductName" VARCHAR(40)
);`;

      const result = transformer.transformDDL(input);

      expect(result).toContain('CREATE TABLE IF NOT EXISTS products (');
      expect(result).not.toMatch(/CREATE TABLE products/);
    });

    it('converts identifiers to lowercase snake_case', () => {
      const input = `CREATE TABLE "OrderDetails" (
  "OrderDetailID" COUNTER,
  "UnitPrice" DOUBLE PRECISION,
  "QuantityPerUnit" VARCHAR(20)
);`;

      const result = transformer.transformDDL(input);

      expect(result).toContain('CREATE TABLE IF NOT EXISTS order_details (');
      expect(result).toContain('order_detail_id SERIAL PRIMARY KEY');
      expect(result).toContain('unit_price DOUBLE PRECISION');
      expect(result).toContain('quantity_per_unit VARCHAR(20)');
    });

    it('quotes reserved words used as table names', () => {
      const input = `CREATE TABLE "User" (
  "UserID" COUNTER,
  "UserName" VARCHAR(50)
);`;

      const result = transformer.transformDDL(input);

      // "user" is a reserved word, so it should be quoted
      expect(result).toContain('CREATE TABLE IF NOT EXISTS "user" (');
      expect(result).toContain('COMMENT ON TABLE "user"');
    });

    it('quotes reserved words used as column names', () => {
      const input = `CREATE TABLE "Settings" (
  "Key" VARCHAR(50),
  "Value" VARCHAR(255)
);`;

      const result = transformer.transformDDL(input);

      expect(result).toContain('"key" VARCHAR(50)');
    });

    it('converts COUNTER type to SERIAL PRIMARY KEY', () => {
      const input = `CREATE TABLE "Categories" (
  "CategoryID" COUNTER,
  "CategoryName" VARCHAR(15)
);`;

      const result = transformer.transformDDL(input);

      expect(result).toContain('category_id SERIAL PRIMARY KEY');
    });

    it('converts DATETIME to TIMESTAMP', () => {
      const input = `CREATE TABLE "Events" (
  "EventID" COUNTER,
  "StartDate" DATETIME,
  "EndDate" DATETIME
);`;

      const result = transformer.transformDDL(input);

      expect(result).toContain('start_date TIMESTAMP');
      expect(result).toContain('end_date TIMESTAMP');
    });

    it('preserves NOT NULL constraints', () => {
      const input = `CREATE TABLE "Employees" (
  "EmployeeID" COUNTER,
  "LastName" VARCHAR(20) NOT NULL,
  "FirstName" VARCHAR(10) NOT NULL
);`;

      const result = transformer.transformDDL(input);

      expect(result).toContain('last_name VARCHAR(20) NOT NULL');
      expect(result).toContain('first_name VARCHAR(10) NOT NULL');
    });

    it('adds schema creation prefix', () => {
      const input = `CREATE TABLE "Test" (
  "ID" COUNTER
);`;

      const result = transformer.transformDDL(input);

      expect(result.startsWith('CREATE SCHEMA IF NOT EXISTS access_migration;')).toBe(true);
    });

    it('generates COMMENT ON TABLE with original name', () => {
      const input = `CREATE TABLE "OrderDetails" (
  "ID" COUNTER
);`;

      const result = transformer.transformDDL(input);

      expect(result).toContain(
        "COMMENT ON TABLE order_details IS 'Migrated from Access table: OrderDetails';"
      );
    });

    it('handles multiple CREATE TABLE statements', () => {
      const input = `CREATE TABLE "Customers" (
  "CustomerID" VARCHAR(5),
  "CompanyName" VARCHAR(40)
);

CREATE TABLE "Orders" (
  "OrderID" COUNTER,
  "CustomerID" VARCHAR(5)
);`;

      const result = transformer.transformDDL(input);

      expect(result).toContain('CREATE TABLE IF NOT EXISTS customers (');
      expect(result).toContain('CREATE TABLE IF NOT EXISTS orders (');
      expect(result).toContain("COMMENT ON TABLE customers IS 'Migrated from Access table: Customers';");
      expect(result).toContain("COMMENT ON TABLE orders IS 'Migrated from Access table: Orders';");
    });

    it('handles empty DDL input', () => {
      const result = transformer.transformDDL('');

      expect(result).toContain('CREATE SCHEMA IF NOT EXISTS access_migration;');
      // Should not contain any CREATE TABLE
      expect(result).not.toContain('CREATE TABLE IF NOT EXISTS');
    });

    it('handles DDL with no CREATE TABLE statements', () => {
      const result = transformer.transformDDL('-- just a comment\nSELECT 1;');

      expect(result).toContain('CREATE SCHEMA IF NOT EXISTS access_migration;');
      expect(result).not.toContain('CREATE TABLE IF NOT EXISTS');
    });

    it('handles DEFAULT clauses', () => {
      const input = `CREATE TABLE "Config" (
  "ID" COUNTER,
  "Active" BOOLEAN DEFAULT true,
  "Label" VARCHAR(50) DEFAULT 'unknown'
);`;

      const result = transformer.transformDDL(input);

      expect(result).toContain("active BOOLEAN DEFAULT true");
      expect(result).toContain("label VARCHAR(50) DEFAULT 'unknown'");
    });

    it('maps various Access types correctly', () => {
      const input = `CREATE TABLE "AllTypes" (
  "ID" COUNTER,
  "Price" Currency,
  "Notes" Memo,
  "Photo" OLE Object,
  "IsActive" Yes/No,
  "Amount" Double
);`;

      const result = transformer.transformDDL(input);

      expect(result).toContain('id SERIAL PRIMARY KEY');
      expect(result).toContain('price NUMERIC(19,4)');
      expect(result).toContain('notes TEXT');
      expect(result).toContain('photo BYTEA');
      expect(result).toContain('is_active BOOLEAN');
      expect(result).toContain('amount DOUBLE');
    });
  });

  describe('inferForeignKeys', () => {
    it('infers foreign keys from column naming conventions', () => {
      const allDDL = new Map<string, string>();
      allDDL.set(
        'Customers',
        'CREATE TABLE "Customers" (\n  "CustomerID" COUNTER\n);'
      );
      allDDL.set(
        'Orders',
        'CREATE TABLE "Orders" (\n  "OrderID" COUNTER,\n  "CustomerID" VARCHAR(5)\n);'
      );

      const result = transformer.inferForeignKeys(allDDL);

      expect(result.length).toBeGreaterThan(0);
      expect(result[0]).toContain('FOREIGN KEY');
      expect(result[0]).toContain('REFERENCES');
    });

    it('returns empty array when no foreign keys can be inferred', () => {
      const allDDL = new Map<string, string>();
      allDDL.set(
        'Standalone',
        'CREATE TABLE "Standalone" (\n  "ID" COUNTER,\n  "Name" VARCHAR(50)\n);'
      );

      const result = transformer.inferForeignKeys(allDDL);

      expect(result).toEqual([]);
    });
  });

  describe('generateLoadOrder', () => {
    it('returns tables with no dependencies first', () => {
      const tables = ['orders', 'customers', 'products'];
      const foreignKeys = [
        {
          sourceTable: 'orders',
          sourceColumn: 'customer_id',
          targetTable: 'customers',
          targetColumn: 'customer_id',
        },
      ];

      const result = transformer.generateLoadOrder(tables, foreignKeys);

      const customersIdx = result.indexOf('customers');
      const ordersIdx = result.indexOf('orders');
      expect(customersIdx).toBeLessThan(ordersIdx);
    });

    it('handles multiple dependencies', () => {
      const tables = ['order_details', 'orders', 'products', 'customers'];
      const foreignKeys = [
        {
          sourceTable: 'orders',
          sourceColumn: 'customer_id',
          targetTable: 'customers',
          targetColumn: 'customer_id',
        },
        {
          sourceTable: 'order_details',
          sourceColumn: 'order_id',
          targetTable: 'orders',
          targetColumn: 'order_id',
        },
        {
          sourceTable: 'order_details',
          sourceColumn: 'product_id',
          targetTable: 'products',
          targetColumn: 'product_id',
        },
      ];

      const result = transformer.generateLoadOrder(tables, foreignKeys);

      const customersIdx = result.indexOf('customers');
      const productsIdx = result.indexOf('products');
      const ordersIdx = result.indexOf('orders');
      const detailsIdx = result.indexOf('order_details');

      expect(customersIdx).toBeLessThan(ordersIdx);
      expect(ordersIdx).toBeLessThan(detailsIdx);
      expect(productsIdx).toBeLessThan(detailsIdx);
    });

    it('handles tables with no foreign keys', () => {
      const tables = ['alpha', 'beta', 'gamma'];
      const foreignKeys: ForeignKey[] = [];

      const result = transformer.generateLoadOrder(tables, foreignKeys);

      expect(result).toHaveLength(3);
      expect(result).toContain('alpha');
      expect(result).toContain('beta');
      expect(result).toContain('gamma');
    });

    it('handles circular dependencies gracefully', () => {
      const tables = ['a', 'b'];
      const foreignKeys = [
        { sourceTable: 'a', sourceColumn: 'b_id', targetTable: 'b', targetColumn: 'id' },
        { sourceTable: 'b', sourceColumn: 'a_id', targetTable: 'a', targetColumn: 'id' },
      ];

      const result = transformer.generateLoadOrder(tables, foreignKeys);

      // Should still return all tables even with cycles
      expect(result).toHaveLength(2);
      expect(result).toContain('a');
      expect(result).toContain('b');
    });
  });
});

describe('inferForeignKeysFromDDL', () => {
  it('detects foreign key from column name matching table name + ID', () => {
    const allDDL = new Map<string, string>();
    allDDL.set(
      'Customers',
      'CREATE TABLE "Customers" (\n  "CustomerID" COUNTER,\n  "Name" VARCHAR(50)\n);'
    );
    allDDL.set(
      'Orders',
      'CREATE TABLE "Orders" (\n  "OrderID" COUNTER,\n  "CustomerID" VARCHAR(5)\n);'
    );

    const result = inferForeignKeysFromDDL(allDDL);

    expect(result.length).toBeGreaterThan(0);
    const fk = result.find(
      (f) => f.sourceTable === 'orders' && f.sourceColumn === 'customer_id'
    );
    expect(fk).toBeDefined();
    expect(fk!.targetTable).toBe('customers');
  });

  it('does not create self-referencing foreign keys', () => {
    const allDDL = new Map<string, string>();
    allDDL.set(
      'Customers',
      'CREATE TABLE "Customers" (\n  "CustomerID" COUNTER,\n  "Name" VARCHAR(50)\n);'
    );

    const result = inferForeignKeysFromDDL(allDDL);

    // CustomerID in Customers table should not create a self-reference
    const selfRef = result.find(
      (f) => f.sourceTable === 'customers' && f.targetTable === 'customers'
    );
    expect(selfRef).toBeUndefined();
  });
});
