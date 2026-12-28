import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';

const { mockFetch, mockReadFileSync, mockWriteFileSync, mockRenameSync, mockPkc } = vi.hoisted(() => ({
  mockFetch: vi.fn(),
  mockReadFileSync: vi.fn(),
  mockWriteFileSync: vi.fn(),
  mockRenameSync: vi.fn(),
  mockPkc: { getCommunity: vi.fn(), createComment: vi.fn(), getComment: vi.fn() },
}));

vi.mock('../src/index.js', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  pkc: mockPkc,
}));

vi.mock('@pkcprotocol/pkc-js', () => ({
  getShortAddress: vi.fn(({ name }: { name: string }) => `${name.slice(0, 12)}...`),
}));

vi.mock('node-fetch', () => ({ default: mockFetch }));

vi.mock('node:fs', () => ({
  readFileSync: (...args: any[]) => mockReadFileSync(...args),
  writeFileSync: (...args: any[]) => mockWriteFileSync(...args),
  renameSync: (...args: any[]) => mockRenameSync(...args),
}));

import {
  fetchCommunities,
  getChatIds,
  sendMediaToChat,
  loadOldPosts,
  savePosts,
  startFeedBot,
  setShuttingDown,
  waitForPendingSends,
  _getProcessedCids,
  _resetState,
} from '../src/feed-bot.js';
import type { BotConfig, CommunityInfo } from '../src/types.js';

function makeMockBot() {
  return {
    telegram: {
      sendPhoto: vi.fn().mockResolvedValue({}),
      sendVideo: vi.fn().mockResolvedValue({}),
      sendAudio: vi.fn().mockResolvedValue({}),
      sendAnimation: vi.fn().mockResolvedValue({}),
      sendMessage: vi.fn().mockResolvedValue({}),
    },
  } as any;
}

function makeMockConfig(overrides: Partial<BotConfig> = {}): BotConfig {
  return {
    name: 'test-bot',
    clientName: 'TestClient',
    clientBaseUrl: 'https://test.app',
    listUrl: 'https://example.com/list.json',
    parseCommunities: vi.fn((data: any) => data.communities || []),
    getPostUrl: vi.fn((c: CommunityInfo, cid: string) => `https://test.app/#/${c.address}/${cid}`),
    getPostButtons: vi.fn((c: CommunityInfo, cid: string) => [{ text: 'View', url: `https://test.app/#/${c.address}/${cid}` }]),
    getCommunityLabel: vi.fn((c: CommunityInfo) => c.address),
    filterNsfw: false,
    ...overrides,
  };
}

const savedEnv = { ...process.env };

beforeEach(() => {
  vi.clearAllMocks();
  _resetState();
  process.env = { ...savedEnv };
  delete process.env.FEED_BOT_CHAT;
  delete process.env.FEED_BOT_GROUP;
  delete process.env.BOT_TOKEN;
});

// ---------------------------------------------------------------------------
// getChatIds
// ---------------------------------------------------------------------------
describe('getChatIds', () => {
  test('returns both IDs when both env vars are set', () => {
    process.env.FEED_BOT_CHAT = '-100111';
    process.env.FEED_BOT_GROUP = '-100222';
    expect(getChatIds()).toEqual(['-100111', '-100222']);
  });

  test('returns only FEED_BOT_CHAT when only it is set', () => {
    process.env.FEED_BOT_CHAT = '-100111';
    expect(getChatIds()).toEqual(['-100111']);
  });

  test('returns only FEED_BOT_GROUP when only it is set', () => {
    process.env.FEED_BOT_GROUP = '-100222';
    expect(getChatIds()).toEqual(['-100222']);
  });

  test('returns empty array when neither is set', () => {
    expect(getChatIds()).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// loadOldPosts / savePosts
// ---------------------------------------------------------------------------
describe('loadOldPosts', () => {
  test('loads CIDs from history file', () => {
    mockReadFileSync.mockReturnValue(JSON.stringify({ Cids: ['cid1', 'cid2', 'cid3'] }));

    loadOldPosts();

    expect(mockReadFileSync).toHaveBeenCalledWith('history.json', 'utf8');
    const cids = _getProcessedCids();
    expect(cids.size).toBe(3);
    expect(cids.has('cid1')).toBe(true);
    expect(cids.has('cid2')).toBe(true);
    expect(cids.has('cid3')).toBe(true);
  });

  test('handles missing history file (ENOENT)', () => {
    const error = new Error('ENOENT: no such file or directory');
    mockReadFileSync.mockImplementation(() => {
      throw error;
    });

    loadOldPosts();

    expect(_getProcessedCids().size).toBe(0);
  });

  test('handles corrupt JSON in history file', () => {
    mockReadFileSync.mockReturnValue('not valid json{{{');

    loadOldPosts();

    expect(_getProcessedCids().size).toBe(0);
  });

  test('handles history file with missing Cids key', () => {
    mockReadFileSync.mockReturnValue(JSON.stringify({}));

    loadOldPosts();

    expect(_getProcessedCids().size).toBe(0);
  });
});

describe('savePosts', () => {
  test('writes processedCids to history file', () => {
    mockReadFileSync.mockReturnValue(JSON.stringify({ Cids: ['a', 'b'] }));
    loadOldPosts();

    savePosts();

    expect(mockWriteFileSync).toHaveBeenCalledWith('history.json.tmp', expect.any(String), 'utf8');
    expect(mockRenameSync).toHaveBeenCalledWith('history.json.tmp', 'history.json');

    const writtenData = JSON.parse(mockWriteFileSync.mock.calls[0][1]);
    expect(writtenData.Cids).toEqual(expect.arrayContaining(['a', 'b']));
    expect(writtenData.Cids).toHaveLength(2);
  });

  test('handles write errors gracefully', () => {
    mockWriteFileSync.mockImplementation(() => {
      throw new Error('disk full');
    });

    expect(() => savePosts()).not.toThrow();
  });

  test('a failed write never truncates history.json', () => {
    mockWriteFileSync.mockReset().mockImplementation(() => {
      throw new Error('ENOSPC: no space left on device');
    });
    mockRenameSync.mockReset();

    savePosts();

    // writeFileSync opens its target with 'w' (truncate first), so it must never target history.json itself.
    expect(mockWriteFileSync.mock.calls.map((call) => call[0])).not.toContain('history.json');
    expect(mockRenameSync).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// sendMediaToChat
// ---------------------------------------------------------------------------
describe('sendMediaToChat', () => {
  const caption = 'Test caption';
  const replyMarkup = { inline_keyboard: [[{ text: 'View', url: 'https://test.app' }]] };

  test.each(['https://i.imgur.com/Image.jpg?x=1&y=2', 'https://imgur.com/a/AlbumId', 'https://www.imgur.com/gallery/Abc'])(
    'sends a direct link without a blocked Telegram preview for %s',
    async (url) => {
      const bot = makeMockBot();
      await sendMediaToChat(bot, 'chat1', url, caption, replyMarkup, false, 'image');
      expect(bot.telegram.sendPhoto).not.toHaveBeenCalled();
      expect(bot.telegram.sendMessage).toHaveBeenCalledWith('chat1', expect.stringContaining(url.replace('&', '&amp;')), {
        parse_mode: 'HTML',
        reply_markup: replyMarkup,
        link_preview_options: { is_disabled: true },
      });
    },
  );

  test('preserves Imgur spoilers and lets the delivery queue handle chat failures', async () => {
    const bot = makeMockBot();
    bot.telegram.sendMessage.mockRejectedValueOnce(new Error('429'));
    await expect(sendMediaToChat(bot, 'chat1', 'https://i.imgur.com/X.mp4', caption, replyMarkup, true, 'video')).rejects.toThrow('429');
    expect(bot.telegram.sendMessage).toHaveBeenCalledTimes(1);
    expect(bot.telegram.sendMessage.mock.calls[0][1]).toContain('<tg-spoiler>');
    expect(bot.telegram.sendVideo).not.toHaveBeenCalled();
  });

  test('does not treat a lookalike domain as Imgur', async () => {
    const bot = makeMockBot();
    await sendMediaToChat(bot, 'chat1', 'https://notimgur.com/pic.jpg', caption, replyMarkup, false, 'image');
    expect(bot.telegram.sendPhoto).toHaveBeenCalled();
  });

  test('sends photo for image type', async () => {
    const bot = makeMockBot();
    await sendMediaToChat(bot, 'chat1', 'https://img.com/pic.jpg', caption, replyMarkup, false, 'image');

    expect(bot.telegram.sendPhoto).toHaveBeenCalledWith('chat1', 'https://img.com/pic.jpg', {
      parse_mode: 'HTML',
      caption,
      has_spoiler: false,
      reply_markup: replyMarkup,
    });
  });

  test('sends video for video type', async () => {
    const bot = makeMockBot();
    await sendMediaToChat(bot, 'chat1', 'https://vid.com/clip.mp4', caption, replyMarkup, false, 'video');

    expect(bot.telegram.sendVideo).toHaveBeenCalledWith('chat1', 'https://vid.com/clip.mp4', {
      parse_mode: 'HTML',
      caption,
      has_spoiler: false,
      reply_markup: replyMarkup,
    });
  });

  test('sends audio for audio type', async () => {
    const bot = makeMockBot();
    await sendMediaToChat(bot, 'chat1', 'https://snd.com/song.mp3', caption, replyMarkup, false, 'audio');

    expect(bot.telegram.sendAudio).toHaveBeenCalledWith('chat1', 'https://snd.com/song.mp3', {
      parse_mode: 'HTML',
      caption,
      reply_markup: replyMarkup,
    });
  });

  test('sends animation for animation type', async () => {
    const bot = makeMockBot();
    await sendMediaToChat(bot, 'chat1', 'https://img.com/anim.gif', caption, replyMarkup, false, 'animation');

    expect(bot.telegram.sendAnimation).toHaveBeenCalledWith('chat1', 'https://img.com/anim.gif', {
      parse_mode: 'HTML',
      caption,
      has_spoiler: false,
      reply_markup: replyMarkup,
    });
  });

  test('sends message with link for embeddable without spoiler', async () => {
    const bot = makeMockBot();
    await sendMediaToChat(bot, 'chat1', 'https://youtube.com/watch?v=abc', caption, replyMarkup, false, 'embeddable');

    expect(bot.telegram.sendMessage).toHaveBeenCalledWith('chat1', `${caption}\n\n🔗 https://youtube.com/watch?v=abc`, { parse_mode: 'HTML', reply_markup: replyMarkup });
  });

  test('tries sendVideo for embeddable with spoiler, falls back to message', async () => {
    const bot = makeMockBot();
    bot.telegram.sendVideo.mockRejectedValueOnce(new Error('unsupported'));

    await sendMediaToChat(bot, 'chat1', 'https://youtube.com/watch?v=abc', caption, replyMarkup, true, 'embeddable');

    expect(bot.telegram.sendVideo).toHaveBeenCalled();
    expect(bot.telegram.sendMessage).toHaveBeenCalledWith('chat1', expect.stringContaining('<tg-spoiler>'), expect.objectContaining({ parse_mode: 'HTML' }));
  });

  test('sends plain message with link for null media type', async () => {
    const bot = makeMockBot();
    await sendMediaToChat(bot, 'chat1', 'https://example.com/file', caption, replyMarkup, false, null);

    expect(bot.telegram.sendMessage).toHaveBeenCalledWith('chat1', `${caption}\n\n🔗 https://example.com/file`, { parse_mode: 'HTML', reply_markup: replyMarkup });
  });

  test('falls back to plain message when sendPhoto fails', async () => {
    const bot = makeMockBot();
    bot.telegram.sendPhoto.mockRejectedValueOnce(new Error('file too large'));

    await sendMediaToChat(bot, 'chat1', 'https://img.com/huge.jpg', caption, replyMarkup, false, 'image');

    expect(bot.telegram.sendMessage).toHaveBeenCalledWith('chat1', expect.stringContaining('🖼️'), expect.objectContaining({ parse_mode: 'HTML' }));
  });

  test('falls back to plain message when sendAnimation fails', async () => {
    const bot = makeMockBot();
    bot.telegram.sendAnimation.mockRejectedValueOnce(new Error('bad gateway'));

    await sendMediaToChat(bot, 'chat1', 'https://img.com/anim.gif', caption, replyMarkup, false, 'animation');

    expect(bot.telegram.sendMessage).toHaveBeenCalledWith('chat1', expect.stringContaining('🎞️'), expect.objectContaining({ parse_mode: 'HTML' }));
  });

  test('Twitter video: falls back to message with link when sendVideo fails', async () => {
    const bot = makeMockBot();
    bot.telegram.sendVideo.mockRejectedValueOnce(new Error('video too large'));

    await sendMediaToChat(bot, 'chat1', 'https://video.twimg.com/ext_tw_video/123/pu/vid/720x1280/abc.mp4', caption, replyMarkup, false, 'video');

    expect(bot.telegram.sendMessage).toHaveBeenCalledWith(
      'chat1',
      expect.stringContaining('Video attachment (click to view)'),
      expect.objectContaining({ parse_mode: 'HTML' }),
    );
  });

  test('non-Twitter video: falls back to emoji message when sendVideo fails', async () => {
    const bot = makeMockBot();
    bot.telegram.sendVideo.mockRejectedValueOnce(new Error('video too large'));

    await sendMediaToChat(bot, 'chat1', 'https://example.com/clip.mp4', caption, replyMarkup, false, 'video');

    expect(bot.telegram.sendMessage).toHaveBeenCalledWith('chat1', expect.stringContaining('🎥'), expect.objectContaining({ parse_mode: 'HTML' }));
  });

  test('passes hasSpoiler flag to sendPhoto', async () => {
    const bot = makeMockBot();
    await sendMediaToChat(bot, 'chat1', 'https://img.com/nsfw.jpg', caption, replyMarkup, true, 'image');

    expect(bot.telegram.sendPhoto).toHaveBeenCalledWith('chat1', expect.any(String), expect.objectContaining({ has_spoiler: true }));
  });

  test('embeddable without spoiler falls back to sendPhoto when sendMessage fails', async () => {
    const bot = makeMockBot();
    bot.telegram.sendMessage.mockRejectedValueOnce(new Error('bad request'));

    await sendMediaToChat(bot, 'chat1', 'https://youtube.com/watch?v=abc', caption, replyMarkup, false, 'embeddable');

    expect(bot.telegram.sendPhoto).toHaveBeenCalledWith('chat1', 'https://youtube.com/watch?v=abc', expect.objectContaining({ parse_mode: 'HTML', has_spoiler: false }));
  });
});

// ---------------------------------------------------------------------------
// fetchCommunities
// ---------------------------------------------------------------------------
describe('fetchCommunities', () => {
  test('fetches and parses communities successfully', async () => {
    const communities: CommunityInfo[] = [
      { address: 'a.bso', title: 'A' },
      { address: 'b.bso', title: 'B' },
    ];
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ communities }),
    });

    const config = makeMockConfig();
    (config.parseCommunities as any).mockReturnValue(communities);

    const result = await fetchCommunities(config);
    expect(result).toEqual(communities);
    expect(mockFetch).toHaveBeenCalledWith(config.listUrl, expect.objectContaining({ signal: expect.any(AbortSignal) }));
  });

  test('one unavailable board list is retried and other lists are cached between cycles', async () => {
    const { getBotConfig } = await import('../src/bot-configs.js');
    const config = getBotConfig('5chan-feed');
    const safe = { features: { safeForWork: true } };
    let failures = 1;
    mockFetch.mockImplementation(async (url: string) => {
      if (url.endsWith('-defaults.json')) return { ok: true, json: async () => ({ directories: { a: safe, g: safe } }) };
      if (url.endsWith('-a-directory.json') && failures-- > 0) throw new Error('offline');
      return { ok: true, json: async () => ({ boards: [{ address: url.endsWith('-a-directory.json') ? 'a.bso' : 'g.bso' }] }) };
    });
    expect(await fetchCommunities(config)).toMatchObject([{ address: 'g.bso' }]);
    expect(await fetchCommunities(config)).toMatchObject([{ address: 'a.bso' }, { address: 'g.bso' }]);
    const urls = mockFetch.mock.calls.map(([url]) => url);
    expect(urls.filter((url) => url.endsWith('-g-directory.json'))).toHaveLength(1);
    expect(urls.filter((url) => url.endsWith('-defaults.json'))).toHaveLength(2);
  });

  test('refreshes default safety before cache expiry and reloads board winners after five minutes', async () => {
    const { getBotConfig } = await import('../src/bot-configs.js');
    const config = getBotConfig('5chan-feed');
    let safeForWork = true;
    let winner = 'a.bso';
    mockFetch.mockImplementation(async (url: string) => ({
      ok: true,
      json: async () => (url.endsWith('-defaults.json') ? { directories: { g: { features: { safeForWork } } } } : { boards: [{ address: winner }] }),
    }));
    vi.useFakeTimers();
    try {
      expect(await fetchCommunities(config)).toMatchObject([{ address: 'a.bso' }]);
      safeForWork = false;
      expect(await fetchCommunities(config)).toEqual([]);
      safeForWork = true;
      winner = 'b.bso';
      expect(await fetchCommunities(config)).toMatchObject([{ address: 'b.bso' }]);
      winner = 'c.bso';
      await vi.advanceTimersByTimeAsync(300_000);
      expect(await fetchCommunities(config)).toMatchObject([{ address: 'c.bso' }]);
    } finally {
      vi.useRealTimers();
    }
  });

  test.each([
    {},
    {
      boards: [
        { address: 'bad.bso', score: { toString: null } },
        { address: 'second.bso', score: 1 },
      ],
    },
    { boards: [{ address: 'bad.bso', addedAt: '2026-01-02' }, { address: 'second.bso' }] },
    { directoryCode: 'wrong', boards: [{ address: 'bad.bso' }] },
  ])('retries an invalid response next cycle without dropping healthy directories %j', async (invalid) => {
    const { getBotConfig } = await import('../src/bot-configs.js');
    const config = getBotConfig('5chan-feed');
    const safe = { features: { safeForWork: true } };
    let response: unknown = invalid;
    mockFetch.mockImplementation(async (url: string) => ({
      ok: true,
      json: async () => {
        if (url.endsWith('-defaults.json')) return { directories: { a: safe, g: safe } };
        return url.endsWith('-a-directory.json') ? response : { boards: [{ address: 'g.bso' }] };
      },
    }));
    expect(await fetchCommunities(config)).toMatchObject([{ address: 'g.bso' }]);
    response = { boards: [{ address: 'a.bso' }] };
    expect(await fetchCommunities(config)).toMatchObject([{ address: 'a.bso' }, { address: 'g.bso' }]);
  });

  test('returns empty array on network error', async () => {
    mockFetch.mockRejectedValue(new Error('network error'));

    const result = await fetchCommunities(makeMockConfig());
    expect(result).toEqual([]);
  });

  test('returns empty array on non-ok response', async () => {
    mockFetch.mockResolvedValue({ ok: false, status: 404 });

    const result = await fetchCommunities(makeMockConfig());
    expect(result).toEqual([]);
  });

  test('filters NSFW communities when filterNsfw is true', async () => {
    const communities: CommunityInfo[] = [{ address: 'safe.bso', safeForWork: true }, { address: 'nsfw.bso', safeForWork: false }, { address: 'unknown.bso' }];
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ communities }),
    });

    const config = makeMockConfig({ filterNsfw: true });
    (config.parseCommunities as any).mockReturnValue(communities);

    const result = await fetchCommunities(config);
    expect(result).toHaveLength(2);
    expect(result.map((c) => c.address)).toEqual(['safe.bso', 'unknown.bso']);
  });

  test('does not filter when filterNsfw is false', async () => {
    const communities: CommunityInfo[] = [
      { address: 'safe.bso', safeForWork: true },
      { address: 'nsfw.bso', safeForWork: false },
    ];
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ communities }),
    });

    const config = makeMockConfig({ filterNsfw: false });
    (config.parseCommunities as any).mockReturnValue(communities);

    const result = await fetchCommunities(config);
    expect(result).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// startFeedBot env validation
// ---------------------------------------------------------------------------
describe('startFeedBot', () => {
  test('throws if neither FEED_BOT_CHAT nor FEED_BOT_GROUP is set', async () => {
    process.env.BOT_TOKEN = 'test-token';
    const bot = makeMockBot();

    await expect(startFeedBot(bot, makeMockConfig())).rejects.toThrow('At least one of FEED_BOT_CHAT or FEED_BOT_GROUP must be set');
  });

  test('throws if BOT_TOKEN is not set', async () => {
    process.env.FEED_BOT_CHAT = '-100111';
    const bot = makeMockBot();

    await expect(startFeedBot(bot, makeMockConfig())).rejects.toThrow('BOT_TOKEN not set');
  });
});

// ---------------------------------------------------------------------------
// _resetState
// ---------------------------------------------------------------------------
describe('_resetState', () => {
  test('clears processedCids', () => {
    mockReadFileSync.mockReturnValue(JSON.stringify({ Cids: ['a', 'b'] }));
    loadOldPosts();
    expect(_getProcessedCids().size).toBe(2);

    _resetState();
    expect(_getProcessedCids().size).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// startFeedBot cycle loop
// ---------------------------------------------------------------------------
describe('startFeedBot cycles', () => {
  const CHAT = '-100111';
  const GROUP = '-100222';
  const community: CommunityInfo = { address: 'board.bso' };

  function makePost(cid: string, overrides: Record<string, any> = {}) {
    return { cid, title: `Title ${cid}`, content: 'Body', timestamp: Math.floor(Date.now() / 1000), author: { address: '12D3KooWAuthor' }, ...overrides };
  }

  function makeComment(overrides: Record<string, any> = {}) {
    return {
      updatedAt: Math.floor(Date.now() / 1000),
      removed: false,
      update: vi.fn(async () => {}),
      // Delivers the CommentUpdate as soon as the bot listens, so the 10s wait resolves immediately.
      on: vi.fn((event: string, listener: () => void) => {
        if (event === 'update') listener();
      }),
      removeListener: vi.fn(),
      stop: vi.fn(async () => {}),
      ...overrides,
    };
  }

  function serveCommunity(posts: any[]) {
    mockPkc.getCommunity.mockResolvedValue({ address: community.address, posts: { pages: { hot: { comments: posts } } } });
  }

  // Lets startFeedBot run `cycles` full cycles; the next cycle sees the shutdown flag right after fetching the list.
  function serveCycles(cycles: number, communities: CommunityInfo[] = [community]) {
    let fetches = 0;
    mockFetch.mockImplementation(async () => {
      fetches += 1;
      if (fetches > cycles) setShuttingDown(true);
      return { ok: true, json: async () => ({ communities }) };
    });
  }

  async function runCycles(bot: any, cycles: number) {
    serveCycles(cycles);
    const run = startFeedBot(bot, makeMockConfig());
    await vi.advanceTimersByTimeAsync(cycles * 40_000);
    await run;
  }

  function sendsTo(bot: any, chatId: string) {
    return bot.telegram.sendMessage.mock.calls.filter((call: any[]) => call[0] === chatId).length;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    process.env.BOT_TOKEN = 'test-token';
    process.env.FEED_BOT_CHAT = CHAT;
    mockReadFileSync.mockReset().mockImplementation(() => {
      throw new Error('ENOENT: no such file or directory');
    });
    mockWriteFileSync.mockReset();
    mockRenameSync.mockReset();
    mockPkc.getCommunity.mockReset();
    mockPkc.createComment.mockReset().mockImplementation(async () => makeComment());
    mockPkc.getComment.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test('requests the new page with an object and uses the pinned board key when available', async () => {
    const getPage = vi.fn().mockResolvedValue({ comments: [makePost('QmPagePost')] });
    mockPkc.getCommunity.mockResolvedValue({ address: 'board.bso', posts: { pageCids: { new: 'QmPage' }, getPage } });
    const bot = makeMockBot();
    serveCycles(1, [{ address: 'board.bso', publicKey: 'publicKey' }]);
    const run = startFeedBot(bot, makeMockConfig());
    await vi.advanceTimersByTimeAsync(70_000);
    await run;
    expect(mockPkc.getCommunity).toHaveBeenCalledWith({ name: 'board.bso', publicKey: 'publicKey' });
    expect(getPage).toHaveBeenCalledWith({ cid: 'QmPage' });
    expect(sendsTo(bot, CHAT)).toBe(1);
    expect(mockPkc.getComment).not.toHaveBeenCalled();
  });

  test('skips live communities that became unsafe after the directory snapshot', async () => {
    mockPkc.getCommunity.mockResolvedValue({
      address: community.address,
      features: { safeForWork: false },
      posts: { pages: { hot: { comments: [makePost('QmNew')] } } },
    });
    const bot = makeMockBot();
    serveCycles(1);
    const run = startFeedBot(bot, makeMockConfig({ filterNsfw: true }));
    await vi.advanceTimersByTimeAsync(40_000);
    await run;
    expect(mockPkc.createComment).not.toHaveBeenCalled();
    expect(bot.telegram.sendMessage).not.toHaveBeenCalled();
  });

  test('does not resend a post when saving history.json fails', async () => {
    mockReadFileSync.mockReturnValue(JSON.stringify({ Cids: [] }));
    mockWriteFileSync.mockImplementation(() => {
      throw new Error('ENOSPC: no space left on device');
    });
    serveCommunity([makePost('QmPost1')]);
    const bot = makeMockBot();

    await runCycles(bot, 3);

    expect(sendsTo(bot, CHAT)).toBe(1);
  });

  test('formats Markdown safely in both standalone messages and media captions', async () => {
    const content = '**Strong** *italic* ~~old~~ `code` [read](https://bitsocial.net/path?a=1&b=2) <script> text';
    serveCommunity([makePost('QmText', { content }), makePost('QmMedia', { content, link: 'https://example.com/image.jpg' })]);
    const bot = makeMockBot();
    await runCycles(bot, 1);
    for (const html of [bot.telegram.sendMessage.mock.calls[0][1], bot.telegram.sendPhoto.mock.calls[0][2].caption]) {
      expect(html).toContain('<b>Strong</b> <i>italic</i> <s>old</s> <code>code</code>');
      expect(html).toContain('<a href="https://bitsocial.net/path?a=1&amp;b=2">read</a>');
      expect(html).toContain('&lt;script&gt; text');
    }
  });

  test.each(['[image](https://i.imgur.com/abc.jpg)', '<spoiler>https://example.com/image.jpg</spoiler>'])('disables previews for %s in the body', async (content) => {
    serveCommunity([makePost('QmText', { content })]);
    const bot = makeMockBot();
    await runCycles(bot, 1);
    expect(bot.telegram.sendMessage.mock.calls[0][2].link_preview_options).toEqual({ is_disabled: true });
  });

  test('skips posts older than 2 days and deleted posts without subscribing to comment updates', async () => {
    const threeDaysAgo = Math.floor(Date.now() / 1000) - 3 * 24 * 60 * 60;
    serveCommunity([makePost('QmOld', { timestamp: threeDaysAgo }), makePost('QmDeleted', { deleted: true })]);
    const bot = makeMockBot();

    await runCycles(bot, 2);

    expect(mockPkc.createComment).not.toHaveBeenCalled();
    expect(bot.telegram.sendMessage).not.toHaveBeenCalled();
  });

  // Every send to the group fails during the first cycle only (e.g. a 429 burst).
  async function groupDownInFirstCycle(chatId: string) {
    if (chatId === GROUP && mockFetch.mock.calls.length === 1) throw new Error('429: Too Many Requests');
    return {};
  }

  test('retries a text post in the chat whose send failed, without resending to the chat that got it', async () => {
    process.env.FEED_BOT_GROUP = GROUP;
    serveCommunity([makePost('QmPost1')]);
    const bot = makeMockBot();
    bot.telegram.sendMessage.mockImplementation(groupDownInFirstCycle);

    await runCycles(bot, 2);

    expect(sendsTo(bot, CHAT)).toBe(1);
    expect(sendsTo(bot, GROUP)).toBe(2);
    const lastHistory = JSON.parse(mockWriteFileSync.mock.calls.at(-1)![1]);
    expect(lastHistory.Cids).toEqual(['QmPost1']);
  });

  test('retries a media post in the chat whose send failed, without resending to the chat that got it', async () => {
    process.env.FEED_BOT_GROUP = GROUP;
    serveCommunity([makePost('QmPost1', { link: 'https://img.com/pic.jpg' })]);
    const bot = makeMockBot();
    // Both the photo and sendMediaToChat's plain-message fallback fail for the group.
    bot.telegram.sendPhoto.mockImplementation(groupDownInFirstCycle);
    bot.telegram.sendMessage.mockImplementation(groupDownInFirstCycle);

    await runCycles(bot, 2);

    const photosTo = (chatId: string) => bot.telegram.sendPhoto.mock.calls.filter((call: any[]) => call[0] === chatId).length;
    expect(photosTo(CHAT)).toBe(1);
    expect(photosTo(GROUP)).toBe(2);
  });

  test('treats a bare CID from history.json as delivered to every chat', async () => {
    process.env.FEED_BOT_GROUP = GROUP;
    mockReadFileSync.mockReturnValue(JSON.stringify({ Cids: ['QmPost1'] }));
    serveCommunity([makePost('QmPost1')]);
    const bot = makeMockBot();

    await runCycles(bot, 1);

    expect(bot.telegram.sendMessage).not.toHaveBeenCalled();
    expect(mockPkc.createComment).not.toHaveBeenCalled();
  });

  test('a crawl abandoned by the 6-minute timeout does not resend a post that a later crawl already sent', async () => {
    serveCommunity([makePost('QmPost1')]);
    // Crawl A's comment.update() stalls until released; later crawls get a responsive comment.
    let releaseStalledUpdate!: () => void;
    const stalledComment = makeComment({ update: vi.fn(() => new Promise<void>((resolve) => (releaseStalledUpdate = resolve))) });
    mockPkc.createComment.mockResolvedValueOnce(stalledComment);
    const bot = makeMockBot();
    serveCycles(3);
    const run = startFeedBot(bot, makeMockConfig());

    // Cycle 1 gives up on crawl A after 6 minutes (A keeps running); cycle 2's crawl B sends the post.
    await vi.advanceTimersByTimeAsync(6 * 60 * 1000 + 35_000);
    expect(sendsTo(bot, CHAT)).toBe(1);

    // Crawl A resumes past its earlier history check.
    releaseStalledUpdate();
    await vi.advanceTimersByTimeAsync(80_000);
    await run;

    expect(sendsTo(bot, CHAT)).toBe(1);
  });

  test('a later crawl that queued the same post while the abandoned crawl was still sending it does not send it again', async () => {
    serveCommunity([makePost('QmPost1')]);
    const bot = makeMockBot();
    // Crawl A's send is slow enough to outlast the 6-minute crawl timeout.
    let releaseSlowSend!: () => void;
    bot.telegram.sendMessage.mockImplementationOnce(() => new Promise((resolve) => (releaseSlowSend = () => resolve({}))));
    serveCycles(2);
    const run = startFeedBot(bot, makeMockConfig());

    // Cycle 2's crawl B verifies the post and queues it behind crawl A's in-flight send.
    await vi.advanceTimersByTimeAsync(6 * 60 * 1000 + 35_000);
    expect(sendsTo(bot, CHAT)).toBe(1);

    releaseSlowSend();
    await vi.advanceTimersByTimeAsync(6 * 60 * 1000 + 80_000);
    await run;

    expect(sendsTo(bot, CHAT)).toBe(1);
  });

  // Two communities in one batch: QmPost1's send is held in flight and QmPost2's send waits behind it in the queue.
  function holdFirstSendWithAnotherQueued(bot: any) {
    const other: CommunityInfo = { address: 'other.bso' };
    mockFetch.mockResolvedValue({ ok: true, json: async () => ({ communities: [community, other] }) });
    mockPkc.getCommunity.mockImplementation(async ({ address }: { address: string }) => ({
      address,
      posts: { pages: { hot: { comments: [makePost(address === community.address ? 'QmPost1' : 'QmPost2')] } } },
    }));
    let releaseFirstSend!: () => void;
    bot.telegram.sendMessage.mockImplementationOnce(() => new Promise((resolve) => (releaseFirstSend = () => resolve({}))));
    return () => releaseFirstSend();
  }

  test('queued sends do not start once shutdown has begun', async () => {
    const bot = makeMockBot();
    const releaseFirstSend = holdFirstSendWithAnotherQueued(bot);
    const run = startFeedBot(bot, makeMockConfig());
    await vi.advanceTimersByTimeAsync(100);
    expect(bot.telegram.sendMessage).toHaveBeenCalledTimes(1);

    setShuttingDown(true);
    releaseFirstSend();
    await vi.advanceTimersByTimeAsync(100);
    await run;

    expect(bot.telegram.sendMessage).toHaveBeenCalledTimes(1);
    expect(_getProcessedCids().has('QmPost1')).toBe(true);
  });

  test('waitForPendingSends resolves once the in-flight send is recorded', async () => {
    const bot = makeMockBot();
    const releaseFirstSend = holdFirstSendWithAnotherQueued(bot);
    const run = startFeedBot(bot, makeMockConfig());
    await vi.advanceTimersByTimeAsync(100);

    setShuttingDown(true);
    let drained = false;
    void waitForPendingSends(5_000).then(() => (drained = true));
    await vi.advanceTimersByTimeAsync(100);
    expect(drained).toBe(false);

    releaseFirstSend();
    await vi.advanceTimersByTimeAsync(100);
    expect(drained).toBe(true);
    expect(_getProcessedCids().has('QmPost1')).toBe(true);
    await run;
  });
});
