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
