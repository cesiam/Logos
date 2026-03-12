jest.mock('redis', () => {
  const client = {
    connect: jest.fn().mockResolvedValue(undefined),
    get: jest.fn().mockResolvedValue(null),
    set: jest.fn().mockResolvedValue('OK'),
    keys: jest.fn().mockResolvedValue([])
  };
  return { createClient: jest.fn().mockReturnValue(client), __client: client };
});

const redis = require('redis');
const mockClient = redis.__client;

const { getBeliefState, updateBeliefState, getUserConsistency } = require('../layers/layer4_temporal');

describe('getBeliefState', () => {
  it('returns default state when key not found', async () => {
    mockClient.get.mockResolvedValueOnce(null);
    const state = await getBeliefState('user1', 'topic1');
    expect(state).toEqual({
      position: 'uncertain',
      confidence: 0.5,
      sessionCount: 0,
      history: []
    });
  });

  it('returns parsed state when key found', async () => {
    const stored = {
      position: 'supports',
      confidence: 0.8,
      sessionCount: 3,
      history: [{ position: 'supports', confidence: 0.8, timestamp: '2024-01-01' }]
    };
    mockClient.get.mockResolvedValueOnce(JSON.stringify(stored));
    const state = await getBeliefState('user1', 'topic1');
    expect(state).toEqual(stored);
  });

  it('uses the correct key format', async () => {
    await getBeliefState('testUser', 'testTopic');
    expect(mockClient.get).toHaveBeenCalledWith('belief:testUser:testTopic');
  });
});

describe('updateBeliefState', () => {
  it('sets isContradiction = false when current position is uncertain', async () => {
    mockClient.get.mockResolvedValueOnce(null);
    const result = await updateBeliefState(
      'user1', 'topic1',
      { position: 'supports', confidence: 0.8 },
      0.9
    );
    expect(result.isContradiction).toBe(false);
  });

  it('sets isContradiction = false when position is unchanged', async () => {
    const prior = { position: 'supports', confidence: 0.7, sessionCount: 1, history: [] };
    mockClient.get.mockResolvedValueOnce(JSON.stringify(prior));
    const result = await updateBeliefState(
      'user1', 'topic1',
      { position: 'supports', confidence: 0.9 },
      0.9
    );
    expect(result.isContradiction).toBe(false);
  });

  it('sets isContradiction = true when position changes', async () => {
    const prior = { position: 'supports', confidence: 0.7, sessionCount: 1, history: [] };
    mockClient.get.mockResolvedValueOnce(JSON.stringify(prior));
    const result = await updateBeliefState(
      'user1', 'topic1',
      { position: 'opposes', confidence: 0.8 },
      0.9
    );
    expect(result.isContradiction).toBe(true);
  });

  it('uses alpha 0.3 for consistent users (consistency > 0.8)', async () => {
    const prior = { position: 'uncertain', confidence: 0.5, sessionCount: 0, history: [] };
    mockClient.get.mockResolvedValueOnce(JSON.stringify(prior));
    const result = await updateBeliefState(
      'user1', 'topic1',
      { position: 'supports', confidence: 1.0 },
      0.9
    );
    // alpha = 0.3: 0.3 * 1.0 + 0.7 * 0.5 = 0.65
    expect(result.updated.confidence).toBeCloseTo(0.65, 5);
  });

  it('uses alpha 0.45 for inconsistent users (consistency <= 0.8)', async () => {
    const prior = { position: 'uncertain', confidence: 0.5, sessionCount: 0, history: [] };
    mockClient.get.mockResolvedValueOnce(JSON.stringify(prior));
    const result = await updateBeliefState(
      'user1', 'topic1',
      { position: 'supports', confidence: 1.0 },
      0.5
    );
    // alpha = 0.45: 0.45 * 1.0 + 0.55 * 0.5 = 0.725
    expect(result.updated.confidence).toBeCloseTo(0.725, 5);
  });

  it('appends to history and caps at 10 entries', async () => {
    const longHistory = Array(9).fill({ position: 'supports', confidence: 0.8, timestamp: 't' });
    const prior = { position: 'supports', confidence: 0.8, sessionCount: 9, history: longHistory };
    mockClient.get.mockResolvedValueOnce(JSON.stringify(prior));
    const result = await updateBeliefState(
      'user1', 'topic1',
      { position: 'supports', confidence: 0.9 },
      0.9
    );
    expect(result.updated.history).toHaveLength(10);
  });

  it('persists the updated state to redis', async () => {
    mockClient.get.mockResolvedValueOnce(null);
    await updateBeliefState(
      'user1', 'topic1',
      { position: 'supports', confidence: 0.8 },
      0.9
    );
    expect(mockClient.set).toHaveBeenCalledWith(
      'belief:user1:topic1',
      expect.any(String)
    );
  });
});

describe('getUserConsistency', () => {
  it('returns 0.5 when no keys found', async () => {
    mockClient.keys.mockResolvedValueOnce([]);
    expect(await getUserConsistency('user1')).toBe(0.5);
  });

  it('returns 0.5 when history has only 1 entry', async () => {
    mockClient.keys.mockResolvedValueOnce(['belief:user1:topic1']);
    mockClient.get.mockResolvedValueOnce(JSON.stringify({
      history: [{ position: 'supports', confidence: 0.8 }]
    }));
    expect(await getUserConsistency('user1')).toBe(0.5);
  });

  it('returns 1.0 for fully consistent user', async () => {
    mockClient.keys.mockResolvedValueOnce(['belief:user1:topic1']);
    mockClient.get.mockResolvedValueOnce(JSON.stringify({
      history: [
        { position: 'supports', confidence: 0.8 },
        { position: 'supports', confidence: 0.9 }
      ]
    }));
    expect(await getUserConsistency('user1')).toBe(1.0);
  });

  it('returns 0.0 for fully inconsistent user', async () => {
    mockClient.keys.mockResolvedValueOnce(['belief:user1:topic1']);
    mockClient.get.mockResolvedValueOnce(JSON.stringify({
      history: [
        { position: 'supports', confidence: 0.8 },
        { position: 'opposes', confidence: 0.3 }
      ]
    }));
    expect(await getUserConsistency('user1')).toBe(0.0);
  });

  it('returns 0.5 for one-flip-out-of-two history', async () => {
    mockClient.keys.mockResolvedValueOnce(['belief:user1:topic1']);
    mockClient.get.mockResolvedValueOnce(JSON.stringify({
      history: [
        { position: 'supports', confidence: 0.8 },
        { position: 'opposes', confidence: 0.3 },
        { position: 'opposes', confidence: 0.5 }
      ]
    }));
    // totalSessions=3, totalFlips=1, score = 1 - 1/2 = 0.5
    expect(await getUserConsistency('user1')).toBe(0.5);
  });
});
