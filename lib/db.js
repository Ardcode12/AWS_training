const { MongoClient } = require('mongodb');

const DEFAULT_DB_NAME = process.env.MONGODB_DB || 'aws_saa_c03';

let testDbOverride = null;
let indexesEnsured = false;

/**
 * Allows unit tests to inject an in-memory/mock DB implementation.
 * @param {object|null} db
 */
function setDbForTesting(db) {
  testDbOverride = db;
  indexesEnsured = false;
}

async function ensureIndexes(db) {
  if (indexesEnsured) return;
  await Promise.all([
    db.collection('users').createIndex({ id: 1 }, { unique: true }),
    db.collection('users').createIndex({ email: 1 }, { unique: true }),
    db.collection('attempts').createIndex({ id: 1 }, { unique: true }),
    db.collection('attempts').createIndex({ userId: 1, test: 1, status: 1 }),
    db.collection('attempts').createIndex({ submittedAt: -1 }),
  ]);
  indexesEnsured = true;
}

/**
 * Returns a cached MongoDB database handle suitable for Vercel Serverless Functions.
 */
async function getDb() {
  if (testDbOverride) return testDbOverride;

  const uri = process.env.MONGODB_URI;
  if (!uri) {
    const err = new Error('Server configuration error: MONGODB_URI environment variable is not set.');
    err.status = 500;
    throw err;
  }

  if (!globalThis._mongoClientPromise) {
    const client = new MongoClient(uri, {
      maxPoolSize: 10,
      serverSelectionTimeoutMS: 8000,
    });
    globalThis._mongoClientPromise = client.connect().catch((err) => {
      globalThis._mongoClientPromise = null;
      throw err;
    });
  }

  const client = await globalThis._mongoClientPromise;
  const db = client.db(DEFAULT_DB_NAME);
  await ensureIndexes(db);
  return db;
}

module.exports = { getDb, setDbForTesting };
