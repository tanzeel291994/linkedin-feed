export interface FixturePost {
  urn: string;
  author: string;
  headline?: string;
  profile?: string;
  text?: string;
  age?: string;
  reactions?: number | null;
  comments?: number | null;
  media?: boolean;
  repostedBy?: string;
  liked?: boolean;
}

export function renderPost(post: FixturePost): string;
export function renderFeed(posts: FixturePost[]): string;
export function renderSampleFeed(): string;
export const SAMPLE_POSTS: FixturePost[];
