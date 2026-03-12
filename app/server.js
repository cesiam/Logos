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

if (require.main === module) {
  app.listen(process.env.PORT, () => {
    console.log(`Logos Join39 App running on port ${process.env.PORT}`);
  });
}

module.exports = app;
