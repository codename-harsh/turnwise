import { useEffect, useRef } from 'react';

const OFFLINE = 0.14, ONLINE = 0.6, FIRST_ARRIVES = 0.78, SECOND_ARRIVES = 0.95;

/** Two desks press Next without internet. Everything is worked out from the scroll position, so it also plays backwards. */
export function Proof({ motion }: { motion: boolean }) {
  const track = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!motion) return;
    const root = track.current!;
    let stop = (): void => {}, closed = false;
    void import('./gsap.ts').then(({ gsap }) => {
      if (closed) return;
      const one = <T extends HTMLElement>(s: string): T => root.querySelector<T>(s)!;
      const number = one('.result b'), state = one('.result span'), merge = one('.merge');
      const words = { number: number.textContent, state: state.textContent };
      let network: ReturnType<typeof import('./network.ts')['createNetwork']> | undefined, connected = 1;

      // The network is decoration for larger screens. It is fetched when the visitor comes near.
      const near = new IntersectionObserver(([entry]) => {
        if (!entry!.isIntersecting) return;
        near.disconnect();
        void import('./network.ts').then((m) => { if (!closed) { network = m.createNetwork(one('.net')); network.connect(connected); } })
          .catch((error) => console.warn('no network picture', error));
      }, { rootMargin: '80% 0px' });
      if (matchMedia('(min-width: 900px) and (pointer: fine)').matches) near.observe(root);

      const show = (p: number) => {
        const online = p < OFFLINE || p >= ONLINE;
        merge.classList.toggle('cut', !online);
        state.textContent = p < OFFLINE ? 'Online' : online ? 'Back online' : 'No internet';
        number.textContent = p >= FIRST_ARRIVES ? '13' : '12';
        connected = p < OFFLINE ? 1 - p / OFFLINE : gsap.utils.clamp(0, 1, (p - ONLINE) / 0.12);
        network?.connect(connected);
      };
      const context = gsap.context(() => {
        /** From a card to the number, measured again after every resize. */
        const way = (from: string, axis: 'left' | 'top') => () => {
          const a = one(from).getBoundingClientRect(), b = number.getBoundingClientRect();
          return axis === 'left' ? b.left - a.left + b.width / 2 : b.top - a.top + b.height / 2;
        };
        const story = gsap.timeline({ defaults: { ease: 'none' }, scrollTrigger: { trigger: root, start: 'top top', end: 'bottom bottom', scrub: 0.5, invalidateOnRefresh: true }, onUpdate: () => show(story.progress()) });
        const send = (card: string, start: number, end: number) => {
          const packet = `${card} i`;
          story.fromTo(packet, { opacity: 0, scale: 0.4 }, { opacity: 1, scale: 1, duration: 0.03 }, start - 0.03)
            .fromTo(packet, { x: 0, y: 0 }, { x: way(packet, 'left'), y: way(packet, 'top'), duration: end - start, ease: 'power2.in' }, start)
            .to(packet, { opacity: 0, scale: 2.4, duration: 0.03 }, end);
        };
        story.from('.phone-a', { opacity: 0, x: -70, duration: 0.12, ease: 'power3.out' }, 0.2)
          .from('.phone-b', { opacity: 0, x: -70, duration: 0.12, ease: 'power3.out' }, 0.36);
        send('.phone-a', 0.65, FIRST_ARRIVES);
        story.fromTo(number, { scale: 1 }, { scale: 1.14, duration: 0.02, yoyo: true, repeat: 1 }, FIRST_ARRIVES);
        send('.phone-b', 0.82, SECOND_ARRIVES);
        // The second one says the same thing, so the number only shrugs.
        story.fromTo(number, { x: 0 }, { x: 9, duration: 0.007, yoyo: true, repeat: 5, immediateRender: false }, SECOND_ARRIVES)
          .set({}, {}, 1);
        show(0);
      }, root);
      stop = () => {
        near.disconnect();
        context.revert();
        network?.destroy();
        merge.classList.remove('cut');
        number.textContent = words.number;
        state.textContent = words.state;
      };
    });
    return () => { closed = true; stop(); };
  }, [motion]);

  return (
    <>
      <div className="stage-track" ref={track}>
        <section className="proof">
          <div className="net" aria-hidden="true" />
          <h2 data-rise>Two phones, no internet, one queue.</h2>
          <div className="merge" role="img" aria-label="Two desks press Next while offline. Both record: call token 13. After syncing, the queue is at 13, not 14.">
            <div className="phone-a"><span>Reception presses Next</span><b>call token 13<i>13</i></b></div>
            <div className="phone-b"><span>The doctor presses Next too</span><b>call token 13<i>13</i></b></div>
            <div className="result"><span>Back online</span><b>13</b></div>
          </div>
        </section>
      </div>
      <p className="why"><span className="read">Turnwise never stores “add one”. It stores what happened, to whom. Two desks can say the same thing twice and the queue still moves by one.</span></p>
    </>
  );
}
