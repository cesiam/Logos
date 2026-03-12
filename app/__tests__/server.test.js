process.env.LOGOS_STACK_URL = 'https://logos-stack.test';
process.env.PORT = '3001';

jest.mock('axios', () => ({
  post: jest.fn()
}));

const request = require('supertest');
const app = require('../server');
const axios = require('axios');

const MOCK_STACK_RESPONSE = {
  premises: ['p1', 'p2'],
  conclusion: 'c1',
  fallacies: [],
  validity_score: 0.95,
  conclusion_confidence: 0.9,
  weakest_premise: null,
  fol_predicates: ['Supports(p1, c1)', 'Supports(p2, c1)', 'Qualifies(p2, p1)'],
  belief_flag: null,
  constraint_violations: []
};

beforeEach(() => {
  axios.post.mockResolvedValue({ data: MOCK_STACK_RESPONSE });
});

describe('GET /health', () => {
  it('returns 200 with status ok', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });
});

describe('POST /analyze-argument', () => {
  it('returns 400 when argument is missing', async () => {
    const res = await request(app).post('/analyze-argument').send({});
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('argument is required');
  });

  it('proxies argument and user_id to the stack', async () => {
    await request(app)
      .post('/analyze-argument')
      .send({ argument: 'test arg', user_id: 'alice' });

    expect(axios.post).toHaveBeenCalledWith(
      'https://logos-stack.test/analyze',
      { argument: 'test arg', user_id: 'alice' },
      expect.objectContaining({ timeout: 8000 })
    );
  });

  it('returns structured analysis from the stack', async () => {
    const res = await request(app)
      .post('/analyze-argument')
      .send({ argument: 'test' });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      premises: MOCK_STACK_RESPONSE.premises,
      conclusion: MOCK_STACK_RESPONSE.conclusion,
      validity_score: MOCK_STACK_RESPONSE.validity_score,
      conclusion_confidence: MOCK_STACK_RESPONSE.conclusion_confidence
    });
  });

  it('slices fol_predicates to max 3', async () => {
    const res = await request(app).post('/analyze-argument').send({ argument: 'test' });
    expect(res.body.fol_predicates).toHaveLength(3);
  });

  it('removes fol_predicates and constraint_violations when response exceeds 1950 chars', async () => {
    const longPremise = 'x'.repeat(200);
    axios.post.mockResolvedValueOnce({
      data: {
        ...MOCK_STACK_RESPONSE,
        premises: Array(10).fill(longPremise),
        fol_predicates: ['Supports(p1, c)'],
        constraint_violations: [{ type: 'TENSION', description: 'test' }]
      }
    });

    const res = await request(app).post('/analyze-argument').send({ argument: 'test' });
    expect(res.status).toBe(200);
    expect(res.body.fol_predicates).toBeUndefined();
    expect(res.body.constraint_violations).toBeUndefined();
  });

  it('returns 500 when stack call fails', async () => {
    axios.post.mockRejectedValueOnce(new Error('stack down'));
    const res = await request(app).post('/analyze-argument').send({ argument: 'test' });
    expect(res.status).toBe(500);
    expect(res.body.error).toBe('Analysis failed');
    expect(res.body.detail).toBe('stack down');
  });

  it('passes belief_flag through from stack', async () => {
    axios.post.mockResolvedValueOnce({
      data: { ...MOCK_STACK_RESPONSE, belief_flag: 'This contradicts a prior session' }
    });
    const res = await request(app).post('/analyze-argument').send({ argument: 'test' });
    expect(res.body.belief_flag).toBe('This contradicts a prior session');
  });
});
