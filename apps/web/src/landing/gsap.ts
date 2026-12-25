import { gsap } from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { SplitText } from 'gsap/SplitText';

gsap.registerPlugin(ScrollTrigger, SplitText);
export { gsap, ScrollTrigger, SplitText };

/** Headings rise line by line out of a mask, the first time they are seen. */
export function revealHeadings(root: HTMLElement): void {
  for (const heading of root.querySelectorAll<HTMLElement>('[data-rise]')) {
    SplitText.create(heading, {
      type: 'lines', mask: 'lines', linesClass: 'line', autoSplit: true,
      onSplit: (split) => gsap.from(split.lines, { yPercent: 115, duration: 0.9, ease: 'power4.out', stagger: 0.09, scrollTrigger: { trigger: heading, start: 'top 85%', once: true } }),
    });
  }
}
