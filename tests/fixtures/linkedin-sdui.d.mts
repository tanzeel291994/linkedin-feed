export interface SduiPost {
  urn?: string;
  author: string;
  headline?: string;
  text?: string;
  profile?: string;
  reactions?: number;
  comments?: number;
  age?: string;
  media?: boolean;
  repostedBy?: string;
  liked?: boolean;
  hashtags?: string[];
  mentions?: string[];
}

export function renderSduiPost(post: SduiPost): string;
export function renderSduiFeed(posts?: SduiPost[]): string;
export const SDUI_POSTS: SduiPost[];

export interface SocialProofOptions {
  connection?: string;
  verb?: string;
  author?: string;
  degree?: string;
  headline?: string;
  age?: string;
  text?: string;
  profile?: string;
  reactions?: number;
  comments?: number;
}

export function renderSocialProofPost(options?: SocialProofOptions): string;
export function renderSocialProofFeed(overrides?: SocialProofOptions): string;

export interface ActivityOptions {
  author?: string;
  age?: string;
  text?: string;
  reactions?: number;
  comments?: number;
  reposts?: number;
  profile?: string;
  documentTitle?: string;
}

export function renderActivityPost(options?: ActivityOptions): string;
export function renderActivityFeed(overrides?: ActivityOptions): string;
