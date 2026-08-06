export interface DriftedPost {
  author: string;
  headline?: string;
  text?: string;
  reactions?: number;
  profile: string;
}

export function renderDriftedPost(post: DriftedPost): string;
export function renderDriftedFeed(count?: number): string;
