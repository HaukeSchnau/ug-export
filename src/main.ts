#!/usr/bin/env node
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Argument from "effect/cli/Argument";
import * as CliError from "effect/cli/CliError";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as Console from "effect/Console";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { Chrome } from "./Chrome.ts";
import { Export } from "./Export.ts";
import { Http } from "./Http.ts";
import { Paths } from "./Paths.ts";
import { Tab } from "./Tab.ts";
import { Xtz } from "./Xtz.ts";

const version = "0.2.0";

const decoderLayer = Layer.unwrap(
  Effect.gen(function* () {
    return Xtz.layer(yield* Paths.cache);
  }),
).pipe(Layer.provide(FetchHttpClient.layer));

/** The cookie file given, or the default one when it exists. */
const cookieFor = Effect.fn("Cli.cookieFor")(function* (file: Option.Option<string>) {
  if (Option.isSome(file)) return Option.some(yield* Http.readCookie(file.value));

  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const fallback = path.join(yield* Paths.config, "cookie");

  return (yield* fs.exists(fallback))
    ? Option.some(yield* Http.readCookie(fallback))
    : Option.none();
});

const exportCommand = Command.make(
  "ug-export",
  {
    tabs: Argument.String("tab").pipe(
      Argument.withDescription(
        "A tab address, such as https://tabs.ultimate-guitar.com/tab/radiohead/creep-chords-4169",
      ),
      Argument.variadic({ min: 1 }),
    ),
    output: Flag.String("output").pipe(
      Flag.withAlias("o"),
      Flag.withDescription("Where each tab's folder goes"),
      Flag.withDefault("."),
    ),
    cookie: Flag.File("cookie").pipe(
      Flag.withDescription(
        "A file with the Cookie header of a signed-in session (default: ~/.config/ug-export/cookie when it exists)",
      ),
      Flag.optional,
    ),
    chrome: Flag.String("chrome").pipe(
      Flag.withOptionalValue(Chrome.defaultEndpoint),
      Flag.withDescription(
        `Go through the Chrome that \`ug-export chrome\` started, or the DevTools endpoint given (default ${Chrome.defaultEndpoint})`,
      ),
      Flag.optional,
    ),
    timeout: Flag.Int("timeout").pipe(
      Flag.withDescription("Seconds to wait for each page or file"),
      Flag.withDefault(30),
    ),
  },
  Effect.fn("Cli.export")(function* ({ tabs, output, cookie, chrome, timeout }) {
    const refs = yield* Effect.forEach(tabs, Tab.parse, { concurrency: 1 });

    const unique = refs.filter(
      (ref, index) => refs.findIndex((other) => other.id === ref.id) === index,
    );

    const duration = Duration.seconds(timeout);

    const site = Option.isSome(chrome)
      ? Chrome.layer({ endpoint: chrome.value, timeout: duration })
      : Http.live({ cookie: yield* cookieFor(cookie), timeout: duration });

    const report = (outcome: Export.Outcome) =>
      Console.log(`${outcome.status}\t${outcome.path}`).pipe(
        Effect.andThen(
          Effect.forEach(outcome.issues, (issue) => Console.error(`  ${issue}`), {
            concurrency: 1,
          }),
        ),
        Effect.as(outcome.status === "complete"),
      );

    const complete = yield* Effect.forEach(
      unique,
      (ref) =>
        Export.tab(ref, output).pipe(
          Effect.flatMap(report),
          Effect.catch((error) =>
            Console.error(`failed\t${ref.href}\n  ${error.message}`).pipe(Effect.as(false)),
          ),
        ),
      { concurrency: 1 },
    ).pipe(Effect.provide(Layer.merge(site, decoderLayer)));

    if (!complete.every(Boolean)) process.exitCode = 1;
  }),
).pipe(Command.withDescription("Save Ultimate Guitar tabs as the raw data Ultimate Guitar serves"));

const decodeCommand = Command.make(
  "decode",
  {
    files: Argument.File("xtz").pipe(
      Argument.withDescription("A saved XTZ archive"),
      Argument.variadic({ min: 1 }),
    ),
  },
  Effect.fn("Cli.decode")(function* ({ files }) {
    const results = yield* Effect.forEach(
      files,
      (file) =>
        Export.decodeFile(file).pipe(
          Effect.flatMap((target) => Console.log(target).pipe(Effect.as(true))),
          Effect.catch((error) =>
            Console.error(`${file}: ${error.message}`).pipe(Effect.as(false)),
          ),
        ),
      { concurrency: 1 },
    ).pipe(Effect.provide(decoderLayer));

    if (!results.every(Boolean)) process.exitCode = 1;
  }),
).pipe(Command.withDescription("Write the Guitar Pro file inside each XTZ archive next to it"));

const chromeCommand = Command.make(
  "chrome",
  {
    port: Flag.Int("port").pipe(
      Flag.withDescription("The DevTools port on 127.0.0.1"),
      Flag.withDefault(Chrome.defaultPort),
    ),
    profile: Flag.String("profile").pipe(
      Flag.withDescription("The profile directory (default: ~/.local/share/ug-export/chrome)"),
      Flag.optional,
    ),
    executable: Flag.File("executable").pipe(
      Flag.withDescription("Chrome or Chromium, when it isn't in the usual place"),
      Flag.optional,
    ),
  },
  Effect.fn("Cli.chrome")(function* ({ port, profile, executable }) {
    const path = yield* Path.Path;

    const directory = Option.isSome(profile)
      ? profile.value
      : path.join(yield* Paths.data, "chrome");

    yield* Console.log(
      `Starting Chrome with its own profile in ${directory}.\nSign in to Ultimate Guitar there once, keep the window open, and export with --chrome.`,
    );
    const code = yield* Effect.scoped(Chrome.start({ port, profile: directory, executable }));

    if (code !== 0) {
      yield* Console.error(`Chrome exited with code ${code}.`);
      process.exitCode = 1;
    }
  }),
).pipe(
  Command.withDescription(
    "Start a Chrome for --chrome, with its own profile and DevTools on localhost",
  ),
);

const cli = exportCommand.pipe(Command.withSubcommands([decodeCommand, chromeCommand]));

Command.run(cli, { version }).pipe(
  // The parser has already printed the help and what was wrong.
  Effect.catchIf(CliError.isCliError, () => Effect.sync(() => (process.exitCode = 1))),
  Effect.catch((error) =>
    Console.error(`ug-export: ${error.message}`).pipe(
      Effect.andThen(Effect.sync(() => (process.exitCode = 1))),
    ),
  ),
  Effect.provide(NodeServices.layer),
  NodeRuntime.runMain,
);
