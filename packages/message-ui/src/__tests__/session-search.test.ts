import { describe, expect, it } from "vitest";

import { filterSessionsByWords, sidebarTreeQuery } from "../lib/session-search";

const sessions = [
  { id: "a", title: "Khmer font issue", workingDir: "/work/web" },
  { id: "b", title: "Khmer voice", workingDir: "/work/tts" },
  { id: "c", title: "Fix login", workingDir: null },
];
const ids = (query: string) => filterSessionsByWords(sessions, query).map((s) => s.id);

describe("session search", () => {
  it("matches every word in any order, across title and folder", () => {
    expect(ids("font khmer")).toEqual(["a"]);
    expect(ids("tts KHMER")).toEqual(["b"]);
    expect(ids("khmer login")).toEqual([]);
  });

  it("leaves short queries to the sidebar tree", () => {
    expect(ids("")).toEqual(["a", "b", "c"]);
    expect(ids("khmer")).toEqual(["a", "b", "c"]);
    expect(sidebarTreeQuery("khmer")).toBe("khmer");
    expect(sidebarTreeQuery("font khmer")).toBe("font");
  });
});
