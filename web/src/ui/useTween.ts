import { useEffect, useRef, useState } from "react";

const stillPreferred = () =>
  typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Eases a list of numbers to its next values. Jumps when the list changes length or motion is turned off. */
export function useTween(target: number[], ms = 300): number[] {
  const [shown, setShown] = useState(target);
  const latest = useRef(target);
  const key = target.join();

  useEffect(() => {
    const from = latest.current;
    const to = key === "" ? [] : key.split(",").map(Number);
    const put = (values: number[]) => {
      latest.current = values;
      setShown(values);
    };
    if (from.join() === key) return;
    if (from.length !== to.length || stillPreferred()) return put(to);

    let start: number | undefined;
    let frame = requestAnimationFrame(function step(now) {
      start ??= now;
      const t = Math.min(1, (now - start) / ms);
      const eased = 1 - (1 - t) ** 3;
      put(t === 1 ? to : to.map((value, i) => from[i]! + (value - from[i]!) * eased));
      if (t < 1) frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [key, ms]);

  return shown.length === target.length ? shown : target;
}
