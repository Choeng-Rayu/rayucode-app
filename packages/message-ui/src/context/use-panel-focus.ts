import { useRef } from "react";

/**
 * Where the focus goes when the popover with the panel closes. A command opens
 * it from the input, so the focus returns there. If the circle has opened it, the
 * popover gives the focus back to the circle by itself. And after a click
 * somewhere else it stays where the user has clicked.
 */
export function usePanelFocus(onOpenChange: (open: boolean) => void, focusInput: () => void) {
  const openedByCircle = useRef(false);
  const clickedElsewhere = useRef(false);
  return {
    /** For the popover. It opens itself only when the circle is clicked. */
    onOpenChange: (open: boolean) => {
      if (open) openedByCircle.current = true;
      onOpenChange(open);
    },
    /** For the content of the popover. */
    onInteractOutside: () => {
      clickedElsewhere.current = true;
    },
    onCloseAutoFocus: (event: Event) => {
      if (!openedByCircle.current && !clickedElsewhere.current) {
        event.preventDefault();
        focusInput();
      }
      openedByCircle.current = false;
      clickedElsewhere.current = false;
    },
  };
}
