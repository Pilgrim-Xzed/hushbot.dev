import { Match, Switch } from "solid-js";
import { CmoLibrary } from "./CmoLibrary";
import type { CmoSpaceData } from "./lib/cmo-space-data";
import type { CmoView } from "./lib/cmo-space-view";

export type CmoSpaceHomeProps = {
  /** The marketing view open in the CMO's Space; Pages is SpacesView's own list. */
  view: Exclude<CmoView, "pages">;
  data: CmoSpaceData;
  /** The root CMO whose ledger and Space these are. */
  botId: string;
  layout: "grid" | "list";
  query?: string;
  /** The entry open in the item pane, by key. */
  selected: string | null;
  onOpen: (key: string) => void;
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
          query={props.query}
          selected={props.selected}
          onOpen={props.onOpen}
        />
      </Match>
    </Switch>
  );
}
