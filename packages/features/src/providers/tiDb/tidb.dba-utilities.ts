import { makeMysqlDbaUtilities } from '../mysql/mysql.dba-utilities.js';

// MySQL-shaped, except that TiDB has no status table with figures in it: pool
// and system read PROCESSLIST and TiDB's own variables instead.
export const tiDbDbaUtilities = makeMysqlDbaUtilities({
  id: 'tidb',
  label: 'TiDB',
  mode: 'estimated',
  statusTable: 'information_schema.global_status',
  tidb: true,
});
