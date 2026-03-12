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

if (require.main === module) {
  app.listen(process.env.PORT, () => {
    console.log(`Logos stack running on port ${process.env.PORT}`);
  });
}

module.exports = app;
