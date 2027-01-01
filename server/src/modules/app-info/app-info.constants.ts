import { PRODUCT_IDENTITY } from '@bookorbit/types';

export const APP_INFO_ROUTE = 'app-info';
export const DEFAULT_GITHUB_RELEASES_REPO = PRODUCT_IDENTITY.githubRepo;

export function githubLatestReleaseApiUrl(repo: string): string {
  return `https://api.github.com/repos/${repo}/releases/latest`;
}

export const GITHUB_RELEASES_API = githubLatestReleaseApiUrl(DEFAULT_GITHUB_RELEASES_REPO);
export const GITHUB_RELEASE_URL = `${PRODUCT_IDENTITY.sourceUrl}/releases/tag`;
export const UPDATE_CHECK_INTERVAL_MS = 600_000;
export const UPDATE_CHECK_TIMEOUT_MS = 10_000;
export const UPDATE_CHECK_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
export const SEMVER_RE = /^v\d+\.\d+\.\d+/;
