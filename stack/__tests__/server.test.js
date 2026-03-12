process.env.OPENROUTER_MODEL = 'anthropic/claude-opus-4';
process.env.PORT = '4001';

jest.mock('../openrouter', () => ({
  chat: { completions: { create: jest.fn() } }
}));

jest.mock('../layers/layer1_embeddings', () => ({
  setup: jest.fn().mockResolvedValue(undefined),
  findSimilar: jest.fn().mockResolvedValue([]),
  storeClaim: jest.fn().mockResolvedValue(undefined)
}));

jest.mock('../layers/layer2_graphs', () => ({
  storeArgumentGraph: jest.fn().mockResolvedValue(undefined),
  propagateBeliefs: jest.fn().mockResolvedValue(0.85),
  linkRepeatedClaims: jest.fn().mockResolvedValue(undefined)
}));

jest.mock('../layers/layer3_fol', () => ({
  generateFOL: jest.fn().mockResolvedValue(['Supports(p1, conclusion)']),
  checkConstraints: jest.fn().mockReturnValue([])
}));

jest.mock('../layers/layer4_temporal', () => ({
  getUserConsistency: jest.fn().mockResolvedValue(0.9),
  updateBeliefState: jest.fn().mockResolvedValue({ updated: {}, isContradiction: false })
}));

jest.mock('../layers/layer5_markdown', () => ({
  generateSessionFile: jest.fn().mockResolvedValue('# Session content')
}));

jest.mock('uuid', () => ({
  v4: jest.fn().mockReturnValue('mock-uuid')
}));

const request = require('supertest');
const app = require('../server');

const openrouter = require('../openrouter');
const L1 = require('../layers/layer1_embeddings');
const L2 = require('../layers/layer2_graphs');
const L4 = require('../layers/layer4_temporal');

const MOCK_DECOMP = {
  premises: ['All humans are mortal', 'Socrates is human'],
  conclusion: 'Socrates is mortal',
  connectives: ['therefore'],
  fallacies: [],
  validity_score: 0.95,
  weakest_premise: null,
  topic: 'mortality'
};

beforeEach(() => {
  openrouter.chat.completions.create.mockResolvedValue({
    choices: [{ message: { content: JSON.stringify(MOCK_DECOMP) } }]
  });
});

describe('GET /health', () => {
  it('returns 200 with status ok', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });
});

describe('POST /analyze', () => {
  it('returns 400 when argument is missing', async () => {
    const res = await request(app).post('/analyze').send({});
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('argument required');
  });

  it('returns structured analysis for valid argument', async () => {
    const res = await request(app)
      .post('/analyze')
      .send({ argument: 'All humans are mortal. Socrates is human. Therefore Socrates is mortal.' });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      premises: MOCK_DECOMP.premises,
      conclusion: MOCK_DECOMP.conclusion,
      fallacies: MOCK_DECOMP.fallacies,
      validity_score: MOCK_DECOMP.validity_score,
      fol_predicates: ['Supports(p1, conclusion)'],
      constraint_violations: []
    });
  });

  it('includes argumentId and sessionId in response', async () => {
    const res = await request(app)
      .post('/analyze')
      .send({ argument: 'test argument' });

    expect(res.body.argumentId).toBeDefined();
    expect(res.body.sessionId).toBeDefined();
  });

  it('defaults to anonymous user_id when not provided', async () => {
    await request(app).post('/analyze').send({ argument: 'test' });
    expect(L4.updateBeliefState).toHaveBeenCalledWith(
      'anonymous',
      expect.any(String),
      expect.any(Object),
      expect.any(Number)
    );
  });

  it('uses provided user_id', async () => {
    await request(app).post('/analyze').send({ argument: 'test', user_id: 'alice' });
    expect(L4.updateBeliefState).toHaveBeenCalledWith(
      'alice',
      expect.any(String),
      expect.any(Object),
      expect.any(Number)
    );
  });

  it('calls propagateBeliefs when weakest_premise is set', async () => {
    openrouter.chat.completions.create.mockResolvedValueOnce({
      choices: [{ message: { content: JSON.stringify({
        ...MOCK_DECOMP,
        weakest_premise: 'All humans are mortal'
      }) } }]
    });

    await request(app).post('/analyze').send({ argument: 'test' });
    expect(L2.propagateBeliefs).toHaveBeenCalledWith(
      expect.any(String),
      'All humans are mortal'
    );
  });

  it('skips propagateBeliefs when weakest_premise is null', async () => {
    await request(app).post('/analyze').send({ argument: 'test' });
    expect(L2.propagateBeliefs).not.toHaveBeenCalled();
  });

  it('calls linkRepeatedClaims when similar prior claims exist', async () => {
    L1.findSimilar.mockResolvedValueOnce([
      { id: 'prior_claim1', raw_text: 'similar text', argument_id: 'a0' }
    ]);
    await request(app).post('/analyze').send({ argument: 'test', user_id: 'u1' });
    expect(L2.linkRepeatedClaims).toHaveBeenCalled();
  });

  it('skips linkRepeatedClaims when no similar claims found', async () => {
    L1.findSimilar.mockResolvedValueOnce([]);
    await request(app).post('/analyze').send({ argument: 'test' });
    expect(L2.linkRepeatedClaims).not.toHaveBeenCalled();
  });

  it('returns similar_prior_claims in the response', async () => {
    L1.findSimilar.mockResolvedValueOnce([
      { id: 'c1', raw_text: 'a similar argument', argument_id: 'a0' }
    ]);
    const res = await request(app).post('/analyze').send({ argument: 'test' });
    expect(res.body.similar_prior_claims).toContain('a similar argument');
  });

  it('returns belief_flag when contradiction detected', async () => {
    L4.updateBeliefState.mockResolvedValueOnce({ updated: {}, isContradiction: true });
    const res = await request(app).post('/analyze').send({ argument: 'test', user_id: 'u1' });
    expect(res.body.belief_flag).toBe('This contradicts a position held in a prior session');
  });

  it('returns null belief_flag when no contradiction', async () => {
    const res = await request(app).post('/analyze').send({ argument: 'test' });
    expect(res.body.belief_flag).toBeNull();
  });

  it('returns 500 when openrouter throws', async () => {
    openrouter.chat.completions.create.mockRejectedValueOnce(new Error('API error'));
    const res = await request(app).post('/analyze').send({ argument: 'test' });
    expect(res.status).toBe(500);
    expect(res.body.error).toBe('Analysis failed');
    expect(res.body.detail).toBe('API error');
  });

  it('returns 500 when JSON parsing fails', async () => {
    openrouter.chat.completions.create.mockResolvedValueOnce({
      choices: [{ message: { content: 'not valid json' } }]
    });
    const res = await request(app).post('/analyze').send({ argument: 'test' });
    expect(res.status).toBe(500);
  });
});
