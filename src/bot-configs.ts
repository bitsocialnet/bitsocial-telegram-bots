import { getShortAddress } from '@pkcprotocol/pkc-js';
import PQueue from 'p-queue';
import type { BotConfig, CommunityInfo } from './types.js';

const directoriesUrl = 'https://raw.githubusercontent.com/bitsocialnet/lists/master/5chan-directories';
// Match the static tie-break in 5chan's directory-list-utils and known-5chan-developers.json.
const developerOwners = new Set(['estebanabaroa.bso', 'rinse12.bso', 'bitsocialist.bso', 'plebeius.bso']);

interface Board {
  address: string;
  publicKey?: string;
  owner?: string;
  score?: number;
  addedAt?: number;
  nsfw?: boolean;
  features?: { safeForWork?: boolean; nsfw?: boolean };
}

function rankBoards(a: Board, b: Board) {
  return (
    (b.score ?? 0) - (a.score ?? 0) ||
    Number(developerOwners.has(b.owner ?? '')) - Number(developerOwners.has(a.owner ?? '')) ||
    (a.addedAt ?? Number.MAX_SAFE_INTEGER) - (b.addedAt ?? Number.MAX_SAFE_INTEGER) ||
    a.address.localeCompare(b.address)
  );
}

function selectBoard(data: unknown, code: string): Board | undefined {
  if (!data || typeof data !== 'object' || !('boards' in data) || !Array.isArray(data.boards)) return;
  if ('directoryCode' in data && data.directoryCode !== code) return;
  // An unrankable candidate makes the winner ambiguous. Skip only this directory and retry next cycle.
  const valid = data.boards.every(
    (board: Board) =>
      typeof board?.address === 'string' &&
      board.address.trim() &&
      (board.score === undefined || Number.isFinite(board.score)) &&
      (board.addedAt === undefined || Number.isFinite(board.addedAt)) &&
      (board.publicKey === undefined || typeof board.publicKey === 'string') &&
      (board.owner === undefined || typeof board.owner === 'string'),
  );
  if (!valid) return;
  const winner: Board | undefined = [...data.boards].sort(rankBoards)[0];
  if (!winner || winner.nsfw || winner.features?.nsfw || winner.features?.safeForWork === false) return;
  return winner;
}

const fiveChanFeed: BotConfig = {
  name: '5chan-feed',
  clientName: '5chan',
  clientBaseUrl: 'https://5chan.app',
  listUrl: `${directoriesUrl}/5chan-directories-defaults.json`,

  async parseCommunities(data, loadList) {
    const directories = data?.directories;
    if (!directories || typeof directories !== 'object' || Array.isArray(directories)) return [];
    const queue = new PQueue({ concurrency: 5 });
    const boards = await Promise.all(
      Object.keys(directories).map((code) =>
        queue.add(async (): Promise<CommunityInfo | undefined> => {
          const directory = directories[code];
          if (!/^[a-z0-9]+$/.test(code) || code === 'trash' || directory?.features?.safeForWork !== true) return;
          if (directory.directoryCode !== undefined && directory.directoryCode !== code) return;
          const winner = await loadList(`${directoriesUrl}/5chan-${code}-directory.json`, (data) => selectBoard(data, code));
          if (!winner) return;
          return {
            address: winner.address,
            publicKey: winner.publicKey,
            title: directory.title,
            directoryCode: code,
            safeForWork: true,
          };
        }),
      ),
    );
    return boards.filter((board): board is CommunityInfo => !!board);
  },

  getPostUrl(community: CommunityInfo, cid: string): string {
    const board = community.directoryCode || getShortAddress({ name: community.address });
    return `${this.clientBaseUrl}/#/${board}/thread/${cid}`;
  },

  getPostButtons(community: CommunityInfo, cid: string) {
    return [{ text: 'View on 5chan', url: this.getPostUrl(community, cid) }];
  },

  getCommunityLabel(community: CommunityInfo): string {
    if (community.directoryCode) {
      return `/${community.directoryCode}/`;
    }
    return `p/${getShortAddress({ name: community.address })}`;
  },

  filterNsfw: true,
};

export const botConfigs: Record<string, BotConfig> = {
  '5chan-feed': fiveChanFeed,
};

export function getBotConfig(name: string): BotConfig {
  const config = botConfigs[name];
  if (!config) {
    const available = Object.keys(botConfigs).join(', ');
    throw new Error(`Unknown bot "${name}". Available bots: ${available}`);
  }
  return config;
}
