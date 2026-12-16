// Build stamp shown on the loading screen, in the HUD corner and in F3, so a
// playtest screenshot always says which build it came from. The commit SHA is
// injected by CI (VITE_BUILD_SHA=${{ github.sha }} in deploy.yml); a local
// build shows "local". Round/date are bumped by hand each round.
const sha = (import.meta.env && import.meta.env.VITE_BUILD_SHA) || 'local';
export const BUILD = {
  round: '第十六輪 r16',
  date: '2026-12-16',
  sha: String(sha).slice(0, 7),
};
export const BUILD_LABEL = `${BUILD.round} · ${BUILD.sha} · ${BUILD.date}`;
