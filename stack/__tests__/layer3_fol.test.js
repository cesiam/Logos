jest.mock('../openrouter', () => ({
  chat: { completions: { create: jest.fn() } }
}));

const { generateFOL, checkConstraints } = require('../layers/layer3_fol');
const openrouter = require('../openrouter');

describe('checkConstraints', () => {
  it('returns empty array for no predicates', () => {
    expect(checkConstraints([])).toEqual([]);
  });

  it('returns empty array with only Supports predicates', () => {
    expect(checkConstraints(['Supports(p1, conclusion)'])).toEqual([]);
  });

  it('returns empty array with only Contradicts predicates', () => {
    expect(checkConstraints(['Contradicts(claim_a, claim_b)'])).toEqual([]);
  });

  it('returns empty array when Supports and Contradicts do not overlap', () => {
    const predicates = [
      'Supports(p1, conclusion)',
      'Contradicts(claim_x, claim_y)'
    ];
    expect(checkConstraints(predicates)).toEqual([]);
  });

  it('detects TENSION when supports.to matches contradicts.a', () => {
    const predicates = [
      'Supports(p1, conclusion)',
      'Contradicts(conclusion, claim_b)'
    ];
    const result = checkConstraints(predicates);
    expect(result).toHaveLength(1);
    expect(result[0].type).toBe('TENSION');
    expect(result[0].claims).toContain('p1');
    expect(result[0].claims).toContain('conclusion');
    expect(result[0].claims).toContain('claim_b');
  });

  it('detects TENSION when supports.to matches contradicts.b', () => {
    const predicates = [
      'Supports(p1, conclusion)',
      'Contradicts(claim_a, conclusion)'
    ];
    const result = checkConstraints(predicates);
    expect(result).toHaveLength(1);
    expect(result[0].type).toBe('TENSION');
    expect(result[0].description).toContain('p1');
  });

  it('detects multiple violations when multiple supports hit the same contradicts', () => {
    const predicates = [
      'Supports(p1, x)',
      'Supports(p2, x)',
      'Contradicts(x, y)'
    ];
    const result = checkConstraints(predicates);
    expect(result).toHaveLength(2);
  });

  it('ignores malformed predicates gracefully', () => {
    const predicates = ['Supports(malformed', 'Contradicts(also malformed'];
    expect(checkConstraints(predicates)).toEqual([]);
  });
});

describe('generateFOL', () => {
  it('returns parsed FOL predicates from openrouter', async () => {
    const mockPredicates = ['Supports(p1, conclusion)', 'Supports(p2, conclusion)'];
    openrouter.chat.completions.create.mockResolvedValue({
      choices: [{ message: { content: JSON.stringify(mockPredicates) } }]
    });

    const result = await generateFOL(
      ['All humans are mortal', 'Socrates is human'],
      'Socrates is mortal',
      []
    );

    expect(result).toEqual(mockPredicates);
    expect(openrouter.chat.completions.create).toHaveBeenCalledWith(
      expect.objectContaining({ max_tokens: 300 })
    );
  });

  it('includes fallacies in the prompt', async () => {
    openrouter.chat.completions.create.mockResolvedValue({
      choices: [{ message: { content: '[]' } }]
    });

    await generateFOL(
      ['premise'],
      'conclusion',
      [{ type: 'appeal_to_authority', claim: 'test' }]
    );

    const callArg = openrouter.chat.completions.create.mock.calls[0][0];
    expect(callArg.messages[0].content).toContain('appeal_to_authority');
  });

  it('throws when openrouter returns invalid JSON', async () => {
    openrouter.chat.completions.create.mockResolvedValue({
      choices: [{ message: { content: 'not json' } }]
    });
    await expect(generateFOL(['p'], 'c', [])).rejects.toThrow();
  });
});
