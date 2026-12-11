/**
 * Wait until the ephemeral mongod answers, initiate replica set rs0, and
 * return only once it is the writable primary.
 *
 * Used by scripts/with-test-mongo.sh. The server tarball does not ship
 * mongosh. The driver is the one the suites already import.
 *
 * Usage: bun scripts/test-mongo-init.mjs <port>
 */
import { MongoClient } from 'mongodb';

const port = process.argv[2];
if (!port) {
  console.error('usage: bun scripts/test-mongo-init.mjs <port>');
  process.exit(2);
}

const host = `127.0.0.1:${port}`;
const client = new MongoClient(`mongodb://${host}/?directConnection=true`, {
  serverSelectionTimeoutMS: 1000,
});

const deadline = Date.now() + 20_000;
let connected = false;
while (Date.now() < deadline) {
  try {
    await client.connect();
    await client.db('admin').command({ ping: 1 });
    connected = true;
    break;
  } catch {
    await new Promise((r) => setTimeout(r, 200));
  }
}
if (!connected) {
  console.error(`mongod did not answer on ${host}`);
  process.exit(1);
}

let hello = await client.db('admin').command({ hello: 1 });
if (!hello.setName) {
  await client.db('admin').command({
    replSetInitiate: { _id: 'rs0', members: [{ _id: 0, host }] },
  });
}

while (Date.now() < deadline) {
  hello = await client.db('admin').command({ hello: 1 });
  if (hello.isWritablePrimary) {
    await client.close();
    process.exit(0);
  }
  await new Promise((r) => setTimeout(r, 200));
}

console.error(`replica set rs0 on ${host} did not elect a primary`);
process.exit(1);
