# Logos — Join39 App + Full Memory Stack
# Using OpenRouter as the LLM provider
# Reference: https://join39.org/developer

## GOAL
Build two things:
1. The Logos memory stack (five layers, always running)
2. The Join39 App endpoint (stateless adapter that queries the stack)

OpenRouter is used for all LLM calls throughout both services.
OpenRouter docs: https://openrouter.ai/docs
OpenRouter is OpenAI-compatible, so the SDK is the same.

---

## PROJECT STRUCTURE

logos/
  stack/          <- Logos memory infrastructure (five layers)
    server.js
    layers/
      layer1_embeddings.js
      layer2_graphs.js
      layer3_fol.js
      layer4_temporal.js
      layer5_markdown.js
    package.json
    .env

  app/            <- Join39 App endpoint (stateless, calls the stack)
    server.js
    package.json
    .env

---

## STACK SETUP

### Install dependencies

cd logos/stack
npm init -y
npm install express dotenv openai neo4j-driver redis pg pgvector axios

### stack/.env

OPENROUTER_API_KEY=your_openrouter_key_here
OPENROUTER_BASE_URL=https://openrouter.ai/api/v1
OPENROUTER_MODEL=anthropic/claude-opus-4

NEO4J_URI=bolt://localhost:7687
NEO4J_USER=neo4j
NEO4J_PASSWORD=your_password

REDIS_URL=redis://localhost:6379

POSTGRES_URL=postgresql://localhost:5432/logos

MARKDOWN_OUTPUT_DIR=./markdown
PORT=4000

### OpenRouter client (used across all layers)

Create stack/openrouter.js:

const OpenAI = require('openai');

const client = new OpenAI({
  apiKey: process.env.OPENROUTER_API_KEY,
  baseURL: process.env.OPENROUTER_BASE_URL,
  defaultHeaders: {
    'HTTP-Referer': 'https://logos.articulate.ai',
    'X-Title': 'Logos Argument Analyzer'
  }
});

module.exports = client;

---

## LAYER 1 — Embeddings (pgvector)

Create stack/layers/layer1_embeddings.js:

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

---

## LAYER 2 — Argument Graphs + Belief Propagation (Neo4j)

Create stack/layers/layer2_graphs.js:

const neo4j = require('neo4j-driver');
require('dotenv').config();

const driver = neo4j.driver(
  process.env.NEO4J_URI,
  neo4j.auth.basic(process.env.NEO4J_USER, process.env.NEO4J_PASSWORD)
);

async function storeArgumentGraph(argumentId, userId, sessionId, premises, conclusion, folPredicates) {
  const session = driver.session();
  try {
    // Create argument node
    await session.run(
      `MERGE (a:Argument {id: $argumentId})
       SET a.userId = $userId, a.sessionId = $sessionId,
           a.createdAt = datetime(), a.utilityScore = 1.0`,
      { argumentId, userId, sessionId }
    );

    // Create claim nodes for each premise with default confidence
    for (const [i, premise] of premises.entries()) {
      const claimId = `${argumentId}_p${i}`;
      await session.run(
        `MERGE (c:Claim {id: $claimId})
         SET c.text = $text, c.type = 'premise',
             c.confidenceScore = 1.0, c.utilityScore = 1.0,
             c.userId = $userId
         WITH c
         MATCH (a:Argument {id: $argumentId})
         MERGE (a)-[:HAS_PREMISE]->(c)`,
        { claimId, text: premise, argumentId, userId }
      );
    }

    // Create conclusion node
    const conclusionId = `${argumentId}_conclusion`;
    await session.run(
      `MERGE (c:Claim {id: $claimId})
       SET c.text = $text, c.type = 'conclusion',
           c.confidenceScore = 1.0, c.utilityScore = 1.0,
           c.userId = $userId
       WITH c
       MATCH (a:Argument {id: $argumentId})
       MERGE (a)-[:HAS_CONCLUSION]->(c)`,
      { claimId: conclusionId, text: conclusion, argumentId, userId }
    );

    // Store FOL predicates as edge properties
    for (const predicate of folPredicates) {
      await session.run(
        `MATCH (a:Argument {id: $argumentId})
         SET a.folPredicates = coalesce(a.folPredicates, []) + [$predicate]`,
        { argumentId, predicate }
      );
    }

  } finally {
    await session.close();
  }
}

async function propagateBeliefs(argumentId, weakPremiseText) {
  const session = driver.session();
  try {
    // Reduce confidence of weak premise
    await session.run(
      `MATCH (c:Claim {text: $text})
       WHERE c.type = 'premise'
       SET c.confidenceScore = 0.3`,
      { text: weakPremiseText }
    );

    // Propagate reduced confidence to conclusion
    await session.run(
      `MATCH (a:Argument {id: $argumentId})-[:HAS_PREMISE]->(p:Claim)
       WITH a, min(p.confidenceScore) AS weakest
       MATCH (a)-[:HAS_CONCLUSION]->(c:Claim)
       SET c.confidenceScore = weakest`,
      { argumentId }
    );

    // Return final conclusion confidence
    const result = await session.run(
      `MATCH (a:Argument {id: $argumentId})-[:HAS_CONCLUSION]->(c:Claim)
       RETURN c.confidenceScore AS score`,
      { argumentId }
    );
    return result.records[0]?.get('score') ?? 1.0;

  } finally {
    await session.close();
  }
}

async function linkRepeatedClaims(userId, newClaimId, similarClaimIds) {
  const session = driver.session();
  try {
    for (const priorId of similarClaimIds) {
      await session.run(
        `MATCH (a:Claim {id: $newId}), (b:Claim {id: $priorId})
         MERGE (a)-[:REPEATS]->(b)`,
        { newId: newClaimId, priorId }
      );
    }
  } finally {
    await session.close();
  }
}

module.exports = { storeArgumentGraph, propagateBeliefs, linkRepeatedClaims };

---

## LAYER 3 — FOL + Constraint Checking

Create stack/layers/layer3_fol.js:

const openrouter = require('../openrouter');
require('dotenv').config();

async function generateFOL(premises, conclusion, fallacies) {
  const prompt = `Given these argument components, generate First-Order Logic predicates.
Return ONLY a JSON array of strings, no explanation.

Premises: ${JSON.stringify(premises)}
Conclusion: ${conclusion}
Fallacies: ${JSON.stringify(fallacies)}

Generate predicates using these forms:
Supports(premise_N, conclusion)
Contradicts(claim_A, claim_B)
Instantiates(claim_id, FallacyType.X)
Qualifies(premise_B, premise_A)`;

  const res = await openrouter.chat.completions.create({
    model: process.env.OPENROUTER_MODEL,
    max_tokens: 300,
    messages: [{ role: 'user', content: prompt }]
  });

  return JSON.parse(res.choices[0].message.content);
}

function checkConstraints(folPredicates) {
  const violations = [];

  const supports = folPredicates
    .filter(p => p.startsWith('Supports'))
    .map(p => p.match(/Supports\((.+),\s*(.+)\)/))
    .filter(Boolean)
    .map(m => ({ from: m[1].trim(), to: m[2].trim() }));

  const contradicts = folPredicates
    .filter(p => p.startsWith('Contradicts'))
    .map(p => p.match(/Contradicts\((.+),\s*(.+)\)/))
    .filter(Boolean)
    .map(m => ({ a: m[1].trim(), b: m[2].trim() }));

  // If A supports B and B contradicts C, flag A-C tension
  for (const s of supports) {
    for (const c of contradicts) {
      if (s.to === c.a || s.to === c.b) {
        violations.push({
          type: 'TENSION',
          description: `${s.from} supports a claim that contradicts another claim`,
          claims: [s.from, c.a, c.b]
        });
      }
    }
  }

  return violations;
}

module.exports = { generateFOL, checkConstraints };

---

## LAYER 4 — Temporal Belief State (Redis)

Create stack/layers/layer4_temporal.js:

const redis = require('redis');
require('dotenv').config();

const redisClient = redis.createClient({ url: process.env.REDIS_URL });
redisClient.connect();

const STABILITY_ALPHA = 0.3;

async function getBeliefState(userId, topic) {
  const key = `belief:${userId}:${topic}`;
  const raw = await redisClient.get(key);
  return raw ? JSON.parse(raw) : {
    position: 'uncertain',
    confidence: 0.5,
    sessionCount: 0,
    history: []
  };
}

async function updateBeliefState(userId, topic, newObservation, userConsistency) {
  const current = await getBeliefState(userId, topic);

  // Kalman-style weighted update
  // More consistent users get lower alpha (slower to update)
  const alpha = userConsistency > 0.8
    ? STABILITY_ALPHA
    : STABILITY_ALPHA * 1.5;

  const isContradiction =
    current.position !== 'uncertain' &&
    current.position !== newObservation.position;

  const updated = {
    position: newObservation.position,
    confidence: alpha * newObservation.confidence +
                (1 - alpha) * current.confidence,
    sessionCount: current.sessionCount + 1,
    uncertaintyFlag: isContradiction && userConsistency > 0.8,
    history: [
      ...current.history.slice(-9),
      {
        position: newObservation.position,
        confidence: newObservation.confidence,
        timestamp: new Date().toISOString()
      }
    ]
  };

  const key = `belief:${userId}:${topic}`;
  await redisClient.set(key, JSON.stringify(updated));
  return { updated, isContradiction };
}

async function getUserConsistency(userId) {
  // Returns 0-1 score based on how stable the user's positions have been
  const keys = await redisClient.keys(`belief:${userId}:*`);
  if (keys.length === 0) return 0.5;

  let totalFlips = 0;
  let totalSessions = 0;

  for (const key of keys) {
    const state = JSON.parse(await redisClient.get(key));
    const history = state.history;
    totalSessions += history.length;
    for (let i = 1; i < history.length; i++) {
      if (history[i].position !== history[i-1].position) totalFlips++;
    }
  }

  return totalSessions > 1
    ? 1 - (totalFlips / (totalSessions - 1))
    : 0.5;
}

module.exports = { getBeliefState, updateBeliefState, getUserConsistency };

---

## LAYER 5 — Markdown Interpretability

Create stack/layers/layer5_markdown.js:

const fs = require('fs').promises;
const path = require('path');
const openrouter = require('../openrouter');
require('dotenv').config();

const OUTPUT_DIR = process.env.MARKDOWN_OUTPUT_DIR || './markdown';

async function ensureDir(userId) {
  const dir = path.join(OUTPUT_DIR, userId);
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

async function generateSessionFile(userId, sessionId, argumentData, beliefUpdate, violations) {
  const dir = await ensureDir(userId);

  const prompt = `Convert this structured argument analysis into a readable markdown summary.
Write in plain English. Do not use jargon. Be concise.

Argument data: ${JSON.stringify(argumentData)}
Belief update: ${JSON.stringify(beliefUpdate)}
Constraint violations: ${JSON.stringify(violations)}

Format:
## Session ${sessionId}
**Argument:** (one sentence summary)
**Premises:** (bullet list in plain language)
**Conclusion:** (one sentence)
**Reasoning quality:** (qualitative: strong / moderate / weak, with one sentence explanation)
**Fallacies detected:** (plain language description or "none")
**Logical tensions:** (plain language or "none")
**Belief update:** (plain language note on whether this contradicts prior sessions)`;

  const res = await openrouter.chat.completions.create({
    model: process.env.OPENROUTER_MODEL,
    max_tokens: 400,
    messages: [{ role: 'user', content: prompt }]
  });

  const content = res.choices[0].message.content;
  await fs.writeFile(path.join(dir, `sessions_${sessionId}.md`), content);
  return content;
}

async function updateProfileFile(userId, allBeliefStates, recurringFallacies) {
  const dir = await ensureDir(userId);

  const prompt = `Write a plain-language reasoning profile for a student based on this data.
Be direct and constructive. Under 150 words.

Belief states across topics: ${JSON.stringify(allBeliefStates)}
Recurring fallacies: ${JSON.stringify(recurringFallacies)}

Format:
## Reasoning Profile
**Style:** (one sentence)
**Recurring patterns:** (bullet list, plain language)
**Belief evolution:** (one sentence on how views have changed)
**Areas to develop:** (bullet list)`;

  const res = await openrouter.chat.completions.create({
    model: process.env.OPENROUTER_MODEL,
    max_tokens: 300,
    messages: [{ role: 'user', content: prompt }]
  });

  const content = res.choices[0].message.content;
  await fs.writeFile(path.join(dir, 'profile.md'), content);
  return content;
}

async function updatePatternsFile(userId, crossSessionPatterns) {
  const dir = await ensureDir(userId);

  const content = `## Reasoning Patterns

${crossSessionPatterns.map(p =>
  `### ${p.fallacyType} (appears in ${p.count} sessions)\n${p.description}\n`
).join('\n')}

*Last updated: ${new Date().toISOString()}*`;

  await fs.writeFile(path.join(dir, 'patterns.md'), content);
  return content;
}

module.exports = { generateSessionFile, updateProfileFile, updatePatternsFile };

---

## STACK MAIN SERVER

Create stack/server.js:

const express = require('express');
const { v4: uuid } = require('uuid');
require('dotenv').config();

const openrouter = require('./openrouter');
const L1 = require('./layers/layer1_embeddings');
const L2 = require('./layers/layer2_graphs');
const L3 = require('./layers/layer3_fol');
const L4 = require('./layers/layer4_temporal');
const L5 = require('./layers/layer5_markdown');

const app = express();
app.use(express.json());

const DECOMPOSE_PROMPT = `You are a formal logic analyzer.
Return ONLY valid JSON, no markdown, no explanation.

{
  "premises": ["string"],
  "conclusion": "string",
  "connectives": ["string"],
  "fallacies": [{ "type": "string", "claim": "string" }],
  "validity_score": 0.0 to 1.0,
  "weakest_premise": "string or null",
  "topic": "string (one or two words summarizing the argument subject)"
}`;

app.get('/health', (req, res) => res.json({ status: 'ok' }));

app.post('/analyze', async (req, res) => {
  const { argument, user_id, session_id } = req.body;
  if (!argument) return res.status(400).json({ error: 'argument required' });

  const userId = user_id || 'anonymous';
  const sessionId = session_id || uuid();
  const argumentId = uuid();

  try {
    // Decompose argument via OpenRouter
    const decomp = await openrouter.chat.completions.create({
      model: process.env.OPENROUTER_MODEL,
      max_tokens: 500,
      messages: [
        { role: 'system', content: DECOMPOSE_PROMPT },
        { role: 'user', content: `Analyze: "${argument}"` }
      ]
    });

    const parsed = JSON.parse(decomp.choices[0].message.content);

    // Layer 1: store embeddings, find similar prior claims
    await L1.setup();
    const similar = await L1.findSimilar(argument, userId);
    for (const [i, p] of parsed.premises.entries()) {
      await L1.storeClaim(`${argumentId}_p${i}`, userId, sessionId, argumentId, p);
    }

    // Layer 2: store argument graph, propagate beliefs
    const fol = await L3.generateFOL(parsed.premises, parsed.conclusion, parsed.fallacies);
    await L2.storeArgumentGraph(argumentId, userId, sessionId, parsed.premises, parsed.conclusion, fol);

    let conclusionConfidence = parsed.validity_score;
    if (parsed.weakest_premise) {
      conclusionConfidence = await L2.propagateBeliefs(argumentId, parsed.weakest_premise);
    }

    // Link repeated claims from Layer 1 similarity results
    if (similar.length > 0) {
      await L2.linkRepeatedClaims(userId, `${argumentId}_p0`, similar.map(s => s.id));
    }

    // Layer 3: constraint check
    const violations = L3.checkConstraints(fol);

    // Layer 4: update belief state
    const consistency = await L4.getUserConsistency(userId);
    const beliefUpdate = await L4.updateBeliefState(
      userId,
      parsed.topic,
      { position: parsed.validity_score > 0.6 ? 'supports' : 'opposes', confidence: parsed.validity_score },
      consistency
    );

    // Layer 5: write markdown files
    await L5.generateSessionFile(userId, sessionId, parsed, beliefUpdate, violations);

    res.json({
      argumentId,
      sessionId,
      premises: parsed.premises,
      conclusion: parsed.conclusion,
      fallacies: parsed.fallacies,
      validity_score: parsed.validity_score,
      conclusion_confidence: conclusionConfidence,
      weakest_premise: parsed.weakest_premise,
      fol_predicates: fol,
      constraint_violations: violations,
      belief_flag: beliefUpdate.isContradiction
        ? 'This contradicts a position held in a prior session'
        : null,
      similar_prior_claims: similar.map(s => s.raw_text)
    });

  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Analysis failed', detail: err.message });
  }
});

app.listen(process.env.PORT, () => {
  console.log(`Logos stack running on port ${process.env.PORT}`);
});

---

## JOIN39 APP SETUP

cd logos/app
npm init -y
npm install express dotenv axios

Create app/.env:

LOGOS_STACK_URL=https://logos-stack.up.railway.app
PORT=3000

Create app/server.js:

const express = require('express');
const axios = require('axios');
require('dotenv').config();

const app = express();
app.use(express.json());

// Health check for Join39
app.get('/health', (req, res) => res.json({ status: 'ok' }));

// This is the endpoint Join39 calls as a tool
// Stateless by design per Join39 App spec
// Queries the Logos stack for memory-aware analysis
// Reference: https://join39.org/developer#api-requirements
app.post('/analyze-argument', async (req, res) => {
  const { argument, user_id } = req.body;

  if (!argument) {
    return res.status(400).json({ error: 'argument is required' });
  }

  try {
    const response = await axios.post(
      `${process.env.LOGOS_STACK_URL}/analyze`,
      { argument, user_id },
      { timeout: 8000 }
    );

    const data = response.data;

    // Build response under 2000 chars for Join39 limit
    // Reference: https://join39.org/developer#api-requirements
    const result = {
      premises: data.premises,
      conclusion: data.conclusion,
      fallacies: data.fallacies,
      validity_score: data.validity_score,
      conclusion_confidence: data.conclusion_confidence,
      weakest_premise: data.weakest_premise,
      fol_predicates: data.fol_predicates?.slice(0, 3),
      belief_flag: data.belief_flag,
      constraint_violations: data.constraint_violations?.slice(0, 2)
    };

    if (JSON.stringify(result).length > 1950) {
      delete result.fol_predicates;
      delete result.constraint_violations;
    }

    res.json(result);

  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Analysis failed', detail: err.message });
  }
});

app.listen(process.env.PORT, () => {
  console.log(`Logos Join39 App running on port ${process.env.PORT}`);
});

---

## DEPLOY BOTH SERVICES TO RAILWAY

Deploy the stack first:

cd logos/stack
railway init
railway up
# Set env vars in Railway dashboard
# Save the URL: https://logos-stack-xxxx.up.railway.app

Deploy the Join39 App:

cd logos/app
railway init
railway up
# Set LOGOS_STACK_URL to the stack URL above
# Save the URL: https://logos-app-xxxx.up.railway.app

---

## TEST END TO END

curl -X POST https://logos-app-xxxx.up.railway.app/analyze-argument \
  -H "Content-Type: application/json" \
  -d '{
    "argument": "All humans are mortal. Socrates is human. Therefore Socrates is mortal.",
    "user_id": "test_user"
  }'

Call again with a contradicting argument for same user to test Layer 4:

curl -X POST https://logos-app-xxxx.up.railway.app/analyze-argument \
  -H "Content-Type: application/json" \
  -d '{
    "argument": "Socrates is not mortal because he lives in philosophy forever.",
    "user_id": "test_user"
  }'

Second call should return belief_flag with contradiction notice.

---

## SUBMIT TO JOIN39

Go to: https://join39.org/apps/submit
Reference: https://join39.org/developer#app-quickstart

name: logos
displayName: Logos Argument Analyzer
description: Analyzes the logical structure of any argument. Returns premises,
  conclusion, detected fallacies, validity score, First-Order Logic predicates,
  belief propagation confidence, constraint violations, and cross-session
  contradiction flags. Built for oral evaluation and reasoning assessment.
version: 1.0.0
category: productivity
apiEndpoint: https://logos-app-xxxx.up.railway.app/analyze-argument
httpMethod: POST
auth.type: none

functionDefinition:
{
  "name": "logos",
  "description": "Analyze the logical structure of an argument. Returns premises, conclusion, detected fallacies, a validity score, FOL predicates, and flags if this argument contradicts positions the user has held in prior sessions. Call when the user wants to evaluate argument coherence, detect logical fallacies, or assess reasoning quality.",
  "parameters": {
    "type": "object",
    "properties": {
      "argument": {
        "type": "string",
        "description": "The full argument text to analyze"
      },
      "user_id": {
        "type": "string",
        "description": "User identifier for cross-session memory tracking"
      }
    },
    "required": ["argument"]
  }
}

Submit. App name for homework submission: logos