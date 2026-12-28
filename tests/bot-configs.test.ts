import { describe, test, expect, vi } from 'vitest';

vi.mock('@pkcprotocol/pkc-js', () => ({
  getShortAddress: vi.fn(({ name }: { name: string }) => `${name.slice(0, 12)}...`),
}));

import { botConfigs, getBotConfig } from '../src/bot-configs.js';
import type { CommunityInfo, LoadList } from '../src/types.js';

const fiveChanConfig = botConfigs['5chan-feed'];

describe('getBotConfig', () => {
  test('returns config for valid bot name', () => {
    const config = getBotConfig('5chan-feed');
    expect(config).toBeDefined();
    expect(config.name).toBe('5chan-feed');
  });

  test('throws for unknown bot name', () => {
    expect(() => getBotConfig('nonexistent')).toThrow('Unknown bot "nonexistent"');
  });

  test('error message includes available bots', () => {
    expect(() => getBotConfig('bad')).toThrow('Available bots: 5chan-feed');
  });
});

describe('5chan-feed config', () => {
  test('has correct name and client info', () => {
    expect(fiveChanConfig.name).toBe('5chan-feed');
    expect(fiveChanConfig.clientName).toBe('5chan');
    expect(fiveChanConfig.clientBaseUrl).toBe('https://5chan.app');
  });

  test('has correct list URL pointing to bitsocialnet/lists', () => {
    expect(fiveChanConfig.listUrl).toContain('bitsocialnet/lists');
    expect(fiveChanConfig.listUrl).toContain('5chan-directories/5chan-directories-defaults.json');
  });

  test('has filterNsfw enabled', () => {
    expect(fiveChanConfig.filterNsfw).toBe(true);
  });

  describe('parseCommunities', () => {
    const loader =
      (fetchJson: (url: string) => Promise<unknown>): LoadList =>
      async (url, parse) =>
        parse(await fetchJson(url));
    const safe = { features: { safeForWork: true } };
    const defaults = { directories: { g: { title: 'Technology', ...safe } } };

    test('loads the winning board and its public key for a safe directory', async () => {
      const load = vi.fn().mockResolvedValue({
        boards: [
          { address: 'low.bso', score: 1 },
          { address: 'tech.bso', publicKey: 'key', score: 2 },
        ],
      });
      const result = await fiveChanConfig.parseCommunities(defaults, loader(load));
      expect(load).toHaveBeenCalledWith('https://raw.githubusercontent.com/bitsocialnet/lists/master/5chan-directories/5chan-g-directory.json');
      expect(result).toEqual([{ address: 'tech.bso', publicKey: 'key', title: 'Technology', directoryCode: 'g', safeForWork: true }]);
    });

    test('breaks equal scores by known developer, then earliest addition, then address', async () => {
      const load = vi.fn().mockResolvedValue({
        boards: [
          { address: 'other.bso', addedAt: 1 },
          { address: 'later.bso', owner: 'rinse12.bso', addedAt: 3 },
          { address: 'z.bso', owner: 'bitsocialist.bso', addedAt: 2 },
          { address: 'a.bso', owner: 'estebanabaroa.bso', addedAt: 2 },
        ],
      });
      expect(await fiveChanConfig.parseCommunities(defaults, loader(load))).toMatchObject([{ address: 'a.bso' }]);
    });

    test('skips unsafe, unclassified, invalid and special directory codes without requesting them', async () => {
      const load = vi.fn();
      const directories = { b: { features: { safeForWork: false } }, noFlag: {}, trash: safe, '../x': safe, a: { ...safe, directoryCode: 'b' } };
      expect(await fiveChanConfig.parseCommunities({ directories }, loader(load))).toEqual([]);
      expect(load).not.toHaveBeenCalled();
    });

    test('a missing list, malformed board, mismatched code or unsafe winner does not drop the other boards', async () => {
      const directories = { a: safe, b: safe, c: safe, d: safe, e: safe, g: safe };
      const load = vi
        .fn()
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce({ boards: [{ address: null }] })
        .mockResolvedValueOnce({ directoryCode: 'wrong', boards: [{ address: 'other.bso' }] })
        .mockResolvedValueOnce({ boards: [{ address: 'adult.bso', nsfw: true }] })
        .mockResolvedValueOnce({ boards: [{ address: 'adult.bso', features: { safeForWork: false } }] })
        .mockResolvedValueOnce({ boards: [{ address: 'tech.bso' }] });
      expect(await fiveChanConfig.parseCommunities({ directories }, loader(load))).toMatchObject([{ address: 'tech.bso', directoryCode: 'g' }]);
    });

    test.each([null, undefined, {}, { directories: [] }, { directories: 'invalid' }])('ignores malformed defaults %j', async (data) => {
      const load = vi.fn();
      expect(await fiveChanConfig.parseCommunities(data, loader(load))).toEqual([]);
      expect(load).not.toHaveBeenCalled();
    });
  });

  describe('getPostUrl', () => {
    test('uses directoryCode when present', () => {
      const community: CommunityInfo = {
        address: 'news.bso',
        directoryCode: 'n',
      };
      const url = fiveChanConfig.getPostUrl(community, 'QmAbc123');
      expect(url).toBe('https://5chan.app/#/n/thread/QmAbc123');
    });

    test('falls back to short address when no directoryCode', () => {
      const community: CommunityInfo = { address: 'some-long-address.bso' };
      const url = fiveChanConfig.getPostUrl(community, 'QmAbc123');
      expect(url).toContain('https://5chan.app/#/');
      expect(url).toContain('/thread/QmAbc123');
    });

    test('includes the CID in the URL', () => {
      const community: CommunityInfo = { address: 'test.bso', directoryCode: 't' };
      const cid = 'QmXyz789';
      expect(fiveChanConfig.getPostUrl(community, cid)).toContain(cid);
    });
  });

  describe('getPostButtons', () => {
    test("returns a single button with 'View on 5chan'", () => {
      const community: CommunityInfo = { address: 'test.bso', directoryCode: 't' };
      const buttons = fiveChanConfig.getPostButtons(community, 'QmAbc123');
      expect(buttons).toHaveLength(1);
      expect(buttons[0].text).toBe('View on 5chan');
    });

    test('button URL matches getPostUrl output', () => {
      const community: CommunityInfo = { address: 'test.bso', directoryCode: 't' };
      const cid = 'QmAbc123';
      const buttons = fiveChanConfig.getPostButtons(community, cid);
      expect(buttons[0].url).toBe(fiveChanConfig.getPostUrl(community, cid));
    });
  });

  describe('getCommunityLabel', () => {
    test('returns /code/ format with directoryCode', () => {
      const community: CommunityInfo = { address: 'news.bso', directoryCode: 'n' };
      expect(fiveChanConfig.getCommunityLabel(community)).toBe('/n/');
    });

    test('returns p/shortAddr format without directoryCode', () => {
      const community: CommunityInfo = { address: 'long-address.bso' };
      const label = fiveChanConfig.getCommunityLabel(community);
      expect(label).toMatch(/^p\//);
    });
  });
});
