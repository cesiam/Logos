jest.mock('pg', () => {
  const pool = { query: jest.fn().mockResolvedValue({ rows: [] }) };
  return { Pool: jest.fn().mockReturnValue(pool), __pool: pool };
});

jest.mock('../openrouter', () => ({
  embeddings: { create: jest.fn() }
}));

const pg = require('pg');
const mockPool = pg.__pool;
const openrouter = require('../openrouter');

const { setup, embed, storeClaim, findSimilar } = require('../layers/layer1_embeddings');

const MOCK_EMBEDDING = Array(1536).fill(0.1);

beforeEach(() => {
  openrouter.embeddings.create.mockResolvedValue({
    data: [{ embedding: MOCK_EMBEDDING }]
  });
});

describe('setup', () => {
  it('creates the vector extension', async () => {
    await setup();
    expect(mockPool.query).toHaveBeenCalledWith('CREATE EXTENSION IF NOT EXISTS vector');
  });

  it('creates the claim_embeddings table', async () => {
    await setup();
    expect(mockPool.query).toHaveBeenCalledWith(
      expect.stringContaining('CREATE TABLE IF NOT EXISTS claim_embeddings')
    );
  });

  it('runs exactly 2 queries', async () => {
    await setup();
    expect(mockPool.query).toHaveBeenCalledTimes(2);
  });
});

describe('embed', () => {
  it('calls openrouter with the correct model and input', async () => {
    await embed('test text');
    expect(openrouter.embeddings.create).toHaveBeenCalledWith({
      model: 'openai/text-embedding-3-small',
      input: 'test text'
    });
  });

  it('returns the embedding array', async () => {
    const result = await embed('test text');
    expect(result).toEqual(MOCK_EMBEDDING);
  });
});

describe('storeClaim', () => {
  it('inserts into claim_embeddings with correct params', async () => {
    await storeClaim('c1', 'u1', 's1', 'a1', 'test premise');
    expect(mockPool.query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO claim_embeddings'),
      ['c1', 'u1', 's1', 'a1', 'test premise', JSON.stringify(MOCK_EMBEDDING)]
    );
  });

  it('uses ON CONFLICT DO NOTHING', async () => {
    await storeClaim('c1', 'u1', 's1', 'a1', 'test');
    const [sql] = mockPool.query.mock.calls[0];
    expect(sql).toContain('ON CONFLICT (id) DO NOTHING');
  });
});

describe('findSimilar', () => {
  it('returns matching rows', async () => {
    const mockRows = [{ id: 'c0', raw_text: 'prior claim', argument_id: 'a0', similarity: 0.9 }];
    mockPool.query.mockResolvedValueOnce({ rows: mockRows });
    const result = await findSimilar('test', 'user1');
    expect(result).toEqual(mockRows);
  });

  it('returns empty array when no matches', async () => {
    mockPool.query.mockResolvedValueOnce({ rows: [] });
    const result = await findSimilar('test', 'user1');
    expect(result).toEqual([]);
  });

  it('passes userId and threshold to the query', async () => {
    mockPool.query.mockResolvedValueOnce({ rows: [] });
    await findSimilar('test', 'user42', 0.9, 10);
    const [, params] = mockPool.query.mock.calls[0];
    expect(params).toContain('user42');
    expect(params).toContain(0.9);
    expect(params).toContain(10);
  });
});
