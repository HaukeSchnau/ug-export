import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export const host = "tabs.ultimate-guitar.com";

export const Id = Schema.String.check(Schema.isPattern(/^[1-9]\d*$/u)).pipe(Schema.brand("Tab.Id"));

export type Id = typeof Id.Type;

export interface Ref {
  readonly id: Id;
  /** The address without query or fragment, as Ultimate Guitar links it. */
  readonly href: string;
}

export class InvalidUrl extends Schema.TaggedError<InvalidUrl, { readonly brand: unique symbol }>()(
  "Tab.InvalidUrl",
  {
    input: Schema.String,
  },
) {
  override get message() {
    return `${this.input} is not an Ultimate Guitar tab address, such as https://${host}/tab/radiohead/creep-chords-4169`;
  }
}

const tabPath = /^\/tab\/[^/]+\/[^/]+-(?<id>\d+)\/?$/u;
const decodeId = Schema.decodeUnknownOption(Id);

/** The tab a tabs.ultimate-guitar.com address names. */
export const idOf = (url: URL): Option.Option<Id> =>
  url.protocol === "https:" &&
  url.hostname === host &&
  url.port === "" &&
  url.username === "" &&
  url.password === ""
    ? decodeId(tabPath.exec(url.pathname)?.groups?.id)
    : Option.none();

/** Reads a tab address as the site links it, such as `https://tabs.ultimate-guitar.com/tab/<artist>/<slug>-<id>`. */
export const parse = (input: string): Effect.Effect<Ref, InvalidUrl> => {
  const url = URL.parse(input.trim());
  const id = url === null ? Option.none() : idOf(url);

  return url !== null && Option.isSome(id)
    ? Effect.succeed({ id: id.value, href: `${url.origin}${url.pathname.replace(/\/$/u, "")}` })
    : Effect.fail(InvalidUrl.make({ input }));
};

export * as Tab from "./Tab.ts";
