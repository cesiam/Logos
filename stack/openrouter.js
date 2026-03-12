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
