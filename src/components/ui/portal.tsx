"use client";

import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

/**
 * Renders on document.body, outside every card. A glass card's backdrop blur starts a stacking context, and
 * an overlay inside one is trapped beneath the nav and the coach bar whatever its z-index. Every modal layer
 * goes through here.
 */
export function Portal({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  return ready ? createPortal(children, document.body) : null;
}
