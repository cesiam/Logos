jest.mock('neo4j-driver', () => {
  const mockSession = {
    run: jest.fn().mockResolvedValue({ records: [] }),
    close: jest.fn().mockResolvedValue(undefined)
  };
  const mockDriver = { session: jest.fn().mockReturnValue(mockSession) };
  return {
    driver: jest.fn().mockReturnValue(mockDriver),
    auth: { basic: jest.fn().mockReturnValue({}) },
    __mockSession: mockSession,
    __mockDriver: mockDriver
  };
});

const neo4j = require('neo4j-driver');
const mockSession = neo4j.__mockSession;

const { storeArgumentGraph, propagateBeliefs, linkRepeatedClaims } = require('../layers/layer2_graphs');

describe('storeArgumentGraph', () => {
  it('creates argument node and closes session', async () => {
    await storeArgumentGraph('arg1', 'u1', 's1', ['p1', 'p2'], 'c1', ['Supports(p1, c1)']);
    expect(mockSession.run).toHaveBeenCalled();
    expect(mockSession.close).toHaveBeenCalled();
  });

  it('creates one run call per premise (plus argument + conclusion + predicates)', async () => {
    const premises = ['p1', 'p2', 'p3'];
    await storeArgumentGraph('arg1', 'u1', 's1', premises, 'conclusion', ['fol1']);
    // argument node + 3 premises + 1 conclusion + 1 FOL predicate = 6 calls
    expect(mockSession.run.mock.calls.length).toBeGreaterThanOrEqual(6);
  });

  it('closes session even when an error is thrown', async () => {
    mockSession.run.mockRejectedValueOnce(new Error('neo4j error'));
    await expect(
      storeArgumentGraph('arg1', 'u1', 's1', ['p1'], 'c1', [])
    ).rejects.toThrow('neo4j error');
    expect(mockSession.close).toHaveBeenCalled();
  });
});

describe('propagateBeliefs', () => {
  it('returns confidence score from records', async () => {
    mockSession.run
      .mockResolvedValueOnce({ records: [] })
      .mockResolvedValueOnce({ records: [] })
      .mockResolvedValueOnce({ records: [{ get: jest.fn().mockReturnValue(0.7) }] });

    const score = await propagateBeliefs('arg1', 'weak premise');
    expect(score).toBe(0.7);
    expect(mockSession.close).toHaveBeenCalled();
  });

  it('returns 1.0 when no records found', async () => {
    mockSession.run
      .mockResolvedValueOnce({ records: [] })
      .mockResolvedValueOnce({ records: [] })
      .mockResolvedValueOnce({ records: [] });

    const score = await propagateBeliefs('arg1', 'weak premise');
    expect(score).toBe(1.0);
  });

  it('reduces confidence and propagates in 3 queries', async () => {
    mockSession.run
      .mockResolvedValueOnce({ records: [] })
      .mockResolvedValueOnce({ records: [] })
      .mockResolvedValueOnce({ records: [] });

    await propagateBeliefs('arg1', 'weak premise');
    expect(mockSession.run).toHaveBeenCalledTimes(3);
  });
});

describe('linkRepeatedClaims', () => {
  it('creates REPEATS edges for each similar claim', async () => {
    await linkRepeatedClaims('u1', 'new_claim', ['prior1', 'prior2']);
    expect(mockSession.run).toHaveBeenCalledTimes(2);
    expect(mockSession.run).toHaveBeenCalledWith(
      expect.stringContaining('REPEATS'),
      expect.objectContaining({ newId: 'new_claim', priorId: 'prior1' })
    );
  });

  it('does nothing when similarClaimIds is empty', async () => {
    await linkRepeatedClaims('u1', 'new_claim', []);
    expect(mockSession.run).not.toHaveBeenCalled();
    expect(mockSession.close).toHaveBeenCalled();
  });
});
