import type * as Schema from "effect/Schema";

export interface PageFixture {
  readonly id?: number;
  readonly type?: string;
  readonly binaryId?: string | null;
  readonly content?: string;
  readonly view?: { readonly [key: string]: Schema.Json };
  readonly hasAccess?: boolean;
}

/** A tab page as Ultimate Guitar renders it: the site state, HTML-escaped into `.js-store`. */
export const pageHtml = (fixture: PageFixture = {}) => {
  const state = {
    config: { xtz: { hasAccess: fixture.hasAccess ?? true } },
    store: {
      user: { id: 12_345_678, email: "someone@example.com" },
      page: {
        data: {
          tab: {
            id: fixture.id ?? 4169,
            song_name: "Creep",
            artist_name: "Radiohead",
            type: fixture.type ?? "Chords",
            tab_url: `https://tabs.ultimate-guitar.com/tab/radiohead/creep-chords-${fixture.id ?? 4169}`,
          },
          tab_view: {
            wiki_tab: { content: fixture.content ?? "[ch]G[/ch] When you were here & before" },
            binary_id: fixture.binaryId ?? null,
            blocked: false,
            adsupp_binary_blocked: null,
            lyrics_lines: { lyrics: [["When you were here before", "14.1", "16.8"]] },
            tracking: { ctx: { user_registered: 1_520_722_203 } },
            ...fixture.view,
          },
          recommended_tabs: [{ id: 1 }],
        },
      },
    },
  };

  const escaped = JSON.stringify(state)
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");

  return `<!DOCTYPE html><html><body><div class="js-store" data-content="${escaped}"></div></body></html>`;
};
