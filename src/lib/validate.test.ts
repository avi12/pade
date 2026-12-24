import { describe, expect, it } from "vitest";

import {
  CloneUrl,
  FirstPrompt,
  FolderPath,
  isSshCloneUrl,
  nameError,
  parseInput,
  ProjectName,
  repositoryFolderName,
  RestoreQuery,
  SessionName,
  WorkspaceLabel
} from "@/lib/validate";

describe("WorkspaceLabel", () => {
  it("keeps free text that a folder name couldn't hold", () => {
    expect(
      parseInput({
        schema: WorkspaceLabel,
        raw: "  Voice test: Hebrew / English  "
      })
    ).toBe("Voice test: Hebrew / English");
    expect(WorkspaceLabel.safeParse("קול עברי").success).toBe(true);
  });

  it("refuses a second line and an overlong label", () => {
    expect(WorkspaceLabel.safeParse("first\nsecond").success).toBe(false);
    expect(WorkspaceLabel.safeParse("a".repeat(61)).success).toBe(false);
    expect(WorkspaceLabel.safeParse("a".repeat(60)).success).toBe(true);
  });
});

describe("parseInput", () => {
  it("returns the trimmed value when the schema accepts", () => {
    const parsed = parseInput({
      schema: RestoreQuery,
      raw: "  hello  "
    });

    expect(parsed).toBe("hello");
  });

  it("returns null when the schema rejects", () => {
    const parsed = parseInput({
      schema: RestoreQuery,
      raw: "   "
    });

    expect(parsed).toBeNull();
  });

  it("returns null for a non-string value", () => {
    const parsed = parseInput({
      schema: RestoreQuery,
      raw: 42
    });

    expect(parsed).toBeNull();
  });
});

describe("ProjectName", () => {
  it("accepts a kebab-case name", () => {
    expect(ProjectName.safeParse("brave-otter").success).toBe(true);
  });

  it("trims surrounding whitespace", () => {
    const parsed = parseInput({
      schema: ProjectName,
      raw: "  demo  "
    });

    expect(parsed).toBe("demo");
  });

  it("rejects path separators", () => {
    expect(ProjectName.safeParse("a/b").success).toBe(false);
    expect(ProjectName.safeParse("a\\b").success).toBe(false);
  });

  it("rejects Windows-reserved characters", () => {
    expect(ProjectName.safeParse("what?").success).toBe(false);
    expect(ProjectName.safeParse("a:b").success).toBe(false);
    expect(ProjectName.safeParse(`say "hi"`).success).toBe(false);
  });

  it("caps the length at 100 characters", () => {
    expect(ProjectName.safeParse("x".repeat(100)).success).toBe(true);
    expect(ProjectName.safeParse("x".repeat(101)).success).toBe(false);
  });
});

describe("nameError", () => {
  it("stays quiet while the field is empty", () => {
    expect(nameError("")).toBeNull();
    expect(nameError("   ")).toBeNull();
  });

  it("stays quiet for a valid name", () => {
    expect(nameError("brave-otter")).toBeNull();
  });

  it("surfaces the schema's own message for an invalid name", () => {
    expect(nameError("a/b")).toBe("Name can't contain path characters");
  });
});

describe("FirstPrompt", () => {
  it("allows an empty prompt", () => {
    expect(FirstPrompt.safeParse("").success).toBe(true);
  });

  it("accepts a long, detailed spec uncapped - it's the user's own instructions", () => {
    expect(FirstPrompt.safeParse("x".repeat(50_000)).success).toBe(true);
  });

  it("trims surrounding whitespace", () => {
    expect(FirstPrompt.parse("  build a thing  ")).toBe("build a thing");
  });
});

describe("SessionName", () => {
  it("requires at least one non-whitespace character", () => {
    expect(SessionName.safeParse("").success).toBe(false);
    expect(SessionName.safeParse("   ").success).toBe(false);
  });

  it("trims surrounding whitespace", () => {
    const parsed = parseInput({
      schema: SessionName,
      raw: "  planning  "
    });

    expect(parsed).toBe("planning");
  });

  it("caps the length at 60 characters", () => {
    expect(SessionName.safeParse("x".repeat(60)).success).toBe(true);
    expect(SessionName.safeParse("x".repeat(61)).success).toBe(false);
  });
});

describe("CloneUrl", () => {
  it("accepts authenticated transports and rejects insecure or credentialed URLs", () => {
    expect(CloneUrl.safeParse("https://github.com/org/repo.git").success).toBe(true);
    expect(CloneUrl.safeParse("ssh://git@github.com/org/repo.git").success).toBe(true);
    expect(CloneUrl.safeParse("git://github.com/org/repo.git").success).toBe(false);
    expect(CloneUrl.safeParse("https://token@github.com/org/repo.git").success).toBe(false);
    expect(CloneUrl.safeParse("git@github.com:org/repo.git").success).toBe(true);
  });

  it("rejects a Windows path, a bare word, and a non-git protocol", () => {
    expect(CloneUrl.safeParse("C:\\repositories\\repo").success).toBe(false);
    expect(CloneUrl.safeParse("repo").success).toBe(false);
    expect(CloneUrl.safeParse("ftp://github.com/org/repo.git").success).toBe(false);
  });
});

describe("isSshCloneUrl", () => {
  it("recognises ssh:// and scp-like URLs", () => {
    expect(isSshCloneUrl("ssh://git@github.com/org/repo.git")).toBe(true);
    expect(isSshCloneUrl("git@github.com:org/repo.git")).toBe(true);
  });

  it("treats https as not-SSH", () => {
    expect(isSshCloneUrl("https://github.com/org/repo.git")).toBe(false);
  });
});

describe("repositoryFolderName", () => {
  it("derives the folder from any supported URL shape", () => {
    expect(repositoryFolderName("https://github.com/org/repo.git")).toBe("repo");
    expect(repositoryFolderName("git@github.com:org/repo.git")).toBe("repo");
    expect(repositoryFolderName("https://github.com/org/repo/")).toBe("repo");
  });

  it("yields nothing while the URL has no usable tail", () => {
    expect(repositoryFolderName("https://github.com/")).toBe("");
    expect(repositoryFolderName("")).toBe("");
  });

  it("never suggests a name from a non-clone shape", () => {
    expect(repositoryFolderName("C:\\repositories\\repo")).toBe("");
    expect(repositoryFolderName("repo")).toBe("");
  });
});

describe("length caps", () => {
  it("caps RestoreQuery at 200 characters", () => {
    expect(RestoreQuery.safeParse("x".repeat(200)).success).toBe(true);
    expect(RestoreQuery.safeParse("x".repeat(201)).success).toBe(false);
  });

  it("caps FolderPath at 4096 characters", () => {
    expect(FolderPath.safeParse("x".repeat(4096)).success).toBe(true);
    expect(FolderPath.safeParse("x".repeat(4097)).success).toBe(false);
  });
});

const LABELS_PATH = "/src-tauri/src/workspace/labels.rs";
const LABELS_SOURCE: Record<string, string> = import.meta.glob("/src-tauri/src/workspace/labels.rs", {
  query: "?raw",
  import: "default",
  eager: true
});
const RUST_LABEL_LIMIT = /MAXIMUM_MANUAL_LABEL_CHARACTERS: usize = (\d+);/;

describe("WorkspaceLabel's length", () => {
  it("is the backend's MAXIMUM_MANUAL_LABEL_CHARACTERS", () => {
    const limit = parseInt(RUST_LABEL_LIMIT.exec(LABELS_SOURCE[LABELS_PATH] ?? "")?.[1] ?? "", 10);
    expect(WorkspaceLabel.safeParse("a".repeat(limit)).success).toBe(true);
    expect(WorkspaceLabel.safeParse("a".repeat(limit + 1)).success).toBe(false);
  });
});
