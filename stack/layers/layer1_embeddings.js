const { Pool } = require('pg');
const openrouter = require('../openrouter');
require('dotenv').config();

const pool = new Pool({ connectionString: process.env.POSTGRES_URL });

async function setup() {
  await pool.query('CREATE EXTENSION IF NOT EXISTS vector');
  await pool.query(`
    CREATE TABLE IF NOT EXISTS claim_embeddings (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      session_id TEXT,
      argument_id TEXT,
      raw_text TEXT,
      embedding vector(1536),
      created_at TIMESTAMP DEFAULT NOW()
    )
  `);
}

async function embed(text) {
  const res = await openrouter.embeddings.create({
    model: 'openai/text-embedding-3-small',
    input: text
  });
  return res.data[0].embedding;
}

async function storeClaim(id, userId, sessionId, argumentId, text) {
  const embedding = await embed(text);
  await pool.query(
    `INSERT INTO claim_embeddings
     (id, user_id, session_id, argument_id, raw_text, embedding)
     VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (id) DO NOTHING`,
    [id, userId, sessionId, argumentId, text, JSON.stringify(embedding)]
  );
  return embedding;
}

async function findSimilar(text, userId, threshold = 0.85, limit = 5) {
  const embedding = await embed(text);
  const result = await pool.query(
    `SELECT id, raw_text, argument_id,
     1 - (embedding <=> $1::vector) AS similarity
     FROM claim_embeddings
     WHERE user_id = $2
     AND 1 - (embedding <=> $1::vector) > $3
     ORDER BY similarity DESC
     LIMIT $4`,
    [JSON.stringify(embedding), userId, threshold, limit]
  );
  return result.rows;
}

module.exports = { setup, storeClaim, findSimilar, embed };
