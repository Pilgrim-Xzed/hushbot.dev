import { Match, Switch } from "solid-js";
import { CmoCalendar } from "./CmoCalendar";
import { CmoLibrary } from "./CmoLibrary";
import { CmoResults } from "./CmoResults";
import type { CmoSpaceData } from "./lib/cmo-space-data";
import type { CmoView } from "./lib/cmo-space-view";

export type CmoSpaceHomeProps = {
  /** The marketing view open in the CMO's Space; Pages is SpacesView's own list. */
  view: Exclude<CmoView, "pages">;
  data: CmoSpaceData;
  /** The root CMO whose ledger and Space these are. */
  botId: string;
  layout: "grid" | "list";
  /** The entry open in the item pane, by key. */
  selected: string | null;
  onOpen: (key: string) => void;
  /** Whether a model is connected; the Calendar says when none is and hides runs. Connected when absent. */
  modelConnected?: boolean | undefined;
  /** Switches to another marketing view (the Calendar's `{n} need you` opens the Library). */
  onView?: ((view: CmoView) => void) | undefined;
  /** Opens a page of the Space in Preview (Results' pages); without it they offer no Open page. */
  onOpenPage?: ((pageId: string) => void) | undefined;
};

/**
 * The marketing views of a CMO's Space beside its pages, over one data
 * store (`createCmoSpaceData`), so every view and the item pane agree.
 */
export function CmoSpaceHome(props: CmoSpaceHomeProps) {
  return (
    <Switch>
      <Match when={props.view === "library"}>
        <CmoLibrary
          data={props.data}
          botId={props.botId}
          layout={props.layout}
          selected={props.selected}
          onOpen={props.onOpen}
        />
      </Match>
      <Match when={props.view === "calendar"}>
        <CmoCalendar
          data={props.data}
          selected={props.selected}
          onOpen={props.onOpen}
          modelConnected={props.modelConnected ?? true}
          onView={props.onView}
        />
      </Match>
      <Match when={props.view === "results"}>
        <CmoResults
          data={props.data}
          botId={props.botId}
          onOpen={props.onOpen}
          onOpenPage={props.onOpenPage}
        />
      </Match>
    </Switch>
  );
}
