import { useCallback, useEffect, useRef, useState } from 'react';

// Custom horizontal scroll bar (native ones are hidden on most phones)
export default function useHorizontalScroll() {
  const ref = useRef<HTMLDivElement>(null);
  const [bar, setBar] = useState({ visible: false, width: 100, left: 0, atStart: true, atEnd: true });

  const update = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const { scrollLeft, scrollWidth, clientWidth } = el;
    const overflow = scrollWidth - clientWidth;
    const width = (clientWidth / scrollWidth) * 100;
    setBar({
      visible: overflow > 1,
      width,
      left: overflow > 0 ? (scrollLeft / overflow) * (100 - width) : 0,
      atStart: scrollLeft <= 1,
      atEnd: scrollLeft >= overflow - 1,
    });
  }, []);

  useEffect(() => {
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, [update]);

  const scrollBy = (dx: number) => ref.current?.scrollBy({ left: dx, behavior: 'smooth' });

  return { ref, bar, onScroll: update, scrollBy };
}
