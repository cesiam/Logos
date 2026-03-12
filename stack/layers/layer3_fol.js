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
