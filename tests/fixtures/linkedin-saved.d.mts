export interface SavedPost {
  urn?: string;
  author: string;
  profile: string;
  degree?: string;
  headline?: string;
  age?: string;
  text: string;
  media?: boolean;
}

export function renderSavedPost(post: SavedPost): string;
export function renderSavedPage(posts?: SavedPost[]): string;
export const SAVED_POSTS: SavedPost[];
