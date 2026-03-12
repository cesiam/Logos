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
