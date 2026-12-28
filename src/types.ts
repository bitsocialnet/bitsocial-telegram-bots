export interface CommunityInfo {
  address: string;
  publicKey?: string;
  title?: string;
  directoryCode?: string;
  safeForWork?: boolean;
}

export type LoadList = <T>(url: string, parse: (data: unknown) => T | undefined) => Promise<T | undefined>;

export interface BotConfig {
  name: string;
  clientName: string;
  clientBaseUrl: string;
  listUrl: string;
  parseCommunities: (data: any, loadList: LoadList) => CommunityInfo[] | Promise<CommunityInfo[]>;
  getPostUrl: (community: CommunityInfo, cid: string) => string;
  getPostButtons: (community: CommunityInfo, cid: string) => { text: string; url: string }[];
  getCommunityLabel: (community: CommunityInfo) => string;
  filterNsfw?: boolean;
}
