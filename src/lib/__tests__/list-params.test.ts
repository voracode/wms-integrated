import { describe, expect, it } from "vitest";

import { clampPage, listHref, pageButtons, pageCount, pageWindow, parseListParams, type ListConfig } from "../list-params";

const config: ListConfig = {
  sortKeys: ["code", "name", "createdAt"],
  defaultSort: "code",
  filterKeys: ["status", "category"],
  defaultPageSize: 25,
};

describe("parseListParams", () => {
  it("applies defaults for an empty query", () => {
    expect(parseListParams({}, config)).toEqual({ q: "", page: 1, pageSize: 25, sort: "code", dir: "asc", filters: {} });
  });

  it("reads search, sort, direction, page and filters", () => {
    const params = parseListParams(
      { q: "  water ", sort: "name", dir: "desc", page: "3", pageSize: "50", status: "ACTIVE", category: "" },
      config,
    );
    expect(params).toEqual({ q: "water", page: 3, pageSize: 50, sort: "name", dir: "desc", filters: { status: "ACTIVE" } });
  });

  it("rejects unknown sort columns, directions, page sizes and ignores unknown filters", () => {
    const params = parseListParams({ sort: "passwordHash", dir: "sideways", page: "-4", pageSize: "9999", hack: "1" }, config);
    expect(params.sort).toBe("code");
    expect(params.dir).toBe("asc");
    expect(params.page).toBe(1);
    expect(params.pageSize).toBe(25);
    expect(params.filters).toEqual({});
  });

  it("takes the first value of repeated parameters and bounds the search length", () => {
    expect(parseListParams({ q: ["a", "b"] }, config).q).toBe("a");
    expect(parseListParams({ q: "x".repeat(500) }, config).q).toHaveLength(100);
  });

  it("survives non-numeric paging input", () => {
    expect(parseListParams({ page: "abc" }, config).page).toBe(1);
  });
});

describe("paging maths", () => {
  it("computes skip/take, page count and clamps overflow", () => {
    expect(pageWindow({ page: 3, pageSize: 25 })).toEqual({ skip: 50, take: 25 });
    expect(pageCount(0, 25)).toBe(1);
    expect(pageCount(26, 25)).toBe(2);
    expect(clampPage(9, 26, 25)).toBe(2);
    expect(clampPage(1, 0, 25)).toBe(1);
  });

  it("renders page buttons with gaps", () => {
    expect(pageButtons(1, 1)).toEqual([1]);
    expect(pageButtons(1, 3)).toEqual([1, 2, 3]);
    expect(pageButtons(5, 10)).toEqual([1, "gap", 4, 5, 6, "gap", 10]);
    expect(pageButtons(2, 10)).toEqual([1, 2, 3, "gap", 10]);
  });
});

describe("listHref", () => {
  const params = parseListParams({ q: "rice", sort: "name", dir: "desc", status: "ACTIVE", page: "2" }, config);

  it("keeps state and omits defaults", () => {
    expect(listHref("/skus", parseListParams({}, config), config)).toBe("/skus");
    expect(listHref("/skus", params, config)).toBe("/skus?q=rice&status=ACTIVE&sort=name&dir=desc&page=2");
  });

  it("applies overrides and drops cleared values", () => {
    expect(listHref("/skus", params, config, { page: 1 })).toBe("/skus?q=rice&status=ACTIVE&sort=name&dir=desc");
    expect(listHref("/skus", params, config, { q: "", filters: { status: null } })).toBe("/skus?sort=name&dir=desc&page=2");
    expect(listHref("/skus", params, config, { sort: "code", dir: "asc", page: 1 })).toBe("/skus?q=rice&status=ACTIVE");
  });

  it("encodes special characters", () => {
    const p = parseListParams({ q: "a&b=c" }, config);
    expect(listHref("/skus", p, config)).toBe("/skus?q=a%26b%3Dc");
  });
});
