"use client";

import { useState } from "react";
import { useAtumPanelContext, type AtumPanelEntity } from "@anka-ventures/expert-react";
import { RiskScreen } from "./RiskScreen";
import { VaultScreen } from "./VaultScreen";

/**
 * Tells the Atum side panel which item is selected, so the bot understands
 * "cái này". It is mounted only while something is selected: deselecting the
 * item or leaving the page unmounts it, and that withdraws the hint.
 */
function SelectedItem({ item }: { item: AtumPanelEntity }) {
  useAtumPanelContext(item);
  return null;
}

export function VaultPanelScreen() {
  const [item, setItem] = useState<AtumPanelEntity | null>(null);
  return (
    <>
      <VaultScreen onSelect={setItem} />
      {item ? <SelectedItem item={item} /> : null}
    </>
  );
}

export function RiskPanelScreen() {
  const [item, setItem] = useState<AtumPanelEntity | null>(null);
  return (
    <>
      <RiskScreen onSelect={setItem} />
      {item ? <SelectedItem item={item} /> : null}
    </>
  );
}
