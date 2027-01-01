'use strict';
// Removes the sample orders and stock. Keeps categories, machines and employees.
// Stop the app first, then run:  node start-fresh.js --yes
const { getDb, DB_PATH } = require('./src/db');

if (!process.argv.includes('--yes')) {
  console.log('This deletes ALL orders, stock items and history. To continue: node start-fresh.js --yes');
  process.exit(0);
}

const db = getDb();
const backup = DB_PATH.replace(/\.db$/, `-backup-${Date.now()}.db`);
db.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`);

db.exec('BEGIN');
db.exec(`
  DELETE FROM progress_logs;
  DELETE FROM order_steps;
  DELETE FROM assembly_requirements;
  UPDATE machines SET order_id = NULL, employee_id = NULL, current_task = '', progress_pct = 0,
    status = 'Idle', delay_reason = '', delay_notes = '', target_date = NULL,
    pieces_done = NULL, pieces_total = NULL, employee_text = '', order_text = '';
  DELETE FROM work_orders;
  DELETE FROM stock_movements;
  DELETE FROM item_variants;
  DELETE FROM inventory_items;
`);
db.exec('COMMIT');
console.log('Done. Backup of the old data:', backup);
