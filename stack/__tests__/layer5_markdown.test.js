jest.mock('fs', () => ({
  promises: {
    mkdir: jest.fn().mockResolvedValue(undefined),
    writeFile: jest.fn().mockResolvedValue(undefined)
  }
}));

jest.mock('../openrouter', () => ({
  chat: { completions: { create: jest.fn() } }
}));

const fs = require('fs');
const openrouter = require('../openrouter');

const { generateSessionFile, updateProfileFile, updatePatternsFile } = require('../layers/layer5_markdown');

const MOCK_ARGUMENT_DATA = {
  premises: ['p1', 'p2'],
  conclusion: 'c1',
  fallacies: [],
  validity_score: 0.9
};

beforeEach(() => {
  openrouter.chat.completions.create.mockResolvedValue({
    choices: [{ message: { content: '## Generated content' } }]
  });
});

describe('generateSessionFile', () => {
  it('creates the user directory', async () => {
    await generateSessionFile('user1', 'sess1', MOCK_ARGUMENT_DATA, {}, []);
    expect(fs.promises.mkdir).toHaveBeenCalledWith(
      expect.stringContaining('user1'),
      { recursive: true }
    );
  });

  it('writes a file named sessions_<sessionId>.md', async () => {
    await generateSessionFile('user1', 'sess42', MOCK_ARGUMENT_DATA, {}, []);
    expect(fs.promises.writeFile).toHaveBeenCalledWith(
      expect.stringContaining('sessions_sess42.md'),
      expect.any(String)
    );
  });

  it('returns the generated content', async () => {
    const content = await generateSessionFile('user1', 'sess1', MOCK_ARGUMENT_DATA, {}, []);
    expect(content).toBe('## Generated content');
  });

  it('calls openrouter with max_tokens 400', async () => {
    await generateSessionFile('user1', 'sess1', MOCK_ARGUMENT_DATA, {}, []);
    expect(openrouter.chat.completions.create).toHaveBeenCalledWith(
      expect.objectContaining({ max_tokens: 400 })
    );
  });

  it('includes argument data in the prompt', async () => {
    await generateSessionFile('user1', 'sess1', MOCK_ARGUMENT_DATA, {}, []);
    const prompt = openrouter.chat.completions.create.mock.calls[0][0].messages[0].content;
    expect(prompt).toContain(JSON.stringify(MOCK_ARGUMENT_DATA));
  });
});

describe('updateProfileFile', () => {
  it('writes a profile.md file', async () => {
    await updateProfileFile('user1', { topic: { confidence: 0.8 } }, []);
    expect(fs.promises.writeFile).toHaveBeenCalledWith(
      expect.stringContaining('profile.md'),
      expect.any(String)
    );
  });

  it('calls openrouter with max_tokens 300', async () => {
    await updateProfileFile('user1', {}, []);
    expect(openrouter.chat.completions.create).toHaveBeenCalledWith(
      expect.objectContaining({ max_tokens: 300 })
    );
  });
});

describe('updatePatternsFile', () => {
  it('writes a patterns.md file without calling openrouter', async () => {
    await updatePatternsFile('user1', [
      { fallacyType: 'appeal_to_authority', count: 3, description: 'Celebrity endorsement' }
    ]);
    expect(openrouter.chat.completions.create).not.toHaveBeenCalled();
    expect(fs.promises.writeFile).toHaveBeenCalledWith(
      expect.stringContaining('patterns.md'),
      expect.any(String)
    );
  });

  it('includes fallacy type and count in the output', async () => {
    await updatePatternsFile('user1', [
      { fallacyType: 'straw_man', count: 2, description: 'Misrepresentation' }
    ]);
    const written = fs.promises.writeFile.mock.calls[0][1];
    expect(written).toContain('straw_man');
    expect(written).toContain('appears in 2 sessions');
  });

  it('includes a last-updated timestamp', async () => {
    await updatePatternsFile('user1', []);
    const written = fs.promises.writeFile.mock.calls[0][1];
    expect(written).toContain('Last updated:');
  });
});
