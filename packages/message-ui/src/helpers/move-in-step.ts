/**
 * Loading circles and dots move in steps (see --animate-spin in globals.css). With a
 * rhythm of its own each, ten of them would draw the page ten times as often. So all
 * of them move at the same moment.
 */
export function moveInStep(): void {
  document.addEventListener("animationstart", ({ target }) => {
    if (!(target instanceof Element)) return;
    for (const animation of target.getAnimations()) {
      if (animation.effect?.getTiming().iterations === Infinity) animation.startTime = 0;
    }
  });
}
