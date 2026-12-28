import { Maximize2, X } from "lucide-react";
import { useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { Link } from "react-router";
import { Chat } from "./Chat";
import { useBlitz } from "./state";
import css from "./Popup.module.css";

const PHONE = "(max-width: 760px)";
const watchPhone = (changed: () => void) => {
  const query = window.matchMedia?.(PHONE);
  query?.addEventListener("change", changed);
  return () => query?.removeEventListener("change", changed);
};

/** The chat over the page. Beside the button on a computer, where the page can still be used, and a full sheet on a phone. */
export function Popup() {
  const { setOpen } = useBlitz();
  const phone = useSyncExternalStore(watchPhone, () => window.matchMedia?.(PHONE).matches ?? false);
  const dialog = useRef<HTMLDialogElement>(null);
  const close = () => setOpen(false);

  useLayoutEffect(() => {
    const box = dialog.current!;
    if (phone) box.showModal();
    else box.show();
    // On a touch screen, focus in the field would bring up the keyboard over the examples.
    const touch = window.matchMedia?.("(pointer: coarse)").matches;
    box.querySelector<HTMLElement>(touch ? "h2" : "textarea")?.focus();
    return () => box.close();
  }, [phone]);

  return (
    <dialog
      ref={dialog}
      className={css.popup}
      aria-labelledby="blitz-title"
      onKeyDown={(event) => { if (event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing) { event.preventDefault(); close(); } }}
      // A phone's back gesture. Closing to open again in the other way also gets here, and then it is open.
      onClose={() => { if (!dialog.current?.open) close(); }}
    >
      <Chat
        heading={<h2 id="blitz-title" tabIndex={-1}>Blitz</h2>}
        onLeave={close}
        actions={
          <>
            <Link to="/blitz" className={css.icon} aria-label="Open full page" title="Open full page" onClick={close}><Maximize2 size={18} strokeWidth={1.75} aria-hidden="true" /></Link>
            <button type="button" className={css.icon} aria-label="Close Blitz" title="Close" onClick={close}><X size={18} strokeWidth={1.75} aria-hidden="true" /></button>
          </>
        }
      />
    </dialog>
  );
}
