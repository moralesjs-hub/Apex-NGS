import type { MouseEvent } from "react";
import { NavLink, useLocation, useNavigate, type NavLinkProps } from "react-router";
import { screenLink, useAddressNow } from "../state";

interface Props extends Omit<NavLinkProps, "to" | "onClick"> {
  path: string;
  /** What the next screen should open with, besides the season and selected players. */
  extra?: Record<string, string>;
}

/** A link to another screen that keeps the season and selected players. */
export function ScreenLink({ path, extra, ...rest }: Props) {
  const { search } = useLocation();
  const addressNow = useAddressNow();
  const navigate = useNavigate();
  const to = screenLink(search, path, extra);

  // While another screen downloads, a season chosen for it is in the address but not yet in this link.
  const follow = (e: MouseEvent) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const now = screenLink(addressNow().search, path, extra);
    if (now === to) return;
    e.preventDefault();
    void navigate(now, { state: rest.state });
  };
  return <NavLink {...rest} to={to} onClick={follow} />;
}
