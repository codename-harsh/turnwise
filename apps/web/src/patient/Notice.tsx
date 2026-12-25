import type { StatusLine } from '@turnwise/core';
import './notice.css';

/** The live notification as it looks at the top of a phone. The text is made by the same code that sends the real one. */
export function Notice({ line, go = false }: { line: StatusLine; go?: boolean }) {
  return (
    <div className={go ? 'notice go' : 'notice'}>
      <i aria-hidden="true">T</i>
      <div><b>{line.title}</b><span>{line.body}</span></div>
    </div>
  );
}
