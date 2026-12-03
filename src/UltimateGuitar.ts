import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import type { Tab } from "./Tab.ts";

export const origin = "https://tabs.ultimate-guitar.com";

/** An address short enough for one line: score downloads carry a long signed token. */
const brief = (url: string) => (url.length > 80 ? `${url.slice(0, 79)}…` : url);

/** How the export reaches Ultimate Guitar: Node's own requests, or a Chrome session. */
export const Transport = Schema.Literals(["http", "chrome"]);

export type Transport = typeof Transport.Type;

export class Challenged extends Schema.TaggedError<Challenged, { readonly brand: unique symbol }>()(
  "UltimateGuitar.Challenged",
  {
    url: Schema.String,
    status: Schema.Int,
    transport: Transport,
  },
) {
  override get message() {
    const advice =
      this.transport === "http"
        ? "Run `ug-export chrome`, sign in there, and export with --chrome."
        : "Open the tab in that Chrome window once, pass any check it shows, and try again.";

    return `Cloudflare challenged ${brief(this.url)} (HTTP ${this.status}). ${advice}`;
  }
}

export class SignInRequired extends Schema.TaggedError<
  SignInRequired,
  { readonly brand: unique symbol }
>()("UltimateGuitar.SignInRequired", { url: Schema.String, location: Schema.String }) {
  override get message() {
    return `${this.url} redirected to ${this.location}. The tab needs a signed-in session: pass --cookie or --chrome.`;
  }
}

export class RequestFailed extends Schema.TaggedError<
  RequestFailed,
  { readonly brand: unique symbol }
>()("UltimateGuitar.RequestFailed", { url: Schema.String, reason: Schema.String }) {
  override get message() {
    return `${brief(this.url)}: ${this.reason}`;
  }
}

export type Failure = Challenged | SignInRequired | RequestFailed;

/** One open tab page. */
export interface Visit {
  /** The tab page's HTML as the server sent it. */
  readonly html: string;
  /** Fetches a path on the tab's site as the page's own player would, with the same session. */
  readonly download: (path: string) => Effect.Effect<Uint8Array, Failure>;
}

export class Site extends Context.Service<
  Site,
  {
    readonly transport: Transport;
    /** Opens the tab page. The scope keeps it open for downloads. */
    readonly visit: (ref: Tab.Ref) => Effect.Effect<Visit, Failure, Scope.Scope>;
  }
>()("ug-export/UltimateGuitar/Site") {}

export * as UltimateGuitar from "./UltimateGuitar.ts";
