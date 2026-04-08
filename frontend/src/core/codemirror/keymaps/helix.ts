/* Copyright 2026 Marimo. All rights reserved. */
import type { Extension } from "@codemirror/state";
import { type EditorView, ViewPlugin, keymap } from "@codemirror/view";
import { commands, globalStateSync, snapshot } from "codemirror-helix";
import { resolvedMarimoConfigAtom } from "@/core/config/config";
import { getRequestClient } from "@/core/network/requests";
import { store } from "@/core/state/jotai";
import { onIdle } from "@/utils/idle";
import { Logger } from "@/utils/Logger";
import { once } from "@/utils/once";
import { cellActionsState, cellIdState } from "../cells/state";
import { goToDefinitionAtCursorPosition } from "../go-to-definition/utils";
import {
  isAtEndOfEditor,
  isAtStartOfEditor,
  isInHelixNormalMode,
} from "../utils";
import { VimCursorVisibilityPlugin } from "../vim/cursor-visibility";
import { parseHelixrc } from "./helixrc";

export function helixKeymapExtension(): Extension[] {
  loadHelixrcOnce();

  return [
    // Typable commands (:w, :write, etc.)
    customHelixCommands,
    // Cell navigation — move to prev/next cell at editor boundaries
    keymap.of([
      {
        key: "j",
        run: (ev) => {
          if (isAtEndOfEditor(ev, true) && isInHelixNormalMode(ev)) {
            const actions = ev.state.facet(cellActionsState);
            const cellId = ev.state.facet(cellIdState);
            actions.moveToNextCell({ cellId, before: false, noCreate: true });
            return true;
          }
          return false;
        },
      },
    ]),
    keymap.of([
      {
        key: "k",
        run: (ev) => {
          if (isAtStartOfEditor(ev) && isInHelixNormalMode(ev)) {
            const actions = ev.state.facet(cellActionsState);
            const cellId = ev.state.facet(cellIdState);
            actions.moveToNextCell({ cellId, before: true, noCreate: true });
            return true;
          }
          return false;
        },
      },
    ]),
    // State sync across cells — broadcast global helix state (registers,
    // mode, etc.) to all other editor instances when it changes.
    ViewPlugin.define((view) => {
      requestAnimationFrame(() => {
        HelixSync.INSTANCE.addInstance(view);
      });
      return {
        destroy() {
          HelixSync.INSTANCE.removeInstance(view);
        },
      };
    }),
    // Reuse the vim cursor visibility plugin — helix also uses a block cursor
    // in normal mode and we want the same single-focused-editor behavior.
    ViewPlugin.define((view) => new VimCursorVisibilityPlugin({ view })),
  ];
}

// Typable commands registered with helix's command panel (:w, :write, etc.)
const customHelixCommands = commands.of([
  {
    name: "write",
    aliases: ["w"],
    help: "Save the notebook",
    handler(view) {
      const actions = view.state.facet(cellActionsState);
      actions.saveNotebook();
    },
  },
  {
    name: "goto-definition",
    aliases: ["gd"],
    help: "Go to definition at cursor",
    handler(view) {
      goToDefinitionAtCursorPosition(view);
    },
  },
]);

const loadHelixrcOnce = once(async () => {
  const config = store.get(resolvedMarimoConfigAtom);
  const helixrc = config.keymap?.helixrc;
  if (!helixrc) {
    return;
  }
  try {
    Logger.log(`Loading helixrc from ${helixrc}`);
    const response = await getRequestClient().sendFileDetails({
      path: helixrc,
    });
    const content = response.contents;
    if (!content) {
      Logger.error(`Failed to load helixrc from ${helixrc}`);
      return;
    }
    const bindings = parseHelixrc(content, Logger.warn);
    // TODO: apply bindings via a dynamic Compartment so they take effect in
    // all existing editor instances. For now we log the parsed bindings.
    Logger.log(`Loaded ${bindings.length} helix key bindings from helixrc`);
  } catch (error) {
    Logger.error("Failed to load helixrc:", error);
  }
});

/**
 * Synchronises helix global state (registers, mode, etc.) across all editor
 * cells, mirroring how CodeMirrorVimSync works for vim mode.
 */
class HelixSync {
  private instances = new Set<EditorView>();
  private isBroadcasting = false;

  public static INSTANCE = new HelixSync();

  private constructor() {
    // noop
  }

  addInstance(instance: EditorView) {
    this.instances.add(instance);

    instance.dom.addEventListener(
      "focusin",
      () => {
        // When this cell gains focus, broadcast its current global state to
        // all other cells so registers and mode are consistent.
        if (this.isBroadcasting) {
          return;
        }
        this.isBroadcasting = true;
        onIdle(() => {
          this.broadcastStateFrom(instance);
          this.isBroadcasting = false;
        });
      },
      { capture: true },
    );
  }

  removeInstance(instance: EditorView) {
    this.instances.delete(instance);
  }

  private broadcastStateFrom(origin: EditorView) {
    const transactions = globalStateSync(origin.state);
    if (transactions.length === 0) {
      return;
    }

    // Take a snapshot of the origin's global state to avoid dispatching
    // no-op transactions to editors already in sync.
    const originSnapshot = JSON.stringify(snapshot(origin.state, true));

    for (const instance of this.instances) {
      if (instance === origin) {
        continue;
      }
      const instanceSnapshot = JSON.stringify(snapshot(instance.state, true));
      if (instanceSnapshot === originSnapshot) {
        continue; // already in sync
      }
      try {
        instance.dispatch(...transactions);
      } catch (err) {
        Logger.warn("Failed to sync helix state to editor:", err);
      }
    }
  }
}
