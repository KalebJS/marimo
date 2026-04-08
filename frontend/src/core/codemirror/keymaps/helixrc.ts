/* Copyright 2026 Marimo. All rights reserved. */
import { parse } from "smol-toml";

export type HelixMode = "normal" | "insert" | "select";

export interface HelixKeyBinding {
  /** The key to bind (e.g. "C-s", "j") */
  key: string;
  /** The command to run — either a typable command (":write") or a helix action name */
  command: string;
  mode: HelixMode;
}

/**
 * Parse a helix config.toml file and extract key bindings from
 * [keys.normal], [keys.insert], and [keys.select] sections.
 *
 * Only supports flat key → command string mappings. Nested keymaps
 * (e.g. `g = { d = "goto_definition" }`) are skipped.
 */
export function parseHelixrc(
  content: string,
  onError?: (msg: string) => void,
): HelixKeyBinding[] {
  let parsed: Record<string, unknown>;
  try {
    parsed = parse(content) as Record<string, unknown>;
  } catch (err) {
    onError?.(`Failed to parse helix config.toml: ${err}`);
    return [];
  }

  const keys = parsed["keys"];
  if (!keys || typeof keys !== "object") {
    return [];
  }

  const keysObj = keys as Record<string, unknown>;
  const bindings: HelixKeyBinding[] = [];

  for (const mode of ["normal", "insert", "select"] as HelixMode[]) {
    const section = keysObj[mode];
    if (!section || typeof section !== "object") {
      continue;
    }
    for (const [key, value] of Object.entries(
      section as Record<string, unknown>,
    )) {
      if (typeof value !== "string") {
        // Skip nested keymaps (e.g. `g = { d = "goto_definition" }`)
        onError?.(
          `Skipping nested keymap for key "${key}" in [keys.${mode}] — only flat key→command mappings are supported`,
        );
        continue;
      }
      bindings.push({ key, command: value, mode });
    }
  }

  return bindings;
}
