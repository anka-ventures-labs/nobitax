"use client";

import { createContext, useContext } from "react";
import type { SessionView, TaxEntity } from "./client/api";

export interface ShellContextValue {
  status: "loading" | "ready" | "anonymous";
  session: SessionView | null;
  entities: TaxEntity[];
  activeEntity: TaxEntity | null;
  /** Bumps every time the active entity changes so screens can start a fresh context. */
  entityEpoch: number;
  refresh: () => Promise<void>;
  switchEntity: (id: string) => Promise<TaxEntity | null>;
  openAddEntity: () => void;
  entityMenuOpen: boolean;
  setEntityMenuOpen: (open: boolean) => void;
  toast: (message: string) => void;
}

export const ShellContext = createContext<ShellContextValue | null>(null);

export function useShell(): ShellContextValue {
  const ctx = useContext(ShellContext);
  if (!ctx) throw new Error("useShell must be used inside <AppShell>");
  return ctx;
}
