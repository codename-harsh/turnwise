import type { ComponentProps, MouseEvent } from 'react';
import { Link, useLocation } from 'wouter';
import { changePage } from './cover.ts';

/** A link between the public pages. The desk and the patient page use plain links: they are tools and must be instant. */
export function PageLink({ href, ...rest }: { href: string } & Omit<ComponentProps<'a'>, 'href'>) {
  const [, go] = useLocation();
  const follow = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    const box = e.currentTarget.getBoundingClientRect();
    void changePage([box.left + box.width / 2, box.top + box.height / 2], () => go(href));
  };
  return <Link {...rest} href={href} onClick={follow} />;
}
