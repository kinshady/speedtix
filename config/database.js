// MySQL connection pool (settings come from the .env file)
require('dotenv').config();
const mysql = require('mysql2/promise');

const pool = mysql.createPool({
  host: process.env.DB_HOST || 'localhost',
  port: Number(process.env.DB_PORT) || 3306,
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'eventhub',
  // TiDB Cloud and many managed MySQL providers require TLS. Set DB_SSL=true.
  ssl: String(process.env.DB_SSL || '').toLowerCase() === 'true' ? { minVersion: 'TLSv1.2' } : undefined,
  waitForConnections: true,
  connectionLimit: 10,
  dateStrings: true,     // DATE/TIME/TIMESTAMP columns come back as plain strings
  decimalNumbers: true   // DECIMAL columns come back as JS numbers
});

module.exports = pool;
