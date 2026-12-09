"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";

export default function MarqueeText({
  text,
  style,
  className,
}: {
  text?: string | null;
  style?: CSSProperties;
  className?: string;
}) {
  const containerRef = useRef<HTMLSpanElement>(null);
  const [overflowing, setOverflowing] = useState(false);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !text) {
      setOverflowing(false);
      return;
    }
    const measure = () => {
      setOverflowing(el.scrollWidth > el.clientWidth + 1);
    };
    measure();
    const observer =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    observer?.observe(el);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [text]);

  const value = text ?? "";
  return (
    <span
      ref={containerRef}
      className={`marquee-text${overflowing ? " marquee-text-active" : ""}${
        className ? ` ${className}` : ""
      }`}
      style={style}
      title={value}
    >
      <span className="marquee-text-track">
        <span className="marquee-text-item">{value}</span>
        {overflowing && (
          <span className="marquee-text-item" aria-hidden="true">
            {value}
          </span>
        )}
      </span>
    </span>
  );
}
