// datastore-isolation P0b — create the two role users on FIRST initialization.
//
// The official mongo image runs this (with mongosh, as the root user created
// from MONGO_INITDB_ROOT_USERNAME/PASSWORD) only when the data volume is empty.
// For an EXISTING deployment use scripts/security/mongo-create-users.sh instead.
//
// Model (decided 2026-10-14, Pablo): two users by ROLE, not per service —
//   - MONGO_RW_USER  (default teros_rw): readWrite and dbAdmin on `teros` (migrations set
//     collection validators), readWrite on the Station database → backend, Station
//   - MONGO_RO_USER  (default teros_ro): read only on both → ops / reporting
// No per-MCA credentials: after the P1b/P1c migrations no MCA connects to Mongo.
//
// Users are created in `admin` (authSource=admin in the backend URI).
const dbName = process.env.MONGO_INITDB_DATABASE || 'teros';
const stationDbName = process.env.MONGO_STATION_DATABASE || 'agentapps';
const users = [
  {
    user: process.env.MONGO_RW_USER || 'teros_rw',
    pwd: process.env.MONGO_RW_PASSWORD,
    roles: [{ role: 'readWrite', db: dbName }, { role: 'dbAdmin', db: dbName }, { role: 'readWrite', db: stationDbName }],
  },
  {
    user: process.env.MONGO_RO_USER || 'teros_ro',
    pwd: process.env.MONGO_RO_PASSWORD,
    roles: [{ role: 'read', db: dbName }, { role: 'read', db: stationDbName }],
  },
];
const admin = db.getSiblingDB('admin');
for (const u of users) {
  if (!u.pwd) throw new Error(`[mongo-init] missing password for ${u.user}`);
  const said = u.roles.map((r) => `${r.role} on ${r.db}`).join(', ');
  if (admin.getUser(u.user)) {
    admin.grantRolesToUser(u.user, u.roles);
    print(`[mongo-init] user ${u.user} already exists — granted ${said}`);
    continue;
  }
  admin.createUser({ user: u.user, pwd: u.pwd, roles: u.roles });
  print(`[mongo-init] created ${u.user} (${said})`);
}
