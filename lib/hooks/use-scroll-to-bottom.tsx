import { useCallback, useEffect, useRef, useState } from "react";

export function useScrollToBottom() {
  const containerRef = useRef<HTMLDivElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  // Tracking the container as state (not just a ref) lets the effects below
  // re-attach their listeners/observers whenever the scroll element actually
  // mounts or is swapped out by a conditional render. A plain ref would not
  // re-run the effects, leaving them bound to a stale (or null) node.
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const [isAtBottom, setIsAtBottom] = useState(true);
  const isAtBottomRef = useRef(true);
  const isUserScrollingRef = useRef(false);

  const setContainerRef = useCallback((node: HTMLDivElement | null) => {
    containerRef.current = node;
    setContainer(node);
  }, []);

  useEffect(() => {
    isAtBottomRef.current = isAtBottom;
  }, [isAtBottom]);

  const checkIfAtBottom = useCallback(() => {
    if (!containerRef.current) {
      return true;
    }
    const { scrollTop, scrollHeight, clientHeight } = containerRef.current;
    return scrollTop + clientHeight >= scrollHeight - 100;
  }, []);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = "smooth") => {
    if (!containerRef.current) {
      return;
    }
    containerRef.current.scrollTo({
      top: containerRef.current.scrollHeight,
      behavior,
    });
  }, []);

  useEffect(() => {
    if (!container) {
      return;
    }

    let scrollTimeout: ReturnType<typeof setTimeout>;

    // Only real input counts as the user scrolling. A `scroll` event also fires
    // for our own programmatic scrolls, and treating those as the user would
    // suppress the next auto-follow (e.g. when the assistant card mounts right
    // after the user bubble was scrolled into view).
    const markUserScrolling = () => {
      isUserScrollingRef.current = true;
      clearTimeout(scrollTimeout);
      scrollTimeout = setTimeout(() => {
        isUserScrollingRef.current = false;
      }, 150);
    };

    const handleScroll = () => {
      const atBottom = checkIfAtBottom();
      setIsAtBottom(atBottom);
      isAtBottomRef.current = atBottom;
    };

    container.addEventListener("scroll", handleScroll, { passive: true });
    container.addEventListener("wheel", markUserScrolling, { passive: true });
    container.addEventListener("touchmove", markUserScrolling, { passive: true });
    container.addEventListener("pointerdown", markUserScrolling, { passive: true });
    container.addEventListener("keydown", markUserScrolling);
    // Re-evaluate position on (re)attach — content may already overflow.
    const initialCheck = requestAnimationFrame(() => {
      setIsAtBottom(checkIfAtBottom());
    });
    return () => {
      container.removeEventListener("scroll", handleScroll);
      container.removeEventListener("wheel", markUserScrolling);
      container.removeEventListener("touchmove", markUserScrolling);
      container.removeEventListener("pointerdown", markUserScrolling);
      container.removeEventListener("keydown", markUserScrolling);
      cancelAnimationFrame(initialCheck);
      clearTimeout(scrollTimeout);
    };
  }, [container, checkIfAtBottom]);

  useEffect(() => {
    if (!container) {
      return;
    }

    const scrollIfNeeded = () => {
      if (isAtBottomRef.current && !isUserScrollingRef.current) {
        requestAnimationFrame(() => {
          container.scrollTo({
            top: container.scrollHeight,
            behavior: "instant",
          });
          setIsAtBottom(true);
          isAtBottomRef.current = true;
        });
      } else {
        // Content grew while scrolled up — surface the button.
        setIsAtBottom(checkIfAtBottom());
      }
    };

    const mutationObserver = new MutationObserver(scrollIfNeeded);
    mutationObserver.observe(container, {
      childList: true,
      subtree: true,
      characterData: true,
    });

    const resizeObserver = new ResizeObserver(scrollIfNeeded);
    resizeObserver.observe(container);

    for (const child of container.children) {
      resizeObserver.observe(child);
    }

    return () => {
      mutationObserver.disconnect();
      resizeObserver.disconnect();
    };
  }, [container, checkIfAtBottom]);

  function onViewportEnter() {
    setIsAtBottom(true);
    isAtBottomRef.current = true;
  }

  function onViewportLeave() {
    setIsAtBottom(false);
    isAtBottomRef.current = false;
  }

  const reset = useCallback(() => {
    setIsAtBottom(true);
    isAtBottomRef.current = true;
    isUserScrollingRef.current = false;
  }, []);

  return {
    containerRef,
    setContainerRef,
    endRef,
    isAtBottom,
    scrollToBottom,
    onViewportEnter,
    onViewportLeave,
    reset,
  };
}
