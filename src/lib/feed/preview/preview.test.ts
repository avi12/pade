import { describe, expect, it } from "vitest";

import {
  isBinaryPath,
  isHtmlPath,
  isImagePath,
  isMarkdownPath,
  isMediaPath,
  isRenderablePath,
  isVideoPath
} from "@/lib/feed/preview/preview";

describe("isBinaryPath", () => {
  it("recognises executables, archives and documents case-insensitively", () => {
    expect(isBinaryPath("target/release/pade.EXE")).toBe(true);
    expect(isBinaryPath("dist/bundle.zip")).toBe(true);
    expect(isBinaryPath("docs/spec.pdf")).toBe(true);
  });

  it("leaves text files and extensionless paths to the editor", () => {
    expect(isBinaryPath("src/main.rs")).toBe(false);
    expect(isBinaryPath("notes.txt")).toBe(false);
    expect(isBinaryPath("Makefile")).toBe(false);
  });
});

describe("isVideoPath", () => {
  it("recognises video extensions case-insensitively", () => {
    expect(isVideoPath("clips/demo.mp4")).toBe(true);
    expect(isVideoPath("Screen Recording.MOV")).toBe(true);
    expect(isVideoPath("take.mkv")).toBe(true);
  });

  it("rejects images, archives, and extensionless paths", () => {
    expect(isVideoPath("poster.png")).toBe(false);
    expect(isVideoPath("clip.mp4.zip")).toBe(false);
    expect(isVideoPath("README")).toBe(false);
  });
});

describe("isImagePath", () => {
  it("recognises image extensions case-insensitively", () => {
    expect(isImagePath("assets/logo.png")).toBe(true);
    expect(isImagePath("photo.JPG")).toBe(true);
    expect(isImagePath("icon.svg")).toBe(true);
  });

  it("rejects non-images, dotfiles, and extensionless paths", () => {
    expect(isImagePath("src/main.rs")).toBe(false);
    expect(isImagePath(".gitignore")).toBe(false);
    expect(isImagePath("README")).toBe(false);
    expect(isImagePath("notes.md")).toBe(false);
  });
});

describe("isMarkdownPath", () => {
  it("recognises markdown extensions case-insensitively", () => {
    expect(isMarkdownPath("README.md")).toBe(true);
    expect(isMarkdownPath("docs/guide.markdown")).toBe(true);
    expect(isMarkdownPath("CHANGES.MD")).toBe(true);
  });

  it("rejects other extensions", () => {
    expect(isMarkdownPath("index.html")).toBe(false);
    expect(isMarkdownPath("notes.txt")).toBe(false);
    expect(isMarkdownPath("README")).toBe(false);
  });
});

describe("isHtmlPath", () => {
  it("recognises html extensions case-insensitively", () => {
    expect(isHtmlPath("public/index.html")).toBe(true);
    expect(isHtmlPath("page.htm")).toBe(true);
    expect(isHtmlPath("INDEX.HTML")).toBe(true);
  });

  it("rejects other extensions", () => {
    expect(isHtmlPath("README.md")).toBe(false);
    expect(isHtmlPath("data.xml")).toBe(false);
    expect(isHtmlPath("style.css")).toBe(false);
  });
});

describe("isMediaPath", () => {
  it("covers images and videos only", () => {
    expect(isMediaPath("logo.png")).toBe(true);
    expect(isMediaPath("demo.mp4")).toBe(true);
    expect(isMediaPath("README.md")).toBe(false);
  });
});

describe("isRenderablePath", () => {
  it("covers markdown and HTML documents only", () => {
    expect(isRenderablePath("README.md")).toBe(true);
    expect(isRenderablePath("index.html")).toBe(true);
    expect(isRenderablePath("main.ts")).toBe(false);
  });
});

const MIRRORED_SOURCES: Record<string, string> = import.meta.glob(
  [
    "/src-tauri/src/platform/preview.rs",
    "/src-tauri/src/platform/preview/media.rs",
    "/src/lib/feed/preview/preview.ts"
  ],
  {
    query: "?raw",
    import: "default",
    eager: true
  }
);
const QUOTED = /"([^"]+)"/g;

function quotedIn({ path, list }: { path: string; list: RegExp }) {
  const body = list.exec(MIRRORED_SOURCES[path] ?? "")?.[1] ?? "";
  return Array.from(body.matchAll(QUOTED), ([, value]) => value);
}

describe("previewable extensions mirror the backend", () => {
  it("lists the images IMAGE_MIME_TYPES maps, no more and no fewer", () => {
    const rust = quotedIn({
      path: "/src-tauri/src/platform/preview.rs",
      list: /IMAGE_MIME_TYPES[^=]*= &\[([\s\S]*?)\];/
    }).filter(value => !value.includes("/"));
    const frontend = quotedIn({
      path: "/src/lib/feed/preview/preview.ts",
      list: /const ImageExtension = z\.enum\(\[([^\]]*)\]/
    });
    expect(rust).not.toEqual([]);
    expect(frontend.sort()).toEqual(rust.sort());
    expect(rust.filter(extension => !isImagePath(`a.${extension}`))).toEqual([]);
  });

  it("lists the videos VIDEO_EXTENSIONS transcodes, no more and no fewer", () => {
    const rust = quotedIn({
      path: "/src-tauri/src/platform/preview/media.rs",
      list: /VIDEO_EXTENSIONS[^=]*= &\[([\s\S]*?)\];/
    });
    const frontend = quotedIn({
      path: "/src/lib/feed/preview/preview.ts",
      list: /const VideoExtension = z\.enum\(\[([^\]]*)\]/
    });
    expect(rust).not.toEqual([]);
    expect(frontend.sort()).toEqual(rust.sort());
    expect(rust.filter(extension => !isVideoPath(`a.${extension}`))).toEqual([]);
  });
});
