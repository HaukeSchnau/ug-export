import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { parse as parseHtml } from "parse5";
import type { DefaultTreeAdapterTypes } from "parse5";
import type { Tab } from "./Tab.ts";

interface JsonObject {
  readonly [key: string]: Schema.Json;
}

/** What a tab page says about its tab, read from the state the site renders into `.js-store`. */
export interface Data {
  readonly id: Tab.Id;
  /** The tab's full address, also for a short `/tab/<id>` request. */
  readonly href: string;
  readonly artist: string;
  readonly title: string;
  /** Ultimate Guitar's type, such as `Chords`, `Pro` or `Official`. */
  readonly type: string;
  /** The reference the player downloads the score with. Text tabs have none. */
  readonly binaryId: Option.Option<string>;
  /** False when the site tells this session that it may not play the score. */
  readonly scoreAccess: boolean;
  /** The page's `tab` and `tab_view` objects as Ultimate Guitar sent them, without analytics. */
  readonly record: { readonly tab: JsonObject; readonly tab_view: JsonObject };
}

export class Unreadable extends Schema.TaggedError<Unreadable, { readonly brand: unique symbol }>()(
  "Page.Unreadable",
  {
    href: Schema.String,
    reason: Schema.String,
  },
) {
  override get message() {
    return `${this.href}: ${this.reason}`;
  }
}

export class Blocked extends Schema.TaggedError<Blocked, { readonly brand: unique symbol }>()(
  "Page.Blocked",
  {
    href: Schema.String,
  },
) {
  override get message() {
    return `${this.href}: Ultimate Guitar marks this tab as unavailable`;
  }
}

const JsonRecord = Schema.Record(Schema.String, Schema.Json);

const Raw = Schema.Struct({
  store: Schema.Struct({
    page: Schema.Struct({ data: Schema.Struct({ tab: JsonRecord, tab_view: JsonRecord }) }),
  }),
});

const State = Schema.Struct({
  config: Schema.optional(
    Schema.Struct({
      xtz: Schema.optional(Schema.Struct({ hasAccess: Schema.optional(Schema.Boolean) })),
    }),
  ),
  store: Schema.Struct({
    page: Schema.Struct({
      data: Schema.Struct({
        tab: Schema.Struct({
          id: Schema.Int,
          song_name: Schema.String,
          artist_name: Schema.String,
          type: Schema.String,
          tab_url: Schema.optional(Schema.String),
        }),
        tab_view: Schema.Struct({
          blocked: Schema.Boolean.pipe(Schema.NullOr, Schema.optional),
          adsupp_binary_blocked: Schema.Boolean.pipe(Schema.NullOr, Schema.optional),
          binary_id: Schema.String.pipe(Schema.NullOr, Schema.optional),
        }),
      }),
    }),
  }),
});

const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json));
const decodeRaw = Schema.decodeUnknownEffect(Raw);
const decodeState = Schema.decodeUnknownEffect(State);

type Node = DefaultTreeAdapterTypes.ChildNode | DefaultTreeAdapterTypes.Document;

const storeContent = (node: Node): string | undefined => {
  if ("attrs" in node) {
    const classes = node.attrs.find((attr) => attr.name === "class")?.value.split(/\s+/u) ?? [];

    if (classes.includes("js-store")) {
      return node.attrs.find((attr) => attr.name === "data-content")?.value;
    }
  }

  if (!("childNodes" in node)) return undefined;

  for (const child of node.childNodes) {
    const found = storeContent(child);

    if (found !== undefined) return found;
  }

  return undefined;
};

/** Reads the tab page Ultimate Guitar served for `ref`. */
export const fromHtml = Effect.fn("Page.fromHtml")(function* (ref: Tab.Ref, html: string) {
  const unreadable = (reason: string) => Unreadable.make({ href: ref.href, reason });
  const content = storeContent(parseHtml(html));

  if (content === undefined) {
    return yield* unreadable("the page has no tab data; Ultimate Guitar may have changed its site");
  }

  const json = yield* decodeJson(content).pipe(
    Effect.mapError(() => unreadable("the tab data is not JSON")),
  );

  const raw = yield* decodeRaw(json).pipe(
    Effect.mapError(() => unreadable("the page holds no tab, perhaps because it needs a sign-in")),
  );

  const state = yield* decodeState(json).pipe(
    Effect.mapError((error) => unreadable(`the tab data changed shape: ${error.message}`)),
  );

  const { tab, tab_view: view } = state.store.page.data;

  if (String(tab.id) !== ref.id) {
    return yield* unreadable(`Ultimate Guitar returned tab ${tab.id} instead`);
  }

  if (view.blocked === true) return yield* Blocked.make({ href: ref.href });

  const { tracking: _analytics, ...tabView } = raw.store.page.data.tab_view;

  return {
    id: ref.id,
    href: tab.tab_url ?? ref.href,
    artist: tab.artist_name,
    title: tab.song_name,
    type: tab.type,
    binaryId: Option.fromNullishOr(view.binary_id).pipe(Option.filter((id) => id !== "")),
    scoreAccess: view.adsupp_binary_blocked !== true && state.config?.xtz?.hasAccess !== false,
    record: { tab: raw.store.page.data.tab, tab_view: tabView },
  } satisfies Data;
});

export * as Page from "./Page.ts";
