/**
 * Restarts every CSS animation on an element and its subtree, as remounting
 * under a new React `key` did. A browser without the Web Animations API, or
 * jsdom, is a no-op.
 */
export function restartAnimation(el: Element): void {
  if (typeof el.getAnimations !== "function") return;
  for (const animation of el.getAnimations({ subtree: true })) {
    animation.cancel();
    animation.play();
  }
}
