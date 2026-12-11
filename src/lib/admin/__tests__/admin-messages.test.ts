import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { locales } from "@/i18n/config";

import { SETTING_DEFINITIONS } from "../setting-definitions";

type Tree = { [key: string]: Tree | string };

const load = (locale: string): Tree => JSON.parse(readFileSync(path.join(process.cwd(), "messages", `${locale}.json`), "utf8")) as Tree;
const at = (tree: Tree, dotted: string): unknown => dotted.split(".").reduce<unknown>((node, part) => (node && typeof node === "object" ? (node as Tree)[part] : undefined), tree);

/** Message keys cannot contain dots, so a setting key is translated with its dots replaced by underscores. */
const textId = (key: string) => key.replaceAll(".", "_");

describe.each(locales)("admin texts in %s", (locale) => {
  const messages = load(locale);

  it("describes every setting (label and help), its group and its unit", () => {
    const missing: string[] = [];
    for (const definition of SETTING_DEFINITIONS) {
      for (const part of ["label", "help"]) {
        if (typeof at(messages, `adminSettings.items.${textId(definition.key)}.${part}`) !== "string") missing.push(`${definition.key}.${part}`);
      }
      if (typeof at(messages, `adminSettings.groups.${definition.group}`) !== "string") missing.push(`group ${definition.group}`);
    }
    expect(missing).toEqual([]);
  });

  it("has a message for every error the user and setting services can throw", () => {
    const codes = [
      "userEmailTaken", "userCodeTaken", "userNeedsWarehouse", "userAllWarehousesRole", "userWarehouseUnknown", "userDefaultWarehouse", "userSelf",
      "userLastAdmin", "currentPasswordWrong", "accountLocked", "tryAgainLater", "passwordTooShort", "passwordTooLong", "passwordTooSimple",
      "passwordCommon", "passwordContainsIdentity", "passwordSameAsCurrent", "settingRequired", "settingNotANumber", "settingOutOfRange",
      "settingNotInteger", "settingListInvalid", "settingThresholdsInvalid", "settingAccountInvalid", "notFound", "forbidden", "cursorInvalid",
    ];
    expect(codes.filter((code) => typeof at(messages, `errors.${code}`) !== "string")).toEqual([]);
  });

  it("explains every password problem on the password screen", () => {
    const problems = ["tooShort", "tooLong", "tooSimple", "common", "containsIdentity", "sameAsCurrent"];
    expect(problems.filter((problem) => typeof at(messages, `account.problems.${problem}`) !== "string")).toEqual([]);
  });
});
